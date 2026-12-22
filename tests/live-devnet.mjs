// Read only. Uses the same settlement verifier as the exchange. No wallet or key.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { NETWORKS, verifyTransfer } from '../src/engine/settlement.js'
const { devnet } = NETWORKS
const recorded = JSON.parse(await readFile(new URL('./devnet-usdc-transfer.json', import.meta.url)))
async function rpc(method, params = []) {
  const response = await fetch(process.env.SOLANA_RPC_DEVNET || 'https://api.devnet.solana.com', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  assert(response.ok, 'Devnet RPC unavailable')
  const reply = await response.json()
  assert(!reply.error, 'Devnet RPC failed')
  return reply.result
}
assert.equal(await rpc('getGenesisHash'), devnet.genesis)
const signature = recorded.transaction.signatures[0]
const tx = await rpc('getTransaction', [
  signature,
  { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 },
])
assert(tx, 'Receipt unavailable on this devnet RPC')
const expected = {
  signature,
  payer: 'GCpjtRz1JEh5Q9arYzeJBntiBCjHhSxK22xUff5GaTFX',
  payee: 'Bn5RWg1JvUVuE5pWPvABCAxzm5aNyqUW3G2i3uqQADAP',
  mint: devnet.mint,
  amount: '950000',
  reference: recorded.transaction.message.instructions[2].parsed,
}
const verified = verifyTransfer(tx, expected)
assert(verified.ok, verified.code)
assert.equal(verifyTransfer(tx, { ...expected, amount: '950001' }).ok, false)
assert.equal(verifyTransfer(tx, { ...expected, mint: NETWORKS.mainnet.mint }).ok, false)
console.log(
  'Verified existing finalized devnet receipt at slot',
  tx.slot,
  'with two negative controls.'
)

// Exercise the actual server quote and reconciliation path. Only persistence is in-memory.
import { solanaRpc } from '../server/solana-rpc.server.ts'
import { quote, recheck } from '../server/settlement.server.ts'
const network = solanaRpc('devnet')
const review = await quote(
  network,
  { amount: BigInt(expected.amount), payee: expected.payee },
  'devnet',
  expected.payer
)
assert.equal(review.amount, expected.amount)
assert.equal(review.mint, devnet.mint)
const start = {
  id: 'existing',
  network: 'devnet',
  status: 'submitted',
  signature,
  payer: review.payer,
  payee: review.payee,
  mint: review.mint,
  amount_base: review.amount,
  reference: expected.reference,
}
let writes = 0
const store = {
  async patch(row, changes) {
    writes++
    return { ...row, ...changes }
  },
}
const deps = {
  store,
  rpc: {
    ...network,
    send() {
      throw Error('No broadcasts in read-only checks')
    },
  },
}
const settled = await recheck(deps, start)
assert.equal(settled.state, 'paid')
assert.equal((await recheck(deps, settled.settlement)).state, 'paid')
assert.equal(writes, 1)
console.log('Devnet quote, finalized receipt, and repeat reconciliation passed without a broadcast.')
