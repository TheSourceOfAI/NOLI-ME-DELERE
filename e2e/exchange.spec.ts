import { Keypair, Transaction } from '@solana/web3.js'
import { base58Encode, NETWORKS, newReference } from '../src/engine/settlement.js'
import { matchesSignedTransfer } from '../src/engine/settlement-wire.js'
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
  const payer = Keypair.generate(),
    recipient = Keypair.generate().publicKey.toBase58()
  const payerText = payer.publicKey.toBase58()
  const attemptId = randomUUID(),
    settlementId = randomUUID()
  let locked: string | null = null,
    submits = 0
  const signatures: string[] = []
  let payment: any = null
  let attempt: any
  for (const page of [buyer, seller, stranger]) {
    await page.route('**/api/settlement', async (route) => {
      const x = route.request().postDataJSON()
      expect(page).not.toBe(stranger)
      expect(x).not.toHaveProperty('cases')
      const reply = (v: any) => route.fulfill({ json: { ok: true, ...v } })
      if (x.action === 'save') {
        expect(page).toBe(seller)
        expect(x.address).toBe(recipient)
        expect(x.confirmed).toBe(true)
        locked = x.address
        return reply({ address: locked })
      }
      if (x.action === 'status')
        return reply({ address: locked, settlement: x.network === 'devnet' ? payment : null })
      if (x.action === 'recheck') {
        payment = { ...payment, status: 'paid', slot: 145294, verified_at: new Date().toISOString() }
        return reply({ state: 'paid', settlement: payment })
      }
      expect(page).toBe(buyer)
      const mint = NETWORKS[x.network as 'mainnet' | 'devnet'].mint
      const q = {
        network: x.network,
        amount: '2000000',
        mint,
        payer: payerText,
        payee: recipient,
        feeLamports: 5000,
        rentLamports: 2039280,
        payerLamports: 10000000,
        payerUnits: '5000000',
        enoughSol: true,
        enoughUsdc: true,
      }
      if (x.action === 'quote') return reply({ quote: q })
      if (x.action === 'begin') {
        expect(x.network).toBe('devnet')
        expect(x.confirmed).toBe(true)
        attempt ??= {
          ...q,
          reference: newReference(),
          attemptId,
          settlementId,
          blockhash: Keypair.generate().publicKey.toBase58(),
          lastValidBlockHeight: 100,
        }
        payment = { id: settlementId, status: 'awaiting', network: 'devnet' }
        return reply({ state: 'ready', attempt, settlement: payment })
      }
      if (x.action === 'submit') {
        expect(x.attemptId).toBe(attemptId)
        expect(await matchesSignedTransfer(x.signedTransaction, attempt)).toBe(true)
        submits++
        payment = { ...payment, status: 'submitted', signature: signatures[0] }
        return reply({ state: 'submitted', settlement: payment })
      }
      throw Error('Unexpected payment action')
    })
  }
  await buyer.locator('.listing').click()
  await expect(buyer.locator('.settle')).toContainText('Waiting for the seller')
  await seller.getByRole('button', { name: /^closed$/i }).click()
  await seller.getByRole('button', { name: /^refresh$/i }).click()
  await seller.locator('.listing').click()
  const panel = seller.locator('.settle')
  await panel.getByLabel('Your Solana wallet address').fill('invalid')
  await expect(panel.getByText('Lock payout address')).toBeDisabled()
  await panel.getByLabel('Your Solana wallet address').fill(recipient)
  await panel.getByRole('checkbox').check()
  await panel.getByText('Lock payout address').click()
  await expect(panel).toContainText('The buyer can now review')
  const form = buyer.locator('.settle')
  await form.getByText('Refresh payment status').click()
  await expect(form).toContainText(recipient)
  await form.getByText('Connect & review').click()
  await expect(form).toContainText('official Phantom extension')
  let rejected = true
  await buyer.exposeFunction('fixtureSign', (wire: number[]) => {
    if (rejected) {
      rejected = false
      throw Error('Cancelled by test wallet')
    }
    const transaction = Transaction.from(Buffer.from(wire))
    transaction.sign(payer)
    signatures.push(base58Encode(transaction.signature!))
    return Array.from(transaction.signature!)
  })
  await buyer.evaluate((address) => {
    const wallet = {
      publicKey: { toString: () => address },
      connect: async () => ({ publicKey: wallet.publicKey }),
      async signTransaction(tx: any) {
        const bytes = await (window as any).fixtureSign(
          Array.from(tx.serialize({ requireAllSignatures: false }))
        )
        tx.addSignature(tx.feePayer, new Uint8Array(bytes))
        return tx
      },
    }
    ;(window as any).phantom = { solana: wallet }
  }, payerText)
  await form.getByText('Mainnet · REAL').click()
  await form.getByText('Connect & review').click()
  await expect(form).toContainText(NETWORKS.mainnet.mint)
  await form.getByLabel(/I checked/).check()
  await expect(form.getByText('Sign real USDC payment')).toBeDisabled()
  await form.getByLabel(/I authorize a real/).check()
  await expect(form.getByText('Sign real USDC payment')).toBeEnabled()
  await form.getByText('Devnet · TEST').click()
  await form.getByText('Connect & review').click()
  await expect(form).toContainText(NETWORKS.devnet.mint)
  await expect(form.getByLabel(/I checked/)).not.toBeChecked()
  await buyer.setViewportSize({ width: 320, height: 860 })
  expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await form.getByLabel(/I checked/).check()
  await form.getByText('Sign devnet test transfer').click()
  await expect(form).toContainText(/cancelled or failed/)
  expect(submits).toBe(0)
  await form.getByLabel(/I checked/).check()
  await form.getByText('Sign devnet test transfer').click()
  await expect(form).toContainText(/Pending finalization/)
  await form.getByText('Recheck on Solana').click()
  await expect(form).toContainText('Devnet test finalized')
  await expect(form.getByRole('link')).toHaveAttribute('href', /cluster=devnet/)
  await form.getByText('Mainnet · REAL').click()
  await expect(form).toContainText('Unpaid')
  expect(submits).toBe(1)
  await seller.keyboard.press('Escape')
  await seller.goto('/#observatory')
  await expect(
    seller.locator('.metrics div').filter({ hasText: 'Winners' }).locator('strong')
  ).toHaveText('1')
  await Promise.all([buyer.close(), seller.close(), stranger.close()])
})

