// SOURCE scoring: compares competing entries against a buyer's labelled cases.
// Pure ES module. Deterministic: same inputs, same result, byte for byte.
//
//   score = fixes − regressionPenalty × newErrors
//
// The correct label is only ever compared with a decision after the entry has
// produced it. Entries receive a projection of the case input and nothing else.

import { ENGINE_VERSION, FIELD_RE, evaluateSpec, validateSpec } from './rules.js'

export const REPORT_VERSION = 1
export const MAX_CASES = 5000

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isScalar = (v) =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
const round2 = (n) => Math.round(n * 100) / 100

/** Copy only the named fields. The result shares nothing with the case. */
export function projectInput(input, fields) {
  const out = {}
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(input, field)) out[field] = input[field]
  }
  return out
}

/** Validate a labelled case set. Returns problems; never throws. */
export function validateCases(cases) {
  const errors = []
  if (!Array.isArray(cases))
    return { ok: false, errors: [{ path: '$', message: 'cases must be a list' }] }
  if (cases.length > MAX_CASES) errors.push({ path: '$', message: `at most ${MAX_CASES} cases` })
  const seen = new Set()
  cases.forEach((c, i) => {
    const path = `$[${i}]`
    if (!isObject(c)) {
      errors.push({ path, message: 'case must be an object' })
      return
    }
    if (typeof c.id !== 'string' || c.id.length < 1 || c.id.length > 64) {
      errors.push({ path: `${path}.id`, message: 'id: 1-64 characters' })
    } else if (seen.has(c.id)) {
      errors.push({ path: `${path}.id`, message: `duplicate id "${c.id}"` })
    } else seen.add(c.id)
    if (!isObject(c.input)) errors.push({ path: `${path}.input`, message: 'input must be an object' })
    else {
      for (const [key, value] of Object.entries(c.input)) {
        if (!FIELD_RE.test(key))
          errors.push({ path: `${path}.input.${key}`, message: 'invalid field name' })
        if (!isScalar(value))
          errors.push({
            path: `${path}.input.${key}`,
            message: 'value must be text, number or true/false',
          })
      }
    }
    if (typeof c.label !== 'boolean')
      errors.push({ path: `${path}.label`, message: 'label must be true or false' })
    if (typeof c.baseline !== 'boolean')
      errors.push({ path: `${path}.baseline`, message: 'baseline must be true or false' })
    if (c.note !== undefined && typeof c.note !== 'string')
      errors.push({ path: `${path}.note`, message: 'note must be text' })
  })
  return { ok: errors.length === 0, errors }
}

export function normalizeConfig(config) {
  const allowedFields = [
    ...new Set((config?.allowedFields ?? []).filter((f) => typeof f === 'string')),
  ].sort()
  const maxPriceUsd =
    Number.isFinite(config?.maxPriceUsd) && config.maxPriceUsd >= 0 ? round2(config.maxPriceUsd) : 0
  const regressionPenalty =
    Number.isFinite(config?.regressionPenalty) && config.regressionPenalty >= 0
      ? round2(config.regressionPenalty)
      : 0
  return { allowedFields, maxPriceUsd, regressionPenalty }
}

/**
 * Admission check, run before any entry logic executes.
 * Order: malformed → reads a field outside the allowlist → priced above the cap.
 */
export function precheckEntry(entry, config) {
  const cfg = normalizeConfig(config)
  const exclusions = []
  let fields = []
  if (entry.kind === 'decisions') {
    fields = Array.isArray(entry.fields) ? entry.fields : []
    if (!isObject(entry.decisions))
      exclusions.push({ code: 'invalid_entry', detail: 'no decisions supplied' })
  } else {
    const check = validateSpec(entry.spec)
    if (!check.ok) {
      const first = check.errors[0]
      exclusions.push({
        code: 'invalid_spec',
        detail: `${first.path}: ${first.message}${check.errors.length > 1 ? ` (+${check.errors.length - 1} more)` : ''}`,
      })
    } else fields = entry.spec.requires
  }
  const unmetFields = fields.filter((f) => !cfg.allowedFields.includes(f)).sort()
  if (unmetFields.length) {
    exclusions.push({ code: 'blocked_fields', detail: `needs ${unmetFields.join(', ')}` })
  }
  const price = entry.priceUsd
  if (price !== null && price !== undefined) {
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
      exclusions.push({ code: 'invalid_price', detail: 'price must be a non-negative number' })
    } else if (price > cfg.maxPriceUsd) {
      exclusions.push({
        code: 'over_budget',
        detail: `quoted ${price.toFixed(2)} above cap ${cfg.maxPriceUsd.toFixed(2)}`,
      })
    }
  }
  return {
    eligible: exclusions.length === 0,
    exclusions,
    unmetFields,
    fieldsDeclared: [...fields].sort(),
  }
}

