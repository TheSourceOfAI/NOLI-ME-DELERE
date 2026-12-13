import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateSpec, evaluateSpec, LIMITS, blankSpec, describeSpec } from '../src/engine/rules.js'
import {
  evaluateChallenge,
  precheckEntry,
  projectInput,
  validateCases,
  buildReport,
  reproduceReport,
  canonicalJson,
} from '../src/engine/scoring.js'
import { MARKETS, starterEntries, cloneCases, getMarket } from '../src/engine/markets.js'

const spec = (over = {}) => ({
  specVersion: 1,
  id: 't-spec',
  name: 'T',
  version: '1.0.0',
  requires: ['a'],
  default: false,
  rules: [{ id: 'r1', when: { field: 'a', op: 'gt', value: 1 }, decide: true }],
  ...over,
})
const entry = (id, s, priceUsd = 1) => ({ id, kind: 'rules', source: 'custom', priceUsd, spec: s })
const cfg = { allowedFields: ['a', 'b'], maxPriceUsd: 5, regressionPenalty: 1 }
const mk = (id, a, label, baseline) => ({ id, input: { a }, label, baseline })

test('valid spec passes; blank template is valid', () => {
  assert.equal(validateSpec(spec()).ok, true)
  assert.equal(validateSpec(blankSpec(['a'])).ok, true)
  assert.equal(describeSpec(spec()).at(-1).text, 'OTHERWISE false')
})

test('spec validation rejects structure it does not know', () => {
  const codes = (s) => validateSpec(s).errors.map((e) => e.code)
  assert.equal(validateSpec(null).ok, false)
  assert.equal(validateSpec(spec({ specVersion: 2 })).ok, false)
  assert.equal(validateSpec(spec({ extra: 1 })).ok, false)
  assert.equal(validateSpec(spec({ default: 'yes' })).ok, false)
  assert.equal(validateSpec(spec({ rules: [] })).ok, false)
  assert.equal(
    validateSpec(
      spec({ rules: [{ id: 'r1', when: { field: 'a', op: 'regex', value: '.*' }, decide: true }] })
    ).ok,
    false
  )
  assert.equal(
    validateSpec(
      spec({ rules: [{ id: 'r1', when: { field: 'a', op: 'eq', value: { $js: '1' } }, decide: true }] })
    ).ok,
    false
  )
  assert.equal(
    validateSpec(
      spec({ rules: [{ id: 'r1', when: { field: 'a', op: 'gt', value: 1 }, decide: true, run: 'x' }] })
    ).ok,
    false
  )
  assert.deepEqual(
    codes(spec({ rules: [{ id: 'r1', when: { field: 'zzz', op: 'exists' }, decide: true }] })),
    ['undeclared_field']
  )
})

test('spec validation enforces bounds', () => {
  const many = Array.from({ length: LIMITS.maxRules + 1 }, (_, i) => ({
    id: `r${i}`,
    when: { field: 'a', op: 'exists' },
    decide: true,
  }))
  assert.equal(validateSpec(spec({ rules: many })).ok, false)
  let deep = { field: 'a', op: 'exists' }
  for (let i = 0; i < LIMITS.maxDepth; i++) deep = { not: deep }
  assert.equal(validateSpec(spec({ rules: [{ id: 'r1', when: deep, decide: true }] })).ok, false)
  assert.equal(validateSpec(spec({ description: 'x'.repeat(401) })).ok, false)
  assert.equal(
    validateSpec(
      spec({
        rules: [
          { id: 'r1', when: { field: 'a', op: 'contains', value: 'x'.repeat(201) }, decide: true },
        ],
      })
    ).ok,
    false
  )
})

test('evaluation: first match wins, absent fields are false, text ignores case', () => {
  const s = spec({
    requires: ['a', 't'],
    rules: [
      { id: 'big', when: { field: 'a', op: 'gte', value: 10 }, decide: false },
      {
        id: 'word',
        when: {
          any: [
            { field: 't', op: 'contains', value: 'FEES' },
            { field: 'a', op: 'in', value: [3, 4] },
          ],
        },
        decide: true,
      },
    ],
  })
  assert.equal(validateSpec(s).ok, true)
  assert.deepEqual(evaluateSpec(s, { a: 12, t: 'fees' }), {
    decision: false,
    ruleId: 'big',
    fieldsRead: ['a'],
  })
  assert.equal(evaluateSpec(s, { a: 1, t: 'my Fees' }).ruleId, 'word')
  assert.equal(evaluateSpec(s, { a: 3 }).decision, true)
  assert.deepEqual(evaluateSpec(s, {}), { decision: false, ruleId: null, fieldsRead: ['a', 't'] })
})

test('projection copies only named fields', () => {
  assert.deepEqual(projectInput({ a: 1, b: 2, label: true }, ['a', 'zz']), { a: 1 })
})

