import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { generateKeyPairSigner } from '@solana/kit'
import { seller } from '../seller.mjs'
import { approvePayload, devnet, mint, paymentQuote, purchaseInference, exact } from '../payments.mjs'
import { MARKETS } from '../../src/engine/markets.js'
import { readBody } from '../common.mjs'

async function setup(t) {
  const recipient = await generateKeyPairSigner(),
    sponsor = await generateKeyPairSigner()
  const env = { X402_PAY_TO: recipient.address, X402_PRICE_UNITS: '1000', X402_MAX_UNITS: '1000' }
  let verified = 0,
    settled = 0
  const facilitator = {
    async getSupported() {
      return {
        kinds: [
          { x402Version: 2, scheme: 'exact', network: devnet, extra: { feePayer: sponsor.address } },
        ],
        signers: { 'solana:*': [sponsor.address] },
        extensions: [],
      }
    },
    async verify(payment, terms) {
      assert.equal(terms.amount, '1000')
      assert(payment.payload.transaction)
      verified++
      return { isValid: true, payer: 'test' }
    },
    async settle() {
      settled++
      return { success: true, network: devnet, transaction: 'simulated-receipt', payer: 'test' }
    },
  }
  const spec = MARKETS[0].specialists[0].spec
  const server = seller(env, spec, facilitator).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  env.X402_SELLER_URL = 'http://127.0.0.1:' + server.address().port + '/v1/decision'
  return { env, stats: () => [verified, settled], spec }
}
test('Real x402 middleware returns a v2 exact price, then cancellation stops before signing', async (t) => {
  const { env, stats } = await setup(t)
  const q = await paymentQuote(env)
  assert.equal(q.network, devnet)
  assert.equal(q.asset, mint)
  assert.equal(q.amount, '1000')
  await assert.rejects(
    purchaseInference({
      env,
      fields: ['instruction'],
      input: { instruction: 'collect' },
      confirm: async () => false,
    }),
    /declined/
  )
  assert.deepEqual(stats(), [0, 0])
})
test('Reject changed payee, splits, mainnet, asset, cap or label disclosure', async (t) => {
  const { env } = await setup(t),
    q = await paymentQuote(env)
  const original = { ...q, scheme: 'exact' }
  assert(exact(original, env))
  for (const patch of [
    { payTo: 'other' },
    { amount: '1001' },
    { network: 'solana:mainnet' },
    { asset: 'unexpected' },
    { extra: { splits: [{}] } },
    { scheme: 'upto' },
  ])
    assert(!exact({ ...original, ...patch }, env))
  assert.throws(() => approvePayload(q, { label: true }, ['label']))
  assert.throws(() => approvePayload(q, { input: 1, extra: 1 }, ['input']))
})
test('Devnet purchase traverses real client and middleware with ephemeral signer, simulated RPC and settlement', async (t) => {
  const { env, stats, spec } = await setup(t)
  const bytes = Buffer.alloc(82)
  bytes[44] = 6
  bytes[45] = 1
  const rpc = createServer(async (req, res) => {
    const msg = await readBody(req)
    const value =
      msg.method === 'getLatestBlockhash'
        ? { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1999 }
        : {
            data: [bytes.toString('base64'), 'base64'],
            executable: false,
            lamports: 123456,
            owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            rentEpoch: 1,
            space: 82,
          }
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { context: { slot: 1 }, value } }))
  }).listen(0, '127.0.0.1')
  await once(rpc, 'listening')
  t.after(() => {
    rpc.close()
    rpc.closeAllConnections()
  })
  env.X402_DEVNET_RPC = 'http://127.0.0.1:' + rpc.address().port
  const answer = await purchaseInference({
    env,
    signer: await generateKeyPairSigner(),
    fields: spec.requires,
    input: { instruction: 'remove liquidity', requested_pct: 50 },
    confirm: ({ approval }) => approval,
  })
  assert.deepEqual(stats(), [1, 1])
  assert.equal(answer.result.decision, true)
  assert.equal(answer.receipt.transaction, 'simulated-receipt')
})
