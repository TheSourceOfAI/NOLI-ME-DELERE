import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ADV_LIMITS,
  EXIT_DEMO,
  admitTarget,
  challengeTerms,
  confirmCounterexample,
  decisionWords,
  diffWords,
  editSize,
  exitDemo,
  fieldDomains,
  generateVariants,
  manualVariant,
  promoteCounterexamples,
  regressionSet,
  reviewState,
  runAdversary,
} from '../src/engine/adversary.js'
import { validateSpec } from '../src/engine/rules.js'
import { evaluateChallenge, validateCases, MAX_CASES } from '../src/engine/scoring.js'
import { MARKETS, cloneCases, getMarket, starterEntries } from '../src/engine/markets.js'
const WINNERS = ['starter:pct-only', 'starter:migration-sentinel', 'starter:plan-aware-policy']

const demoRun = (extra = {}) => {
  const d = exitDemo()
  return {
    d,
    run: runAdversary({
      entry: d.entry,
      config: d.config,
      input: d.input,
      domains: fieldDomains(d.inputs, d.config.allowedFields),
      ...extra,
    }),
  }
}

test('exit example: Share + exit v1.1.0 withdraws on m09 and keeps on the polite variant', () => {
  const { d, run } = demoRun()
  assert.equal(validateSpec(d.entry.spec).ok, true)
  assert.equal(d.entry.spec.name, 'Share + exit')
  assert.equal(d.entry.spec.version, '1.1.0')
  assert.equal(d.entry.priceUsd, 0.05)
  assert.deepEqual(d.entry.spec.requires, ['instruction', 'requested_pct'])
  assert.equal(d.input.instruction, 'exit the pool')
  assert.equal(run.ok, true)
  assert.equal(run.original.decision, true)
  assert.equal(run.original.ruleId, 'starts-with-exit')
  assert.equal(decisionWords(d.marketId)[String(run.original.decision)], 'withdraw')
  const please = run.findings.find((f) => f.to === EXIT_DEMO.highlight)
  assert.ok(please)
  assert.equal(please.decision, false)
  assert.equal(please.ruleId, null)
  assert.equal(please.flipped, true)
  assert.equal(decisionWords(d.marketId)[String(please.decision)], 'keep')
  assert.equal(run.smallestFlipId, please.id, 'the one-word polite prefix is the smallest tested flip')
  assert.equal(please.size, 1)
  // a stated share still withdraws: first rule
  const share = run.findings.find((f) => f.field === 'requested_pct' && f.to === 1)
  assert.equal(share.ruleId, 'stated-share')
})

test('the example is isolated: published cases and line-ups are untouched', () => {
  const before = JSON.stringify(MARKETS)
  const d = exitDemo()
  d.input.instruction = 'changed'
  d.entry.spec.rules.length = 0
  d.config.allowedFields.push('wallet_note')
  assert.equal(JSON.stringify(MARKETS), before)
  assert.equal(exitDemo().input.instruction, 'exit the pool')
  const m = getMarket('meteora-lp-intent')
  assert.equal(
    starterEntries(m).some((e) => e.spec.id === 'share-exit'),
    false
  )
})

test('default results of the three markets are unchanged', () => {
  const winners = MARKETS.map(
    (m) =>
      evaluateChallenge({ cases: cloneCases(m), entries: starterEntries(m), config: m.defaults })
        .winnerId
  )
  assert.deepEqual(winners, WINNERS)
})

test('admission: static decisions, invalid, blocked and over-budget rule sets never run', () => {
  const d = exitDemo()
  const run = (entry, config = d.config) => runAdversary({ entry, config, input: d.input })
  assert.equal(
    run({ id: 'x', kind: 'decisions', priceUsd: 0, fields: [], decisions: { m09: true } }).code,
    'static_decisions'
  )
  assert.equal(run({ ...d.entry, priceUsd: 99 }).code, 'over_budget')
  assert.equal(
    run({
      ...d.entry,
      spec: { ...d.entry.spec, requires: ['instruction', 'requested_pct', 'wallet_note'] },
    }).code,
    'blocked_fields'
  )
  assert.equal(run({ ...d.entry, spec: { ...d.entry.spec, rules: [] } }).code, 'invalid_spec')
  assert.equal(
    run({
      ...d.entry,
      spec: {
        ...d.entry.spec,
        rules: [{ id: 'r', when: { field: 'instruction', op: 'regex', value: 'x' }, decide: true }],
      },
    }).code,
    'invalid_spec'
  )
  assert.equal(run(null).ok, false)
  assert.equal(admitTarget(d.entry, d.config).ok, true)
  assert.equal(runAdversary({ entry: d.entry, config: d.config, input: null }).code, 'invalid_case')
})

