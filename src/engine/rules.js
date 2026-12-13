// SOURCE rules engine: versioned, deterministic, declarative specialists.
// Pure ES module. No DOM, no network, no clock, no randomness, no eval.
// The same bounds are enforced again by the database (validate_specialist_spec).

export const ENGINE_VERSION = '1.0.0'
export const SPEC_VERSION = 1

export const LIMITS = Object.freeze({
  maxRules: 40,
  maxDepth: 4,
  maxGroup: 12,
  maxInList: 32,
  maxString: 200,
  maxFields: 24,
  maxSpecBytes: 16000,
  maxName: 80,
  maxDescription: 400,
  maxNote: 200,
})

export const OPS = Object.freeze([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'contains',
  'startsWith',
  'endsWith',
  'exists',
])

export const FIELD_RE = /^[a-z][a-z0-9_]{0,39}$/
const ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/
const RULE_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
const VERSION_RE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/
const TOP_KEYS = ['specVersion', 'id', 'name', 'version', 'description', 'requires', 'default', 'rules']
const RULE_KEYS = ['id', 'when', 'decide', 'note']

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isScalar = (v) =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))

function byteLength(text) {
  return new TextEncoder().encode(text).length
}

function validateCondition(cond, requires, depth, path, errors) {
  if (depth > LIMITS.maxDepth) {
    errors.push({
      path,
      code: 'invalid_spec',
      message: `conditions nest deeper than ${LIMITS.maxDepth}`,
    })
    return
  }
  if (!isObject(cond)) {
    errors.push({ path, code: 'invalid_spec', message: 'condition must be an object' })
    return
  }
  const keys = Object.keys(cond)
  if ('all' in cond || 'any' in cond) {
    const key = 'all' in cond ? 'all' : 'any'
    if (keys.length !== 1) {
      errors.push({ path, code: 'invalid_spec', message: `a group takes exactly one key (${key})` })
      return
    }
    const list = cond[key]
    if (!Array.isArray(list) || list.length < 1 || list.length > LIMITS.maxGroup) {
      errors.push({
        path: `${path}.${key}`,
        code: 'invalid_spec',
        message: `group needs 1-${LIMITS.maxGroup} conditions`,
      })
      return
    }
    list.forEach((child, i) =>
      validateCondition(child, requires, depth + 1, `${path}.${key}[${i}]`, errors)
    )
    return
  }
  if ('not' in cond) {
    if (keys.length !== 1) {
      errors.push({ path, code: 'invalid_spec', message: 'not takes exactly one key' })
      return
    }
    validateCondition(cond.not, requires, depth + 1, `${path}.not`, errors)
    return
  }
  for (const key of keys) {
    if (key !== 'field' && key !== 'op' && key !== 'value') {
      errors.push({ path: `${path}.${key}`, code: 'invalid_spec', message: 'unknown condition key' })
    }
  }
  if (typeof cond.field !== 'string') {
    errors.push({ path: `${path}.field`, code: 'invalid_spec', message: 'field name missing' })
  } else if (!requires.includes(cond.field)) {
    errors.push({
      path: `${path}.field`,
      code: 'undeclared_field',
      message: `reads "${cond.field}" which is not declared in requires`,
    })
  }
  const { op, value } = cond
  if (typeof op !== 'string' || !OPS.includes(op)) {
    errors.push({
      path: `${path}.op`,
      code: 'invalid_spec',
      message: `operator must be one of ${OPS.join(', ')}`,
    })
    return
  }
  const bad = (message) => errors.push({ path: `${path}.value`, code: 'invalid_spec', message })
  if (op === 'exists') {
    if (value !== undefined) bad('exists takes no value')
  } else if (op === 'eq' || op === 'neq') {
    if (!isScalar(value)) bad(`${op} needs a text, number or true/false value`)
    else if (typeof value === 'string' && value.length > LIMITS.maxString) bad('text too long')
  } else if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    if (typeof value !== 'number' || !Number.isFinite(value)) bad(`${op} needs a number`)
  } else if (op === 'contains' || op === 'startsWith' || op === 'endsWith') {
    if (typeof value !== 'string' || value.length < 1 || value.length > LIMITS.maxString) {
      bad(`${op} needs 1-${LIMITS.maxString} characters of text`)
    }
  } else if (op === 'in') {
    if (!Array.isArray(value) || value.length < 1 || value.length > LIMITS.maxInList) {
      bad(`in needs a list of 1-${LIMITS.maxInList} values`)
    } else if (
      !value.every((v) => isScalar(v) && (typeof v !== 'string' || v.length <= LIMITS.maxString))
    ) {
      bad('in list holds short text, numbers or true/false only')
    }
  }
}

