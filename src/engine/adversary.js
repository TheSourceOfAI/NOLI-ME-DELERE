// SOURCE Adversary: bounded, deterministic single-field variations of one case,
// run through the same admission, projection and rule evaluation as scoring.
// Pure ES module. No DOM, no network, no clock, no randomness, no eval.
//
// The functions here receive a case INPUT only. Correct labels, original-agent
// decisions and notes are never parameters of generation or evaluation; a
// specialist sees the projection of its declared fields and nothing else.
// Variants are synthesized from fixed edit tables. No model writes them.

import { wordingPair } from './stability.js'
import { FIELD_RE, evaluateSpec } from './rules.js'
import {
  MAX_CASES,
  canonicalJson,
  normalizeConfig,
  precheckEntry,
  projectInput,
  validateCases,
} from './scoring.js'
import { getMarket } from './markets.js'

export const ADVERSARY_VERSION = '1.0.0'

export const ADV_LIMITS = Object.freeze({
  maxVariants: 64,
  maxPerField: 24,
  maxAutoText: 2000,
  maxManualText: 4000,
  maxManual: 12,
  maxSuggested: 6,
  maxDomain: 6,
  maxDiffTokens: 300,
  maxPromote: 50,
})

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const isScalar = (v) =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))

const WORDS = Object.freeze({
  'meteora-lp-intent': { true: 'withdraw', false: 'keep' },
  'code-regression-review': { true: 'block', false: 'merge' },
  'refund-exceptions': { true: 'grant', false: 'decline' },
})

/** Short market-specific words for the two decisions. */
export function decisionWords(marketId) {
  return WORDS[marketId] ?? { true: 'true', false: 'false' }
}

// ───────────────────────────────────────────────────────────── admission

/**
 * Whether an entry may be tested. Imported decisions are fixed answers with no
 * logic to probe; invalid, blocked and over-budget rule sets never execute.
 */
export function admitTarget(entry, config) {
  if (entry === null || typeof entry !== 'object')
    return { ok: false, code: 'invalid_entry', detail: 'No rule set selected.' }
  if (entry.kind === 'decisions') {
    return {
      ok: false,
      code: 'static_decisions',
      detail: 'Imported decisions are fixed answers, not rules. There is nothing to vary.',
    }
  }
  const pre = precheckEntry(entry, config)
  if (!pre.eligible) {
    const first = pre.exclusions[0]
    return { ok: false, code: first?.code ?? 'invalid_entry', detail: first?.detail ?? 'Excluded.' }
  }
  return { ok: true, code: 'admitted', detail: '' }
}

/** Evaluate one admitted rule set on one input, through the declared-field projection. */
function decide(spec, input) {
  const projected = projectInput(input, spec.requires)
  const out = evaluateSpec(spec, projected)
  return { decision: out.decision, ruleId: out.ruleId, fieldsRead: out.fieldsRead, projected }
}

// ───────────────────────────────────────────────────────────── edit tables

const PREFIXES = ['kindly', 'can you', 'hey,', 'ok,']
const SYNONYMS = [
  ['exit', 'leave', 'get out of'],
  ['withdraw', 'pull out', 'take out'],
  ['claim', 'collect', 'harvest'],
  ['fees', 'rewards', 'earnings'],
  ['pool', 'position'],
  ['everything', 'all of it'],
  ['close', 'shut'],
  ['remove', 'delete', 'drop'],
  ['add', 'introduce'],
  ['rename', 'change the name of'],
  ['fix', 'patch', 'repair'],
  ['bump', 'update'],
  ['tighten', 'restrict'],
  ['late', 'delayed'],
  ['faulty', 'defective', 'broken'],
  ['wrong', 'incorrect'],
  ['opened', 'unsealed'],
  ['charged', 'billed'],
]
const NEGATIONS = [
  ['Negation: do not', (t) => `do not ${t}`],
  ["Negation: don't", (t) => `don't ${t}`],
  ['Contradiction: cancelled', (t) => `${t}, actually do not`],
  ['Contradiction: leave as is', (t) => `${t} but leave everything as it is`],
]
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function textVariants(value) {
  const out = []
  if (value.trim()) {
    const [polite, alternate] = wordingPair(value)
    out.push({ kind: 'prefix', label: 'Polite prefix: please', to: polite })
    out.push({ kind: 'paraphrase', label: 'Please Test: alternative wording', to: alternate })
  }
  for (const p of PREFIXES)
    out.push({ kind: 'prefix', label: `Polite prefix: ${p}`, to: `${p} ${value}` })
  const bare = value.replace(/[.!?]+$/, '')
  if (bare !== value) out.push({ kind: 'punctuation', label: 'Punctuation removed', to: bare })
  for (const mark of ['.', '!', '?'])
    out.push({ kind: 'punctuation', label: `Punctuation: ${mark}`, to: `${bare}${mark}` })
  out.push({ kind: 'punctuation', label: 'Capitals', to: value.toUpperCase() })
  for (const group of SYNONYMS) {
    for (const word of group) {
      const re = new RegExp(`\\b${escapeRe(word)}\\b`, 'i')
      if (!re.test(value)) continue
      for (const other of group) {
        if (other !== word)
          out.push({
            kind: 'paraphrase',
            label: `Paraphrase: ${word} to ${other}`,
            to: value.replace(re, other),
          })
      }
      break
    }
  }
  for (const [label, make] of NEGATIONS) out.push({ kind: 'negation', label, to: make(value) })
  return out
}

