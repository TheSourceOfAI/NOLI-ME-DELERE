import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export class Notice extends Error {}
export function check(v, msg = 'Invalid request.') {
  if (!v) throw new Notice(msg)
  return v
}
export const publicError = (e) =>
  e instanceof Notice ? e.message : 'Request stopped. Check local settings, access and connection.'
export const hash = (x, mode = 'sha256') => createHash(mode).update(x).digest('hex')
export const random = (n = 32) => randomBytes(n).toString('hex')
export const basic = (a, b) => 'Basic ' + Buffer.from(a + ':' + b).toString('base64')
export function config() {
  const file = fileURLToPath(new URL('./.env.local', import.meta.url))
  if (existsSync(file)) process.loadEnvFile(file)
  return process.env
}
export function httpsOrigin(raw) {
  let u
  try {
    u = new URL(raw)
  } catch {}
  check(
    u && u.protocol === 'https:' && !u.username && !u.password && u.origin + '/' === u.href,
    'Configure an HTTPS origin without a path, query or credentials.'
  )
  return u.origin
}
export function integer(n, label) {
  check(Number.isSafeInteger(n) && n > 0, 'Invalid ' + label + '.')
  return n
}
export async function readBody(stream, limit = 4000000) {
  let n = 0
  const chunks = []
  for await (const b of stream) {
    n += b.length
    check(n <= limit, 'Response too large. Use a narrower query.')
    chunks.push(b)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Notice('Expected valid JSON.')
  }
}
export function api(transport = fetch) {
  return async function request(
    service,
    url,
    { query, headers, body, method, timeout = 20000, signal } = {}
  ) {
    const target = new URL(url)
    if (query) target.search = new URLSearchParams(query).toString()
    check(target.protocol === 'https:')
    const stop = AbortSignal.timeout(timeout)
    let r
    try {
      r = await transport(target, {
        method: method ?? (body ? 'POST' : 'GET'),
        headers: {
          Accept: 'application/json',
          ...(body
            ? {
                'Content-Type':
                  body instanceof URLSearchParams
                    ? 'application/x-www-form-urlencoded'
                    : 'application/json',
              }
            : {}),
          ...headers,
        },
        body: body instanceof URLSearchParams ? body : body ? JSON.stringify(body) : undefined,
        signal: signal ? AbortSignal.any([stop, signal]) : stop,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
      })
    } catch {
      throw new Notice(service + ' could not be reached. Check the network and configured host.')
    }
    if (!r.ok) {
      await r.body?.cancel()
      throw new Notice(
        service +
          ' returned HTTP ' +
          r.status +
          '. ' +
          ([401, 403].includes(r.status)
            ? 'Check account permissions.'
            : r.status === 429
              ? 'Rate limited. Try again later.'
              : 'Review the identifier and settings.')
      )
    }
    if (r.status === 204) return null
    return readBody(r.body, 12_000_000)
  }
}
export const redact = (s) =>
  String(s)
    .slice(0, 1800)
    .replace(/\bhttps?:\/\/[^\s]+/gi, '[url]')
    .replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]')
    .replace(/\b(?:bearer\s+|(?:token|secret|password|api[_ -]?key)\s*[:=]\s*)\S+/gi, '[secret]')
    .replace(/\b(?:[a-zA-Z0-9_-]{28,}|[0-9][\d ()+-]{8,}\d)\b/g, '[id]')
    .replace(/[\u0000-\u001f]/g, ' ')
    .trim()
