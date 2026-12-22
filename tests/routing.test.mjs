import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createNoli,
  rankRoutes,
  routeStats,
  routeInference,
  RouteUnavailable,
  rulesRoute,
  ollamaRoute,
} from '../sdk/index.mjs'
import { MARKETS, starterEntries } from '../src/engine/markets.js'
const job = {
  task: 'Approve?',
  fields: ['score'],
  allowedFields: ['score'],
  cases: [
    {
      id: 'secret',
      input: { score: 1, wallet: 'secret' },
      label: false,
      baseline: true,
      note: 'secret',
    },
  ],
}
const route = (id, extra = {}) => ({
  id,
  model: 'm',
  provider: 'webllm',
  capUsd: 0,
  available: true,
  run: (r, { requestHash }) => ({
    version: 1,
    provider: r.provider,
    model: r.model,
    requestHash,
    results: [{ id: r.cases[0].id, decision: false }],
  }),
  ...extra,
})
const cloud = (id, extra = {}) => route(id, { provider: 'phala', capUsd: 0.01, ...extra })
const policy = { privacy: 'private', maxUsd: 0.02 }
const approve = () => true
const stop = () => {
  throw new RouteUnavailable()
}
const obs = (correct, corrected, elapsedMs, costUsd) => ({
  caseCount: 10,
  correct,
  corrected,
  elapsedMs,
  costUsd,
})
test('per-decision latency, micro-averaged accuracy and dollars per fix', () => {
  const history = [
    obs(8, 2, 100, 1),
    { caseCount: 2, correct: 1, corrected: 1, elapsedMs: 20, costUsd: 0.5 },
  ]
  assert.deepEqual(routeStats(history), { accuracy: 0.75, latency: 10, value: 0.5, observations: 2 })
  assert.equal(routeStats([obs(4, 0, 1, 0)]).value, null)
  assert.equal(routeStats([obs(6, 1, null, null)]).value, null)
  assert.throws(() => routeStats([obs(9, 10, 1, 0)]))
})
test('deterministic ranking honors the selected objective', () => {
  const list = [
    route('quality', { history: [obs(9, 1, 50, 0.2)] }),
    route('fast', { history: [obs(8, 1, 5, null)] }),
    route('cheap', { history: [obs(7, 4, 100, 0.15)] }),
    route('unknown'),
  ]
  for (const [priority, id] of [
    ['accuracy', 'quality'],
    ['latency', 'fast'],
    ['value', 'cheap'],
  ]) {
    assert.equal(rankRoutes(list, { priority })[0].id, id)
    assert.equal(rankRoutes([...list].reverse(), { priority })[0].id, id)
  }
})
test('deny unknown prices, off-device defaults, unsupported providers, malformed input and collisions', () => {
  const errors = rankRoutes([
    route('a', { capUsd: null }),
    cloud('b'),
    route('c', { available: false }),
    route('d', { provider: 'untrusted' }),
  ]).map((x) => x.reason)
  assert.deepEqual(
    new Set(errors),
    new Set(['No hard price limit', 'Off-device', 'Unavailable', 'Unsupported provider'])
  )
  for (const maxUsd of [-1, NaN, '0', Infinity, 0.0000001])
    assert.throws(() => rankRoutes([], { maxUsd }))
  assert.throws(() => rankRoutes([route('a'), route('a')]))
  assert.throws(() => rankRoutes([], { privacy: 'any' }))
  assert.throws(() => rankRoutes([], { priority: 'other' }))
  assert.throws(() => ollamaRoute('llama:cloud'))
})
test('local defaults never dispatch a remote route even with a zero quote', async () => {
  let calls = 0
  await assert.rejects(
    routeInference({ job, approve, routes: [cloud('a', { capUsd: 0, run: () => calls++ })] }),
    /eligible/
  )
  assert.equal(calls, 0)
})
test('every attempt gets a fresh projected request without notes, labels or original ids', async () => {
  const routes = [
    route('a', {
      run: (r) => {
        r.cases[0].input.score = 22
        stop()
      },
    }),
    route('b', {
      run: (r, options) => {
        assert.deepEqual(r.cases, [{ id: 'c0001', input: { score: 1 } }])
        return route('b').run(r, options)
      },
    }),
  ]
  const v = await createNoli().routeInference({ routes, job })
  assert.equal(v.id, 'b')
  assert.deepEqual(
    v.attempts.map((x) => x.status),
    ['unavailable', 'verified']
  )
  assert.deepEqual(v.decisions, { c0001: false })
})
test('remote fallback reserves each maximum in microdollars and asks before dispatch', async () => {
  const calls = []
  const routes = [
    cloud('a', { run: stop }),
    cloud('b', { capUsd: 0.010001, run: () => assert.fail() }),
    cloud('c'),
  ]
  const verdict = await routeInference({
    routes,
    job,
    policy,
    approve: (q) => {
      calls.push(q.remainingUsd)
      assert(!JSON.stringify(q.request).includes('secret'))
      return true
    },
  })
  assert.deepEqual(calls, [0.02, 0.01])
  assert.equal(verdict.remainingUsd, 0)
  assert.equal(verdict.id, 'c')
})
test('failed paid attempts cannot exceed the original allowance', async () => {
  let called = 0
  const routes = [cloud('a', { run: stop }), cloud('b', { run: () => called++ })]
  await assert.rejects(
    routeInference({ job, routes, policy: { ...policy, maxUsd: 0.019999 }, approve }),
    /eligible/
  )
  assert.equal(called, 0)
})
test('denied approval, including a truthy string, is final', async () => {
  for (const decision of [false, 'false', undefined]) {
    let called = 0
    await assert.rejects(
      routeInference({
        job,
        policy,
        approve: () => decision,
        routes: [cloud('a', { run: () => called++ }), cloud('b')],
      }),
      /approval/
    )
    assert.equal(called, 0)
  }
})
test('request hash mismatch, duplicate ID, wrong type and overcharge stop the chain', async () => {
  for (const tweak of [
    (r) => (r.requestHash = '0'.repeat(64)),
    (r) => r.results.push(r.results[0]),
    (r) => (r.results[0].decision = 'false'),
    (r) => (r.meta = { costUsd: 0.05, promptTokens: 1, completionTokens: 1, elapsedMs: 1 }),
  ]) {
    let next = 0
    const routes = [
      cloud('a', {
        run: (q, o) => {
          const v = cloud('a').run(q, o)
          tweak(v)
          return v
        },
      }),
      cloud('b', { run: () => next++ }),
    ]
    await assert.rejects(routeInference({ job, policy, routes, approve }), /Rejected|charge/)
    assert.equal(next, 0)
  }
})
test('string errors or network errors never trigger silent retry or expose provider text', async () => {
  const routes = [
    route('a', {
      run: () => {
        throw Error('secret')
      },
    }),
    route('b'),
  ]
  await assert.rejects(
    routeInference({ job, routes }),
    (e) => !e.message.includes('secret') && /stopped/.test(e.message)
  )
})
test('cancel stops pending work and never falls back', async () => {
  const controller = new AbortController()
  const r = route('a', {
    run: () => {
      controller.abort()
      return new Promise(() => {})
    },
  })
  await assert.rejects(routeInference({ job, signal: controller.signal, routes: [r, route('b')] }), {
    name: 'AbortError',
  })
})
test('single deadline covers even a nonresponsive provider', async () => {
  const hold = setTimeout(() => {}, 1500)
  try {
    await assert.rejects(
      routeInference({
        job,
        routes: [route('a', { run: () => new Promise(() => {}) })],
        timeoutMs: 15,
      }),
      { name: 'TimeoutError' }
    )
  } finally {
    clearTimeout(hold)
  }
})
test('attestation requires live checks before sending data and before accepting output', async () => {
  const p = { ...policy, requireAttestation: true }
  await assert.rejects(
    routeInference({ job, routes: [cloud('a', { attested: true })], policy: p, approve }),
    /eligible/
  )
  const events = []
  const a = cloud('a', {
    attested: true,
    checkEnvironment: () => {
      events.push('pre')
      return true
    },
    verifyEvidence: ({ requestHash, result }) => {
      events.push('post')
      return requestHash === result.requestHash
    },
    run: (r, o) => {
      events.push('run')
      return route('a').run(r, o)
    },
  })
  assert.equal((await routeInference({ job, routes: [a], policy: p, approve })).attested, true)
  assert.deepEqual(events, ['pre', 'run', 'post'])
  await assert.rejects(
    routeInference({ job, routes: [{ ...a, checkEnvironment: () => false }], policy: p, approve }),
    /environment/
  )
  await assert.rejects(
    routeInference({ job, routes: [{ ...a, verifyEvidence: () => false }], policy: p, approve }),
    /evidence/
  )
})
test('run a real specialist with 13 private examples and no provider', async () => {
  const m = MARKETS[0],
    fields = m.defaults.allowedFields
  const model = rulesRoute({ entry: starterEntries(m)[0], config: m.defaults })
  const out = await routeInference({
    job: { cases: m.cases, task: m.task, allowedFields: fields, fields },
    routes: [model],
  })
  assert.equal(Object.keys(out.decisions).length, 13)
  assert.equal(out.attested, false)
})
test('a specialist missing required fields yields to one that can run on the approved projection', async () => {
  const m = MARKETS[0]
  const entries = starterEntries(m)
  const routes = entries.map((entry) => rulesRoute({ entry, config: m.defaults }))
  const out = await routeInference({
    job: {
      cases: m.cases,
      task: m.task,
      allowedFields: m.defaults.allowedFields,
      fields: ['requested_pct'],
    },
    routes,
  })
  assert.equal(out.attempts[0].status, 'unavailable')
  assert.equal(out.id, 'rules:starter:pct-only')
  assert.equal(Object.keys(out.decisions).length, 13)
})
