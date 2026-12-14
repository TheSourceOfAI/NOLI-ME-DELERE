// Settlement state machine. Every decision about whether a payment exists is made here,
// from the finalized chain and the service-only settlement row; nothing the browser says
// can mark a payment as made. Storage and the network are passed in so tests can run it.
import {
  BASE_FEE_LAMPORTS,
  NETWORKS,
  associatedTokenAddress,
  base58Decode,
  newReference,
  readSignedTransaction,
  readWalletAddress,
  verifyTransfer,
  type Network,
} from '../src/engine/settlement.js'
import type { SolanaRpc } from './solana-rpc.server'

export type SettlementStatus = 'awaiting' | 'submitted' | 'paid'
export interface SettlementRow {
  id: string
  challenge_id: string
  submission_id: string
  buyer_id: string
  seller_id: string
  network: Network
  mint: string
  amount_base: number
  payee: string
  reference: string
  status: SettlementStatus
  payer: string | null
  attempt_id: string | null
  attempt_blockhash: string | null
  attempt_last_valid_height: number | null
  signature: string | null
  rejected_signature: string | null
  slot: number | null
  block_time: string | null
  note: string
  created_at: string
  updated_at: string
  submitted_at: string | null
  verified_at: string | null
}
/** What both parties may see. The attempt lock stays on the server. */
export type SettlementView = Omit<SettlementRow, 'attempt_id' | 'attempt_blockhash'>
export const toView = (row: SettlementRow): SettlementView => {
  const { attempt_id: _a, attempt_blockhash: _b, ...view } = row
  return view
}

/** The recorded winner, read on the server. The browser supplies none of it. */
export interface Winner {
  challengeId: string
  submissionId: string
  buyerId: string
  sellerId: string
  amount: bigint
  payee: string
}
type Patch = Partial<Omit<SettlementRow, 'id'>>
export interface SettlementStore {
  find(submissionId: string, network: Network): Promise<SettlementRow | null>
  byId(id: string): Promise<SettlementRow | null>
  /** Insert, or return the row that already exists for this winner and network. */
  create(
    row: Pick<
      SettlementRow,
      | 'challenge_id'
      | 'submission_id'
      | 'buyer_id'
      | 'seller_id'
      | 'network'
      | 'mint'
      | 'amount_base'
      | 'payee'
      | 'reference'
    >
  ): Promise<SettlementRow>
  /** Compare-and-set: change the row only while it still has this status, attempt and signature. Null when it moved. */
  patch(row: SettlementRow, patch: Patch): Promise<SettlementRow | null>
}
export interface Deps {
  store: SettlementStore
  rpc: SolanaRpc
  now?: () => Date
  uuid?: () => string
}

export interface Attempt {
  settlementId: string
  attemptId: string
  network: Network
  mint: string
  amount: string
  payer: string
  payee: string
  reference: string
  blockhash: string
  lastValidBlockHeight: number
}
export type Outcome =
  | { state: 'ready'; attempt: Attempt; settlement: SettlementView }
  | { state: 'locked'; blocksLeft: number; settlement: SettlementView }
  | { state: 'awaiting' | 'submitted' | 'paid'; settlement: SettlementView; detail: string }

const expected = (row: SettlementRow, signature?: string) => ({
  ...(signature ? { signature } : {}),
  payer: row.payer ?? '',
  payee: row.payee,
  mint: row.mint,
  amount: String(row.amount_base),
  reference: row.reference,
})
const settled = (row: SettlementRow, detail = ''): Outcome => ({
  state: row.status,
  settlement: toView(row),
  detail,
})

async function markPaid(
  deps: Deps,
  row: SettlementRow,
  signature: string,
  proof: { slot: number; blockTime: number | null }
) {
  const now = (deps.now?.() ?? new Date()).toISOString()
  const paid = await deps.store.patch(row, {
    status: 'paid',
    signature,
    slot: proof.slot,
    block_time: proof.blockTime === null ? null : new Date(proof.blockTime * 1000).toISOString(),
    verified_at: now,
    submitted_at: row.submitted_at ?? now,
    note: '',
  })
  return paid ?? (await deps.store.byId(row.id)) ?? row
}

/** Look for a finalized, matching transfer by the payment's reference. Used after an attempt can no longer land. */
async function reconcile(deps: Deps, row: SettlementRow): Promise<SettlementRow> {
  if (!row.payer) return row
  for (const found of await deps.rpc.signaturesFor(row.reference)) {
    if (found.failed) continue
    const check = verifyTransfer(
      await deps.rpc.transaction(found.signature),
      expected(row, found.signature)
    )
    if (check.ok) return markPaid(deps, row, found.signature, check)
  }
  return row
}