test('score = fixes − penalty × new errors', () => {
  const cases = [
    mk('1', 5, true, false),
    mk('2', 5, true, false),
    mk('3', 5, false, false),
    mk('4', 0, false, false),
    mk('5', 0, true, false),
  ]
  const r = evaluateChallenge({
    cases,
    entries: [entry('e', spec())],
    config: { ...cfg, regressionPenalty: 1.5 },
  })
  const e = r.entries[0]
  assert.deepEqual([e.fixes, e.regressions, e.stillRight, e.stillWrong], [2, 1, 1, 1])
  assert.equal(e.score, 0.5)
  assert.equal(r.winnerId, 'e')
  assert.deepEqual(r.baseline, { correct: 2, errors: 3 })
  assert.equal(e.perCase[0].ruleId, 'r1')
  assert.equal(e.perCase[0].outcome, 'fix')
  assert.equal(e.perCase[2].outcome, 'regression')
})

test('undeclared and blocked fields exclude an entry before execution', () => {
  const needsC = spec({ requires: ['a', 'c'] })
  const pre = precheckEntry(entry('x', needsC), cfg)
  assert.equal(pre.eligible, false)
  assert.deepEqual(pre.unmetFields, ['c'])
  const r = evaluateChallenge({
    cases: [mk('1', 5, true, false)],
    entries: [entry('x', needsC)],
    config: cfg,
  })
  assert.equal(r.entries[0].status, 'excluded')
  assert.equal(r.entries[0].perCase.length, 0)
  assert.equal(r.entries[0].exclusions[0].code, 'blocked_fields')
  assert.equal(r.verdict, 'no_eligible_entries')
})

test('over-budget entries are excluded before execution; boundary price is allowed', () => {
  const r = evaluateChallenge({
    cases: [mk('1', 5, true, false)],
    entries: [entry('dear', spec(), 5.01), entry('edge', spec({ id: 't-edge' }), 5)],
    config: cfg,
  })
  assert.equal(r.entries[0].status, 'excluded')
  assert.equal(r.entries[0].exclusions[0].code, 'over_budget')
  assert.equal(r.entries[0].perCase.length, 0)
  assert.equal(r.winnerId, 'edge')
})

test('invalid rule sets are excluded, never run', () => {
  const r = evaluateChallenge({
    cases: [mk('1', 5, true, false)],
    entries: [entry('bad', spec({ rules: 'DROP' }))],
    config: cfg,
  })
  assert.equal(r.entries[0].exclusions[0].code, 'invalid_spec')
})

test('the correct label is never model input', () => {
  // A specialist that asks for fields called label/baseline gets nothing unless
  // such a field exists in the case *input* and is allowlisted.
  const peek = spec({
    requires: ['label', 'baseline'],
    rules: [
      {
        id: 'peek',
        when: {
          any: [
            { field: 'label', op: 'exists' },
            { field: 'baseline', op: 'exists' },
          ],
        },
        decide: true,
      },
    ],
  })
  const cases = [mk('1', 5, true, false)]
  const blocked = evaluateChallenge({ cases, entries: [entry('p', peek)], config: cfg })
  assert.equal(blocked.entries[0].status, 'excluded')
  const allowed = evaluateChallenge({
    cases,
    entries: [entry('p', peek)],
    config: { ...cfg, allowedFields: ['label', 'baseline'] },
  })
  assert.equal(allowed.entries[0].perCase[0].ruleId, null)
  assert.equal(allowed.entries[0].fixes, 0)
  // Flipping labels changes scores but never decisions.
  const flipped = cases.map((c) => ({ ...c, label: !c.label }))
  const a = evaluateChallenge({ cases, entries: [entry('e', spec())], config: cfg })
  const b = evaluateChallenge({ cases: flipped, entries: [entry('e', spec())], config: cfg })
  assert.deepEqual(
    a.entries[0].perCase.map((p) => p.decision),
    b.entries[0].perCase.map((p) => p.decision)
  )
})

test('no improvement means no winner', () => {
  const r = evaluateChallenge({
    cases: [mk('1', 0, false, false), mk('2', 5, false, false)],
    entries: [entry('e', spec())],
    config: cfg,
  })
  assert.equal(r.entries[0].score, -1)
  assert.equal(r.verdict, 'no_improvement')
  assert.equal(r.winnerId, null)
  const zero = evaluateChallenge({
    cases: [mk('1', 0, false, false)],
    entries: [entry('e', spec())],
    config: cfg,
  })
  assert.equal(zero.verdict, 'no_improvement')
})

test('tie breaks: regressions, then price, then fewer fields, then id', () => {
  const cases = [mk('1', 5, true, false)]
  const wide = spec({ id: 't-wide', requires: ['a', 'b'] })
  const r = evaluateChallenge({
    cases,
    entries: [
      entry('z', spec(), 2),
      entry('wide', wide, 1),
      entry('b', spec({ id: 't-b' }), 1),
      entry('a', spec({ id: 't-a' }), 1),
    ],
    config: cfg,
  })
  assert.deepEqual(r.ranking, ['a', 'b', 'wide', 'z'])
  assert.deepEqual(
    r.tieBreaks.map((t) => t.decidedBy),
    ['id', 'fields', 'price']
  )
  assert.equal(r.winnerId, 'a')
})

