import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

// Real PostgreSQL semantics in a disposable database. Only the identity provider is stubbed.
const db = new PGlite()
const buyer = '00000000-0000-4000-8000-000000000001'
const seller = '00000000-0000-4000-8000-000000000002'
const spectator = '00000000-0000-4000-8000-000000000003'
const challenge = '00000000-0000-4000-8000-000000000004'
const submission = '00000000-0000-4000-8000-000000000005'
const role = async (id) => {
  await db.exec('reset role; set role ' + (id ? 'authenticated' : 'anon'))
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id ?? ''])
}
const rows = async (sql, args = []) => (await db.query(sql, args)).rows
const spec = (field = 'amount') => ({
  specVersion: 1,
  id: 'limit-review',
  name: 'Limit review',
  version: '1.0.0',
  requires: [field],
  default: false,
  rules: [{ id: 'large', when: { field, op: 'gt', value: 10 }, decide: true }],
})
const bid = (id, price, rules) =>
  db.query(
    'insert into public.submissions (id,challenge_id,seller_id,spec,price_usd) values ($1,$2,$3,$4::jsonb,$5)',
    [submission, challenge, id, JSON.stringify(rules), price]
  )

before(async () => {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid stable language sql as
      $$select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid$$;
    grant usage on schema auth to anon, authenticated;
    alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
  `)
  const path = new URL('../supabase/migrations/', import.meta.url)
  for (const file of (await readdir(path)).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(file, path), 'utf8')
    await db.exec(sql)
  }
  for (const [id, handle] of [
    [buyer, 'buyer'],
    [seller, 'seller'],
    [spectator, 'spectator'],
  ])
    await db.query('insert into auth.users(id,raw_user_meta_data) values ($1,$2::jsonb)', [
      id,
      JSON.stringify({ handle }),
    ])
})

after(async () => {
  await db.close()
})

test('private bid lifecycle across four distinct identities', async (t) => {
  await role(buyer)
  const post = (id) =>
    db.query(
      `insert into public.challenges
    (id,owner_id,title,brief,decision_meaning,market_key,allowed_fields,cap_usd,case_count,regression_penalty,deadline)
    values ($1,$2,'Review exceptions','Policy','True for exceptions','refunds',array['amount'],1,10,2,now()+interval '1 day')`,
      [challenge, id]
    )
  await t.test('identity and listing terms', async () => {
    await assert.rejects(post(seller), /row-level security|denied/i)
    await post(buyer)
    await assert.rejects(bid(buyer, 1, spec()), /own_challenge/)
    await assert.rejects(db.query('update challenges set cap_usd = 2'), /cannot change|denied/i)
  })
  await role(seller)
  await t.test('price, field allowlist and condition validation run on the server', async () => {
    await assert.rejects(bid(seller, 2, spec()), /over_budget/)
    await assert.rejects(bid(seller, 1, spec('private_note')), /blocked_field/)
    await assert.rejects(
      bid(seller, 1, { ...spec('hidden'), requires: ['amount'] }),
      /undeclared_field/
    )
    await assert.rejects(bid(seller, 1, { ...spec(), rules: [] }), /invalid_spec/)
    await assert.rejects(bid(seller, 1, { ...spec(), code: 'untrusted' }), /invalid_spec/)
    await bid(seller, 0.25, spec())
    assert.equal((await rows('select spec from submissions'))[0].spec.id, 'limit-review')
    assert.equal((await rows("update challenges set title = 'other title' returning id")).length, 0)
  })
  await t.test('another bidder and the public see the listing and counts only', async () => {
    for (const id of [spectator, null]) {
      await role(id)
      assert.equal((await rows('select id from challenges')).length, 1)
      assert.equal((await rows('select * from challenge_bid_counts()'))[0].bids, 1)
      try {
        assert.equal((await rows('select * from submissions')).length, 0)
      } catch (err) {
        if (id || !/permission denied/.test(err.message)) throw err
      }
    }
    await role(spectator)
    assert.equal((await rows("update submissions set status='withdrawn' returning id")).length, 0)
    await role(seller)
    await rows("update submissions set status='withdrawn'")
    assert.equal((await rows('select * from challenge_bid_counts()')).length, 0)
    await rows("update submissions set status='submitted'")
  })
  await t.test('an edit between reading and closing cannot settle a superseded bid', async () => {
    await role(buyer)
    const [{ bid_revision: revision }] = await rows('select bid_revision from challenges')
    await assert.rejects(
      db.query('update challenges set bid_revision = gen_random_uuid()'),
      /comparison identity/
    )
    await role(seller)
    await rows('update submissions set price_usd=0.30')
    await role(buyer)
    const stale = await rows(
      "update challenges set status='closed', result_entries=1,result_cases=10 where bid_revision=$1 returning id",
      [revision]
    )
    assert.equal(stale.length, 0)
    const [current] = await rows('select status,bid_revision from challenges')
    assert.equal(current.status, 'open')
    assert.notEqual(current.bid_revision, revision)
  })
  await t.test('buyer closes, bids freeze and archives stop appearing publicly', async () => {
    await role(buyer)
    assert.equal((await rows('select * from submissions'))[0].seller_id, seller)
    assert.equal((await rows('update submissions set price_usd = 0 returning id')).length, 0)
    await rows(
      `update challenges set status='closed',winner_submission_id=$1,result_entries=1,
      result_cases=10,result_excluded=0,result_fixes=4,result_regressions=1,result_score=2`,
      [submission]
    )
    await role(seller)
    await assert.rejects(db.query("update submissions set note='changed'"), /challenge_not_open/)
    await role(buyer)
    await rows("update challenges set status='archived'")
    assert.equal((await rows('select id from challenges')).length, 1)
    await role(null)
    assert.equal((await rows('select id from challenges')).length, 0)
  })
})
