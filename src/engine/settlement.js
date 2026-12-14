// Portable Solana USDC settlement rules: address checks, amounts, the transfer's
// instructions and the verification of a finalized transaction. No network access here;
// Node, the server runtime and browsers run the same code.

export const USDC_DECIMALS = 6
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const ASSOCIATED_TOKEN_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
export const SYSTEM_PROGRAM = '11111111111111111111111111111111'
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
const MEMO_PROGRAMS = [MEMO_PROGRAM, 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo']
/** Lamports per signature; the transfer carries exactly one. A wallet may add a priority fee. */
export const BASE_FEE_LAMPORTS = 5000
export const TOKEN_ACCOUNT_BYTES = 165

export const NETWORKS = {
  devnet: {
    key: 'devnet',
    label: 'Solana devnet',
    test: true,
    mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    cluster: 'devnet',
  },
  mainnet: {
    key: 'mainnet',
    label: 'Solana mainnet',
    test: false,
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    cluster: 'mainnet-beta',
  },
}
export const isNetwork = (value) => value === 'devnet' || value === 'mainnet'

// ── base58 ───────────────────────────────────────────────────────────────────
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i]))

export function base58Encode(bytes) {
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  let out = ''
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    out = '1' + out
  }
  return out
}

/** Bytes for a base58 string, or null when a character is outside the alphabet. */
export function base58Decode(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > 128) return null
  let n = 0n
  for (const c of text) {
    const v = INDEX.get(c)
    if (v === undefined) return null
    n = n * 58n + BigInt(v)
  }
  const body = []
  while (n > 0n) {
    body.unshift(Number(n & 0xffn))
    n >>= 8n
  }
  let zeros = 0
  for (const c of text) {
    if (c !== '1') break
    zeros += 1
  }
  return Uint8Array.from([...new Array(zeros).fill(0), ...body])
}

// ── ed25519 point check ──────────────────────────────────────────────────────
const P = (1n << 255n) - 19n
const mod = (a) => ((a % P) + P) % P
function pow(base, exp) {
  let result = 1n
  let b = mod(base)
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P
    b = (b * b) % P
    e >>= 1n
  }
  return result
}
const D = mod(-121665n * pow(121666n, P - 2n))

/** True when 32 bytes decode to a point on the ed25519 curve, so a keypair can hold the address. */
export function isOnCurve(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) return false
  let y = 0n
  for (let i = 31; i >= 0; i -= 1) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i])
  if (y >= P) return false
  const y2 = (y * y) % P
  const u = mod(y2 - 1n)
  const v = mod(D * y2 + 1n)
  const v3 = (v * v * v) % P
  const v7 = (v3 * v3 * v) % P
  const x = (u * v3 * pow(u * v7, (P - 5n) / 8n)) % P
  const vx2 = (v * x * x) % P
  return vx2 === u || vx2 === mod(-u)
}

const NOT_WALLETS = new Set([
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  ASSOCIATED_TOKEN_PROGRAM,
  ...MEMO_PROGRAMS,
  NETWORKS.devnet.mint,
  NETWORKS.mainnet.mint,
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ComputeBudget111111111111111111111111111111',
  'So11111111111111111111111111111111111111112',
])

/** A wallet address a transfer may name: canonical base58, 32 bytes, on the curve, not a program or a mint. */
export function readWalletAddress(text) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))
    return { ok: false, error: 'Enter a Solana address: 32 to 44 base58 characters.' }
  const bytes = base58Decode(value)
  if (!bytes || bytes.length !== 32 || base58Encode(bytes) !== value)
    return { ok: false, error: 'That is not a 32-byte Solana address.' }
  if (NOT_WALLETS.has(value))
    return { ok: false, error: 'That address is a program or a token mint, not a wallet.' }
  if (!isOnCurve(bytes))
    return {
      ok: false,
      error:
        "That address is not a wallet key (it is off the curve, like a token account). Use the wallet's own address.",
    }
  return { ok: true, address: value }
}

// ── amounts ──────────────────────────────────────────────────────────────────
/** USD quote → USDC base units, 1:1, rounded to the cent. 0n when there is nothing to pay. */
export function usdToBaseUnits(priceUsd) {
  const n = Number(priceUsd)
  if (!Number.isFinite(n) || n <= 0 || n > 1e9) return 0n
  const micro = BigInt(n.toFixed(6).replace('.', ''))
  return ((micro + 5000n) / 10000n) * 10000n
}
function fixed(value, decimals) {
  const n = BigInt(value)
  const s = (n < 0n ? -n : n).toString().padStart(decimals + 1, '0')
  return `${n < 0n ? '-' : ''}${s.slice(0, -decimals)}.${s.slice(-decimals)}`
}
export const formatUsdc = (base) => fixed(base, USDC_DECIMALS)
export const formatSol = (lamports) => fixed(lamports, 9)

