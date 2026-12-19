// NOLI Redact: local span detection and masking for text that is about to leave the tab.
// Pure ES module. Two sources of spans, kept apart on purpose:
//   quick   fixed patterns in this file (emails, numbers, links, keys). Fast, shallow, misses names.
//   opf     suggestions from OpenAI Privacy Filter, run by the user with public/noli-redact.py and
//           loaded back as a file that carries offsets only, never text.
// Neither is a guarantee. A person reviews every span and the masked preview before anything is sent.

import { sha256Hex } from './scoring.js'

export const REDACT_LIMITS = Object.freeze({
  maxItems: 12000,
  maxSpansPerItem: 400,
  maxFileChars: 2_000_000,
})
/** The eight span categories of openai/privacy-filter. Anything else in a spans file is refused. */
export const OPF_LABELS = Object.freeze([
  'account_number',
  'private_address',
  'private_email',
  'private_person',
  'private_phone',
  'private_url',
  'private_date',
  'secret',
])
export const SCAN_KIND = 'noli-redact-scan'
export const SPANS_KIND = 'noli-redact-spans'
export const OPF_ENGINE = 'openai-privacy-filter'

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const hasExactKeys = (obj, keys) => {
  const own = Object.keys(obj)
  return own.length === keys.length && keys.every((k) => own.includes(k))
}

const luhn = (digits) => {
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48
    if (double) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    double = !double
  }
  return sum % 10 === 0
}
const digitsOf = (s) => s.replace(/\D/g, '')

// Order is priority: when two patterns claim the same characters, the earlier one keeps them.
const PATTERNS = [
  { label: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g },
  { label: 'url', re: /\bhttps?:\/\/[^\s<>"')\]]+/g },
  { label: 'secret', re: /\b(?:sk|pk|rk|ghp|gho|ghs|xoxb|xoxp|xoxa)[-_][A-Za-z0-9_-]{16,}/g },
  { label: 'wallet', re: /\b0x[a-fA-F0-9]{40}\b/g },
  { label: 'secret', re: /\b[a-fA-F0-9]{32,}\b/g, ok: (m) => /[a-fA-F]/.test(m) && /\d/.test(m) },
  {
    label: 'wallet',
    re: /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g,
    ok: (m) => /\d/.test(m) && /[a-z]/.test(m) && /[A-Z]/.test(m),
  },
  {
    label: 'card',
    re: /\b\d(?:[ -]?\d){12,18}\b/g,
    ok: (m) => {
      const d = digitsOf(m)
      return d.length >= 13 && d.length <= 19 && luhn(d)
    },
  },
  {
    label: 'ip',
    re: /\b\d{1,3}(?:\.\d{1,3}){3}\b/g,
    ok: (m) => m.split('.').every((p) => Number(p) <= 255),
  },
  {
    label: 'phone',
    re: /(?<![\w.])\+?\d[\d ().-]{7,}\d(?![\w])/g,
    ok: (m) => {
      const d = digitsOf(m).length
      return d >= 9 && d <= 15
    },
  },
]
export const QUICK_LABELS = Object.freeze([...new Set(PATTERNS.map((p) => p.label))])

/** Fixed local patterns. Offsets are UTF-16 code units, as JavaScript strings index. */
export function quickScan(text) {
  if (typeof text !== 'string' || !text) return []
  const found = []
  PATTERNS.forEach((pattern, rank) => {
    pattern.re.lastIndex = 0
    for (const m of text.matchAll(pattern.re)) {
      if (pattern.ok && !pattern.ok(m[0])) continue
      found.push({ start: m.index, end: m.index + m[0].length, label: pattern.label, rank })
    }
  })
  found.sort((a, b) => a.rank - b.rank || a.start - b.start)
  const kept = []
  for (const span of found) {
    if (kept.some((k) => span.start < k.end && k.start < span.end)) continue
    kept.push(span)
    if (kept.length >= REDACT_LIMITS.maxSpansPerItem) break
  }
  return kept.sort((a, b) => a.start - b.start).map(({ start, end, label }) => ({ start, end, label }))
}

/** Overlapping or touching-inside spans become one; the earliest label names it. */
export function mergeSpans(spans) {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end)
  const out = []
  for (const span of sorted) {
    const last = out[out.length - 1]
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end)
    else out.push({ start: span.start, end: span.end, label: span.label })
  }
  return out
}

/** Replace every span with its label in brackets. Spans outside the text are an error, not a guess. */
export function maskText(text, spans) {
  if (!spans || spans.length === 0) return text
  let out = ''
  let at = 0
  for (const span of mergeSpans(spans)) {
    if (
      !Number.isInteger(span.start) ||
      !Number.isInteger(span.end) ||
      span.start < at ||
      span.end > text.length ||
      span.start >= span.end
    ) {
      throw new Error('A span does not fit the text it was made for')
    }
    out += text.slice(at, span.start) + `[${String(span.label).toUpperCase()}]`
    at = span.end
  }
  return out + text.slice(at)
}