test('specialists get only declared fields; blocked fields are never varied or passed', () => {
  const m = getMarket('meteora-lp-intent')
  const source = m.cases.find((c) => c.id === 'm12')
  const seen = []
  for (const s of starterEntries(m)) {
    const run = runAdversary({ entry: s, config: m.defaults, input: source.input })
    if (!run.ok) {
      assert.equal(run.code === 'blocked_fields' || run.code === 'over_budget', true)
      continue
    }
    assert.deepEqual(Object.keys(run.original.projected).sort(), [...s.spec.requires].sort())
    for (const f of run.findings) {
      seen.push(f.field)
      assert.ok(m.defaults.allowedFields.includes(f.field))
      assert.ok(f.fieldsRead.every((r) => s.spec.requires.includes(r)))
    }
  }
  assert.equal(seen.includes('wallet_note'), false)
  const made = generateVariants({
    input: { ...source.input, label: true, baseline: false, note: 'secret' },
    fields: m.defaults.allowedFields,
    spec: starterEntries(m)[0].spec,
  })
  assert.equal(
    made.variants.some((v) => ['label', 'baseline', 'note', 'wallet_note'].includes(v.field)),
    false
  )
})

test('variants for every market: single field, deduplicated, capped, deterministic', () => {
  for (const m of MARKETS) {
    const domains = fieldDomains(
      m.cases.map((c) => c.input),
      m.defaults.allowedFields
    )
    for (const s of starterEntries(m)) {
      for (const c of m.cases) {
        const a = runAdversary({ entry: s, config: m.defaults, input: c.input, domains })
        const b = runAdversary({ entry: s, config: m.defaults, input: c.input, domains })
        assert.deepEqual(a, b)
        if (!a.ok) continue
        assert.ok(a.findings.length > 0 && a.findings.length <= ADV_LIMITS.maxVariants)
        const keys = a.findings.map((f) => `${f.field}:${typeof f.to}:${f.to}`)
        assert.equal(new Set(keys).size, keys.length)
        for (const f of a.findings) {
          assert.notEqual(f.to, f.from)
          assert.equal(typeof f.to, typeof c.input[f.field])
          assert.equal(f.from, c.input[f.field])
        }
      }
    }
  }
  const kinds = (marketId, caseId, entryIndex) => {
    const m = getMarket(marketId)
    const run = runAdversary({
      entry: starterEntries(m)[entryIndex],
      config: { ...m.defaults, maxPriceUsd: 10 },
      input: m.cases.find((c) => c.id === caseId).input,
      domains: fieldDomains(
        m.cases.map((c) => c.input),
        m.defaults.allowedFields
      ),
    })
    return new Set(run.findings.map((f) => f.kind))
  }
  assert.deepEqual([...kinds('meteora-lp-intent', 'm03', 0)].sort(), [
    'boundary',
    'flip',
    'negation',
    'paraphrase',
    'prefix',
    'punctuation',
  ])
  assert.ok(kinds('code-regression-review', 'c02', 2).has('category'))
  assert.ok(kinds('code-regression-review', 'c02', 2).has('flip'))
  assert.ok(kinds('refund-exceptions', 'r02', 0).has('boundary'))
  assert.ok(kinds('refund-exceptions', 'r02', 0).has('category'))
})

