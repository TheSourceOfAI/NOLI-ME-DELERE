import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { importRows, publishCheck } from '../imports.mjs'
import { api, hash } from '../common.mjs'
import { orbio, infer } from '../orbio.mjs'
import { bridge } from '../bridge.mjs'
import { pools, pool, events, DLMM, parseStream, history } from '../solana.mjs'
import { createSource } from '../../sdk/index.mjs'
import { MARKETS, starterEntries } from '../../src/engine/markets.js'
import { createExchange } from '../../sdk/exchange.mjs'
import bs58 from 'bs58'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
const lang = { provider: 'langfuse', traceId: 'abc', marketId: MARKETS[0].id }
const langEnv = { LANGFUSE_PUBLIC_KEY: 'sample', LANGFUSE_SECRET_KEY: 'sample' }
const obs = {
  traceId: 'abc',
  id: 'item1',
  input: '{"instruction":"claim for a@b.co","wallet_note":"sensitive","answer":"leak"}',
  output: '{"decision":false}',
}
const score = {
  name: 'source_expected',
  subject: { kind: 'observation', id: 'item1', traceId: 'abc' },
  dataType: 'BOOLEAN',
  value: true,
}
test('Langfuse v2 + v3 observation-scoped correction and redaction', async () => {
  const res = await importRows(lang, langEnv, async (_, url, opts) => {
    assert.equal(opts.query.traceId, 'abc')
    assert.match(opts.headers.Authorization, /^Basic /)
    if (url.endsWith('/v2/observations')) return { data: [obs, { ...obs, traceId: 'other' }] }
    assert(url.endsWith('/v3/scores'))
    return { data: [score] }
  })
  assert.equal(res.rows.length, 1)
  const r = res.rows[0]
  assert.deepEqual(r.input, { instruction: 'claim for [email]' })
  assert.equal(r.label, true)
  assert.equal(r.baseline, false)
})
test('Conflicting and trace-wide feedback never silently become labels', async () => {
  const r = await importRows(lang, langEnv, async (_, url) =>
    url.includes('/observations')
      ? { data: [obs] }
      : {
          data: [
            score,
            { ...score, value: false },
            { ...score, subject: { kind: 'trace', id: 'abc' } },
          ],
        }
  )
  assert.equal(r.rows[0].label, null)
})
test('Review source must match the market and IDs cannot change host', async () => {
  await assert.rejects(importRows({ ...lang, provider: 'github' }, {}), /Wrong market/)
  await assert.rejects(
    importRows(
      { ...lang, marketId: MARKETS[1].id, provider: 'github', repo: 'fake/../evil', pr: 3 },
      {}
    ),
    /owner/
  )
  await assert.rejects(
    importRows(lang, { ...langEnv, LANGFUSE_BASE_URL: 'http://insecure.net' }),
    /HTTPS/
  )
})
test('GitHub maps aggregate results while leaving judgement to reviewer', async () => {
  const r = await importRows(
    { provider: 'github', repo: 'org/project', pr: 7, marketId: MARKETS[1].id },
    {},
    async (_, u) =>
      u.endsWith('/files')
        ? [{ filename: 'tests/cart.ts', patch: 'private patch' }]
        : u.endsWith('/check-runs')
          ? { check_runs: [{ conclusion: 'failure' }] }
          : {
              head: { sha: 'a'.repeat(40) },
              title: 'Retry',
              changed_files: 1,
              additions: 4,
              deletions: 2,
            }
  )
  assert.equal(r.rows[0].label, null)
  assert.equal(r.rows[0].baseline, null)
  assert.equal(r.rows[0].input.ci_status, 'red')
  assert.equal(r.rows[0].input.touches_tests, true)
  assert(!JSON.stringify(r).includes('private patch'))
})
test('Checks only permit the configured recipient and aggregate totals', async () => {
  const dest = {
    repo: 'one/two',
    sha: '3'.repeat(40),
    summary: { cases: 7, fixes: 2, regressions: 1, labels: ['secret'] },
  }
  const env = { GITHUB_CHECKS_TOKEN: 'test', GITHUB_CHECKS_REPO: 'one/two' }
  await assert.rejects(publishCheck({ ...dest, repo: 'other/account' }, env))
  await publishCheck(dest, env, async (_, url, { body }) => {
    assert(url.endsWith('/one/two/check-runs'))
    assert(!JSON.stringify(body).includes('secret'))
    assert.equal(body.conclusion, 'neutral')
    return { id: 12, head_sha: dest.sha }
  })
})
test('Zendesk maps explicit fields but discards comments and identities', async () => {
  const result = await importRows(
    { marketId: MARKETS[2].id, provider: 'zendesk', ticket: 5 },
    {
      ZENDESK_EMAIL: 'user',
      ZENDESK_SUBDOMAIN: 'abc',
      ZENDESK_API_TOKEN: 'fake',
      ZENDESK_FIELDS: '{"reason":1,"days_since_purchase":2,"baseline":3}',
    },
    async (_, u) =>
      u.endsWith('/audits.json')
        ? {
            audits: [
              {
                events: [
                  { type: 'Comment', value: 'secret' },
                  { type: 'Change', field_name: 'status' },
                ],
              },
            ],
          }
        : {
            ticket: {
              id: 5,
              custom_fields: [
                { id: 1, value: 'damaged' },
                { id: 2, value: '25' },
                { id: 3, value: false },
              ],
            },
          }
  )
  assert.deepEqual(result.rows[0].input, { reason: 'damaged', days_since_purchase: 25 })
  assert.equal(result.rows[0].baseline, false)
  assert.equal(result.rows[0].label, null)
  assert(!JSON.stringify(result).includes('secret'))
})
const wallet = 'So11111111111111111111111111111111111111112'
test('Meteora validates pool, bin step and pool identity', async () => {
  const item = { address: wallet, pool_config: { bin_step: 10 }, name: 'SOL-USDC', current_price: 42 }
  assert.equal((await pools(async () => ({ data: [item] }))).pools[0].binStep, 10)
  await assert.rejects(
    pool(DLMM, async () => item),
    /mismatch/
  )
})
test('Helius handles CPI, loaded addresses and failed transactions', async () => {
  const tx = {
    slot: 22,
    transaction: { signatures: ['fixture'], message: { accountKeys: [wallet], instructions: [] } },
    meta: {
      err: null,
      loadedAddresses: { writable: [DLMM], readonly: [] },
      innerInstructions: [
        {
          instructions: [
            {
              accounts: [0],
              programIdIndex: 1,
              data: bs58.encode(Buffer.from([112, 191, 101, 171, 28, 144, 127, 187])),
            },
          ],
        },
      ],
    },
  }
  assert.deepEqual(events(tx, wallet), ['claim_fee2'])
  const { rows } = await history({ wallet }, { HELIUS_API_KEY: 'test' }, async (_, u, opts) => {
    assert.equal(opts.body.method, 'getTransactionsForAddress')
    return { result: { data: [tx] } }
  })
  assert.equal(rows[0].label, null)
  assert(!JSON.stringify(rows).includes(wallet))
  tx.meta.err = 'reverted'
  assert.deepEqual(events(tx, wallet), [])
})
test('Live event recognition does not infer intent', () => {
  const m = {
    method: 'parsedTransactionNotification',
    params: {
      result: {
        value: {
          transaction: {
            signature: 'demo',
            slot: 9,
            status: 'ok',
            instructions: [{ programId: DLMM, instructionName: 'remove_liquidity2' }],
          },
        },
      },
    },
  }
  assert.equal(parseStream(m).baseline, null)
  m.params.result.value.transaction.status = 'failed'
  assert.equal(parseStream(m), null)
})
test('OAuth PKCE enforces issuer, state, verifier binding, refresh and one-use callback', async () => {
  let calls = 0
  const auth = orbio(
    { ORBIO_CLIENT_ID: 'public-test' },
    'http://localhost:4767/orbio/callback',
    async (_, url, { body }) => {
      calls++
      if (calls === 1) {
        assert.equal(
          createHash('sha256').update(body.get('code_verifier')).digest('base64url'),
          q.get('code_challenge')
        )
        return { access_token: 'first', refresh_token: 'a', expires_in: 5, token_type: 'Bearer' }
      }
      assert.equal(body.get('refresh_token'), 'a')
      return { access_token: 'second', refresh_token: 'b', expires_in: 3600, token_type: 'Bearer' }
    }
  )
  const q = new URL(auth.authorize().url).searchParams
  const args = { state: q.get('state'), code: 'sample', iss: 'https://www.orbio.so' }
  await assert.rejects(auth.complete(new URLSearchParams({ ...args, state: 'invalid' })))
  await assert.rejects(auth.complete(new URLSearchParams({ ...args, iss: 'https://example.org' })))
  await auth.complete(new URLSearchParams(args))
  await assert.rejects(auth.complete(new URLSearchParams(args)))
  assert.deepEqual(await Promise.all([auth.key(), auth.key()]), ['second', 'second'])
  assert.equal(calls, 2)
})
test('No model call without authorisation; model input is projected', async () => {
  const source = createSource(),
    m = MARKETS[0]
  const req = source.prepareRequest({
    provider: 'phala',
    model: 'm',
    fields: ['instruction'],
    allowedFields: m.defaults.allowedFields,
    task: m.task,
    cases: m.cases.slice(0, 1),
  })
  const args = {
    auth: { active: () => true },
    store: false,
    env: {},
    call: async () => ({
      data: [
        { id: 'm', provider: 'phala', maxOutput: 256, pricing: { prompt: '0.01', completion: '0.01' } },
      ],
    }),
    authorize: () => false,
    clientFactory: () => ({
      request: ({ prompt }) => {
        assert(!prompt.includes('wallet_note'))
        return {
          provider: 'phala',
          model: 'm',
          text: '{"decision":false}',
          receiptId: 'demo',
          evidence: { provider: 'phala', receipt: {} },
        }
      },
    }),
  }
  await assert.rejects(infer(req, args), /Cancelled/)
  const v = await infer(req, { ...args, authorize: () => true })
  assert((await source.verifyInference(req, v)).ok)
})
test('Exchange SDK posts only explicit public challenge terms', async () => {
  const m = MARKETS[1]
  let body
  const exchange = createExchange({
    url: 'https://project.test',
    publishableKey: 'public',
    session: () => ({ userId: '1196be6b-d210-455a-a18f-ad623d079ce6', accessToken: 'sample' }),
    transport: async (_, init) => {
      body = JSON.parse(init.body)
      return Response.json([{ id: 'new-id' }])
    },
  })
  const sdk = createSource({ exchange })
  await sdk.createChallenge({
    market: m.id,
    title: 'Review a change',
    brief: 'Review the release.',
    decisionMeaning: 'yes',
    allowedFields: ['ci_status'],
    caseCount: 2,
    capUsd: 1,
    penalty: 2,
    deadline: new Date(Date.now() + 500000).toISOString(),
    cases: ['LEAK'],
  })
  assert(!JSON.stringify(body).includes('LEAK'))
  assert.equal(body.cap_usd, 1)
  assert.equal(
    sdk.compareResults({ config: m.defaults, cases: m.cases, entries: starterEntries(m) }).caseCount,
    13
  )
})
test('Bridge validates origin and code; no key disclosure or automatic writes', async (t) => {
  const c = await bridge({ port: 0, env: { ORBIO_API_KEY: 'x-hidden' }, origin: 'https://app.test' })
  t.after(() => c.close())
  const send = (op, origin = c.origin, code = c.code) =>
    fetch(c.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        Authorization: 'Bearer ' + code.split(':')[1],
      },
      body: JSON.stringify({ op }),
    })
  assert.equal((await send('status', 'https://other.test')).status, 403)
  assert.equal((await send('status', c.origin, '0:test')).status, 403)
  const r = await send('status')
  assert.equal(r.status, 200)
  assert(!JSON.stringify(await r.json()).includes('x-hidden'))
  assert.equal((await send('purchase')).status, 422)
  assert.equal((await send('publishCheck')).status, 422)
})
test('Upstream errors do not echo credentials', async () => {
  const f = api(async () => Response.json({ message: 'test-secret' }, { status: 403 }))
  await assert.rejects(
    f('Test', 'https://app.test/private?key=test-secret'),
    (e) => !e.message.includes('test-secret')
  )
})
test('Actual stdio MCP negotiation and example replay, read-only by default', async (t) => {
  const client = new Client({ name: 'source-tests', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../mcp.mjs', import.meta.url))],
    env: { SOURCE_MCP_IMPORTS: 'no', SOURCE_MCP_APPROVED_SHA256: 'off' },
  })
  await client.connect(transport)
  t.after(() => client.close())
  const list = (await client.listTools()).tools.map((t) => t.name)
  assert(!list.includes('source_import') && !list.includes('source_commit'))
  const out = await client.callTool({ name: 'source_compare', arguments: { market: MARKETS[0].id } })
  assert.equal(JSON.parse(out.content[0].text).caseCount, 13)
})