/** The exact scan file. It holds plaintext and is for the user's own computer only. */
export function buildScan(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('There is no text to scan')
  if (items.length > REDACT_LIMITS.maxItems)
    throw new Error(`At most ${REDACT_LIMITS.maxItems} text values can be scanned at once`)
  const seen = new Set()
  const out = items.map((item) => {
    if (typeof item.ref !== 'string' || !item.ref || typeof item.text !== 'string')
      throw new Error('Scan items need a ref and text')
    if (seen.has(item.ref)) throw new Error(`Duplicate ref "${item.ref}"`)
    seen.add(item.ref)
    return { ref: item.ref, text: item.text }
  })
  const scan = { version: 1, kind: SCAN_KIND, items: out }
  return { scan, json: JSON.stringify(scan) }
}

export function scanDigest(json) {
  return sha256Hex(json)
}

/** UTF-16 offset of every code point boundary: index i is where code point i starts; the last entry is the length. */
function codepointOffsets(text) {
  const offsets = []
  let at = 0
  for (const ch of text) {
    offsets.push(at)
    at += ch.length
  }
  offsets.push(at)
  return offsets
}

/**
 * Strictly read a spans file written by noli-redact.py for one exact scan.
 * The file names offsets in Python characters (code points); they are converted to UTF-16 here.
 * @param {string} text the file's text
 * @param {{scanHash: string, items: {ref: string, text: string}[]}} expect the scan it must answer
 */
export function readSpans(text, expect) {
  const fail = (error) => ({ ok: false, error })
  if (typeof text !== 'string' || text.length > REDACT_LIMITS.maxFileChars)
    return fail('That file is too large to be a spans file.')
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return fail('That file is not valid JSON.')
  }
  if (
    !isObject(parsed) ||
    !hasExactKeys(parsed, ['version', 'kind', 'scanHash', 'engine', 'unit', 'items'])
  ) {
    return fail(
      'A spans file must hold exactly version, kind, scanHash, engine, unit and items. It must not carry text.'
    )
  }
  if (parsed.version !== 1 || parsed.kind !== SPANS_KIND)
    return fail('That is not a version 1 spans file.')
  if (parsed.engine !== OPF_ENGINE || parsed.unit !== 'codepoint')
    return fail('The spans file names an engine or offset unit this page does not read.')
  if (typeof parsed.scanHash !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.scanHash))
    return fail('scanHash must be 64 lowercase hex characters.')
  if (parsed.scanHash !== expect.scanHash)
    return fail(
      'These spans answer a different scan file. The text changed, or the file belongs to another export. Export the scan again.'
    )
  if (!Array.isArray(parsed.items)) return fail('items must be a list.')
  const texts = new Map(expect.items.map((item) => [item.ref, item.text]))
  const spans = {}
  let count = 0
  for (const item of parsed.items) {
    if (
      !isObject(item) ||
      !hasExactKeys(item, ['ref', 'spans']) ||
      typeof item.ref !== 'string' ||
      !Array.isArray(item.spans)
    ) {
      return fail('Every item must be exactly {ref, spans}.')
    }
    if (!texts.has(item.ref)) return fail('The file names a text value that is not in the scan.')
    if (Object.prototype.hasOwnProperty.call(spans, item.ref))
      return fail('A text value is listed twice.')
    if (item.spans.length > REDACT_LIMITS.maxSpansPerItem)
      return fail('Too many spans for one text value.')
    const offsets = codepointOffsets(texts.get(item.ref))
    const points = offsets.length - 1
    const rows = []
    for (const span of item.spans) {
      if (!isObject(span) || !hasExactKeys(span, ['label', 'start', 'end']))
        return fail('Every span must be exactly {label, start, end}.')
      if (!OPF_LABELS.includes(span.label))
        return fail('The file holds a label that is not one of the eight Privacy Filter categories.')
      if (
        !Number.isInteger(span.start) ||
        !Number.isInteger(span.end) ||
        span.start < 0 ||
        span.end > points ||
        span.start >= span.end
      ) {
        return fail('A span lies outside its text.')
      }
      rows.push({ start: offsets[span.start], end: offsets[span.end], label: span.label })
    }
    rows.sort((a, b) => a.start - b.start)
    for (let i = 1; i < rows.length; i++)
      if (rows[i].start < rows[i - 1].end) return fail('Two spans overlap.')
    Object.defineProperty(spans, item.ref, { value: rows, enumerable: true, configurable: true })
    count += rows.length
  }
  const missing = [...texts.keys()].filter((ref) => !Object.prototype.hasOwnProperty.call(spans, ref))
  if (missing.length) return fail('The file does not cover every text value in the scan.')
  return { ok: true, spans, count }
}
