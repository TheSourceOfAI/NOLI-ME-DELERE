import type { Transaction } from '@solana/web3.js'
import type { Network } from './settlement.js'
type Payment = {
  payer: string
  payee: string
  reference: string
  network: Network
  blockhash: string
  lastValidBlockHeight: number
  amount: string
  mint: string
}
export function unsignedTransfer(attempt: Payment): Promise<Transaction>
export function matchesSignedTransfer(encoded: string, attempt: Payment): Promise<boolean>