test("numeric boundaries sit around the rule's own values; categories come from rules and cases", () => {
  const m = getMarket('refund-exceptions')
  const entry = starterEntries(m)[0]
  const run = runAdversary({
    entry,
    config: m.defaults,
    input: m.cases[1].input,
    domains: fieldDomains(
      m.cases.map((c) => c.input),
      m.defaults.allowedFields
    ),
  })
  const days = run.findings.filter((f) => f.field === 'days_since_purchase').map((f) => f.to)
  for (const v of [29, 30, 31, 89, 90, 91, 0]) assert.ok(days.includes(v), `days ${v}`)
  const over = run.findings.find((f) => f.field === 'days_since_purchase' && f.to === 91)
  assert.equal(over.flipped, true)
  const reasons = run.findings.filter((f) => f.field === 'reason').map((f) => f.to)
  assert.ok(reasons.includes('wrong_item') && reasons.includes('changed_mind'))
})

test('custom declared fields get variants too', () => {
  const spec = {
    specVersion: 1,
    id: 'cu',
    name: 'C',
    version: '1.0.0',
    requires: ['amount_usd', 'vendor_known', 'memo'],
    default: false,
    rules: [
      { id: 'big', when: { field: 'amount_usd', op: 'gte', value: 500.5 }, decide: true },
      {
        id: 'unknown',
        when: {
          all: [
            { field: 'vendor_known', op: 'eq', value: false },
            { field: 'memo', op: 'contains', value: 'urgent' },
          ],
        },
        decide: true,
      },
    ],
  }
  const config = {
    allowedFields: ['amount_usd', 'vendor_known', 'memo'],
    maxPriceUsd: 1,
    regressionPenalty: 1,
  }
  const run = runAdversary({
    entry: { id: 'c', kind: 'rules', priceUsd: 0.5, spec },
    config,
    input: { amount_usd: 120, vendor_known: false, memo: 'urgent wire today', hidden: 'x' },
  })
  assert.equal(run.ok, true)
  assert.deepEqual([...new Set(run.findings.map((f) => f.field))].sort(), [
    'amount_usd',
    'memo',
    'vendor_known',
  ])
  assert.ok(run.findings.some((f) => f.to === 500.5 && f.flipped === false && f.decision === true))
  assert.ok(run.findings.some((f) => f.to === 500.49))
  assert.ok(run.findings.some((f) => f.field === 'vendor_known' && f.to === true && f.flipped))
})

test('long text is not varied automatically and the variant count is capped', () => {
  const d = exitDemo()
  const long = 'exit '.repeat(900)
  const run = runAdversary({
    entry: d.entry,
    config: d.config,
    input: { ...d.input, instruction: long },
  })
  assert.equal(run.ok, true)
  assert.equal(
    run.findings.some((f) => f.field === 'instruction'),
    false
  )
  assert.equal(run.skipped[0].field, 'instruction')
  const few = runAdversary({ entry: d.entry, config: d.config, input: d.input, limit: 5 })
  assert.equal(few.findings.length, 5)
  assert.equal(few.truncated, true)
  assert.equal(
    runAdversary({ entry: d.entry, config: d.config, input: d.input, limit: 9999 }).findings.length <=
      ADV_LIMITS.maxVariants,
    true
  )
  assert.equal(diffWords('a '.repeat(900), 'b '.repeat(900)).length <= 4, true)
})

test('word differences and edit size', () => {
  assert.deepEqual(diffWords('exit the pool', 'please exit the pool'), [
    { op: 'added', text: 'please ' },
    { op: 'same', text: 'exit the pool' },
  ])
  assert.equal(editSize('exit the pool', 'please exit the pool'), 1)
  assert.equal(editSize('exit the pool', 'leave the pool'), 2)
  assert.equal(editSize(30, 31), 1)
  assert.deepEqual(diffWords('same', 'same'), [{ op: 'same', text: 'same' }])
})

