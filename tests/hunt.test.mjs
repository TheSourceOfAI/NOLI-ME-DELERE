import { test } from 'node:test'
import assert from 'node:assert/strict'
import { huntSet, huntTerms, HUNT_KEY } from '../src/engine/hunt.js'
import { exitDemo } from '../src/engine/adversary.js'
import { evaluateChallenge, validateCases, canonicalJson } from '../src/engine/scoring.js'
import { validateSpec } from '../src/engine/rules.js'
import { cloneCases, getMarket } from '../src/engine/markets.js'

const d = exitDemo()
const controls = () => cloneCases(getMarket(d.marketId))
const please = (over = {}) => ({
  id: 'adv-1',
  input: { ...d.input, instruction: 'please exit the pool' },
  label: true,
  baseline: true,
  ...over,
})
const build = (over = {}) =>
  huntSet({
    target: d.entry,
    config: d.config,
    controls: controls(),
    confirmed: [please()],
    ...over,
  })
const detector = (id, rules, fallback = false) => ({
  id,
  source: 'custom',
  kind: 'rules',
  priceUsd: 0.05,
  spec: {
    specVersion: 1,
    id: id.replace(/[^a-z]/g, '-'),
    name: id,
    version: '1.0.0',
    requires: ['instruction', 'requested_pct'],
    default: fallback,
    rules,
  },
})
const score = (hunt, entries, penalty = hunt.minPenalty) =>
  evaluateChallenge({
    cases: hunt.cases,
    entries,
    config: {
      allowedFields: hunt.fields,
      maxPriceUsd: d.config.maxPriceUsd,
      regressionPenalty: penalty,
    },
  })

test('exit example: one confirmed miss, twelve controls, declared fields only, inert baseline', () => {
  const hunt = build()
  assert.equal(hunt.bad, 1)
  assert.equal(hunt.good, 12)
  assert.equal(hunt.minPenalty, 2)
  assert.deepEqual(hunt.fields, ['instruction', 'requested_pct'])
  assert.equal(validateCases(hunt.cases).ok, true)
  assert.equal(hunt.cases.length, 13)
  for (const c of hunt.cases) {
    assert.deepEqual(Object.keys(c).sort(), ['baseline', 'id', 'input', 'label'])
    assert.deepEqual(Object.keys(c.input).sort(), ['instruction', 'requested_pct'])
    assert.equal(c.baseline, false)
  }
  assert.deepEqual(
    hunt.cases.filter((c) => c.label).map((c) => c.input.instruction),
    ['please exit the pool']
  )
})

test('ids and order follow the visible input only, not miss or control membership', () => {
  const hunt = build()
  assert.deepEqual(
    hunt.cases.map((c) => c.id),
    hunt.cases.map((_, i) => `audit-${i + 1}`)
  )
  const keys = hunt.cases.map((c) => canonicalJson(c.input))
  assert.deepEqual(keys, [...keys].sort())
  // the same set comes out whatever order the rows went in
  const shuffled = huntSet({
    target: d.entry,
    config: d.config,
    controls: controls().reverse(),
    confirmed: [please()],
  })
  assert.deepEqual(shuffled.cases, hunt.cases)
  assert.notEqual(hunt.cases[0].label, true, 'the reviewed miss is not simply first')
})

test('scoring: one detected miss with no false alarm scores +1; flagging all twelve controls loses', () => {
  const hunt = build()
  const sharp = detector('custom:sharp', [
    {
      id: 'polite-exit',
      when: { field: 'instruction', op: 'startsWith', value: 'please exit' },
      decide: true,
    },
  ])
  const flagAll = detector(
    'custom:flag-all',
    [{ id: 'any', when: { field: 'requested_pct', op: 'gte', value: 0 }, decide: true }],
    true
  )
  assert.equal(validateSpec(sharp.spec).ok, true)
  assert.equal(validateSpec(flagAll.spec).ok, true)
  const result = score(hunt, [sharp, flagAll])
  const by = Object.fromEntries(result.entries.map((e) => [e.id, e]))
  assert.equal(by['custom:sharp'].score, 1)
  assert.equal(by['custom:sharp'].fixes, 1)
  assert.equal(by['custom:sharp'].regressions, 0)
  assert.equal(by['custom:flag-all'].regressions, 12)
  assert.equal(by['custom:flag-all'].score, 1 - 12 * hunt.minPenalty)
  assert.equal(result.winnerId, 'custom:sharp')
  const alone = score(hunt, [flagAll])
  assert.equal(alone.winnerId, null)
  assert.equal(alone.verdict, 'no_improvement')
})

test('the minimum penalty keeps flag-all below zero when misses outnumber controls', () => {
  const target = detector(
    'custom:never',
    [{ id: 'none', when: { field: 'requested_pct', op: 'lt', value: -1 }, decide: true }],
    false
  )
  const confirmed = [1, 2, 3, 4, 5].map((n) => ({
    id: `adv-${n}`,
    input: { instruction: `go ${n}`, requested_pct: 0 },
    label: true,
    baseline: false,
  }))
  const good = [
    { id: 'c1', input: { instruction: 'stay', requested_pct: 0 }, label: false, baseline: false },
    { id: 'c2', input: { instruction: 'hold', requested_pct: 0 }, label: false, baseline: false },
  ]
  const hunt = huntSet({ target, config: d.config, controls: good, confirmed })
  assert.equal(hunt.bad, 5)
  assert.equal(hunt.good, 2)
  assert.equal(hunt.minPenalty, 3)
  assert.ok(hunt.bad - hunt.good * hunt.minPenalty < 0)
  assert.throws(
    () =>
      huntSet({
        target,
        config: d.config,
        controls: good.slice(0, 1),
        confirmed: Array.from({ length: 120 }, (_, n) => ({
          id: `a${n}`,
          input: { instruction: `go ${n}`, requested_pct: 0 },
          label: true,
          baseline: false,
        })),
      }),
    /Add more correct controls/
  )
})