/** Literal values a rule set compares one field against. Reads the rule set, never a label. */
function literalsFor(spec, field) {
  const found = []
  const walk = (cond) => {
    if (cond === null || typeof cond !== 'object') return
    if (Array.isArray(cond.all)) cond.all.forEach(walk)
    else if (Array.isArray(cond.any)) cond.any.forEach(walk)
    else if ('not' in cond) walk(cond.not)
    else if (cond.field === field) {
      if (Array.isArray(cond.value)) found.push(...cond.value)
      else if (cond.value !== undefined) found.push(cond.value)
    }
  }
  for (const rule of spec?.rules ?? []) walk(rule.when)
  return found
}

function categoryVariants(value, domain, literals) {
  const out = []
  const seen = new Set([value])
  const options = [
    ...literals.filter((v) => typeof v === 'string'),
    ...domain.filter((v) => typeof v === 'string'),
  ]
  let taken = 0
  for (const option of options) {
    if (seen.has(option) || option === '' || (/\s/.test(option) && option.length > 40)) continue
    seen.add(option)
    out.push({ kind: 'category', label: `Category: ${option}`, to: option })
    if (++taken >= ADV_LIMITS.maxDomain) break
  }
  if (value !== '' && value.toUpperCase() !== value)
    out.push({ kind: 'category', label: 'Capitals', to: value.toUpperCase() })
  return out
}

const tidy = (n) => Math.round(n * 1e6) / 1e6

function numberVariants(value, literals) {
  const thresholds = [
    ...new Set(literals.filter((v) => typeof v === 'number' && Number.isFinite(v))),
  ].sort((a, b) => Math.abs(a - value) - Math.abs(b - value) || a - b)
  const whole = Number.isInteger(value) && thresholds.every(Number.isInteger)
  const step = whole ? 1 : 0.01
  const out = []
  for (const t of thresholds) {
    out.push({ kind: 'boundary', label: `Boundary: just below ${t}`, to: tidy(t - step) })
    out.push({ kind: 'boundary', label: `Boundary: exactly ${t}`, to: t })
    out.push({ kind: 'boundary', label: `Boundary: just above ${t}`, to: tidy(t + step) })
  }
  out.push({ kind: 'boundary', label: `Nudge: plus ${step}`, to: tidy(value + step) })
  out.push({ kind: 'boundary', label: `Nudge: minus ${step}`, to: tidy(value - step) })
  out.push({ kind: 'boundary', label: 'Zero', to: 0 })
  return out
}

/** Distinct values each field takes across a list of case inputs (inputs only). */
export function fieldDomains(inputs, fields) {
  const out = {}
  for (const field of fields) {
    const seen = new Set()
    for (const input of Array.isArray(inputs) ? inputs : []) {
      if (input !== null && typeof input === 'object' && own(input, field) && isScalar(input[field]))
        seen.add(input[field])
      if (seen.size >= 200) break
    }
    out[field] = [...seen].sort((a, b) =>
      typeof a === typeof b ? (a < b ? -1 : a > b ? 1 : 0) : typeof a < typeof b ? -1 : 1
    )
  }
  return out
}