const CRITERIA = ['score', 'regressions', 'price', 'fields', 'id']

function compareEntries(a, b) {
  if (a.score !== b.score) return { order: b.score - a.score, by: 'score' }
  if (a.regressions !== b.regressions)
    return { order: a.regressions - b.regressions, by: 'regressions' }
  const pa = a.priceUsd ?? Infinity
  const pb = b.priceUsd ?? Infinity
  if (pa !== pb) return { order: pa < pb ? -1 : 1, by: 'price' }
  if (a.fieldsDeclared.length !== b.fieldsDeclared.length) {
    return { order: a.fieldsDeclared.length - b.fieldsDeclared.length, by: 'fields' }
  }
  return { order: a.id < b.id ? -1 : a.id > b.id ? 1 : 0, by: 'id' }
}

/**
 * Score every entry against every case.
 * @param {{cases: object[], entries: object[], config: object}} args
 */
export function evaluateChallenge({ cases, entries, config }) {
  const cfg = normalizeConfig(config)
  const caseCheck = validateCases(cases)
  if (!caseCheck.ok) {
    const first = caseCheck.errors[0]
    throw new Error(`Invalid cases — ${first.path}: ${first.message}`)
  }
  const ids = new Set()
  for (const entry of entries) {
    if (typeof entry.id !== 'string' || !entry.id) throw new Error('Every entry needs an id')
    if (ids.has(entry.id)) throw new Error(`Duplicate entry id "${entry.id}"`)
    ids.add(entry.id)
  }

  const baselineCorrect = cases.filter((c) => c.baseline === c.label).length

  const scored = entries.map((entry) => {
    const pre = precheckEntry(entry, cfg)
    const base = {
      id: entry.id,
      label: entry.label ?? entry.id,
      source: entry.source ?? 'custom',
      kind: entry.kind === 'decisions' ? 'decisions' : 'rules',
      version: entry.kind === 'decisions' ? null : (entry.spec?.version ?? null),
      priceUsd: typeof entry.priceUsd === 'number' ? entry.priceUsd : null,
      fieldsDeclared: pre.fieldsDeclared,
      unmetFields: pre.unmetFields,
      exclusions: pre.exclusions,
    }
    if (!pre.eligible) {
      return {
        ...base,
        status: 'excluded',
        fixes: 0,
        regressions: 0,
        stillRight: 0,
        stillWrong: 0,
        score: 0,
        perCase: [],
      }
    }
    // Admission passed: only now does entry logic run, on projected input.
    const perCase = []
    const missing = []
    for (const c of cases) {
      let decision
      let ruleId = null
      let fieldsRead = []
      if (base.kind === 'decisions') {
        decision = entry.decisions[c.id]
        fieldsRead = pre.fieldsDeclared
        if (typeof decision !== 'boolean') {
          missing.push(c.id)
          continue
        }
      } else {
        const visible = projectInput(c.input, entry.spec.requires)
        ;({ decision, ruleId, fieldsRead } = evaluateSpec(entry.spec, visible))
      }
      const wasRight = c.baseline === c.label
      const isRight = decision === c.label
      const outcome = isRight
        ? wasRight
          ? 'still_right'
          : 'fix'
        : wasRight
          ? 'regression'
          : 'still_wrong'
      perCase.push({ caseId: c.id, decision, baseline: c.baseline, outcome, ruleId, fieldsRead })
    }
    if (missing.length) {
      return {
        ...base,
        status: 'excluded',
        exclusions: [
          {
            code: 'missing_decisions',
            detail: `no decision for ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`,
          },
        ],
        fixes: 0,
        regressions: 0,
        stillRight: 0,
        stillWrong: 0,
        score: 0,
        perCase: [],
      }
    }
    const count = (o) => perCase.filter((p) => p.outcome === o).length
    const fixes = count('fix')
    const regressions = count('regression')
    return {
      ...base,
      status: 'scored',
      fixes,
      regressions,
      stillRight: count('still_right'),
      stillWrong: count('still_wrong'),
      score: round2(fixes - cfg.regressionPenalty * regressions),
      perCase,
    }
  })

  const eligible = scored
    .filter((e) => e.status === 'scored')
    .sort((a, b) => compareEntries(a, b).order)
  const tieBreaks = []
  for (let i = 0; i + 1 < eligible.length; i++) {
    const { by } = compareEntries(eligible[i], eligible[i + 1])
    if (by !== 'score')
      tieBreaks.push({
        ahead: eligible[i].id,
        behind: eligible[i + 1].id,
        score: eligible[i].score,
        decidedBy: by,
      })
  }
  const top = eligible[0]
  let verdict = 'winner'
  if (cases.length === 0) verdict = 'no_cases'
  else if (!top) verdict = 'no_eligible_entries'
  else if (top.score <= 0) verdict = 'no_improvement'

  return {
    engineVersion: ENGINE_VERSION,
    config: cfg,
    caseCount: cases.length,
    baseline: { correct: baselineCorrect, errors: cases.length - baselineCorrect },
    entries: scored,
    ranking: eligible.map((e) => e.id),
    tieBreaks,
    tieBreakOrder: CRITERIA,
    verdict,
    winnerId: verdict === 'winner' ? top.id : null,
  }
}

