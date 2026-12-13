import { test, expect, type Page } from '@playwright/test'
import { PGlite } from '@electric-sql/pglite'
import { readdir, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

// Disposable identities and a small test-only REST adapter. PostgreSQL runs the
// production migration, all policies, checks, triggers and aggregate functions.
const people = { buyer: randomUUID(), seller: randomUUID(), stranger: randomUUID() }
type Actor = keyof typeof people
const project = new PGlite()
const resources = ['profiles', 'submissions', 'challenges']
const knownColumns = new Map<string, Set<string>>()
test.beforeAll(async () => {
  await project.exec(`create role anon nologin;
 create role authenticated nologin;
 create role service_role nologin bypassrls;
 create schema auth;
 create table auth.users(id uuid primary key,raw_user_meta_data jsonb);
 create function auth.uid() returns uuid stable language sql as
 $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth to anon, authenticated;`)
  for (const file of (await readdir('supabase/migrations')).filter((s) => s.endsWith('.sql')).sort()) {
    await project.exec(await readFile('supabase/migrations/' + file, 'utf8'))
  }
  for (const [handle, id] of Object.entries(people)) {
    await project.query('insert into auth.users values ($1,$2::jsonb)', [
      id,
      JSON.stringify({ handle }),
    ])
  }
  for (const name of resources) {
    const r = await project.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema='public' and table_name=$1",
      [name]
    )
    knownColumns.set(name, new Set(r.rows.map((c) => c.column_name)))
  }
})
test.afterAll(() => project.close())

async function bind(page: Page, actor: Actor) {
  const uid = people[actor]
  const auth = 'fixture-' + actor
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({
      json: {
        access_token: auth,
        refresh_token: 'fixture-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        user: {
          id: uid,
          aud: 'authenticated',
          role: 'authenticated',
          email: actor + '@example.test',
          user_metadata: { handle: actor },
        },
      },
    })
  )
  await page.route('**/rest/v1/**', async (route) => {
    try {
      const request = route.request()
      const url = new URL(request.url())
      const name = url.pathname.split('/').pop()!
      const logged = request.headers().authorization === 'Bearer ' + auth
      const output = await project.transaction(async (tx) => {
        await tx.exec('set local role ' + (logged ? 'authenticated' : 'anon'))
        await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [logged ? uid : ''])
        if (name === 'challenge_bid_counts')
          return (await tx.query('select * from challenge_bid_counts()')).rows
        if (name === 'observatory_stats')
          return (await tx.query<{ stats: unknown }>('select observatory_stats() stats')).rows[0].stats
        const valid = knownColumns.get(name)
        if (!valid) throw Error('Unexpected table')
        const check = (k: string) => {
          if (!valid.has(k)) throw Error('Unexpected column')
          return '"' + k + '"'
        }
        const values: unknown[] = []
        const arg = (v: unknown) => {
          values.push(v)
          return '$' + values.length
        }
        const clauses: string[] = []
        url.searchParams.forEach((v, k) => {
          if (k === 'select' || k === 'order') return
          if (v.startsWith('eq.')) clauses.push(check(k) + '=' + arg(v.slice(3)))
          else if (v.startsWith('in.('))
            clauses.push(check(k) + ' in (' + v.slice(4, -1).split(',').map(arg).join(',') + ')')
          else throw Error('Unknown query')
        })
        const where = clauses.length ? ' where ' + clauses.join(' and ') : ''
        let query = 'select * from ' + name + where
        if (request.method() !== 'GET') {
          const body = request.postDataJSON()
          const fields = Object.keys(body)
          if (name === 'challenges')
            for (const k of ['input', 'cases', 'label', 'baseline', 'wallet_note', 'spec'])
              expect(fields).not.toContain(k)
          const val = (k: string) => arg(k === 'spec' ? JSON.stringify(body[k]) : body[k])
          query =
            request.method() === 'POST'
              ? 'insert into ' +
                name +
                ' (' +
                fields.map(check).join(',') +
                ') values (' +
                fields.map(val).join(',') +
                ') returning *'
              : 'update ' +
                name +
                ' set ' +
                fields.map((k) => check(k) + '=' + val(k)).join(',') +
                where +
                ' returning *'
        }
        const results = (await tx.query<Record<string, unknown>>(query, values)).rows
        for (const row of results)
          for (const k of ['price_usd', 'cap_usd', 'regression_penalty', 'result_score'])
            if (row[k] != null) row[k] = Number(row[k])
        return request.headers().accept?.includes('pgrst.object') ? results[0] : results
      })
      await route.fulfill({ json: output ?? null })
    } catch (e) {
      await route.fulfill({ status: 400, json: { message: String(e) } })
    }
  })
  await page.goto('/#challenges')
  await page.locator('.sign').click()
  await page.getByLabel('Email').fill(actor + '@example.test')
  await page.getByLabel('Password', { exact: true }).fill('disposable-test-only')
  await page.locator('dialog form button:not([type="button"])').first().click()
  await expect(page.locator('.sign')).toContainText(/account/i)
}

test('three isolated browser sessions post, bid, privately review and close', async ({ browser }) => {
  const [buyer, seller, stranger] = await Promise.all(
    ['buyer', 'seller', 'stranger'].map(() => browser.newPage({ baseURL: 'http://127.0.0.1:4173' }))
  )
  await bind(buyer, 'buyer')
  await buyer.getByRole('button', { name: /post challenge/i }).click()
  await buyer.getByRole('checkbox').check()
  await buyer.getByRole('button', { name: /post listing/i }).click()
  await expect(buyer.locator('.listing')).toHaveCount(1)
  await bind(seller, 'seller')
  await seller.locator('.listing').click()
  const spec = {
    specVersion: 1,
    id: 'review-share',
    name: 'Private bid alpha',
    version: '1.0.0',
    requires: ['requested_pct'],
    default: false,
    rules: [{ id: 'request', when: { field: 'requested_pct', op: 'gt', value: 0 }, decide: true }],
  }
  await seller.locator('dialog textarea').fill(JSON.stringify(spec))
  await seller.getByRole('button', { name: /submit bid/i }).click()
  await expect(seller.locator('.listing')).toContainText('1 bid')
  await bind(stranger, 'stranger')
  await stranger.locator('.listing').click()
  await expect(stranger.locator('dialog')).toContainText('Offer a specialist')
  await expect(stranger.locator('dialog textarea')).not.toHaveValue(/Private bid alpha/)
  await buyer.getByRole('button', { name: /refresh/i }).click()
  await expect(buyer.locator('.listing')).toContainText('1 bid')
  await buyer.locator('.listing').click()
  await buyer.getByRole('button', { name: /review playground cases/i }).click()
  await buyer.getByRole('button', { name: /run comparison/i }).click()
  await expect(buyer.locator('#results h2').first()).toContainText('Private bid alpha')
  buyer.once('dialog', (d) => d.accept())
  await buyer.getByRole('button', { name: /select winner/i }).click()
  await buyer.getByRole('button', { name: /^closed$/i }).click()
  await expect(buyer.locator('.listing')).toHaveCount(1)
  await seller.goto('/#observatory')
  await expect(
    seller.locator('.metrics div').filter({ hasText: 'Winners' }).locator('strong')
  ).toHaveText('1')
  await Promise.all([buyer.close(), seller.close(), stranger.close()])
})