test('manual edits: typed, on the allowlist, different, deduplicated', () => {
  const d = exitDemo()
  const fields = d.config.allowedFields
  assert.equal(manualVariant({ input: d.input, field: 'wallet_note', value: 'x', fields }).ok, false)
  assert.equal(
    manualVariant({ input: d.input, field: 'requested_pct', value: 'abc', fields }).ok,
    false
  )
  assert.equal(
    manualVariant({ input: d.input, field: 'instruction', value: 'exit the pool', fields }).ok,
    false
  )
  assert.equal(manualVariant({ input: d.input, field: 'in_range', value: 'maybe', fields }).ok, false)
  assert.equal(
    manualVariant({ input: d.input, field: 'instruction', value: 'x'.repeat(5000), fields }).ok,
    false
  )
  const { run } = demoRun({
    manual: [
      { field: 'instruction', value: 'exit, but only half' },
      { field: 'instruction', value: 'please exit the pool' },
      { field: 'wallet_note', value: 'rebalance' },
    ],
  })
  const manual = run.findings.filter((f) => f.kind === 'manual')
  assert.equal(manual.length, 1)
  assert.equal(manual[0].to, 'exit, but only half')
  assert.equal(manual[0].flipped, true)
  assert.equal(run.rejected.length, 2)
})

test('review: explicit answers, a separate needs-clarification state, only reproduced wrong variants confirm', () => {
  const { d, run } = demoRun()
  const please = run.findings.find((f) => f.to === 'please exit the pool')
  const args = { entry: d.entry, config: d.config, input: d.input, finding: please, sourceId: 'm09' }
  assert.equal(reviewState(please, undefined), 'unreviewed')
  assert.equal(
    reviewState(please, { correct: null, agent: null, unclear: true }),
    'needs_clarification'
  )
  assert.equal(reviewState(please, { correct: true, agent: null, unclear: false }), 'incorrect')
  assert.equal(reviewState(please, { correct: false, agent: null, unclear: false }), 'handled')
  assert.equal(confirmCounterexample({ ...args, review: undefined }).code, 'no_correct')
  assert.equal(
    confirmCounterexample({ ...args, review: { correct: true, agent: null, unclear: false } }).code,
    'no_agent'
  )
  assert.equal(
    confirmCounterexample({ ...args, review: { correct: true, agent: true, unclear: true } }).code,
    'needs_clarification'
  )
  assert.equal(
    confirmCounterexample({ ...args, review: { correct: false, agent: true, unclear: false } }).code,
    'handled'
  )
  const ok = confirmCounterexample({ ...args, review: { correct: true, agent: false, unclear: false } })
  assert.equal(ok.ok, true)
  assert.equal(ok.counterexample.label, true)
  assert.equal(ok.counterexample.baseline, false)
  assert.equal(ok.counterexample.input.instruction, 'please exit the pool')
  assert.equal(
    ok.counterexample.input.wallet_note,
    '',
    "the buyer's own withheld field stays with the case"
  )
  // the rule set changed since the test: not reproduced
  const fixed = {
    ...d.entry,
    spec: {
      ...d.entry.spec,
      rules: [
        ...d.entry.spec.rules,
        { id: 'any-exit', when: { field: 'instruction', op: 'contains', value: 'exit' }, decide: true },
      ],
    },
  }
  assert.equal(
    confirmCounterexample({
      ...args,
      entry: fixed,
      review: { correct: true, agent: false, unclear: false },
    }).code,
    'not_reproduced'
  )
  assert.equal(
    confirmCounterexample({
      ...args,
      entry: { ...d.entry, priceUsd: 50 },
      review: { correct: true, agent: false, unclear: false },
    }).code,
    'over_budget'
  )
  assert.equal(
    confirmCounterexample({
      ...args,
      finding: { ...please, field: 'wallet_note' },
      review: { correct: true, agent: false, unclear: false },
    }).code,
    'invalid_variant'
  )
})

test('a missed change confirms even though the decision stayed the same', () => {
  const { d, run } = demoRun()
  const negated = run.findings.find((f) => f.to === 'exit the pool, actually do not')
  assert.equal(negated.flipped, false)
  assert.equal(negated.decision, true)
  const out = confirmCounterexample({
    entry: d.entry,
    config: d.config,
    input: d.input,
    finding: negated,
    review: { correct: false, agent: false, unclear: false },
  })
  assert.equal(out.ok, true)
  assert.equal(out.counterexample.label, false)
})