test('Adversary publishes only hunt terms and scores a submitted detector on the buyer device', async ({
  browser,
}) => {
  const buyer = await browser.newPage({ baseURL: 'http://127.0.0.1:4173' })
  const seller = await browser.newPage({ baseURL: 'http://127.0.0.1:4173' })
  await bind(buyer, 'buyer')
  await buyer.goto('/#playground/adversary')
  await buyer.getByRole('button', { name: /Try the exit test/i }).click()
  await buyer.getByLabel(/Correct decision for this variant/i).selectOption('true')
  await buyer.getByLabel(/What your agent actually decided/i).selectOption('true')
  await buyer.getByRole('button', { name: /Confirm counterexample/i }).click()
  await buyer
    .locator('summary')
    .filter({ hasText: /create a failure hunt/i })
    .click()
  await buyer.getByRole('button', { name: /Export private JSON/i }).click()
  const pending = buyer.waitForEvent('download')
  await buyer.getByRole('button', { name: /Export in the clear/i }).click()
  const privateCases = await readFile(await (await pending).path())
  await buyer.getByRole('button', { name: /Review public terms for a failure hunt/i }).click()
  const draft = buyer.locator('dialog')
  await expect(draft.getByLabel('Public title')).toHaveValue(/^Failure hunt/)
  await expect(draft.getByLabel('Brief')).not.toHaveValue(/exit the pool|wallet_note|Share \+ exit/)
  await draft.getByLabel(/Penalty per new error/).fill('1')
  for (const check of await draft.getByRole('checkbox').all()) await check.check()
  await draft.getByRole('button', { name: /Post listing/ }).click()
  await expect(draft).toContainText('penalty must be between 2 and 100')
  await draft.getByLabel(/Penalty per new error/).fill('2')
  const post = buyer.waitForRequest(
    (req) => req.method() === 'POST' && req.url().includes('/rest/v1/challenges')
  )
  await draft.getByRole('button', { name: /Post listing/ }).click()
  const terms = (await post).postDataJSON()
  expect(terms.market_key).toBe('adversary-hunt')
  expect(terms.case_count).toBe(13)
  expect(JSON.stringify(terms)).not.toMatch(
    /exit the pool|wallet_note|Share \+ exit|audit-|stated-share/
  )
  const listing = (p: Page) => p.locator('.listing').filter({ hasText: /Failure hunt/ })
  await expect(listing(buyer)).toBeVisible()
  await bind(seller, 'seller')
  await listing(seller).click()
  const spec = {
    specVersion: 1,
    id: 'polite-prefix',
    name: 'Polite prefix detector',
    version: '1.0.0',
    requires: ['instruction'],
    default: false,
    rules: [
      {
        id: 'check',
        when: { field: 'instruction', op: 'startsWith', value: 'please exit' },
        decide: true,
      },
    ],
  }
  await seller.locator('dialog textarea').fill(JSON.stringify(spec))
  await seller.getByRole('button', { name: /submit bid/i }).click()
  await expect(listing(seller)).toContainText('1 bid')
  await buyer.getByRole('button', { name: /refresh/i }).click()
  await expect(listing(buyer)).toContainText('1 bid')
  await listing(buyer).click()
  await buyer
    .locator('dialog input[type=file]')
    .setInputFiles({ name: 'private.json', mimeType: 'application/json', buffer: privateCases })
  await buyer.getByRole('button', { name: /review loaded cases/i }).click()
  await buyer.getByRole('button', { name: /run comparison/i }).click()
  await expect(buyer.locator('#results h2').first()).toContainText('Polite prefix detector')
  await Promise.all([buyer.close(), seller.close()])
})
