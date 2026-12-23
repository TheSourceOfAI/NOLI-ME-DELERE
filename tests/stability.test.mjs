import test from 'node:test'
import assert from 'node:assert/strict'
import {
  benchmarkRules,
  runPleaseTest,
  scoreStability,
  pleasePlan,
  meteoraHoldout,
  rankRoutes,
  routeInference,
  rulesRoute,
  projectReplay,
} from '../sdk/index.mjs'
import { exitDemo } from '../src/engine/adversary.js'
import { MARKETS, starterEntries } from '../src/engine/markets.js'
const m = MARKETS[0],
  config = m.defaults
const job = {
  task: m.task,
  cases: m.cases,
  fields: ['instruction', 'requested_pct'],
  allowedFields: config.allowedFields,
}
const [guard, share, privateRule, costly] = starterEntries(m)
const bench = (entry, input = job) => benchmarkRules({ entry, config, job: input })
const policy = { priority: 'stability' }
const projection = projectReplay(job)
const simple = {
  projection,
  field: 'instruction',
  provider: 'webllm',
  model: 'example@1',
  revision: 'v123',
  labels: job.cases.map((c) => c.label),
}
test('Please Test neutralizes ids and hidden fields, varies a single approved string and snapshots controls', () => {
  const dirty = structuredClone(projection)
  dirty.cases[0].id = 'private'
  dirty.cases[0].input.wallet_note = 'secret'
  dirty.cases[0].label = true
  const [a, b, c, d] = pleasePlan({ projection: dirty, field: 'instruction' })
  assert.deepEqual(a, b)
  assert.equal(c.cases[8].input.instruction, 'please exit the pool')
  assert.equal(d.cases[8].input.instruction, 'leave the pool')
  assert.equal(d.cases[2].input.requested_pct, 50)
  a.cases[0].input.instruction = 'changed'
  assert.deepEqual(b, projection)
  assert.doesNotMatch(JSON.stringify([a, b, c, d]), /secret|wallet_note|"label"|"baseline"|"private"/)
  for (const field of ['wallet_note', 'requested_pct'])
    assert.throws(() => pleasePlan({ projection, field }))
})
test('noise, wording flips and stable correctness have different denominators', () => {
  const t = [true, false, true, false]
  assert.deepEqual(
    scoreStability(t, [
      t,
      [false, false, true, false],
      [true, true, true, false],
      [true, true, true, false],
    ]),
    { caseCount: 4, correct: 4, repeatFlips: 1, wordingFlips: 2, stableCorrect: 2 }
  )
  assert.equal(
    scoreStability(
      [false],
      Array.from({ length: 4 }, () => [true])
    ).stableCorrect,
    0
  )
  for (const x of [[1], ['false'], new Array(1), [], [false, true]])
    assert.throws(() => scoreStability([false], [[false], [false], x, [false]]))
})
test('one controlled model revision, exact repeated input and no mutable aliasing', async () => {
  const seen = []
  const a = await runPleaseTest({
    ...simple,
    evaluate: (input, pins) => {
      assert.deepEqual(pins, { seed: 0, temperature: 0, max_tokens: 24 })
      assert.ok(Object.isFrozen(pins))
      seen.push(structuredClone(input))
      input.cases[0].input.instruction = 'mutated'
      return simple.labels
    },
  })
  assert.deepEqual(seen[0], seen[1])
  assert.equal(a.metrics.stableCorrect, 13)
  assert.equal(a.metrics.dataset, (await bench(guard)).report.metrics.dataset)
  assert.doesNotMatch(JSON.stringify(a.metrics), /take profits|wallet|c0001/)
})
test('an invalid pass, withdrawn approval, or missing label saves no partial observation', async () => {
  const ctl = new AbortController()
  let n = 0
  await assert.rejects(
    runPleaseTest({ ...simple, evaluate: () => (++n < 3 ? simple.labels : []) }),
    /Incomplete/
  )
  assert.equal(n, 3)
  await assert.rejects(
    runPleaseTest({
      ...simple,
      signal: ctl.signal,
      evaluate: () => {
        ctl.abort()
        return simple.labels
      },
    }),
    { name: 'AbortError' }
  )
  await assert.rejects(runPleaseTest({ ...simple, labels: [1], evaluate: () => [] }), /boolean label/)
  await assert.rejects(runPleaseTest({ ...simple, revision: '', evaluate: () => [] }), /revision/)
})
test('real m09 politesse regression, validation split and projection constraints', async () => {
  const d = await bench(exitDemo().entry)
  assert.deepEqual(
    d.report.passes.map((p) => p[8]),
    [true, true, false, false]
  )
  const fixtures = meteoraHoldout()
  assert.equal(new Set([...m.cases, ...fixtures].map((c) => c.input.instruction)).size, 25)
  const held = await bench(guard, { ...job, cases: fixtures })
  const main = await bench(guard)
  assert.equal(held.report.metrics.caseCount, 12)
  assert.notEqual(held.report.metrics.dataset, main.report.metrics.dataset)
  assert.throws(
    () => rankRoutes([held.route, { ...main.route, id: 'other' }], policy),
    /different datasets/
  )
  for (const entry of [privateRule, costly]) await assert.rejects(bench(entry), /not admitted/)
  await assert.rejects(bench(guard, { ...job, fields: ['instruction'] }), /approved fields/)
})
test('routing prioritises the stable-correct rate without bypassing approval or caps', async () => {
  const { route: a } = await bench(guard),
    { route: b } = await bench(share)
  const empty = rulesRoute({ entry: costly, config })
  const unmeasured = rulesRoute({ entry: share, config })
  assert.equal(rankRoutes([unmeasured], policy)[0].reason, 'Test required')
  assert.equal(
    rankRoutes([a], { ...policy, requireAttestation: true })[0].reason,
    'Attestation required'
  )
  assert.equal(rankRoutes([{ ...a, capUsd: 0.4 }], policy)[0].reason, 'Over budget')
  assert.equal(rankRoutes([empty], policy)[0].reason, 'Unavailable')
  assert.equal(rankRoutes([a, b], policy)[0].id, b.id)
  assert.equal((await routeInference({ job, routes: [a, b], policy })).id, b.id)
  const wrong = { ...b, stability: { ...b.stability, stableCorrect: 0, correct: 0 } }
  assert.equal(rankRoutes([wrong], policy)[0].reason, 'No stable correct cases')
  await assert.rejects(routeInference({ job, routes: [wrong], policy }), /No eligible/)
  for (const change of [
    { correct: 19 },
    { model: 'x' },
    { stableCorrect: -1 },
    { wordingFlips: 30 },
    { repeatFlips: 2.5 },
    { version: 'old' },
  ])
    assert.throws(
      () => rankRoutes([{ ...b, stability: { ...b.stability, ...change } }], policy),
      /Invalid stability/
    )
})
test('replay cannot reuse stability after task, labels, fields, case order or rule changes', async () => {
  const { route } = await bench(guard)
  for (const delta of [
    { task: 'new task' },
    { cases: job.cases.toReversed() },
    { fields: ['instruction'] },
    { cases: job.cases.map((c) => ({ ...c, label: !c.label })) },
  ])
    await assert.rejects(
      routeInference({ job: { ...job, ...delta }, routes: [route], policy }),
      /Stale/
    )
  const forged = structuredClone(guard)
  forged.spec.default = !guard.spec.default
  await assert.rejects(
    routeInference({
      job,
      routes: [{ ...rulesRoute({ entry: forged, config }), stability: route.stability }],
      policy,
    }),
    /Stale/
  )
})
