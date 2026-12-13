import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { validate, RequestError } from './protocol.mjs'

export function approvedOrigin(value) {
  let url
  try {
    url = new URL(value)
  } catch {}
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
    )
  ) {
    throw new RequestError(
      'Supply the exact trusted app origin, e.g. https://example.org or http://localhost:5173.'
    )
  }
  return url.origin
}

/** A one-job loopback link. The short-lived capability grants no permission to spend.
 * The CLI reviews the job digest and asks for an independent local approval. */
export async function listenOnce({ origin, handle, signal, lifetime = 300_000 }) {
  const trusted = approvedOrigin(origin)
  const secret = randomBytes(24).toString('hex')
  const expected = Buffer.from('Bearer ' + secret)
  let host,
    used = false
  const controller = new AbortController()
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Connection', 'close')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const stop = (status = 403, message = 'Link refused.') => {
      res.statusCode = status
      res.end(JSON.stringify({ error: message }))
    }
    if (req.headers.host !== host || req.headers.origin !== trusted || req.url !== '/run' || used)
      return stop()
    res.setHeader('Access-Control-Allow-Origin', trusted)
    res.setHeader('Vary', 'Origin')
    if (req.method === 'OPTIONS') {
      if (req.headers['access-control-request-method'] !== 'POST') return stop()
      res.setHeader('Access-Control-Allow-Methods', 'POST')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      res.setHeader('Access-Control-Allow-Private-Network', 'true')
      res.writeHead(204).end()
      return
    }
    const auth = Buffer.from(req.headers.authorization ?? '')
    if (
      req.method !== 'POST' ||
      req.headers['content-type'] !== 'application/json' ||
      auth.length !== expected.length ||
      !timingSafeEqual(auth, expected)
    )
      return stop()
    if (Number(req.headers['content-length']) > 2_000_000) return stop(413)
    const chunks = []
    let size = 0,
      request
    try {
      for await (const chunk of req) {
        size += chunk.length
        if (size > 2_000_000) return stop(413)
        chunks.push(chunk)
      }
      request = validate(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    } catch {
      return stop(400, 'Invalid request. Check the exported fields.')
    }
    if (used || combined.aborted) return stop()
    used = true
    server.close()
    clearTimeout(expiry)
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    try {
      const result = await handle(request, combined)
      res.end(JSON.stringify(result))
    } catch {
      stop(422, 'Run stopped. Check the local runner and receipts before retrying.')
    }
  })
  server.maxConnections = 8
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  host = '127.0.0.1:' + port
  const closed = once(server, 'close')
  function close() {
    clearTimeout(expiry)
    if (!used) server.close()
    server.closeAllConnections()
    controller.abort()
  }
  const expiry = setTimeout(close, lifetime)
  combined.addEventListener(
    'abort',
    () => {
      if (!used && server.listening) server.close()
      clearTimeout(expiry)
      server.closeAllConnections()
    },
    { once: true }
  )
  if (combined.aborted) close()
  return { origin: trusted, code: port + ':' + secret, closed, close }
}