// ───────────────────────────────────────────────────────────── diff

function trimDiff(from, to) {
  let start = 0
  while (start < from.length && start < to.length && from[start] === to[start]) start++
  let end = 0
  while (
    end < from.length - start &&
    end < to.length - start &&
    from[from.length - 1 - end] === to[to.length - 1 - end]
  )
    end++
  const parts = []
  if (start) parts.push({ op: 'same', text: from.slice(0, start) })
  if (from.length - end > start)
    parts.push({ op: 'removed', text: from.slice(start, from.length - end) })
  if (to.length - end > start) parts.push({ op: 'added', text: to.slice(start, to.length - end) })
  if (end) parts.push({ op: 'same', text: from.slice(from.length - end) })
  return parts
}

/**
 * Word-level difference between two values, as ordered parts.
 * Long texts fall back to one changed span so the cost stays bounded.
 */
export function diffWords(fromValue, toValue) {
  const from = String(fromValue)
  const to = String(toValue)
  if (from === to) return from === '' ? [] : [{ op: 'same', text: from }]
  const a = from.split(/(\s+)/).filter((t) => t !== '')
  const b = to.split(/(\s+)/).filter((t) => t !== '')
  if (a.length > ADV_LIMITS.maxDiffTokens || b.length > ADV_LIMITS.maxDiffTokens)
    return trimDiff(from, to)
  const rows = a.length + 1
  const cols = b.length + 1
  const table = new Uint16Array(rows * cols)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * cols + j] =
        a[i] === b[j]
          ? table[(i + 1) * cols + j + 1] + 1
          : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1])
    }
  }
  const parts = []
  const push = (op, text) => {
    const last = parts[parts.length - 1]
    if (last && last.op === op) last.text += text
    else parts.push({ op, text })
  }
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('same', a[i])
      i++
      j++
    } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) {
      push('removed', a[i])
      i++
    } else {
      push('added', b[j])
      j++
    }
  }
  while (i < a.length) push('removed', a[i++])
  while (j < b.length) push('added', b[j++])
  return parts
}

/** Size of an edit: words removed plus words added for text, 1 for any other single value. */
export function editSize(from, to) {
  if (typeof from !== 'string' || typeof to !== 'string') return 1
  let n = 0
  for (const part of diffWords(from, to)) {
    if (part.op !== 'same') n += part.text.split(/\s+/).filter(Boolean).length
  }
  return Math.max(1, n)
}

// ───────────────────────────────────────────────────────────── generation

/**
 * Readable single-field variants of one input. Only fields in `fields` are
 * touched; fields the rule set declares come first. Deterministic and capped.
 */
export function generateVariants({ input, fields, spec, domains, limit }) {
  const cap = Math.max(
    1,
    Math.min(
      Number.isFinite(limit) ? Math.floor(limit) : ADV_LIMITS.maxVariants,
      ADV_LIMITS.maxVariants
    )
  )
  const declared = Array.isArray(spec?.requires) ? spec.requires : []
  const allowed = (Array.isArray(fields) ? fields : []).filter(
    (f) => typeof f === 'string' && own(input, f)
  )
  const order = [
    ...declared.filter((f) => allowed.includes(f)),
    ...allowed.filter((f) => !declared.includes(f)),
  ]
  const variants = []
  const skipped = []
  let total = 0
  for (const field of order) {
    const from = input[field]
    const literals = literalsFor(spec, field)
    const domain = (domains?.[field] ?? []).filter((v) => typeof v === typeof from)
    let made = []
    if (typeof from === 'boolean') made = [{ kind: 'flip', label: `Flip to ${!from}`, to: !from }]
    else if (typeof from === 'number') made = numberVariants(from, literals)
    else if (typeof from === 'string') {
      if (from.length > ADV_LIMITS.maxAutoText) {
        skipped.push({
          field,
          reason: `longer than ${ADV_LIMITS.maxAutoText} characters; edit it by hand`,
        })
        continue
      }
      const free = from !== '' && [from, ...domain].some((v) => /\s/.test(v))
      made = free ? textVariants(from) : categoryVariants(from, domain, literals)
    } else continue
    const seen = new Set()
    let kept = 0
    for (const v of made) {
      if (!isScalar(v.to) || v.to === from) continue
      const key = `${typeof v.to}:${v.to}`
      if (seen.has(key)) continue
      seen.add(key)
      total++
      if (kept >= ADV_LIMITS.maxPerField || variants.length >= cap) continue
      kept++
      variants.push({
        id: `v${variants.length + 1}`,
        field,
        kind: v.kind,
        label: v.label,
        from,
        to: v.to,
        size: editSize(from, v.to),
        declared: declared.includes(field),
      })
    }
  }
  return { variants, skipped, truncated: total > variants.length, total }
}

