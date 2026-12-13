import test from 'node:test'
import assert from 'node:assert/strict'
import { classify, digest, estimate, parseDecision, RequestError, validate } from '../protocol.mjs'

const example = () => ({
  version: 1,
  provider: 'phala',
  model: 'qwen/qwen4-35b-a3b',
  maxTokens: 256,
  task: 'True when age >= 18.',
  fields: ['age'],
  cases: [
    { id: 'local-one', input: { age: 18 } },
    { id: 'local-two', input: { age: 5 } },
  ],
})
const response = (n) => ({
  provider: example().provider,
  model: example().model,
  receiptId: 'fixture-' + n,
  text: JSON.stringify({ decision: n === 1 }),
  evidence: { provider: 'phala', receipt: { test: true } },
})

test('requests are bound to exactly the browser JSON bytes', async () => {
  const req = example()
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(req)))
  assert.equal(digest(req), Buffer.from(hash).toString('hex'))
  req.cases.reverse()
  assert.notEqual(digest(req), Buffer.from(hash).toString('hex'))
})

test('input cannot smuggle labels, undeclared attributes, nested data or duplicate IDs', () => {
  for (const change of [
    (r) => {
      r.cases[1].id = r.cases[0].id
    },
    (r) => {
      r.cases[0].label = true
    },
    (r) => {
      r.cases[0].input.unknown = 3
    },
    (r) => {
      r.cases[0].input.age = { secret: 4 }
    },
    (r) => {
      r.fields.push('age')
    },
    (r) => {
      r.cases[0].input = {}
    },
    (r) => {
      r.fields.push('private_key')
    },
    (r) => {
      r.fields.push('__proto__')
    },
    (r) => {
      r.fields.push('groundTruth')
    },
    (r) => {
      r.fields.push('baseline')
    },
    (r) => {
      r.provider = 'direct'
    },
    (r) => {
      r.model = 'x\nother'
    },
    (r) => {
      r.maxTokens = 512
    },
    (r) => {
      r.task = ''
    },
    (r) => {
      r.cases = Array(501).fill(r.cases[0])
    },
  ]) {
    const req = example()
    change(req)
    assert.throws(() => validate(req), RequestError)
  }
})

test('decisions require a single boolean result', () => {
  assert.equal(parseDecision(' { "decision": true } '), true)
  assert.equal(parseDecision('{"decision":false}'), false)
  for (const x of [
    'yes',
    'false',
    '{}',
    '{"decision":1}',
    '{"decision":false,"decision":true}',
    '{"decision":true,"reason":"x"}',
    'JSON: {"decision":true}',
    '{"decision":"true"}',
  ])
    assert.throws(() => parseDecision(x), RequestError)
})

test('estimates require a listed route and verified token allowance', () => {
  const req = example()
  const listing = {
    data: [
      {
        id: req.model,
        provider: req.provider,
        maxOutput: 256,
        pricing: { prompt: '0.000002', completion: '0.000004' },
      },
    ],
  }
  const quote = estimate(req, listing)
  assert.equal(quote.calls, 2)
  assert.equal(quote.estimatedUSD, Math.ceil(quote.inputBytes / 4) * 0.000002 + 512 * 0.000004)
  assert.throws(() => estimate({ ...req, provider: 'near' }, listing), RequestError)
  listing.data[0].maxOutput = 128
  assert.throws(() => estimate(req, listing), RequestError)
})

test('verified client boundary isolates rows and retains local IDs only on this side', async () => {
  const prompts = [],
    log = [],
    request = example()
  const hash = digest(request)
  const client = {
    async request(args) {
      assert.equal(args.maxTokens, 256)
      prompts.push(args.prompt)
      request.cases[1].input.age = 64
      return response(prompts.length)
    },
  }
  const result = await classify(request, client, { afterCase: (x) => log.push(x) })
  assert.deepEqual(result.results, [
    { id: 'local-one', decision: true },
    { id: 'local-two', decision: false },
  ])
  assert.equal(result.requestHash, hash)
  assert.ok(prompts[0].endsWith('{"age":18}'))
  assert.ok(prompts[1].endsWith('{"age":5}'))
  assert.doesNotMatch(prompts.join(''), /local-|label|baseline/)
  assert.equal(log[1].receiptId, 'fixture-2')
  assert.equal(log[1].index, 2)
  assert.equal(log[1].requestHash, hash)
})

test('model mismatch, missing evidence and malformed output never trigger a retry', async () => {
  for (const change of [
    { provider: 'near' },
    { model: 'replaced' },
    { evidence: {} },
    { receiptId: '' },
    { text: 'unsure' },
  ]) {
    let calls = 0
    await assert.rejects(
      classify(example(), { request: async () => ({ ...response(++calls), ...change }) }),
      RequestError
    )
    assert.equal(calls, 1)
  }
})

test('cancelled jobs make no calls', async () => {
  let calls = 0
  await assert.rejects(
    classify(example(), { request: async () => response(++calls) }, { signal: AbortSignal.abort() }),
    { name: 'AbortError' }
  )
  assert.equal(calls, 0)
})