/** JSON with keys sorted at every level: a stable basis for digests. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export async function sha256Hex(text) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * A self-contained report: inputs, entries, settings and the result they
 * produce. Anyone holding the file can re-run it with reproduceReport().
 */
export async function buildReport({ market, cases, entries, config, createdAt, origin }) {
  const result = evaluateChallenge({ cases, entries, config })
  const inputs = { market, config: result.config, cases, entries }
  return {
    reportVersion: REPORT_VERSION,
    engineVersion: ENGINE_VERSION,
    createdAt,
    origin: origin ?? 'playground',
    inputsDigest: await sha256Hex(canonicalJson(inputs)),
    resultDigest: await sha256Hex(canonicalJson(result)),
    ...inputs,
    result,
    notice:
      'Computed locally in the browser. Entries marked user-supplied carry decisions that were imported, not executed here, and are not independently attested.',
  }
}

/** Re-run a report from its own inputs and compare with what it claims. */
export async function reproduceReport(report) {
  const problems = []
  if (!isObject(report) || report.reportVersion !== REPORT_VERSION) {
    return { ok: false, problems: ['not a SOURCE report (reportVersion 1)'] }
  }
  let result
  try {
    result = evaluateChallenge({ cases: report.cases, entries: report.entries, config: report.config })
  } catch (error) {
    return { ok: false, problems: [error instanceof Error ? error.message : 'inputs do not evaluate'] }
  }
  const inputsDigest = await sha256Hex(
    canonicalJson({
      market: report.market,
      config: result.config,
      cases: report.cases,
      entries: report.entries,
    })
  )
  if (inputsDigest !== report.inputsDigest)
    problems.push('inputs digest does not match the inputs in the file')
  if ((await sha256Hex(canonicalJson(result))) !== report.resultDigest) {
    problems.push('re-running the inputs gives a different result than the file records')
  }
  if (canonicalJson(result) !== canonicalJson(report.result))
    problems.push('stored result differs from the re-run')
  if (report.engineVersion !== ENGINE_VERSION)
    problems.push(`written by engine ${report.engineVersion}, this is ${ENGINE_VERSION}`)
  return { ok: problems.length === 0, problems, result }
}