// ── reference, accounts and instructions ─────────────────────────────────────
/** An opaque per-payment reference: 32 random bytes, base58. It names nothing. */
export function newReference(random = globalThis.crypto.getRandomValues(new Uint8Array(32))) {
  return base58Encode(random)
}

const text = new TextEncoder()
async function programAddress(seeds, programId) {
  const program = base58Decode(programId)
  const tail = text.encode('ProgramDerivedAddress')
  for (let bump = 255; bump >= 0; bump -= 1) {
    const parts = [...seeds, Uint8Array.of(bump), program, tail]
    const joined = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
    let at = 0
    for (const p of parts) {
      joined.set(p, at)
      at += p.length
    }
    const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', joined))
    if (!isOnCurve(hash)) return base58Encode(hash)
  }
  throw new Error('No program address')
}

/** The associated token account that holds `mint` for `owner`. */
export function associatedTokenAddress(owner, mint) {
  return programAddress(
    [base58Decode(owner), base58Decode(TOKEN_PROGRAM), base58Decode(mint)],
    ASSOCIATED_TOKEN_PROGRAM
  )
}

const key = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable })

/**
 * The whole transfer, in order: open the seller's USDC account if it is missing (idempotent),
 * SPL Token TransferChecked buyer → seller with 6 decimals, and an SPL Memo holding the reference.
 * The reference also rides as a read-only key so the payment can be found again by it.
 */
export async function settlementInstructions({ payer, payee, mint, amount, reference }) {
  const value = BigInt(amount)
  if (value <= 0n || value >= 1n << 64n) throw new Error('Amount out of range')
  const source = await associatedTokenAddress(payer, mint)
  const destination = await associatedTokenAddress(payee, mint)
  const data = new Uint8Array(10)
  data[0] = 12
  new DataView(data.buffer).setBigUint64(1, value, true)
  data[9] = USDC_DECIMALS
  return {
    source,
    destination,
    instructions: [
      {
        programId: ASSOCIATED_TOKEN_PROGRAM,
        keys: [
          key(payer, true, true),
          key(destination, false, true),
          key(payee, false, false),
          key(mint, false, false),
          key(SYSTEM_PROGRAM, false, false),
          key(TOKEN_PROGRAM, false, false),
        ],
        data: Uint8Array.of(1),
      },
      {
        programId: TOKEN_PROGRAM,
        keys: [
          key(source, false, true),
          key(mint, false, false),
          key(destination, false, true),
          key(payer, true, false),
          key(reference, false, false),
        ],
        data,
      },
      { programId: MEMO_PROGRAM, keys: [], data: text.encode(reference) },
    ],
  }
}

function compactU16(bytes, at) {
  let value = 0
  for (let i = 0; i < 3; i += 1) {
    const b = bytes[at + i]
    if (b === undefined) return null
    value |= (b & 0x7f) << (7 * i)
    if ((b & 0x80) === 0) return { value, next: at + i + 1 }
  }
  return null
}

/** Signature, fee payer and blockhash of a signed transaction's wire bytes, or null when they cannot be read. */
export function readSignedTransaction(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 1232) return null
  const count = compactU16(bytes, 0)
  if (!count || count.value < 1) return null
  const sigEnd = count.next + count.value * 64
  if (bytes.length < sigEnd + 4) return null
  const first = bytes.slice(count.next, count.next + 64)
  if (first.every((b) => b === 0)) return null
  let at = sigEnd
  if (bytes[at] & 0x80) at += 1 // versioned message prefix
  const signers = bytes[at]
  at += 3
  const keys = compactU16(bytes, at)
  if (!keys || keys.value < 1 || signers < 1) return null
  const keysEnd = keys.next + keys.value * 32
  if (bytes.length < keysEnd + 32) return null
  return {
    signature: base58Encode(first),
    signatures: count.value,
    feePayer: base58Encode(bytes.slice(keys.next, keys.next + 32)),
    blockhash: base58Encode(bytes.slice(keysEnd, keysEnd + 32)),
  }
}

export function explorerUrl(network, signature) {
  const cluster = network === 'devnet' ? '?cluster=devnet' : ''
  return `https://explorer.solana.com/tx/${encodeURIComponent(signature)}${cluster}`
}

// ── verification of a finalized transaction ──────────────────────────────────
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const fail = (code, reason) => ({ ok: false, code, reason })
const tokenMoves = (ix) =>
  isObject(ix) &&
  isObject(ix.parsed) &&
  typeof ix.parsed.type === 'string' &&
  /^transfer/i.test(ix.parsed.type)

