import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  buildRequest,
  hashRequest,
  serializeRequest,
  validateRequest,
  verifyResult,
  RUNNER_COMMAND,
} from '../src/engine/protocol.js'

const cases = [
  { id: 'a', input: { x: 1, y: 'secret', z: true }, label: true, baseline: false, note: 'n' },
  { id: 'b', input: { x: 2, y: 'more', z: false }, label: false, baseline: false },
]
const base = {
  provider: 'phala',
  model: 'z-ai/glm-5.3',
  task: ' Decide. ',
  fields: ['z', 'x'],
  allowedFields: ['x', 'z'],
  cases,
}
const answer = async (req, over = {}) => ({
  version: 1,
  provider: req.provider,
  model: req.model,
  requestHash: await hashRequest(req),
  results: [
    { id: 'a', decision: true },
    { id: 'b', decision: false },
  ],
  ...over,
})

test('request has the exact shape and key order', () => {
  const req = buildRequest(base)
  assert.equal(
    serializeRequest(req),
    '{"version":1,"provider":"phala","model":"z-ai/glm-5.3","maxTokens":256,"task":"Decide.","fields":["z","x"],"cases":[{"id":"a","input":{"z":true,"x":1}},{"id":"b","input":{"z":false,"x":2}}]}'
  )
  assert.equal(validateRequest(JSON.parse(serializeRequest(req))).ok, true)
  assert.equal(RUNNER_COMMAND, 'node runner/source.mjs run request.json result.json')
})

test('labels, baseline, notes and unapproved fields never leave', () => {
  const text = serializeRequest(buildRequest(base))
  for (const leak of ['label', 'baseline', 'note', 'secret', '"y"'])
    assert.equal(text.includes(leak), false, leak)
  assert.throws(() => buildRequest({ ...base, fields: ['x', 'y'] }), /allowlist/)
  assert.throws(() => buildRequest({ ...base, fields: [] }))
  assert.throws(() => buildRequest({ ...base, task: '  ' }))
  assert.throws(() => buildRequest({ ...base, model: '' }))
})

test('requestHash is lowercase SHA-256 hex of JSON.stringify(request)', async () => {
  const req = buildRequest(base)
  const expected = createHash('sha256').update(JSON.stringify(req), 'utf8').digest('hex')
  assert.equal(await hashRequest(req), expected)
  assert.equal(await hashRequest(JSON.parse(serializeRequest(req))), expected)
})

test('a correct result verifies', async () => {
  const req = buildRequest(base)
  const v = await verifyResult(req, await answer(req))
  assert.deepEqual([v.ok, v.decisions], [true, { a: true, b: false }])
})

test('wrong hash, ids, decisions, model or shape are rejected', async () => {
  const req = buildRequest(base)
  const bad = async (over) => (await verifyResult(req, await answer(req, over))).ok
  assert.equal(await bad({ requestHash: '0'.repeat(64) }), false)
  assert.equal(await bad({ requestHash: (await hashRequest(req)).toUpperCase() }), false)
  assert.equal(await bad({ model: 'other' }), false)
  assert.equal(await bad({ provider: 'other' }), false)
  assert.equal(await bad({ version: 2 }), false)
  assert.equal(await bad({ results: [{ id: 'a', decision: true }] }), false)
  assert.equal(
    await bad({
      results: [
        { id: 'a', decision: true },
        { id: 'a', decision: true },
      ],
    }),
    false
  )
  assert.equal(
    await bad({
      results: [
        { id: 'a', decision: true },
        { id: 'c', decision: true },
      ],
    }),
    false
  )
  assert.equal(
    await bad({
      results: [
        { id: 'a', decision: 'true' },
        { id: 'b', decision: false },
      ],
    }),
    false
  )
  assert.equal(
    await bad({
      results: [
        { id: 'a', decision: true, why: 'x' },
        { id: 'b', decision: false },
      ],
    }),
    false
  )
  assert.equal(await bad({ attested: true }), false)
  assert.equal((await verifyResult(req, 'nope')).ok, false)
  const changed = buildRequest({ ...base, task: 'Decide differently.' })
  assert.equal((await verifyResult(changed, await answer(req))).ok, false)
})

test('request files with stray fields are rejected on re-load', () => {
  const req = JSON.parse(serializeRequest(buildRequest(base)))
  req.cases[0].input.y = 'secret'
  assert.equal(validateRequest(req).ok, false)
  assert.equal(validateRequest({ ...buildRequest(base), label: true }).ok, false)
})
