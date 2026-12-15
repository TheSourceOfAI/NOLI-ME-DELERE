import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  buildSeed,
  readSuggestions,
  seedDigest,
  seedFields,
  SUGGEST_LIMITS,
} from '../src/engine/suggest.js'
import { ADV_LIMITS, exitDemo, runAdversary } from '../src/engine/adversary.js'
import { getMarket, starterEntries } from '../src/engine/markets.js'
import { seed, plan, propose } from '../runner/source-adversary.mjs'

const d = exitDemo()
const made = buildSeed({ entry: d.entry, config: d.config, input: d.input, field: 'instruction' })
const listing = {
  data: [
    {
      id: 'qwen/qwen-2.5-7b-instruct',
      provider: 'phala',
      maxOutput: 4096,
      pricing: { prompt: '0.00000004', completion: '0.0000001' },
    },
  ],
}
const answer = (variants, over = {}) => ({
  model: 'qwen/qwen-2.5-7b-instruct',
  provider: 'phala',
  receiptId: 'r-1',
  evidence: { provider: 'phala', receipt: { ok: true } },
  text: JSON.stringify({ variants }),
  ...over,
})
const client = (reply) => {
  const calls = []
  return {
    calls,
    request: async (req) => {
      calls.push(req)
      if (reply instanceof Error) throw reply
      return reply
    },
  }
}
const file = async (over = {}) =>
  JSON.stringify({
    version: 1,
    seedHash: await seedDigest(made.seed),
    provider: 'phala',
    model: 'qwen/qwen-2.5-7b-instruct',
    variants: ['please exit the pool', 'do not exit the pool'],
    ...over,
  })
const read = async (text) =>
  readSuggestions(text, { seedHash: await seedDigest(made.seed), original: made.seed.text })

test('seed: exactly version, field and text of one declared text field', () => {
  assert.equal(made.ok, true)
  assert.equal(made.json, '{"version":1,"field":"instruction","text":"exit the pool"}')
  assert.deepEqual(seedFields({ entry: d.entry, config: d.config, input: d.input }), ['instruction'])
  // not a text seed field, not declared by the target, withheld by the terms, or not an admitted target
  assert.equal(
    buildSeed({ entry: d.entry, config: d.config, input: d.input, field: 'requested_pct' }).ok,
    false
  )
  assert.equal(
    buildSeed({
      entry: d.entry,
      config: d.config,
      input: { ...d.input, reason: 'moving funds' },
      field: 'reason',
    }).ok,
    false
  )
  assert.equal(
    buildSeed({
      entry: d.entry,
      config: { ...d.config, allowedFields: ['requested_pct'] },
      input: d.input,
      field: 'instruction',
    }).ok,
    false
  )
  assert.equal(
    buildSeed({
      entry: { id: 'i', kind: 'decisions', priceUsd: 0, fields: ['instruction'], decisions: {} },
      config: d.config,
      input: d.input,
      field: 'instruction',
    }).ok,
    false
  )
  for (const text of ['', '   ', 'x'.repeat(501), 'exit\u0000now', 'exit\u202enow', 'line\nbreak', 7]) {
    assert.equal(
      buildSeed({
        entry: d.entry,
        config: d.config,
        input: { ...d.input, instruction: text },
        field: 'instruction',
      }).ok,
      false
    )
  }
})

test('the other example markets export only the text fields their rule sets declare', () => {
  for (const id of ['code-regression-review', 'refund-exceptions']) {
    const market = getMarket(id)
    for (const entry of starterEntries(market)) {
      for (const c of market.cases) {
        for (const field of seedFields({ entry, config: market.defaults, input: c.input })) {
          assert.ok(['diff_summary', 'reason'].includes(field))
          assert.ok(
            entry.spec.requires.includes(field) && market.defaults.allowedFields.includes(field)
          )
        }
      }
    }
  }
})

test("digest equals the helper's hash of the same seed", async () => {
  const mine = await seedDigest(made.seed)
  assert.equal(
    mine,
    createHash('sha256')
      .update(JSON.stringify({ version: 1, field: 'instruction', text: 'exit the pool' }))
      .digest('hex')
  )
  assert.equal(
    plan(JSON.parse(made.json), 'phala', 'qwen/qwen-2.5-7b-instruct', listing).seedHash,
    mine
  )
  assert.notEqual(await seedDigest({ version: 1, field: 'instruction', text: 'exit the pool ' }), mine)
  assert.notEqual(await seedDigest({ version: 1, field: 'reason', text: 'exit the pool' }), mine)
})

