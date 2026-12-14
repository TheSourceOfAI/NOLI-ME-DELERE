// Build the same message on the device and the server. Reject unrelated or altered instructions.
import { Buffer } from 'buffer'
import { settlementInstructions, NETWORKS } from './settlement.js'

async function web3() {
  globalThis.Buffer ??= Buffer
  return import('@solana/web3.js')
}
export async function unsignedTransfer(attempt) {
  const { Transaction, TransactionInstruction, PublicKey } = await web3()
  if (attempt.mint !== NETWORKS[attempt.network]?.mint) throw Error('Unexpected mint.')
  const { instructions } = await settlementInstructions(attempt)
  const tx = new Transaction({
    feePayer: new PublicKey(attempt.payer),
    blockhash: attempt.blockhash,
    lastValidBlockHeight: attempt.lastValidBlockHeight,
  })
  for (const ix of instructions)
    tx.add(
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })),
        data: Buffer.from(ix.data),
      })
    )
  return tx
}
export async function matchesSignedTransfer(encoded, attempt) {
  try {
    const { Transaction } = await web3()
    const wire = Buffer.from(encoded, 'base64')
    if (wire.length > 1232 || wire.toString('base64') !== encoded) return false
    const tx = Transaction.from(wire)
    const expected = await unsignedTransfer(attempt)
    return (
      tx.signatures.length === 1 &&
      Buffer.from(tx.serializeMessage()).equals(expected.serializeMessage()) &&
      tx.verifySignatures() &&
      Buffer.from(tx.serialize()).equals(wire)
    )
  } catch {
    return false
  }
}