import { catalogue } from '../orbio.mjs'
import { probe } from '../probe.mjs'
const offer = {
  provider: 'phala',
  id: 'qwen/qwen4-35b-a3b',
  maxOutput: 4096,
  context: 4096,
  pricing: { prompt: '0.00000006', completion: '0.00000036' },
}
test('Catalogue returns usable private routes and no extra provider data', async () => {
  const listing = await catalogue(async (...args) => {
    assert.deepEqual(args, ['Orbio', 'https://api.orbio.so/api/v1/incognito/models'])
    return {
      data: [
        null,
        { ...offer, extra: 'discard' },
        offer,
        { ...offer, id: 'bad rate', pricing: {} },
        { ...offer, provider: 'public' },
      ],
    }
  })
  assert.deepEqual(listing, { data: [{ ...offer, uncensored: false }] })
  for (const bad of [
    { maxOutput: 255 },
    { pricing: { prompt: -1, completion: null } },
    { context: 'n/a' },
  ])
    await assert.rejects(
      catalogue(async () => ({ data: [{ ...offer, ...bad }] })),
      /No usable/
    )
})
test('One-time form refuses other origins and duplicate use, redacts key and receipt', async (t) => {
  let count = 0
  const f = await probe({
    call: async () => ({ data: [offer] }),
    clientFactory: ({ apiKey }) => ({
      request: async (q) => {
        count++
        assert.equal(await apiKey(), 'local-test-only')
        assert.equal(q.maxTokens, 256)
        assert.match(q.prompt, /collect fees/)
        return {
          provider: offer.provider,
          model: offer.id,
          text: '{"decision":false}',
          receiptId: 'private-receipt',
          evidence: { provider: offer.provider, receipt: true },
        }
      },
    }),
  })
  t.after(f.close)
  const headers = { origin: new URL(f.url).origin }
  const page = await fetch(f.url)
  assert.match(await page.text(), /0.00009600/)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  const body = new URLSearchParams({ key: 'local-test-only', consent: 'once' })
  assert.equal(
    (await fetch(f.url, { method: 'POST', headers: { origin: 'https://other.invalid' }, body })).status,
    403
  )
  const outcomes = await Promise.allSettled(
    [1, 2].map(() => fetch(f.url, { method: 'POST', headers, body }))
  )
  const good = outcomes.filter((r) => r.value?.ok)
  assert.equal(good.length, 1)
  const receipt = await good[0].value.text()
  assert.match(receipt, /false \(correct\)/)
  assert.doesNotMatch(receipt, /local-test-only|private-receipt/)
  assert.equal(count, 1)
})
test('A changed rate prevents even a single model call', async (t) => {
  let count = 0,
    n = 0
  const f = await probe({
    call: async () => ({
      data: [++n === 1 ? offer : { ...offer, pricing: { ...offer.pricing, completion: '0.001' } }],
    }),
    clientFactory: () => {
      count++
    },
  })
  t.after(f.close)
  const response = await fetch(f.url, {
    method: 'POST',
    headers: { origin: new URL(f.url).origin },
    body: new URLSearchParams({ key: 'local-test-only', consent: 'once' }),
  })
  assert.equal(response.status, 409)
  assert.equal(count, 0)
})
