import { createClient } from '@supabase/supabase-js'
import { configured } from './exchange.mjs'
import { readWalletAddress, isNetwork, usdToBaseUnits } from '../src/engine/settlement.js'
import { matchesSignedTransfer } from '../src/engine/settlement-wire.js'
import { createStore } from './settlement-store.server.ts'
import { begin, quote, submit, recheck, toView } from './settlement.server.ts'
import { solanaRpc } from './solana-rpc.server.ts'

const uuid = (x) => typeof x === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x)
const refuse = (error) => ({ ok: false, error })
const denied = () => refuse('Only the buyer and winning seller can view this settlement.')
const dbOptions = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
}
async function one(db, table, cols, id) {
  const { data, error } = await db
    .from(table)
    .select(cols)
    .eq(table === 'payout_wallets' ? 'submission_id' : 'id', id)
    .maybeSingle()
  if (error) throw Error('Database read failed')
  return data
}

// userId is established by Auth. The caller can never choose the bid, price or payee.
export async function paymentAction(x, { db, userId, rpc = solanaRpc }) {
  if (!uuid(x?.challengeId) || !isNetwork(x.network)) return refuse('Invalid challenge or network.')
  const c = await one(db, 'challenges', 'id,owner_id,status,winner_submission_id', x.challengeId)
  if (!c || !['closed', 'archived'].includes(c.status) || !c.winner_submission_id) return denied()
  const bid = await one(
    db,
    'submissions',
    'id,seller_id,price_usd,status,challenge_id',
    c.winner_submission_id
  )
  const buyer = userId === c.owner_id
  if (
    !bid ||
    bid.challenge_id !== c.id ||
    bid.status !== 'submitted' ||
    (!buyer && userId !== bid.seller_id)
  )
    return denied()
  const amount = usdToBaseUnits(bid.price_usd)
  if (!amount) return refuse('This review is free.')
  const { settlementStore: store, insertPayoutWallet } = createStore(db)
  const { network } = x
  if (x.action === 'save') {
    const address = readWalletAddress(x.address)
    if (userId !== bid.seller_id || x.confirmed !== true || !address.ok)
      return refuse('The selected seller must confirm a valid wallet.')
    const saved = await insertPayoutWallet(bid.id, userId, address.address)
    return saved === 'saved'
      ? { ok: true, address: address.address }
      : refuse(
          saved === 'locked'
            ? 'This payout address is already locked. Refresh its status.'
            : 'Could not save this address.'
        )
  }
  const wallet = await one(db, 'payout_wallets', 'address', bid.id)
  const row = await store.find(bid.id, network)
  if (x.action === 'status')
    return { ok: true, address: wallet?.address ?? null, settlement: row ? toView(row) : null }
  const deps = { store, rpc: rpc(network) }
  if (x.action === 'recheck' && row) return { ok: true, ...(await recheck(deps, row)) }
  if (!buyer) return denied()
  if (!wallet || !readWalletAddress(wallet.address).ok)
    return refuse('The seller must lock a payout wallet first.')
  const winner = {
    challengeId: c.id,
    submissionId: bid.id,
    buyerId: userId,
    sellerId: bid.seller_id,
    amount,
    payee: wallet.address,
  }
  if (x.action === 'quote') {
    const q = await quote(deps.rpc, winner, network, x.payer)
    return 'error' in q ? refuse(q.error) : { ok: true, quote: q }
  }
  if (
    x.action === 'begin' &&
    x.confirmed === true &&
    (network === 'devnet' || x.mainnetConfirmed === true)
  ) {
    const out = await begin(deps, winner, network, x.payer, x.attemptId ?? null)
    return out.state === 'invalid' ? refuse(out.error) : { ok: true, ...out }
  }
  if (
    x.action === 'submit' &&
    row &&
    row.id === x.settlementId &&
    uuid(x.attemptId) &&
    typeof x.signedTransaction === 'string' &&
    x.signedTransaction.length <= 1700
  ) {
    if (row.status !== 'awaiting') return { ok: true, ...(await recheck(deps, row)) }
    if (
      !row.attempt_id ||
      row.attempt_id !== x.attemptId ||
      !(await matchesSignedTransfer(x.signedTransaction, {
        payer: row.payer,
        payee: row.payee,
        network,
        mint: row.mint,
        amount: String(row.amount_base),
        reference: row.reference,
        blockhash: row.attempt_blockhash,
        lastValidBlockHeight: row.attempt_last_valid_height,
      }))
    )
      return refuse('The signed message does not match the approved payment.')
    const out = await submit(deps, row, x.attemptId, x.signedTransaction)
    return out.state === 'invalid' ? refuse(out.error) : { ok: true, ...out }
  }
  return refuse('Review the payment details and required approvals.')
}

export async function settlementAPI(req, res) {
  const reply = (status, v) =>
    res
      .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify(v))
  if (
    req.method !== 'POST' ||
    req.headers['content-type']?.split(';')[0] !== 'application/json' ||
    req.headers['sec-fetch-site'] === 'cross-site'
  )
    return reply(405, refuse('Open SOURCE directly.'))
  const bearer = req.headers.authorization?.match(/^Bearer ([^\s]{16,8192})$/)?.[1]
  if (!bearer) return reply(401, refuse('Sign in to manage a payout.'))
  const {
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: key,
    SUPABASE_SERVICE_ROLE_KEY: serverKey,
  } = process.env
  if (!configured() || !serverKey || serverKey === key)
    return reply(503, refuse('This server needs its private settlement configuration.'))
  try {
    const chunks = []
    let n = 0
    for await (const c of req) {
      n += c.length
      if (n > 4096) return reply(413, refuse('Invalid payment request.'))
      chunks.push(c)
    }
    let body
    try {
      body = JSON.parse(Buffer.concat(chunks).toString())
    } catch {
      return reply(400, refuse('Expected a payment request.'))
    }
    const { data, error } = await createClient(url, key, dbOptions).auth.getUser(bearer)
    if (error || !data?.user?.id) return reply(401, refuse('Sign in again to check this payout.'))
    const result = await paymentAction(body, {
      db: createClient(url, serverKey, dbOptions),
      userId: data.user.id,
    })
    return reply(result.ok ? 200 : 400, result)
  } catch {
    return reply(
      503,
      refuse('Could not confirm payment state. Refresh and check the receipt before trying again.')
    )
  }
}