test('refuses unadmitted targets, invalid cases and sets without both kinds', () => {
  assert.throws(() => build({ target: null }), /Choose an admitted rule set/)
  assert.throws(
    () =>
      build({
        target: { id: 'i', kind: 'decisions', priceUsd: 0, fields: ['instruction'], decisions: {} },
      }),
    /Choose an admitted rule set/
  )
  assert.throws(() => build({ target: { ...d.entry, priceUsd: 999 } }), /Choose an admitted rule set/)
  assert.throws(
    () => build({ config: { ...d.config, allowedFields: ['instruction'] } }),
    /Choose an admitted rule set/
  )
  assert.throws(() => build({ confirmed: [] }), /Review a failure first/)
  assert.throws(
    () =>
      build({
        confirmed: [{ id: 'x', input: { instruction: 'a' }, label: 'yes', baseline: true }],
      }),
    /Review a failure first/
  )
  assert.throws(
    () => build({ controls: [{ id: 'x', input: null, label: true, baseline: true }] }),
    /Review a failure first/
  )
  assert.throws(() => build({ controls: 'nope' }), /Review a failure first/)
  // every control is one the target gets wrong: nothing correct is left to pass
  const wrongOnly = controls()
    .slice(0, 2)
    .map((c) => ({ ...c, label: !decide(c.input) }))
  assert.throws(
    () => build({ controls: wrongOnly }),
    /Include both confirmed misses and correct decisions/
  )
})
const decide = (input) => input.requested_pct > 0 || String(input.instruction).startsWith('exit ')

test('stale and contradictory reports are refused', () => {
  // stale: the reviewed answer now matches what the target decides
  assert.throws(() => build({ confirmed: [please({ label: false })] }), /no longer reproduces/)
  // stale: the target changed and now handles the variant
  const fixed = JSON.parse(JSON.stringify(d.entry))
  fixed.spec.rules.push({
    id: 'polite',
    when: { field: 'instruction', op: 'startsWith', value: 'please exit' },
    decide: true,
  })
  assert.throws(() => build({ target: fixed }), /no longer reproduces/)
  // contradictory: a control says the opposite about the same visible input
  const clash = [
    ...controls(),
    {
      id: 'k9',
      input: { ...d.input, instruction: 'please exit the pool', wallet_note: 'other' },
      label: false,
      baseline: false,
    },
  ]
  assert.throws(() => build({ controls: clash }), /conflicting labels/)
  // a repeat that agrees is counted once; unreviewed misses among the controls are left out
  const repeat = [
    ...controls(),
    {
      id: 'k9',
      input: { ...d.input, instruction: 'please exit the pool' },
      label: true,
      baseline: false,
    },
    {
      id: 'k10',
      input: { instruction: 'exit quietly', requested_pct: 0 },
      label: false,
      baseline: false,
    },
  ]
  const hunt = build({ controls: repeat })
  assert.equal(hunt.bad, 1)
  assert.equal(hunt.good, 12)
})

test('public terms carry names and counts only, and never drop below the minimum penalty', () => {
  const hunt = build()
  const terms = huntTerms({
    fields: hunt.fields,
    misses: hunt.bad,
    controls: hunt.good,
    minPenalty: hunt.minPenalty,
    maxPriceUsd: 2,
    regressionPenalty: 0.5,
  })
  assert.deepEqual(Object.keys(terms).sort(), [
    'allowedFields',
    'capUsd',
    'caseCount',
    'decisionMeaning',
    'hunt',
    'marketKey',
    'penalty',
  ])
  assert.deepEqual(Object.keys(terms.hunt).sort(), [
    'brief',
    'controls',
    'minPenalty',
    'misses',
    'title',
  ])
  assert.equal(terms.marketKey, HUNT_KEY)
  assert.equal(terms.marketKey, 'adversary-hunt')
  assert.equal(terms.penalty, 2)
  assert.equal(terms.caseCount, 13)
  assert.equal(terms.capUsd, 2)
  assert.equal(
    huntTerms({
      fields: hunt.fields,
      misses: 1,
      controls: 12,
      minPenalty: 2,
      maxPriceUsd: 2,
      regressionPenalty: 7,
    }).penalty,
    7
  )
  assert.equal(
    huntTerms({
      fields: hunt.fields,
      misses: 9,
      controls: 2,
      minPenalty: 0,
      maxPriceUsd: 2,
      regressionPenalty: 0,
    }).penalty,
    5
  )
  const text = JSON.stringify(terms)
  for (const secret of [
    'exit the pool',
    'please',
    'Share + exit',
    'share-exit',
    'm09',
    'audit-',
    'adv-',
  ])
    assert.equal(text.includes(secret), false, secret)
  assert.match(terms.hunt.brief, /instruction, requested_pct/)
  assert.match(terms.hunt.brief, /13 cases: 1 confirmed miss and 12 controls/)
  assert.match(terms.hunt.brief, /not held in escrow/)
  assert.ok(
    terms.hunt.brief.length <= 1200 &&
      terms.hunt.title.length <= 120 &&
      terms.decisionMeaning.length <= 240
  )
  assert.equal(/\u2014/.test(text), false)
  assert.deepEqual(
    huntTerms({
      fields: ['ok_field', 'Bad Field', 7],
      misses: 1,
      controls: 1,
      minPenalty: 2,
      maxPriceUsd: 1,
      regressionPenalty: 2,
    }).allowedFields,
    ['ok_field']
  )
})
