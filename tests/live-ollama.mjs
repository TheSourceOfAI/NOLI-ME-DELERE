import assert from 'node:assert/strict'
import { createNoli, ollamaRoute, scoreRun } from '../sdk/index.mjs'
import { MARKETS } from '../src/engine/markets.js'
import { neutralId } from '../src/engine/replay.js'

const m = MARKETS[0]
const job = {
  task: m.task,
  fields: ['instruction', 'requested_pct'],
  allowedFields: m.defaults.allowedFields,
  cases: m.cases,
}
const model = process.env.NOLI_OLLAMA_MODEL || 'qwen2.5:0.5b'
const out = await createNoli().routeInference({
  job,
  routes: [ollamaRoute('noli-unavailable-smoke:fixture'), ollamaRoute(model)],
  policy: { privacy: 'device', maxUsd: 0 },
})
assert.deepEqual(
  out.attempts.map((x) => x.status),
  ['unavailable', 'verified']
)
assert.equal(out.provider, 'ollama')
const decisions = job.cases.map((_, i) => out.decisions[neutralId(i)])
const { correct, corrected, newErrors, net } = scoreRun({ cases: job.cases, decisions, penalty: 2 })
console.log({ model, cases: decisions.length, correct, corrected, newErrors, net })

const { route, report } = await createNoli().benchmarkOllama({ job, model })
assert.equal(report.passes.length, 4)
assert.equal(report.metrics.caseCount, 13)
const choice = await createNoli().routeInference({
  job,
  routes: [route],
  policy: { priority: 'stability' },
})
assert.equal(choice.id, route.id)
console.log('Local Please Test', report.metrics)
