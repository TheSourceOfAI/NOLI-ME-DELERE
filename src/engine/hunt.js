// SOURCE Adversary, failure hunt: turn one target rule set's decisions into a
// separate binary market. Sellers predict whether the target is WRONG on an
// input, not what its decision should be. Pure ESM: no DOM, network, clock or
// randomness. The private set stays with the buyer; the public hand-off takes
// field names and counts only, never an input value, a rule, a note or a seller.
import {
  precheckEntry,
  projectInput,
  validateCases,
  canonicalJson,
  normalizeConfig,
  MAX_CASES,
} from './scoring.js'
import { evaluateSpec, FIELD_RE } from './rules.js'

export const HUNT_KEY = 'adversary-hunt'
export const HUNT_MEANING = 'true = flag this input as a miss of the audited rule, false = pass it'

/**
 * Build the private detector set.
 * `confirmed`: reviewed cases the target must still get wrong (label = the correct decision).
 * `controls`: the buyer's labelled cases; only the ones the target gets right are kept.
 * Each case carries the target's declared fields only, a label that says "this is a miss",
 * and an inert baseline of false. Rows are ordered by their visible input alone and given
 * neutral ids, so neither the id nor the position tells a miss from a control.
 */
export function huntSet({ target, config, controls, confirmed }) {
  if (!target || target.kind === 'decisions' || !precheckEntry(target, config).eligible)
    throw Error('Choose an admitted rule set.')
  if (
    !Array.isArray(confirmed) ||
    !confirmed.length ||
    !validateCases(confirmed).ok ||
    !validateCases(controls).ok
  )
    throw Error('Review a failure first.')
  const fields = target.spec.requires.slice()
  if (!fields.length) throw Error('The target must use at least one input field.')
  const seen = new Map()
  function add(row, needMiss) {
    const input = projectInput(row.input, fields)
    const k = canonicalJson(input)
    const miss = evaluateSpec(target.spec, input).decision !== row.label
    if (needMiss && !miss) throw Error('A reviewed failure no longer reproduces.')
    if (seen.has(k) && seen.get(k).miss !== miss)
      throw Error('The same visible input has conflicting labels.')
    if (!seen.has(k)) seen.set(k, { input, miss, reviewed: needMiss })
  }
  for (const x of confirmed) add(x, true)
  for (const x of controls) add(x, false)
  let good = 0
  let bad = 0
  const cases = []
  // order by the public input only: insertion order would put every reviewed miss first
  const keys = [...seen.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  for (const k of keys) {
    const data = seen.get(k)
    // an unreviewed miss among the controls is not a confirmed failure; it is left out
    if (!data.reviewed && data.miss) continue
    if (data.miss) bad++
    else good++
    cases.push({
      id: 'audit-' + (cases.length + 1),
      input: data.input,
      baseline: false,
      label: data.miss,
    })
  }
  if (!bad || !good || cases.length > MAX_CASES)
    throw Error('Include both confirmed misses and correct decisions within the case limit.')
  // flagging everything scores bad - good * penalty; this keeps that below zero
  const minPenalty = Math.max(2, Math.floor(bad / good) + 1)
  if (minPenalty > 100) throw Error('Add more correct controls to penalise flagging every input.')
  return { cases, fields, good, bad, minPenalty }
}

const count = (n) => (Number.isInteger(n) && n >= 1 && n <= MAX_CASES ? n : 1)

/**
 * Public terms for a new, separate challenge. Takes field names and numbers only:
 * there is no parameter through which a case, a label, a rule or a seller could pass.
 */
export function huntTerms({ fields, misses, controls, minPenalty, maxPriceUsd, regressionPenalty }) {
  const names = [
    ...new Set(
      (Array.isArray(fields) ? fields : []).filter((f) => typeof f === 'string' && FIELD_RE.test(f))
    ),
  ].slice(0, 24)
  const bad = count(misses)
  const good = count(controls)
  const floor = Math.min(
    100,
    Math.max(2, Math.floor(bad / good) + 1, Number.isFinite(minPenalty) ? minPenalty : 0)
  )
  const cfg = normalizeConfig({ allowedFields: names, maxPriceUsd, regressionPenalty })
  const total = bad + good
  const brief =
    'Detector competition. The buyer holds private inputs to an existing decision rule. Some are confirmed misses, where that rule decides wrongly. ' +
    'The others are controls it handles correctly. Write a rule set that reads only these input fields: ' +
    names.join(', ') +
    '. ' +
    'Return true to flag an input as a miss, false to pass it. The baseline passes every input (always false). ' +
    `The private set holds ${total} cases: ${bad} confirmed ${bad === 1 ? 'miss' : 'misses'} and ${good} ${good === 1 ? 'control' : 'controls'}. ` +
    'Each miss you flag scores +1. Each control you flag is a false alarm and costs the regression penalty in these terms, which is set so that flagging everything loses. ' +
    'Your price must be at or under the cap. Any reward is the price of the winning bid, paid by the buyer after approval. It is not held in escrow and it is not a promise to pay.'
  return {
    marketKey: HUNT_KEY,
    allowedFields: names,
    capUsd: cfg.maxPriceUsd,
    penalty: Math.min(100, Math.max(floor, cfg.regressionPenalty)),
    decisionMeaning: HUNT_MEANING,
    caseCount: total,
    hunt: {
      title: 'Failure hunt: flag the inputs a decision rule gets wrong',
      brief,
      minPenalty: floor,
      misses: bad,
      controls: good,
    },
  }
}