/**
 * Check one `getTransaction` answer (jsonParsed, finalized) against what a settlement bound:
 * success, the buyer's signature, the reference memo, one TransferChecked of the exact amount
 * of the exact mint with 6 decimals, from the buyer's token account to one owned by the seller,
 * and balances that moved by exactly that amount.
 */
export function verifyTransfer(tx, expected) {
  if (tx === null || tx === undefined)
    return fail('not_found', 'The network has no finalized transaction with that signature.')
  const meta = isObject(tx) ? tx.meta : null
  const message = isObject(tx) && isObject(tx.transaction) ? tx.transaction.message : null
  if (
    !isObject(meta) ||
    !isObject(message) ||
    !Array.isArray(message.accountKeys) ||
    !Array.isArray(message.instructions)
  ) {
    return fail('malformed', 'The network answer could not be read.')
  }
  if (meta.err !== null) return fail('failed', 'The transaction failed on-chain; no tokens moved.')
  const signatures = Array.isArray(tx.transaction.signatures) ? tx.transaction.signatures : []
  if (expected.signature && signatures[0] !== expected.signature)
    return fail('malformed', 'The network returned a different transaction.')

  const keys = message.accountKeys.map((k) => (isObject(k) ? k : { pubkey: k, signer: false }))
  if (!keys.some((k) => k.pubkey === expected.payer && k.signer === true))
    return fail('wrong_signer', "The buyer's wallet did not sign this transaction.")

  const top = message.instructions
  const memos = top
    .filter((ix) => isObject(ix) && MEMO_PROGRAMS.includes(ix.programId))
    .map((ix) => ix.parsed)
  if (!memos.includes(expected.reference))
    return fail('missing_reference', "The transaction does not carry this payment's reference.")

  const inner = (Array.isArray(meta.innerInstructions) ? meta.innerInstructions : []).flatMap((g) =>
    isObject(g) && Array.isArray(g.instructions) ? g.instructions : []
  )
  const moves = [...top, ...inner].filter(tokenMoves)
  const transfer = top.filter(tokenMoves)[0]
  if (
    moves.length !== 1 ||
    !transfer ||
    transfer.programId !== TOKEN_PROGRAM ||
    transfer.parsed.type !== 'transferChecked' ||
    !isObject(transfer.parsed.info)
  ) {
    return fail('unexpected_transfer', 'Expected exactly one SPL Token TransferChecked instruction.')
  }
  const info = transfer.parsed.info
  const amount = isObject(info.tokenAmount) ? info.tokenAmount : {}
  if (info.mint !== expected.mint)
    return fail('wrong_mint', 'The transfer is not in the expected USDC mint.')
  if (amount.decimals !== USDC_DECIMALS || amount.amount !== String(expected.amount))
    return fail('wrong_amount', 'The transfer is not for the exact amount.')
  if ((info.authority ?? info.multisigAuthority) !== expected.payer)
    return fail('wrong_signer', "The transfer was not authorised by the buyer's wallet.")

  const balances = (list) => (Array.isArray(list) ? list.filter(isObject) : [])
  const pre = balances(meta.preTokenBalances)
  const post = balances(meta.postTokenBalances)
  const at = (list, pubkey) => list.find((b) => keys[b.accountIndex]?.pubkey === pubkey) ?? null
  const units = (b) =>
    b && isObject(b.uiTokenAmount) && /^\d+$/.test(String(b.uiTokenAmount.amount))
      ? BigInt(b.uiTokenAmount.amount)
      : 0n
  const destAfter = at(post, info.destination)
  if (
    info.source === info.destination ||
    !destAfter ||
    destAfter.owner !== expected.payee ||
    destAfter.mint !== expected.mint
  ) {
    return fail(
      'wrong_recipient',
      "The receiving token account does not belong to the seller's wallet."
    )
  }
  const sourceBefore = at(pre, info.source)
  if (!sourceBefore || sourceBefore.owner !== expected.payer || sourceBefore.mint !== expected.mint) {
    return fail('wrong_signer', "The sending token account does not belong to the buyer's wallet.")
  }
  const want = BigInt(expected.amount)
  const received = units(destAfter) - units(at(pre, info.destination))
  const sent = units(sourceBefore) - units(at(post, info.source))
  if (received !== want || sent !== want)
    return fail('wrong_amount', 'Token balances did not move by the exact amount.')

  return {
    ok: true,
    slot: Number(tx.slot),
    blockTime: typeof tx.blockTime === 'number' ? tx.blockTime : null,
  }
}