/**
 * Validate a declarative specialist. Returns every problem found; never throws.
 * @returns {{ok: boolean, errors: {path: string, code: string, message: string}[]}}
 */
export function validateSpec(spec) {
  const errors = []
  const fail = (path, message, code = 'invalid_spec') => errors.push({ path, code, message })
  if (!isObject(spec)) {
    fail('$', 'rule set must be an object')
    return { ok: false, errors }
  }
  let size = 0
  try {
    size = byteLength(JSON.stringify(spec))
  } catch {
    fail('$', 'rule set is not plain data')
    return { ok: false, errors }
  }
  if (size > LIMITS.maxSpecBytes) fail('$', `rule set is larger than ${LIMITS.maxSpecBytes} bytes`)
  for (const key of Object.keys(spec)) {
    if (!TOP_KEYS.includes(key)) fail(`$.${key}`, 'unknown top-level key')
  }
  if (spec.specVersion !== SPEC_VERSION) fail('$.specVersion', `specVersion must be ${SPEC_VERSION}`)
  if (typeof spec.id !== 'string' || !ID_RE.test(spec.id))
    fail('$.id', 'id: 2-48 of a-z, 0-9 and hyphen')
  if (typeof spec.name !== 'string' || spec.name.length < 1 || spec.name.length > LIMITS.maxName) {
    fail('$.name', `name: 1-${LIMITS.maxName} characters`)
  }
  if (typeof spec.version !== 'string' || !VERSION_RE.test(spec.version))
    fail('$.version', 'version: like 1.0.0')
  if (
    spec.description !== undefined &&
    (typeof spec.description !== 'string' || spec.description.length > LIMITS.maxDescription)
  ) {
    fail('$.description', `description: at most ${LIMITS.maxDescription} characters`)
  }
  if (typeof spec.default !== 'boolean') fail('$.default', 'default must be true or false')

  let requires = []
  if (!Array.isArray(spec.requires) || spec.requires.length > LIMITS.maxFields) {
    fail('$.requires', `requires: a list of at most ${LIMITS.maxFields} field names`)
  } else if (!spec.requires.every((f) => typeof f === 'string' && FIELD_RE.test(f))) {
    fail('$.requires', 'field names: lowercase letter first, then a-z, 0-9, underscore')
  } else if (new Set(spec.requires).size !== spec.requires.length) {
    fail('$.requires', 'a field is listed twice')
  } else {
    requires = spec.requires
  }

  if (!Array.isArray(spec.rules) || spec.rules.length < 1 || spec.rules.length > LIMITS.maxRules) {
    fail('$.rules', `rules: 1-${LIMITS.maxRules} entries`)
  } else {
    const seen = new Set()
    spec.rules.forEach((rule, i) => {
      const path = `$.rules[${i}]`
      if (!isObject(rule)) {
        fail(path, 'rule must be an object')
        return
      }
      for (const key of Object.keys(rule)) {
        if (!RULE_KEYS.includes(key)) fail(`${path}.${key}`, 'unknown rule key')
      }
      if (typeof rule.id !== 'string' || !RULE_ID_RE.test(rule.id))
        fail(`${path}.id`, 'rule id: a-z, 0-9, hyphen')
      else if (seen.has(rule.id)) fail(`${path}.id`, 'duplicate rule id')
      else seen.add(rule.id)
      if (typeof rule.decide !== 'boolean') fail(`${path}.decide`, 'decide must be true or false')
      if (
        rule.note !== undefined &&
        (typeof rule.note !== 'string' || rule.note.length > LIMITS.maxNote)
      ) {
        fail(`${path}.note`, `note: at most ${LIMITS.maxNote} characters`)
      }
      validateCondition(rule.when, requires, 1, `${path}.when`, errors)
    })
  }
  return { ok: errors.length === 0, errors }
}