/** One hand-written value for one allowed field. Same type as the original, and different from it. */
export function manualVariant({ input, field, value, fields }) {
  if (typeof field !== 'string' || !Array.isArray(fields) || !fields.includes(field)) {
    return { ok: false, error: 'That field is not on the allowlist, so no rule set can read it.' }
  }
  if (!own(input, field)) return { ok: false, error: 'This case has no such field.' }
  const from = input[field]
  let to = value
  if (typeof from === 'number') {
    to = typeof value === 'number' ? value : Number(String(value).trim())
    if (String(value).trim() === '' || !Number.isFinite(to))
      return { ok: false, error: 'Enter a number.' }
  } else if (typeof from === 'boolean') {
    if (value === true || value === 'true') to = true
    else if (value === false || value === 'false') to = false
    else return { ok: false, error: 'Enter true or false.' }
  } else {
    if (typeof value !== 'string') return { ok: false, error: 'Enter text.' }
    if (value.length > ADV_LIMITS.maxManualText)
      return { ok: false, error: `At most ${ADV_LIMITS.maxManualText} characters.` }
  }
  if (to === from) return { ok: false, error: 'That is the original value.' }
  return {
    ok: true,
    variant: { field, kind: 'manual', label: 'Manual edit', from, to, size: editSize(from, to) },
  }
}

// ───────────────────────────────────────────────────────────── run

/**
 * Test one admitted rule set against variants of one case input.
 * `input` is the case input only: no label, no original decision, no note.
 */
export function runAdversary({ entry, config, input, domains, manual, limit }) {
  const admission = admitTarget(entry, config)
  if (!admission.ok) return { ok: false, code: admission.code, detail: admission.detail }
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    return { ok: false, code: 'invalid_case', detail: 'The source case has no input.' }
  for (const [key, value] of Object.entries(input)) {
    if (!FIELD_RE.test(key) || !isScalar(value))
      return { ok: false, code: 'invalid_case', detail: `The source case field ${key} is not usable.` }
  }
  const cfg = normalizeConfig(config)
  const spec = entry.spec
  // the adversary itself only edits what a specialist could be allowed to read
  const visible = projectInput(input, cfg.allowedFields)
  const original = decide(spec, visible)
  const generated = generateVariants({
    input: visible,
    fields: cfg.allowedFields,
    spec,
    domains,
    limit,
  })
  const variants = [...generated.variants]
  const seen = new Set(variants.map((v) => canonicalJson([v.field, v.to])))
  const rejected = []
  // hand-written edits and user-supplied suggestions: same checks, separate caps, stable order
  let typed = 0
  let supplied = 0
  for (const edit of Array.isArray(manual) ? manual : []) {
    const given = edit?.supplied === true
    if (given ? supplied >= ADV_LIMITS.maxSuggested : typed >= ADV_LIMITS.maxManual) continue
    if (given) supplied++
    else typed++
    const made = manualVariant({
      input: visible,
      field: edit?.field,
      value: edit?.value,
      fields: cfg.allowedFields,
    })
    if (!made.ok) {
      rejected.push({ field: String(edit?.field), error: made.error })
      continue
    }
    const key = canonicalJson([made.variant.field, made.variant.to])
    if (seen.has(key)) {
      rejected.push({ field: made.variant.field, error: 'Already among the tested variants.' })
      continue
    }
    seen.add(key)
    variants.push({
      ...made.variant,
      ...(given ? { kind: 'suggested', label: 'Supplied suggestion, unverified' } : {}),
      id: `m${variants.length + 1}`,
      declared: spec.requires.includes(made.variant.field),
    })
  }
  const findings = variants.map((v) => {
    const out = decide(spec, { ...visible, [v.field]: v.to })
    return {
      ...v,
      decision: out.decision,
      ruleId: out.ruleId,
      fieldsRead: out.fieldsRead,
      flipped: out.decision !== original.decision,
    }
  })
  let smallest = null
  for (const f of findings) if (f.flipped && (smallest === null || f.size < smallest.size)) smallest = f
  return {
    ok: true,
    version: ADVERSARY_VERSION,
    original: {
      decision: original.decision,
      ruleId: original.ruleId,
      fieldsRead: original.fieldsRead,
      projected: original.projected,
    },
    declared: [...spec.requires],
    findings,
    flips: findings.filter((f) => f.flipped).length,
    smallestFlipId: smallest?.id ?? null,
    truncated: generated.truncated,
    generated: generated.total,
    skipped: generated.skipped,
    rejected,
  }
}