/** Re-read the chain for one settlement. Read-only on the network; never sends anything. */
export async function recheck(deps: Deps, start: SettlementRow): Promise<Outcome> {
  let row = start
  if (row.status === 'paid') return settled(row)
  if (row.status === 'submitted' && row.signature) {
    const signature = row.signature
    const tx = await deps.rpc.transaction(signature)
    if (tx !== null && tx !== undefined) {
      const check = verifyTransfer(tx, expected(row, signature))
      if (check.ok) return settled(await markPaid(deps, row, signature, check))
      const back = await deps.store.patch(row, {
        status: 'awaiting',
        signature: null,
        rejected_signature: signature,
        note: check.code,
      })
      return settled(back ?? (await deps.store.byId(row.id)) ?? row, check.reason)
    }
    if (await deps.rpc.seen(signature))
      return settled(row, 'The network has the transaction; waiting for it to be finalized.')
    const height = await deps.rpc.finalizedHeight()
    if (row.attempt_last_valid_height !== null && height <= row.attempt_last_valid_height) {
      return settled(row, 'The network has not shown the transaction yet.')
    }
    // the blockhash expired and the signature never landed: it can no longer be paid
    const back = await deps.store.patch(row, {
      status: 'awaiting',
      signature: null,
      rejected_signature: signature,
      note: 'expired',
    })
    row = back ?? (await deps.store.byId(row.id)) ?? row
    if (row.status !== 'awaiting') return settled(row)
  }
  if (row.status === 'awaiting' && row.attempt_id && row.attempt_last_valid_height !== null) {
    const height = await deps.rpc.finalizedHeight()
    if (height > row.attempt_last_valid_height) row = await reconcile(deps, row)
  }
  return settled(row)
}

/**
 * Open a signing attempt for the buyer. Only one attempt can be live per winner and network:
 * a second session waits until the first attempt's blockhash can no longer land, and a
 * payment found by reference in the meantime ends the matter.
 */
export async function begin(
  deps: Deps,
  winner: Winner,
  network: Network,
  payerText: string,
  attemptId: string | null
): Promise<Outcome | { state: 'invalid'; error: string }> {
  const payer = readWalletAddress(payerText)
  if (!payer.ok) return { state: 'invalid', error: payer.error }
  if (payer.address === winner.payee)
    return { state: 'invalid', error: "The paying wallet is the seller's payout wallet." }
  if (winner.amount <= 0n)
    return { state: 'invalid', error: 'The winning price is zero; there is nothing to pay.' }

  let row = await deps.store.find(winner.submissionId, network)
  row ??= await deps.store.create({
    challenge_id: winner.challengeId,
    submission_id: winner.submissionId,
    buyer_id: winner.buyerId,
    seller_id: winner.sellerId,
    network,
    mint: NETWORKS[network].mint,
    amount_base: Number(winner.amount),
    payee: winner.payee,
    reference: newReference(),
  })
  if (row.status !== 'awaiting') {
    const now = await recheck(deps, row)
    if (now.state !== 'awaiting') return now
    row = (await deps.store.byId(row.id)) ?? row
  }
  if (row.attempt_id && row.attempt_last_valid_height !== null) {
    const height = await deps.rpc.finalizedHeight()
    if (height <= row.attempt_last_valid_height) {
      if (attemptId === row.attempt_id && payer.address === row.payer && row.attempt_blockhash) {
        return {
          state: 'ready',
          attempt: attemptOf(row, row.attempt_id, row.attempt_blockhash, row.attempt_last_valid_height),
          settlement: toView(row),
        }
      }
      return {
        state: 'locked',
        blocksLeft: row.attempt_last_valid_height - height + 1,
        settlement: toView(row),
      }
    }
    row = await reconcile(deps, row)
    if (row.status !== 'awaiting') return settled(row)
  }
  const fresh = await deps.rpc.latestBlockhash()
  const id = deps.uuid?.() ?? crypto.randomUUID()
  const opened = await deps.store.patch(row, {
    payer: payer.address,
    attempt_id: id,
    attempt_blockhash: fresh.blockhash,
    attempt_last_valid_height: fresh.lastValidBlockHeight,
    note: '',
  })
  if (!opened) {
    const other = (await deps.store.byId(row.id)) ?? row
    return other.status === 'awaiting'
      ? { state: 'locked', blocksLeft: 150, settlement: toView(other) }
      : settled(other)
  }
  return {
    state: 'ready',
    attempt: attemptOf(opened, id, fresh.blockhash, fresh.lastValidBlockHeight),
    settlement: toView(opened),
  }
}
const attemptOf = (
  row: SettlementRow,
  attemptId: string,
  blockhash: string,
  lastValidBlockHeight: number
): Attempt => ({
  settlementId: row.id,
  attemptId,
  network: row.network,
  mint: row.mint,
  amount: String(row.amount_base),
  payer: row.payer ?? '',
  payee: row.payee,
  reference: row.reference,
  blockhash,
  lastValidBlockHeight,
})

