import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http'
import { x402Client, wrapFetchWithPayment } from '@x402/fetch'
import { ExactSvmScheme } from '@x402/svm/exact/client'
import { check, hash, readBody } from './common.mjs'
import { address } from './solana.mjs'
import { canonicalJson } from '../src/engine/scoring.js'

export const devnet = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'
export const mint = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
export function sellerURL(env) {
  const u = new URL(env.X402_SELLER_URL)
  check(
    !u.username &&
      !u.password &&
      !u.hash &&
      !u.search &&
      u.pathname === '/v1/decision' &&
      (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1')),
    'Configure an HTTPS or local x402 seller at /v1/decision.'
  )
  return u.href
}
export function price(env) {
  const amount = env.X402_MAX_UNITS
  check(
    typeof amount === 'string' && /^[1-9]\d{0,6}$/.test(amount) && Number(amount) <= 1000000,
    'Set X402_MAX_UNITS between 1 and 1000000 micro-USDC.'
  )
  return BigInt(amount)
}
export function exact(v, env) {
  return (
    v.extra?.splits == null &&
    (!v.extra?.paymentFlow || v.extra.paymentFlow === 'authorization') &&
    v.scheme === 'exact' &&
    v.asset === mint &&
    v.network === devnet &&
    v.payTo === address(env.X402_PAY_TO) &&
    typeof v.amount === 'string' &&
    /^[1-9]\d{0,6}$/.test(v.amount) &&
    BigInt(v.amount) <= price(env)
  )
}
export async function paymentQuote(env, transport = fetch) {
  const resource = sellerURL(env)
  const r = await transport(resource, {
    method: 'POST',
    body: '{}',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
    credentials: 'omit',
    redirect: 'error',
  })
  await r.body?.cancel()
  check(r.status === 402 && r.headers.get('payment-required'), 'Seller did not issue an x402 v2 price.')
  const req = decodePaymentRequiredHeader(r.headers.get('payment-required'))
  const selected = req?.accepts?.find((p) => exact(p, env))
  check(
    req.x402Version === 2 && selected,
    'Quote rejected. Verify price cap, USDC mint, devnet and payee.'
  )
  const { network, amount, asset, payTo } = selected
  return { resource, network, amount, asset, payTo }
}
export function approvePayload(quote, input, fields) {
  check(
    Array.isArray(fields) &&
      fields.length &&
      fields.every(
        (f) =>
          typeof f === 'string' &&
          /^[a-z][a-z0-9_]{0,39}$/.test(f) &&
          !/^(label|baseline|note|secret|password|private_key|token|api_key|answer|constructor|prototype|target)$/.test(
            f
          )
      )
  )
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).length &&
      Object.entries(input).every(
        ([k, v]) =>
          fields.includes(k) &&
          (typeof v === 'boolean' || Number.isFinite(v) || (typeof v === 'string' && v.length <= 1500))
      ),
    'Only explicit, scalar fields can be sent to this seller.'
  )
  return hash(canonicalJson({ quote, input, fields }))
}
// Explicit per-call approval and supplied signer only. Neither MCP nor the browser gets a signing key.
export async function purchaseInference({ env, signer, fields, input, confirm, transport = fetch }) {
  const data = structuredClone(input),
    allowed = structuredClone(fields)
  const q = await paymentQuote(env, transport)
  const approval = approvePayload(q, data, allowed)
  check(
    typeof confirm === 'function' &&
      (await confirm(structuredClone({ quote: q, input: data, fields: allowed, approval }))) ===
        approval,
    'Purchase declined.'
  )
  check(signer && typeof signer.address === 'string', 'Supply a devnet transaction signer.')
  const client = new x402Client().register(
    devnet,
    new ExactSvmScheme(signer, { transactionVersions: [0], rpcUrl: env.X402_DEVNET_RPC || undefined })
  )
  client.registerPolicy((version, reqs) =>
    version === 2
      ? reqs.filter(
          (r) =>
            exact(r, env) &&
            r.extra?.feePayer !== signer.address &&
            r.amount === q.amount &&
            r.payTo === q.payTo
        )
      : []
  )
  const safe = (url, options) => {
    check((url instanceof Request ? url.url : String(url)) === q.resource, 'Unexpected seller URL.')
    return transport(url, { ...options, credentials: 'omit', redirect: 'error' })
  }
  const r = await wrapFetchWithPayment(safe, client)(q.resource, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ input: data }),
    signal: AbortSignal.timeout(75000),
    redirect: 'error',
  })
  check(
    r.ok && r.headers.has('payment-response'),
    'Purchase unconfirmed. Check settlement before retrying.'
  )
  const result = await readBody(r.body, 50000),
    receipt = decodePaymentResponseHeader(r.headers.get('payment-response'))
  check(
    receipt?.success === true &&
      receipt.network === devnet &&
      receipt.transaction &&
      typeof result.decision === 'boolean' &&
      result.inputHash === hash(canonicalJson(data)),
    'Invalid result or receipt. Reconcile before retrying.'
  )
  return { result, receipt }
}