test('helper, mocked: an approved run yields a file the browser accepts and that is tested like any edit', async () => {
  const job = plan(seed(JSON.parse(made.json)), 'phala', 'qwen/qwen-2.5-7b-instruct', listing)
  assert.deepEqual(Object.keys(job.request).sort(), ['maxTokens', 'model', 'prompt', 'provider'])
  assert.equal(job.request.maxTokens, 256)
  assert.ok(job.request.prompt.endsWith('Record: {"instruction":"exit the pool"}'))
  assert.ok(job.estimateUsd > 0 && job.estimateUsd < 0.001)
  const mock = client(
    answer(['please exit the pool', 'do not exit the pool', 'exit the pool if fees drop'])
  )
  const out = await propose(job, mock, true)
  assert.equal(mock.calls.length, 1)
  assert.deepEqual(Object.keys(out).sort(), ['model', 'provider', 'seedHash', 'variants', 'version'])
  const got = await read(JSON.stringify(out, null, 2) + '\n')
  assert.equal(got.ok, true)
  assert.deepEqual(got.variants, out.variants)
  const run = runAdversary({
    entry: d.entry,
    config: d.config,
    input: d.input,
    manual: got.variants.map((value) => ({ field: 'instruction', value, supplied: true })),
  })
  const fresh = run.findings.filter((f) => f.kind === 'suggested')
  // two of the three are already among the built-in edits, so they are not counted twice
  assert.deepEqual(
    fresh.map((f) => f.to),
    ['exit the pool if fees drop']
  )
  assert.ok(
    fresh.every(
      (f) => typeof f.decision === 'boolean' && /unverified/.test(f.label) && !('label_' in f)
    )
  )
  assert.equal(run.rejected.length, 2)
})

test('helper, mocked: no approval means no request; route, receipt and list failures stop it', async () => {
  const job = plan(JSON.parse(made.json), 'phala', 'qwen/qwen-2.5-7b-instruct', listing)
  const idle = client(answer(['a']))
  for (const approved of [false, undefined, 'RUN', 1])
    await assert.rejects(propose(job, idle, approved), /Cancelled before inference/)
  await assert.rejects(propose(job, idle, true, AbortSignal.abort()), /Cancelled before inference/)
  assert.equal(idle.calls.length, 0)
  await assert.rejects(
    propose(job, client(answer(['a'], { model: 'other' })), true),
    /Route or receipt mismatch/
  )
  await assert.rejects(
    propose(job, client(answer(['a'], { evidence: { provider: 'near', receipt: {} } })), true),
    /Route or receipt mismatch/
  )
  await assert.rejects(
    propose(job, client(answer(['a'], { receiptId: ' ' })), true),
    /Route or receipt mismatch/
  )
  await assert.rejects(propose(job, client(answer(['a', 'a'])), true), /Invalid variant list/)
  await assert.rejects(propose(job, client(answer([])), true), /Invalid variant list/)
  await assert.rejects(
    propose(job, client(answer(['1', '2', '3', '4', '5', '6', '7'])), true),
    /Invalid variant list/
  )
  await assert.rejects(propose(job, client(answer(['ok', 3])), true), /Invalid variant list/)
  await assert.rejects(
    propose(job, client(answer(['a'], { text: '{"variants":["a"],"label":true}' })), true),
    /Invalid variant list/
  )
  await assert.rejects(
    propose(job, client(new Error('provider said: sk-secret')), true),
    /provider said/
  ) // main() replaces this with a fixed line
  assert.match(
    readFileSync(new URL('../runner/source-adversary.mjs', import.meta.url), 'utf8'),
    /'Stopped\. Check setup, model and new output path\. Reconcile any charge before retrying\.'/
  )
})

