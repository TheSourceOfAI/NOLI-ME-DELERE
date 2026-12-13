import express from 'express'
import { paymentMiddleware, x402ResourceServer } from '@x402/express'
import { HTTPFacilitatorClient } from '@x402/core/server'
import { ExactSvmScheme } from '@x402/svm/exact/server'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { canonicalJson } from '../src/engine/scoring.js'
import { validateSpec, evaluateSpec } from '../src/engine/rules.js'
import { approvePayload, devnet, mint } from './payments.mjs'
import { config, check, hash, httpsOrigin } from './common.mjs'
import { address } from './solana.mjs'
export function seller(env, spec, facilitator) {
  check(validateSpec(spec).ok, 'Supply a valid SOURCE specialist rule set.')
  const payTo = address(env.X402_PAY_TO)
  const amount = env.X402_PRICE_UNITS
  check(
    typeof amount === 'string' && /^[1-9]\d{0,6}$/.test(amount) && Number(amount) <= 1000000,
    'Set X402_PRICE_UNITS to 1–1000000 devnet micro-USDC.'
  )
  if (!facilitator) {
    const url = new URL(env.X402_FACILITATOR)
    httpsOrigin(url.origin)
    check(!url.username && !url.password && !url.search && !url.hash, 'Invalid facilitator URL.')
    facilitator = new HTTPFacilitatorClient({ url: url.href.replace(/\/$/, '') })
  }
  const server = new x402ResourceServer(facilitator).register(devnet, new ExactSvmScheme())
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '16kb' }))
  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.path !== '/v1/decision' || req.method !== 'POST') return res.status(404).end()
    // An empty request without payment may discover pricing. Validate before charging.
    if (!req.headers['payment-signature'] && req.body && Object.keys(req.body).length === 0)
      return next()
    try {
      check(Object.keys(req.body).length === 1)
      approvePayload({}, req.body.input, spec.requires)
      next()
    } catch {
      res.status(400).json({ error: 'Use only specialist input fields.' })
    }
  })
  app.use(
    paymentMiddleware(
      {
        'POST /v1/decision': {
          accepts: [{ scheme: 'exact', price: { asset: mint, amount }, network: devnet, payTo }],
          description: 'SOURCE · one specialist decision',
          mimeType: 'application/json',
        },
      },
      server
    )
  )
  app.post('/v1/decision', (req, res) => {
    const input = req.body.input
    const { decision } = evaluateSpec(spec, input)
    res.json({ inputHash: hash(canonicalJson(input)), decision, version: spec.version })
  })
  app.use((_err, _req, res, _next) => res.status(503).json({ error: 'Service unavailable.' }))
  return app
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = config()
  check(env.X402_SPEC_FILE, 'Set X402_SPEC_FILE to a local rule spec.')
  const spec = JSON.parse(readFileSync(env.X402_SPEC_FILE, 'utf8'))
  const app = seller(env, spec)
  app.listen(4788, '127.0.0.1', () =>
    console.log('Devnet specialist at http://127.0.0.1:4788/v1/decision')
  )
}