function test(cond, input, read) {
  if ('all' in cond) return cond.all.every((c) => test(c, input, read))
  if ('any' in cond) return cond.any.some((c) => test(c, input, read))
  if ('not' in cond) return !test(cond.not, input, read)
  read.add(cond.field)
  const present = Object.prototype.hasOwnProperty.call(input, cond.field)
  if (cond.op === 'exists') return present
  if (!present) return false
  const actual = input[cond.field]
  const expected = cond.value
  switch (cond.op) {
    case 'eq':
      return actual === expected
    case 'neq':
      return actual !== expected
    case 'gt':
      return typeof actual === 'number' && actual > expected
    case 'gte':
      return typeof actual === 'number' && actual >= expected
    case 'lt':
      return typeof actual === 'number' && actual < expected
    case 'lte':
      return typeof actual === 'number' && actual <= expected
    case 'in':
      return expected.includes(actual)
    case 'contains':
      return typeof actual === 'string' && actual.toLowerCase().includes(expected.toLowerCase())
    case 'startsWith':
      return typeof actual === 'string' && actual.toLowerCase().startsWith(expected.toLowerCase())
    case 'endsWith':
      return typeof actual === 'string' && actual.toLowerCase().endsWith(expected.toLowerCase())
    default:
      return false
  }
}

/**
 * Run a validated specialist against one already-projected input.
 * First matching rule wins; otherwise the default applies. A condition on an
 * absent field is false (except `exists`). Text matching ignores case.
 */
export function evaluateSpec(spec, input) {
  const read = new Set()
  for (const rule of spec.rules) {
    if (test(rule.when, input, read)) {
      return { decision: rule.decide, ruleId: rule.id, fieldsRead: [...read].sort() }
    }
  }
  return { decision: spec.default, ruleId: null, fieldsRead: [...read].sort() }
}

function describe(cond) {
  if ('all' in cond) return `(${cond.all.map(describe).join(' AND ')})`
  if ('any' in cond) return `(${cond.any.map(describe).join(' OR ')})`
  if ('not' in cond) return `NOT ${describe(cond.not)}`
  if (cond.op === 'exists') return `${cond.field} exists`
  const symbol = { eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤' }[cond.op] ?? cond.op
  return `${cond.field} ${symbol} ${JSON.stringify(cond.value)}`
}

/** Human-readable lines for a validated spec, in evaluation order. */
export function describeSpec(spec) {
  const lines = spec.rules.map((rule) => ({
    id: rule.id,
    text: `IF ${describe(rule.when)} THEN ${rule.decide}`,
    note: rule.note ?? '',
  }))
  lines.push({ id: 'default', text: `OTHERWISE ${spec.default}`, note: '' })
  return lines
}

/** A small valid rule set to start authoring from. */
export function blankSpec(fields) {
  const first = fields[0] ?? 'field_name'
  return {
    specVersion: SPEC_VERSION,
    id: 'my-specialist',
    name: 'My specialist',
    version: '0.1.0',
    description: 'Describe what this rule set catches.',
    requires: fields.length ? [first] : [],
    default: false,
    rules: [
      {
        id: 'r1',
        when: { field: first, op: 'exists' },
        decide: true,
        note: 'Replace with a real condition.',
      },
    ],
  }
}
