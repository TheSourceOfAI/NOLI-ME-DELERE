import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
if (existsSync('.env.local')) loadEnvFile('.env.local')

export function configured() {
  const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key } = process.env
  if (!url || !key || key.startsWith('sb_secret_')) return false
  try {
    const origin = new URL(url)
    if (origin.pathname !== '/' || origin.username || origin.password || origin.hash || origin.search)
      return false
    if (
      origin.protocol !== 'https:' &&
      !(origin.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(origin.hostname))
    )
      return false
    return (
      key.startsWith('sb_publishable_') ||
      JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role === 'anon'
    )
  } catch {
    return false
  }
}
const routes = new Map([
  ['/rest/v1/challenges', ['GET', 'POST', 'PATCH']],
  ['/rest/v1/profiles', ['GET']],
  ['/rest/v1/submissions', ['GET', 'POST', 'PATCH']],
  ['/rest/v1/rpc/challenge_bid_counts', ['POST']],
  ['/rest/v1/rpc/observatory_stats', ['POST']],
  ['/auth/v1/signup', ['POST']],
  ['/auth/v1/token', ['POST']],
  ['/auth/v1/user', ['GET']],
  ['/auth/v1/logout', ['POST']],
  ['/auth/v1/verify', ['POST']],
])

// Only the exchange and account endpoints are reachable here. Use the public
// key and the caller's token, so that every table operation remains subject to RLS.
export async function exchange(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json')
  const fail = (status, msg) => {
    res.statusCode = status
    res.end(JSON.stringify({ message: msg }))
  }
  try {
    if (!configured()) return fail(503, 'The exchange database is not connected.')
    const requested = new URL(req.url, 'https://internal.invalid')
    if (
      requested.origin !== 'https://internal.invalid' ||
      !routes.get(requested.pathname)?.includes(req.method)
    )
      return fail(404, 'Unknown exchange route.')
    if (req.headers['sec-fetch-site'] === 'cross-site') return fail(403, 'Open the app directly.')
    const target = new URL(requested.pathname + requested.search, process.env.SUPABASE_URL)
    const headers = new Headers({
      apikey: process.env.SUPABASE_PUBLISHABLE_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    })
    for (const k of ['accept', 'prefer', 'x-supabase-api-version'])
      if (req.headers[k]) headers.set(k, req.headers[k])
    const auth = req.headers.authorization
    if (auth && auth !== 'Bearer source-public') headers.set('authorization', auth)
    const bytes = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 64000) return fail(413, 'Reduce the submission size.')
      bytes.push(chunk)
    }
    const response = await fetch(target, {
      method: req.method,
      headers,
      body: bytes.length ? Buffer.concat(bytes) : undefined,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    })
    const payload = await response.text()
    for (const k of ['content-range', 'preference-applied', 'retry-after', 'x-supabase-api-version']) {
      if (response.headers.has(k)) res.setHeader(k, response.headers.get(k))
    }
    res.statusCode = response.status
    res.end(payload)
  } catch {
    return fail(502, 'Cannot reach the exchange. Check your connection before retrying.')
  }
}