test('imported decisions are scored like any entry and must be complete', () => {
  const cases = [mk('1', 5, true, false), mk('2', 5, false, false)]
  const ok = {
    id: 'o',
    kind: 'decisions',
    source: 'user-supplied',
    priceUsd: null,
    fields: ['a'],
    decisions: { 1: true, 2: false },
  }
  const r = evaluateChallenge({ cases, entries: [ok], config: cfg })
  assert.equal(r.entries[0].fixes, 1)
  assert.equal(r.winnerId, 'o')
  const partial = evaluateChallenge({
    cases,
    entries: [{ ...ok, decisions: { 1: true } }],
    config: cfg,
  })
  assert.equal(partial.entries[0].exclusions[0].code, 'missing_decisions')
  const blocked = evaluateChallenge({ cases, entries: [{ ...ok, fields: ['secret'] }], config: cfg })
  assert.equal(blocked.entries[0].exclusions[0].code, 'blocked_fields')
})

test('case validation', () => {
  assert.equal(validateCases([mk('1', 1, true, false)]).ok, true)
  assert.equal(validateCases([mk('1', 1, true, false), mk('1', 2, true, false)]).ok, false)
  assert.equal(validateCases([{ id: '1', input: { a: [1] }, label: true, baseline: true }]).ok, false)
  assert.equal(validateCases([{ id: '1', input: { a: 1 }, label: 'yes', baseline: true }]).ok, false)
  assert.throws(() => evaluateChallenge({ cases: [{ id: '1' }], entries: [], config: cfg }))
})

test('starter markets: every specialist is valid and results are as published', () => {
  assert.equal(MARKETS.length, 3)
  for (const m of MARKETS) {
    assert.equal(validateCases(m.cases).ok, true, m.id)
    for (const s of m.specialists) assert.deepEqual(validateSpec(s.spec).errors, [], s.spec.id)
    const names = m.fields.map((f) => f.name)
    for (const c of m.cases) assert.deepEqual(Object.keys(c.input).sort(), [...names].sort())
  }
  const run = (id, over = {}) => {
    const m = getMarket(id)
    return evaluateChallenge({
      cases: cloneCases(m),
      entries: starterEntries(m),
      config: { ...m.defaults, ...over },
    })
  }
  const met = run('meteora-lp-intent')
  assert.equal(met.winnerId, 'starter:pct-only')
  assert.equal(met.tieBreaks[0].decidedBy, 'price')
  assert.deepEqual(
    met.entries.filter((e) => e.status === 'excluded').map((e) => e.exclusions[0].code),
    ['blocked_fields', 'over_budget']
  )
  assert.equal(run('meteora-lp-intent', { maxPriceUsd: 5 }).winnerId, 'starter:desk-grade-intent')
  const code = run('code-regression-review')
  assert.equal(code.winnerId, 'starter:migration-sentinel')
  assert.equal(code.entries.find((e) => e.id === 'starter:deleted-tests').score, -0.5)
  assert.equal(
    run('code-regression-review', { regressionPenalty: 5 }).winnerId,
    'starter:api-without-tests'
  )
  const ref = run('refund-exceptions')
  assert.equal(ref.winnerId, 'starter:plan-aware-policy')
  const open = run('refund-exceptions', {
    allowedFields: getMarket('refund-exceptions').fields.map((f) => f.name),
  })
  assert.equal(open.winnerId, 'starter:message-reader')
})

test('reports reproduce, and edits to them are detected', async () => {
  const m = getMarket('refund-exceptions')
  const report = await buildReport({
    market: { id: m.id, title: m.title, decisionMeaning: m.decisionMeaning },
    cases: cloneCases(m),
    entries: starterEntries(m),
    config: m.defaults,
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  const round = JSON.parse(JSON.stringify(report))
  assert.deepEqual(await reproduceReport(round), { ok: true, problems: [], result: report.result })
  round.result.winnerId = 'starter:carrier-fault'
  assert.equal((await reproduceReport(round)).ok, false)
  const relabel = JSON.parse(JSON.stringify(report))
  relabel.cases[0].label = !relabel.cases[0].label
  assert.equal((await reproduceReport(relabel)).ok, false)
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}')
})

test('evaluation is deterministic', () => {
  const m = MARKETS[0]
  const once = canonicalJson(
    evaluateChallenge({ cases: m.cases, entries: starterEntries(m), config: m.defaults })
  )
  const twice = canonicalJson(
    evaluateChallenge({ cases: m.cases, entries: starterEntries(m), config: m.defaults })
  )
  assert.equal(once, twice)
})