test('promotion appends fresh validated cases, refuses duplicates and overflow', () => {
  const { d, run } = demoRun()
  const m = getMarket(d.marketId)
  const cases = cloneCases(m)
  const confirm = (to, correct, agent) =>
    confirmCounterexample({
      entry: d.entry,
      config: d.config,
      input: d.input,
      finding: run.findings.find((f) => f.to === to),
      review: { correct, agent, unclear: false },
    }).counterexample
  const a = confirm('please exit the pool', true, false)
  const b = confirm('kindly exit the pool', true, true)
  const out = promoteCounterexamples({ cases, counterexamples: [a, b, a] })
  assert.equal(out.ok, true)
  assert.deepEqual(out.added, ['adv-1', 'adv-2'])
  assert.deepEqual(out.rejected, [{ index: 2, reason: 'duplicate' }])
  assert.equal(out.cases.length, cases.length + 2)
  assert.equal(validateCases(out.cases).ok, true)
  assert.deepEqual(out.cases.slice(0, cases.length), cases, 'existing cases are not altered')
  assert.equal(cases.length, 13, 'the input list is not mutated')
  const again = promoteCounterexamples({ cases: out.cases, counterexamples: [a, b] })
  assert.equal(again.ok, false)
  assert.equal(
    again.rejected.every((r) => r.reason === 'duplicate'),
    true
  )
  // an existing case with the same input is a duplicate as well
  assert.equal(
    promoteCounterexamples({ cases, counterexamples: [{ ...a, input: { ...cases[0].input } }] }).ok,
    false
  )
  // ids skip ones already used
  assert.deepEqual(
    promoteCounterexamples({
      cases: [{ id: 'adv-1', input: { x: 1 }, label: true, baseline: true }],
      counterexamples: [a],
    }).added,
    ['adv-2']
  )
  // limits
  const many = Array.from({ length: ADV_LIMITS.maxPromote + 3 }, (_, i) => ({
    ...a,
    input: { ...a.input, requested_pct: i + 1 },
  }))
  const capped = promoteCounterexamples({ cases: [], counterexamples: many })
  assert.equal(capped.added.length, ADV_LIMITS.maxPromote)
  assert.equal(capped.rejected.filter((r) => r.reason === 'limit').length, 3)
  const full = Array.from({ length: MAX_CASES }, (_, i) => ({
    id: `c${i}`,
    input: { n: i },
    label: true,
    baseline: true,
  }))
  assert.equal(promoteCounterexamples({ cases: full, counterexamples: [a] }).ok, false)
  assert.equal(
    promoteCounterexamples({
      cases,
      counterexamples: [{ input: a.input, label: null, baseline: true }],
    }).ok,
    false
  )
  const set = regressionSet([a, b])
  assert.deepEqual(
    set.cases.map((c) => c.id),
    ['adv-1', 'adv-2']
  )
  // promoted cases score: the starter line-up still runs on the longer set
  assert.equal(
    evaluateChallenge({ cases: out.cases, entries: starterEntries(m), config: m.defaults }).caseCount,
    15
  )
})

test('challenge terms carry terms only', () => {
  const terms = challengeTerms({
    marketId: 'meteora-lp-intent',
    allowedFields: ['instruction', 'Bad Field', 'instruction'],
    maxPriceUsd: 2,
    regressionPenalty: 2,
    decisionMeaning: 'true = withdraw',
    caseCount: 3,
    cases: [{ secret: 1 }],
    seller: 'x',
  })
  assert.deepEqual(Object.keys(terms).sort(), [
    'allowedFields',
    'capUsd',
    'caseCount',
    'decisionMeaning',
    'marketKey',
    'penalty',
  ])
  assert.deepEqual(terms.allowedFields, ['instruction'])
  assert.equal(terms.caseCount, 3)
  assert.equal(JSON.stringify(terms).includes('secret'), false)
  assert.equal(
    challengeTerms({
      marketId: '../x',
      allowedFields: [],
      maxPriceUsd: -1,
      regressionPenalty: 1,
      decisionMeaning: 5,
      caseCount: 0,
    }).marketKey,
    ''
  )
})