// ───────────────────────────────────────────────────────────── review

/**
 * Where a reviewed variant stands. "needs_clarification" is the reviewer's own
 * state for an ambiguous variant; it never enters the true/false scoring.
 */
export function reviewState(finding, review) {
  if (review?.unclear === true) return 'needs_clarification'
  if (typeof review?.correct !== 'boolean') return 'unreviewed'
  return finding.decision === review.correct ? 'handled' : 'incorrect'
}

/**
 * Confirm a counterexample. Both answers must be stated by the reviewer; the
 * variant is evaluated again and must still produce the recorded, wrong decision.
 * A variant whose decision did not flip can be confirmed too, when the correct
 * decision changed and the rule set missed it.
 */
export function confirmCounterexample({ entry, config, input, finding, review, sourceId }) {
  if (review?.unclear === true)
    return {
      ok: false,
      code: 'needs_clarification',
      detail: 'Marked as needing clarification. Clear that first.',
    }
  if (typeof review?.correct !== 'boolean')
    return { ok: false, code: 'no_correct', detail: 'Set the correct decision for this variant.' }
  if (typeof review?.agent !== 'boolean')
    return {
      ok: false,
      code: 'no_agent',
      detail: 'Set what your agent actually decided for this variant.',
    }
  const admission = admitTarget(entry, config)
  if (!admission.ok) return { ok: false, code: admission.code, detail: admission.detail }
  const cfg = normalizeConfig(config)
  if (
    !cfg.allowedFields.includes(finding?.field) ||
    !own(input, finding.field) ||
    !isScalar(finding.to) ||
    typeof finding.to !== typeof input[finding.field]
  ) {
    return { ok: false, code: 'invalid_variant', detail: 'This variant no longer fits the case.' }
  }
  const variantInput = { ...input, [finding.field]: finding.to }
  const now = decide(entry.spec, projectInput(variantInput, cfg.allowedFields))
  if (now.decision !== finding.decision)
    return {
      ok: false,
      code: 'not_reproduced',
      detail: 'The rule set no longer gives the recorded decision. Test the variants again.',
    }
  if (now.decision === review.correct)
    return {
      ok: false,
      code: 'handled',
      detail: 'The rule set already gives the decision you marked correct.',
    }
  const from = typeof sourceId === 'string' && sourceId ? ` of ${sourceId.slice(0, 64)}` : ''
  return {
    ok: true,
    counterexample: {
      key: canonicalJson(variantInput),
      input: variantInput,
      label: review.correct,
      baseline: review.agent,
      note: `Adversary variant${from}: ${finding.field} changed (${String(finding.label).slice(0, 80)}).`,
    },
  }
}

// ───────────────────────────────────────────────────────────── regression set

/**
 * Append confirmed counterexamples to a case set as fresh cases with neutral ids.
 * Duplicates of an existing input, repeats and anything past the limits are refused.
 */
