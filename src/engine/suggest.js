// SOURCE Adversary, Orbio suggestions: the browser half. A reviewed text seed
// leaves as a file the user downloads; a local helper (runner/source-adversary.mjs)
// may turn it into variants.json on the user's own computer. This module builds
// the exact seed, binds it by SHA-256, and strictly reads the file that comes back.
// Pure ESM. No network, no key, no prompt: none of those pass through the app.
import { admitTarget } from './adversary.js'
import { sha256Hex } from './scoring.js'

export const SUGGEST_FIELDS = Object.freeze(['instruction', 'diff_summary', 'reason'])
export const SUGGEST_PROVIDERS = Object.freeze(['phala', 'near', 'orbio-private'])
export const SUGGEST_LIMITS = Object.freeze({ maxText: 500, maxVariants: 6, maxFileChars: 16384 })
export const SUGGEST_MODEL_RE = /^[\w./:-]{1,160}$/

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/
/** Same test as the helper: non-empty text, at most 500 characters, no control or direction characters. */
export const safeText = (s) =>
  typeof s === 'string' && s.trim() !== '' && s.length <= SUGGEST_LIMITS.maxText && !CONTROL.test(s)
const exact = (v, keys) =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === keys.length &&
  Object.keys(v).sort().join(',') === keys.join(',')

/**
 * The minimal seed for one field: only a named free-text field the admitted
 * target declares and the terms allow. Nothing else of the case is included.
 */
export function buildSeed({ entry, config, input, field }) {
  const admission = admitTarget(entry, config)
  if (!admission.ok) return { ok: false, error: `Not available. ${admission.detail}` }
  if (!SUGGEST_FIELDS.includes(field))
    return { ok: false, error: 'Only instruction, reason and diff_summary can be exported.' }
  if (!entry.spec.requires.includes(field) || !config.allowedFields.includes(field)) {
    return {
      ok: false,
      error: 'The rule set under test does not read that field, so it is not exported.',
    }
  }
  const text =
    input !== null && typeof input === 'object' && Object.prototype.hasOwnProperty.call(input, field)
      ? input[field]
      : undefined
  if (!safeText(text))
    return {
      ok: false,
      error:
        'That text is empty, longer than 500 characters or holds control characters. Use your own edits instead.',
    }
  const seed = { version: 1, field, text }
  return { ok: true, seed, json: JSON.stringify(seed) }
}

/** Fields of this case that could be exported for this target. */
export function seedFields({ entry, config, input }) {
  return SUGGEST_FIELDS.filter((field) => buildSeed({ entry, config, input, field }).ok)
}

/** SHA-256 of exactly JSON.stringify({version:1,field,text}), as the helper computes it. */
export function seedDigest(seed) {
  return sha256Hex(JSON.stringify({ version: 1, field: seed.field, text: seed.text }))
}

const SHAPE = 'Unexpected file. Use the variants.json the helper wrote, unchanged.'

/**
 * Read a variants.json for the current seed. Exact keys, exact types, bounded size.
 * Messages are fixed; nothing from the file is echoed back. The provider and model
 * names are returned as the file states them and are not evidence of anything.
 */
export function readSuggestions(text, { seedHash, original }) {
  if (typeof text !== 'string' || text.length > SUGGEST_LIMITS.maxFileChars)
    return { ok: false, error: 'That file is too large to be a suggestions file.' }
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: 'That file is not JSON.' }
  }
  if (!exact(raw, ['model', 'provider', 'seedHash', 'variants', 'version']) || raw.version !== 1)
    return { ok: false, error: SHAPE }
  if (
    typeof raw.seedHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(raw.seedHash) ||
    typeof seedHash !== 'string'
  )
    return { ok: false, error: SHAPE }
  if (raw.seedHash !== seedHash) {
    return {
      ok: false,
      error:
        'These suggestions were made for a different field or text. Export the seed again and rerun the helper.',
    }
  }
  if (
    !SUGGEST_PROVIDERS.includes(raw.provider) ||
    typeof raw.model !== 'string' ||
    !SUGGEST_MODEL_RE.test(raw.model)
  )
    return { ok: false, error: SHAPE }
  const list = raw.variants
  if (
    !Array.isArray(list) ||
    list.length < 1 ||
    list.length > SUGGEST_LIMITS.maxVariants ||
    !list.every(safeText) ||
    new Set(list).size !== list.length
  ) {
    return {
      ok: false,
      error:
        'Invalid variant list. Expected one to six distinct, non-empty texts of at most 500 characters without control characters.',
    }
  }
  const variants = list.filter((v) => v !== original)
  if (!variants.length) return { ok: false, error: 'The file holds nothing but the original text.' }
  return { ok: true, provider: raw.provider, model: raw.model, variants }
}