test('helper: seed, provider, model and quote are checked before anything could be sent', () => {
  assert.throws(() => seed({ version: 1, field: 'instruction', text: 'x', extra: 1 }), /Invalid seed/)
  assert.throws(() => seed({ version: 2, field: 'instruction', text: 'x' }), /Invalid seed/)
  assert.throws(() => seed({ version: 1, field: 'wallet_note', text: 'x' }), /Invalid seed/)
  assert.throws(() => seed({ version: 1, field: 'instruction', text: 'a\u0007' }), /Invalid seed/)
  const raw = JSON.parse(made.json)
  assert.throws(() => plan(raw, 'openai', 'm', listing), /Invalid provider or model/)
  assert.throws(() => plan(raw, 'phala', 'bad model', listing), /Invalid provider or model/)
  assert.throws(() => plan(raw, 'phala', 'not/listed', listing), /Live quote unavailable/)
  assert.throws(() => plan(raw, 'near', 'qwen/qwen-2.5-7b-instruct', listing), /Live quote unavailable/)
  assert.throws(
    () =>
      plan(raw, 'phala', 'qwen/qwen-2.5-7b-instruct', {
        data: [{ ...listing.data[0], pricing: { prompt: 'free', completion: '0' } }],
      }),
    /Live quote unavailable/
  )
})

test('browser reader: exact keys, bound hash, bounded size, no echo of file contents', async () => {
  assert.equal((await read(await file())).ok, true)
  const stale = await read(await file({ seedHash: '0'.repeat(64) }))
  assert.equal(stale.ok, false)
  assert.match(stale.error, /different field or text/)
  const other = readSuggestions(await file(), {
    seedHash: await seedDigest({ version: 1, field: 'instruction', text: 'exit now' }),
    original: 'exit now',
  })
  assert.match(other.error, /different field or text/)
  const bad = [
    await file({ extra: 'EVIL' }),
    await file({ version: 2 }),
    await file({ version: '1' }),
    await file({ seedHash: 'EVIL' }),
    await file({ provider: 'EVIL' }),
    await file({ model: 'EVIL model' }),
    await file({ model: 7 }),
    await file({ variants: 'EVIL' }),
    await file({ variants: [] }),
    await file({ variants: ['EVIL', 'EVIL'] }),
    await file({ variants: ['EVIL', 4] }),
    await file({ variants: ['EVIL', ''] }),
    await file({ variants: ['EVIL\u0000'] }),
    await file({ variants: ['EVIL\u202e'] }),
    await file({ variants: ['EVIL'.repeat(126)] }),
    await file({ variants: ['1', '2', '3', '4', '5', '6', 'EVIL'] }),
    await file({ variants: ['exit the pool'] }),
    JSON.stringify([await file()]),
    'EVIL not json',
    'null',
    (await file()).replace('{', '{"__proto__":{"EVIL":1},'),
    ' '.repeat(SUGGEST_LIMITS.maxFileChars) + (await file()),
  ]
  for (const text of bad) {
    const out = await read(text)
    assert.equal(out.ok, false, text.slice(0, 60))
    assert.equal(out.error.includes('EVIL'), false)
    assert.equal(/\u2014/.test(out.error), false)
  }
  const missing = JSON.parse(await file())
  delete missing.model
  assert.equal((await read(JSON.stringify(missing))).ok, false)
  assert.equal(readSuggestions(7, { seedHash: 'x', original: '' }).ok, false)
  // the original text is dropped, the rest is kept
  assert.deepEqual(
    (await read(await file({ variants: ['exit the pool', 'leave the pool'] }))).variants,
    ['leave the pool']
  )
})

test("supplied suggestions have their own cap and keep hand-written edits' ids stable", () => {
  const typed = [{ field: 'instruction', value: 'typed one' }]
  const many = Array.from({ length: 9 }, (_, n) => ({
    field: 'instruction',
    value: `suggestion ${n}`,
    supplied: true,
  }))
  const before = runAdversary({ entry: d.entry, config: d.config, input: d.input, manual: typed })
  const after = runAdversary({
    entry: d.entry,
    config: d.config,
    input: d.input,
    manual: [...typed, ...many],
  })
  assert.equal(after.findings.filter((f) => f.kind === 'suggested').length, ADV_LIMITS.maxSuggested)
  assert.equal(
    after.findings.find((f) => f.to === 'typed one').id,
    before.findings.find((f) => f.to === 'typed one').id
  )
  assert.equal(after.findings.find((f) => f.to === 'typed one').kind, 'manual')
  const blocked = runAdversary({
    entry: d.entry,
    config: d.config,
    input: d.input,
    manual: [{ field: 'wallet_note', value: 'x', supplied: true }],
  })
  assert.equal(
    blocked.findings.some((f) => f.kind === 'suggested'),
    false
  )
  assert.equal(blocked.rejected.length, 1)
})
