// SOURCE ⇄ local runner protocol for "Orbio Incognito" mode. Pure ES module.
//
// request  {version:1, provider, model, maxTokens:256, task, fields, cases:[{id, input}]}
// result   {version:1, provider, model, requestHash, results:[{id, decision}]}
// requestHash = lowercase SHA-256 hex of JSON.stringify(request), exactly.
//
// A request is built from scratch out of permitted fields only, so a label or
// the original agent's decision cannot ride along.

import { FIELD_RE } from './rules.js'
import { sha256Hex } from './scoring.js'

export const PROTOCOL_VERSION = 1
export const MAX_TOKENS = 256
export const RUNNER_COMMAND = 'node runner/source.mjs run request.json result.json'
export const MAX_TASK_CHARS = 4000

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isScalar = (v) =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
const hasExactKeys = (obj, keys) => {
  const own = Object.keys(obj)
  return own.length === keys.length && keys.every((k) => own.includes(k))
}

/** Build the exact request object. Throws on anything that is not permitted. */
export function buildRequest({ provider, model, task, fields, allowedFields, cases }) {
  if (typeof provider !== 'string' || !provider)
    throw new Error('Choose a model from the catalogue first')
  if (typeof model !== 'string' || !model) throw new Error('Choose a model from the catalogue first')
  if (typeof task !== 'string' || !task.trim())
    throw new Error('Write the task the model should decide')
  if (task.length > MAX_TASK_CHARS) throw new Error(`Task is longer than ${MAX_TASK_CHARS} characters`)
  if (!Array.isArray(fields) || fields.length === 0)
    throw new Error('Approve at least one field to send')
  for (const field of fields) {
    if (typeof field !== 'string' || !FIELD_RE.test(field))
      throw new Error(`"${field}" is not a valid field name`)
    if (!allowedFields.includes(field)) throw new Error(`"${field}" is not on the allowlist`)
  }
  if (new Set(fields).size !== fields.length) throw new Error('A field is listed twice')
  if (!Array.isArray(cases) || cases.length === 0) throw new Error('There are no cases to send')
  const seen = new Set()
  const outCases = cases.map((c) => {
    if (typeof c.id !== 'string' || !c.id) throw new Error('Every case needs an id')
    if (seen.has(c.id)) throw new Error(`Duplicate case id "${c.id}"`)
    seen.add(c.id)
    const input = {}
    for (const field of fields) {
      if (Object.prototype.hasOwnProperty.call(c.input, field)) {
        const value = c.input[field]
        if (!isScalar(value))
          throw new Error(`Case ${c.id}: ${field} is not text, a number or true/false`)
        input[field] = value
      }
    }
    return { id: c.id, input }
  })
  // Key order is part of the protocol: the hash covers JSON.stringify(request).
  return {
    version: PROTOCOL_VERSION,
    provider,
    model,
    maxTokens: MAX_TOKENS,
    task: task.trim(),
    fields: [...fields],
    cases: outCases,
  }
}

/** The bytes to download: exactly what the hash covers. */
export function serializeRequest(request) {
  return JSON.stringify(request)
}

export function hashRequest(request) {
  return sha256Hex(JSON.stringify(request))
}

/** Check that parsed JSON is a well-formed request (used when re-loading a request file). */
export function validateRequest(request) {
  const errors = []
  if (!isObject(request)) return { ok: false, errors: ['request is not an object'] }
  if (
    !hasExactKeys(request, ['version', 'provider', 'model', 'maxTokens', 'task', 'fields', 'cases'])
  ) {
    errors.push('request must hold exactly version, provider, model, maxTokens, task, fields, cases')
  }
  if (request.version !== PROTOCOL_VERSION) errors.push('version must be 1')
  if (typeof request.provider !== 'string' || !request.provider) errors.push('provider missing')
  if (typeof request.model !== 'string' || !request.model) errors.push('model missing')
  if (request.maxTokens !== MAX_TOKENS) errors.push(`maxTokens must be ${MAX_TOKENS}`)
  if (typeof request.task !== 'string' || !request.task) errors.push('task missing')
  const fields = Array.isArray(request.fields) ? request.fields : null
  if (!fields || !fields.every((f) => typeof f === 'string' && FIELD_RE.test(f)))
    errors.push('fields must be a list of field names')
  if (!Array.isArray(request.cases)) errors.push('cases must be a list')
  else {
    const seen = new Set()
    for (const c of request.cases) {
      if (
        !isObject(c) ||
        !hasExactKeys(c, ['id', 'input']) ||
        typeof c.id !== 'string' ||
        !isObject(c.input)
      ) {
        errors.push('every case must be exactly {id, input}')
        break
      }
      if (seen.has(c.id)) {
        errors.push(`duplicate case id "${c.id}"`)
        break
      }
      seen.add(c.id)
      const stray = Object.keys(c.input).find((k) => !fields?.includes(k))
      if (stray) {
        errors.push(`case ${c.id} carries "${stray}", which is not in fields`)
        break
      }
      if (!Object.values(c.input).every(isScalar)) {
        errors.push(`case ${c.id} holds a value that is not text, a number or true/false`)
        break
      }
    }
  }
  return { ok: errors.length === 0, errors }
}

/**
 * Verify a runner result against the request it claims to answer.
 * Checks shape, provider, model, hash, the exact id set and boolean decisions.
 */
export async function verifyResult(request, result) {
  const errors = []
  if (!isObject(result)) return { ok: false, errors: ['result is not a JSON object'], decisions: {} }
  if (!hasExactKeys(result, ['version', 'provider', 'model', 'requestHash', 'results'])) {
    errors.push('result must hold exactly version, provider, model, requestHash, results')
  }
  if (result.version !== PROTOCOL_VERSION) errors.push('version must be 1')
  if (result.provider !== request.provider)
    errors.push(`provider is "${String(result.provider)}", the request used "${request.provider}"`)
  if (result.model !== request.model)
    errors.push(`model is "${String(result.model)}", the request used "${request.model}"`)
  const expected = await hashRequest(request)
  if (typeof result.requestHash !== 'string' || !/^[0-9a-f]{64}$/.test(result.requestHash)) {
    errors.push('requestHash must be 64 lowercase hex characters')
  } else if (result.requestHash !== expected) {
    errors.push('requestHash does not match this request — the result answers a different export')
  }
  const decisions = {}
  if (!Array.isArray(result.results)) errors.push('results must be a list')
  else {
    const wanted = new Set(request.cases.map((c) => c.id))
    for (const row of result.results) {
      if (!isObject(row) || !hasExactKeys(row, ['id', 'decision']) || typeof row.id !== 'string') {
        errors.push('every result must be exactly {id, decision}')
        break
      }
      if (typeof row.decision !== 'boolean') {
        errors.push(`decision for "${row.id}" is not true or false`)
        break
      }
      if (!wanted.has(row.id)) {
        errors.push(`result holds unknown case id "${row.id}"`)
        break
      }
      if (row.id in decisions) {
        errors.push(`case "${row.id}" is answered twice`)
        break
      }
      decisions[row.id] = row.decision
    }
    const missing = [...wanted].filter((id) => !(id in decisions))
    if (missing.length && errors.length === 0) {
      errors.push(`no decision for ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`)
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    decisions: errors.length === 0 ? decisions : {},
    requestHash: expected,
  }
}