/**
 * Take the buyer's signed transaction, record its signature, then broadcast it once.
 * The signature is stored before anything is sent, so a lost connection cannot leave a
 * payment the exchange does not know about.
 */
export async function submit(
  deps: Deps,
  row: SettlementRow,
  attemptId: string,
  signedBase64: string
): Promise<Outcome | { state: 'invalid'; error: string }> {
  if (row.status !== 'awaiting') return recheck(deps, row)
  if (
    !row.attempt_id ||
    row.attempt_id !== attemptId ||
    !row.attempt_blockhash ||
    row.attempt_last_valid_height === null
  ) {
    return {
      state: 'invalid',
      error: 'This approval belongs to an earlier attempt. Nothing was sent; start again.',
    }
  }
  let bytes: Uint8Array
  try {
    bytes = Uint8Array.from(atob(signedBase64), (c) => c.charCodeAt(0))
  } catch {
    return { state: 'invalid', error: 'The signed transaction could not be read. Nothing was sent.' }
  }
  const signed = readSignedTransaction(bytes)
  if (!signed || !base58Decode(signed.signature))
    return { state: 'invalid', error: 'The signed transaction could not be read. Nothing was sent.' }
  if (
    signed.feePayer !== row.payer ||
    signed.blockhash !== row.attempt_blockhash ||
    signed.signatures !== 1
  ) {
    return {
      state: 'invalid',
      error: 'The wallet returned a different transaction than the one reviewed. Nothing was sent.',
    }
  }
  if ((await deps.rpc.finalizedHeight()) > row.attempt_last_valid_height) {
    return {
      state: 'invalid',
      error: 'The approval took too long and expired. Nothing was sent; start again.',
    }
  }
  const recorded = await deps.store.patch(row, {
    status: 'submitted',
    signature: signed.signature,
    submitted_at: (deps.now?.() ?? new Date()).toISOString(),
    note: '',
  })
  if (!recorded) return recheck(deps, (await deps.store.byId(row.id)) ?? row)
  let sent: Awaited<ReturnType<SolanaRpc['send']>>
  try {
    sent = await deps.rpc.send(signedBase64)
  } catch {
    // unknown whether it left: the signature is on record and a recheck will settle it
    return settled(
      recorded,
      'The broadcast could not be confirmed. Recheck before doing anything else.'
    )
  }
  if (!sent.sent) {
    const back = await deps.store.patch(recorded, {
      status: 'awaiting',
      signature: null,
      rejected_signature: null,
      note: 'refused',
    })
    return settled(back ?? recorded, `Not sent: ${sent.reason}.`)
  }
  return settled(recorded, 'Sent. Waiting for the network to finalize it.')
}

export interface Quote {
  network: Network
  mint: string
  amount: string
  payer: string
  payee: string
  payerTokenAccount: string
  payeeTokenAccount: string
  opensPayeeAccount: boolean
  feeLamports: number
  rentLamports: number
  payerLamports: number
  payerUnits: string
  enoughUsdc: boolean
  enoughSol: boolean
}
/** Everything the buyer must see before approving. Reads only. */
export async function quote(
  rpc: SolanaRpc,
  winner: Winner,
  network: Network,
  payerText: string
): Promise<Quote | { error: string }> {
  const payer = readWalletAddress(payerText)
  if (!payer.ok) return { error: payer.error }
  if (payer.address === winner.payee)
    return { error: "The paying wallet is the seller's payout wallet." }
  const mint = NETWORKS[network].mint
  const payerTokenAccount = await associatedTokenAddress(payer.address, mint)
  const payeeTokenAccount = await associatedTokenAddress(winner.payee, mint)
  const [open, rent, payerLamports, payerUnits] = await Promise.all([
    rpc.exists(payeeTokenAccount),
    rpc.tokenAccountRent(),
    rpc.lamports(payer.address),
    rpc.tokenUnits(payerTokenAccount),
  ])
  const rentLamports = open ? 0 : rent
  return {
    network,
    mint,
    amount: winner.amount.toString(),
    payer: payer.address,
    payee: winner.payee,
    payerTokenAccount,
    payeeTokenAccount,
    opensPayeeAccount: !open,
    feeLamports: BASE_FEE_LAMPORTS,
    rentLamports,
    payerLamports,
    payerUnits,
    enoughUsdc: BigInt(payerUnits) >= winner.amount,
    enoughSol: payerLamports >= BASE_FEE_LAMPORTS + rentLamports,
  }
}
