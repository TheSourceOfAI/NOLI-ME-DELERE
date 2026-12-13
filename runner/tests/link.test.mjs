import test from 'node:test'
import assert from 'node:assert/strict'
import { approvedOrigin, listenOnce } from '../link.mjs'
import { digest } from '../protocol.mjs'

const origin = 'https://example.org'
const sample = {
  version: 1,
  provider: 'phala',
  model: 'qwen/qwen4-35b-a3b',
  maxTokens: 256,
  task: 'True if positive',
  fields: ['n'],
  cases: [{ id: 'one', input: { n: 42 } }],
}

test('links bind to exact HTTPS origins or local development', () => {
  assert.equal(approvedOrigin(origin + '/'), origin)
  assert.equal(approvedOrigin('http://localhost:5173'), 'http://localhost:5173')
  for (const name of [
    '*',
    'null',
    'http://example.org',
    'https://example.org:443/p',
    'file:///tmp/index.html',
    'https://a:b@example.org',
    'https://example.org?origin=other',
  ]) {
    assert.throws(() => approvedOrigin(name))
  }
})

async function start(t, handle) {
  const link = await listenOnce({ origin, handle })
  t.after(() => link.close())
  const [port, secret] = link.code.split(':')
  return (headers = {}, body = sample, method = 'POST') =>
    fetch('http://127.0.0.1:' + port + '/run', {
      method,
      headers: {
        origin,
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + secret,
        ...headers,
      },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    })
}

test('CORS preflight, cross-site refusal, invalid code, label rejection and one-job expiry', async (t) => {
  let calls = 0
  const send = await start(t, async (request) => {
    assert.deepEqual(request, sample)
    calls++
    return { requestHash: digest(request) }
  })
  const preflight = await send({ 'Access-Control-Request-Method': 'POST' }, null, 'OPTIONS')
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  const foreign = await send({ origin: 'https://other.example.org' })
  assert.equal(foreign.status, 403)
  assert.equal(foreign.headers.get('access-control-allow-origin'), null)
  assert.equal((await send({ Authorization: 'Bearer ' + 'a'.repeat(48) })).status, 403)
  assert.equal((await send({ 'Content-Type': 'text/plain' })).status, 403)
  assert.equal((await send({}, { ...sample, label: true })).status, 400)
  assert.equal(calls, 0)
  const result = await send()
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { requestHash: digest(sample) })
  await assert.rejects(send())
  assert.equal(calls, 1)
})

test('operator refusal leaves no reusable capability and suppresses diagnostics', async (t) => {
  const send = await start(t, () => {
    throw new Error('private diagnostic')
  })
  const r = await send()
  assert.equal(r.status, 422)
  assert.doesNotMatch(await r.text(), /diagnostic/)
  await assert.rejects(send())
})

test('concurrent attempts run a single job', async (t) => {
  let calls = 0
  const send = await start(t, async () => {
    calls++
    return {}
  })
  const result = await Promise.allSettled([send(), send(), send()])
  assert.equal(result.filter((x) => x.value?.status === 200).length, 1)
  assert.equal(calls, 1)
})