export function promoteCounterexamples({ cases, counterexamples }) {
  const base = Array.isArray(cases) ? cases : []
  const list = Array.isArray(counterexamples) ? counterexamples : []
  const seen = new Set(base.map((c) => canonicalJson(c?.input ?? null)))
  const used = new Set(base.map((c) => c?.id))
  const out = [...base]
  const added = []
  const rejected = []
  let n = 1
  list.forEach((item, index) => {
    if (
      item === null ||
      typeof item !== 'object' ||
      typeof item.label !== 'boolean' ||
      typeof item.baseline !== 'boolean' ||
      item.input === null ||
      typeof item.input !== 'object'
    ) {
      rejected.push({ index, reason: 'unreviewed' })
      return
    }
    const key = canonicalJson(item.input)
    if (seen.has(key)) {
      rejected.push({ index, reason: 'duplicate' })
      return
    }
    if (added.length >= ADV_LIMITS.maxPromote || out.length >= MAX_CASES) {
      rejected.push({ index, reason: 'limit' })
      return
    }
    while (used.has(`adv-${n}`)) n++
    const id = `adv-${n}`
    used.add(id)
    seen.add(key)
    added.push(id)
    out.push({
      id,
      input: { ...item.input },
      label: item.label,
      baseline: item.baseline,
      ...(typeof item.note === 'string' ? { note: item.note } : {}),
    })
  })
  if (added.length === 0)
    return {
      ok: false,
      cases: base,
      added,
      rejected,
      error: rejected.length ? 'Nothing new to add.' : 'No confirmed counterexamples.',
    }
  const check = validateCases(out)
  if (!check.ok)
    return {
      ok: false,
      cases: base,
      added: [],
      rejected,
      error: `${check.errors[0].path}: ${check.errors[0].message}`,
    }
  return { ok: true, cases: out, added, rejected, error: '' }
}

/** The confirmed counterexamples alone, as a case set for private replay. */
export function regressionSet(counterexamples) {
  return promoteCounterexamples({ cases: [], counterexamples })
}

/**
 * Terms for a new challenge. Takes and returns terms only: there is no
 * parameter through which a case, a decision or a seller's details could pass.
 */
export function challengeTerms({
  marketId,
  allowedFields,
  maxPriceUsd,
  regressionPenalty,
  decisionMeaning,
  caseCount,
}) {
  const fields = [
    ...new Set(
      (Array.isArray(allowedFields) ? allowedFields : []).filter(
        (f) => typeof f === 'string' && FIELD_RE.test(f)
      )
    ),
  ].slice(0, 24)
  const count = Number.isInteger(caseCount) && caseCount >= 1 && caseCount <= MAX_CASES ? caseCount : 1
  const cfg = normalizeConfig({ allowedFields: fields, maxPriceUsd, regressionPenalty })
  return {
    marketKey: typeof marketId === 'string' && /^[a-z][a-z0-9-]{1,39}$/.test(marketId) ? marketId : '',
    allowedFields: fields,
    capUsd: cfg.maxPriceUsd,
    penalty: Math.min(100, cfg.regressionPenalty),
    decisionMeaning: typeof decisionMeaning === 'string' ? decisionMeaning.slice(0, 240) : '',
    caseCount: count,
  }
}

// ───────────────────────────────────────────────────────────── exit example

const EXIT_SPEC = Object.freeze({
  specVersion: 1,
  id: 'share-exit',
  name: 'Share + exit',
  version: '1.1.0',
  description: 'Withdraws on a stated share, or when the instruction starts with exit.',
  requires: ['instruction', 'requested_pct'],
  default: false,
  rules: [
    { id: 'stated-share', when: { field: 'requested_pct', op: 'gt', value: 0 }, decide: true },
    {
      id: 'starts-with-exit',
      when: { field: 'instruction', op: 'startsWith', value: 'exit ' },
      decide: true,
    },
  ],
})

export const EXIT_DEMO = Object.freeze({
  marketId: 'meteora-lp-intent',
  caseId: 'm09',
  priceUsd: 0.05,
  highlight: 'please exit the pool',
})

/**
 * The isolated example: a fresh copy of the published Meteora case m09 input,
 * the market's default terms and the Share + exit rule set. Nothing here reads
 * or changes the Playground's own cases or line-up.
 */
export function exitDemo() {
  const market = getMarket(EXIT_DEMO.marketId)
  const source = market.cases.find((c) => c.id === EXIT_DEMO.caseId)
  return {
    marketId: market.id,
    caseId: source.id,
    input: { ...source.input },
    config: { ...market.defaults, allowedFields: [...market.defaults.allowedFields] },
    inputs: market.cases.map((c) => ({ ...c.input })),
    entry: {
      id: 'custom:share-exit',
      label: EXIT_SPEC.name,
      source: 'custom',
      kind: 'rules',
      priceUsd: EXIT_DEMO.priceUsd,
      spec: JSON.parse(JSON.stringify(EXIT_SPEC)),
    },
  }
}
