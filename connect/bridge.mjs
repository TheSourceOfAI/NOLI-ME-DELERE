import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { approvedOrigin } from '../runner/link.mjs'
import { api, check, publicError, random, readBody } from './common.mjs'
import { importRows } from './imports.mjs'
import { pool, pools } from './solana.mjs'
import { attest, policy } from './attest.mjs'
import { paymentQuote } from './payments.mjs'
import { orbio, infer, quote, catalogue } from './orbio.mjs'

export async function bridge({
  origin,
  env = {},
  request = api(),
  authorize = async () => false,
  port = 4767,
  lifetime = 1800000,
}) {
  const trusted = approvedOrigin(origin)
  const authCode = random(24),
    expected = Buffer.from('Bearer ' + authCode)
  const expiry = Date.now() + lifetime,
    expiresAt = new Date(expiry).toISOString()
  let active = false,
    host,
    auth,
    callbackHost
  const aborter = new AbortController()
  async function run(x, signal) {
    switch (x?.op) {
      case 'status': {
        let phala = false
        try {
          phala = Boolean(env.PHALA_WORKER_URL && policy(env))
        } catch {}
        return {
          expiresAt,
          services: {
            orbio: auth.active(),
            oauth: !!env.ORBIO_CLIENT_ID,
            langfuse: !!(env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY),
            helius: !!env.HELIUS_API_KEY,
            meteora: true,
            github: true,
            zendesk: !!(env.ZENDESK_API_TOKEN && env.ZENDESK_EMAIL && env.ZENDESK_SUBDOMAIN),
            phala,
            x402: !!(env.X402_SELLER_URL && env.X402_PAY_TO && env.X402_MAX_UNITS),
            mcp: true,
          },
        }
      }
      case 'oauth':
        return auth.authorize()
      case 'balance':
        return auth.balance()
      case 'revoke':
        return auth.revoke()
      case 'models':
        return catalogue(request)
      case 'quote':
        return quote(x.request, request)
      case 'inference':
        return infer(x.request, { auth, env, authorize, signal, call: request })
      case 'pools':
        return pools(request)
      case 'pool':
        return pool(x.address, request)
      case 'import':
        return importRows(x, env, request)
      case 'paymentQuote':
        return paymentQuote(env)
      case 'attest':
        return attest(x.job, env, request)
      default:
        check(false, 'Unknown operation.')
    }
  }
  const server = createServer({ requestTimeout: 15000, headersTimeout: 8000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
    res.setHeader('Connection', 'close')
    const reply = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const deny = () => reply(403, { error: 'Pairing refused. Check the site and temporary code.' })
    if (Date.now() >= expiry) return deny()
    if (
      req.headers.host === callbackHost &&
      req.method === 'GET' &&
      req.url.startsWith('/orbio/callback?')
    ) {
      res.setHeader('Content-Type', 'text/plain; charset=UTF-8')
      try {
        await auth.complete(new URL(req.url, 'http://' + callbackHost).searchParams)
        res.end(
          'SOURCE · Orbio connected. Return to Connect and refresh status. You may close this tab.'
        )
      } catch {
        res.writeHead(400).end('Sign-in stopped. Start again in SOURCE Connect.')
      }
      return
    }
    if (req.headers.host !== host || req.headers.origin !== trusted || req.url !== '/v1') return deny()
    res.setHeader('Access-Control-Allow-Origin', trusted)
    res.setHeader('Vary', 'Origin')
    if (req.method === 'OPTIONS' && req.headers['access-control-request-method'] === 'POST') {
      res.setHeader('Access-Control-Allow-Methods', 'POST')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      res.setHeader('Access-Control-Allow-Private-Network', 'true')
      res.writeHead(204).end()
      return
    }
    const token = Buffer.from(req.headers.authorization || '')
    if (
      req.method !== 'POST' ||
      req.headers['content-type'] !== 'application/json' ||
      token.length !== expected.length ||
      !timingSafeEqual(token, expected)
    )
      return deny()
    const abort = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) abort.abort()
    })
    let reserved = false
    try {
      const x = await readBody(req, 2_000_000)
      if (x?.op !== 'status') {
        check(!active, 'Another request is in progress.')
        reserved = active = true
      }
      const result = await run(x, AbortSignal.any([abort.signal, aborter.signal]))
      reply(200, result)
    } catch (e) {
      reply(422, { error: publicError(e) })
    } finally {
      if (reserved) active = false
    }
  })
  server.maxConnections = 10
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const actual = server.address().port
  host = '127.0.0.1:' + actual
  callbackHost = 'localhost:' + actual
  auth = orbio(env, 'http://' + callbackHost + '/orbio/callback', request)
  const timer = setTimeout(close, lifetime)
  timer.unref()
  function close() {
    clearTimeout(timer)
    aborter.abort()
    server.close()
    server.closeAllConnections()
  }
  return {
    close,
    code: actual + ':' + authCode,
    url: 'http://' + host + '/v1',
    origin: trusted,
    expiresAt,
    closed: once(server, 'close'),
  }
}
