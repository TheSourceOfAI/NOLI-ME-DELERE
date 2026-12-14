import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Keypair, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js'
import {
  ASSOCIATED_TOKEN_PROGRAM,
  MEMO_PROGRAM,
  NETWORKS,
  TOKEN_PROGRAM,
  associatedTokenAddress,
  base58Decode,
  base58Encode,
  explorerUrl,
  formatSol,
  formatUsdc,
  isOnCurve,
  newReference,
  readSignedTransaction,
  readWalletAddress,
  settlementInstructions,
  usdToBaseUnits,
  verifyTransfer,
} from '../src/engine/settlement.js'

// A real finalized devnet transaction: create-idempotent, TransferChecked of 0.95 devnet USDC, memo.
const real = JSON.parse(readFileSync(new URL('./devnet-usdc-transfer.json', import.meta.url), 'utf8'))
const MEMO = real.transaction.message.instructions[2].parsed
const want = {
  signature: real.transaction.signatures[0],
  payer: 'GCpjtRz1JEh5Q9arYzeJBntiBCjHhSxK22xUff5GaTFX',
  payee: 'Bn5RWg1JvUVuE5pWPvABCAxzm5aNyqUW3G2i3uqQADAP',
  mint: NETWORKS.devnet.mint,
  amount: '950000',
  reference: MEMO,
}
const copy = () => structuredClone(real)
const code = (tx, expected = want) => {
  const r = verifyTransfer(tx, expected)
  return r.ok ? 'ok' : r.code
}

test('base58 round-trips and rejects characters outside the alphabet', () => {
  for (let i = 0; i < 50; i += 1) {
    const key = Keypair.generate().publicKey
    assert.equal(base58Encode(key.toBytes()), key.toBase58())
    assert.deepEqual(base58Decode(key.toBase58()), new Uint8Array(key.toBytes()))
  }
  assert.equal(base58Encode(new Uint8Array(32)), '11111111111111111111111111111111')
  assert.equal(base58Decode('0OIl'), null)
})

test('curve check agrees with the reference implementation', () => {
  for (let i = 0; i < 400; i += 1) {
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    assert.equal(isOnCurve(bytes), PublicKey.isOnCurve(bytes))
  }
})

test('a payout address must be a canonical on-curve wallet key', async () => {
  const wallet = Keypair.generate().publicKey.toBase58()
  assert.deepEqual(readWalletAddress(`  ${wallet}\n`), { ok: true, address: wallet })
  const tokenAccount = await associatedTokenAddress(wallet, NETWORKS.mainnet.mint)
  for (const bad of [
    tokenAccount,
    NETWORKS.mainnet.mint,
    NETWORKS.devnet.mint,
    TOKEN_PROGRAM,
    '11111111111111111111111111111111',
    '2'.repeat(31),
    '2'.repeat(45),
    wallet.replace(/.$/, '0'),
    '0x1111111111111111111111111111111111111111',
    '',
    null,
    42,
  ]) {
    assert.equal(readWalletAddress(bad).ok, false, String(bad))
  }
})

test('the USD quote maps 1:1 to USDC, once, to the cent', () => {
  assert.equal(usdToBaseUnits(0.4), 400000n)
  assert.equal(usdToBaseUnits(2), 2000000n)
  assert.equal(usdToBaseUnits(1.005), 1010000n)
  assert.equal(usdToBaseUnits(100000), 100000000000n)
  for (const none of [0, -1, NaN, Infinity, 0.004]) assert.equal(usdToBaseUnits(none), 0n)
  assert.equal(formatUsdc(400000n), '0.400000')
  assert.equal(formatUsdc('12345678'), '12.345678')
  assert.equal(formatSol(2039280), '0.002039280')
})

test('token accounts match the official derivation', async () => {
  for (const mint of [NETWORKS.devnet.mint, NETWORKS.mainnet.mint]) {
    const owner = Keypair.generate().publicKey
    const [official] = PublicKey.findProgramAddressSync(
      [owner.toBytes(), new PublicKey(TOKEN_PROGRAM).toBytes(), new PublicKey(mint).toBytes()],
      new PublicKey(ASSOCIATED_TOKEN_PROGRAM)
    )
    assert.equal(await associatedTokenAddress(owner.toBase58(), mint), official.toBase58())
  }
})

test('the transfer is idempotent account creation, TransferChecked with 6 decimals, and a memo of the reference only', async () => {
  const payer = Keypair.generate()
  const payee = Keypair.generate().publicKey.toBase58()
  const reference = newReference()
  assert.equal(base58Decode(reference).length, 32)
  assert.notEqual(reference, newReference())
  const built = await settlementInstructions({
    payer: payer.publicKey.toBase58(),
    payee,
    mint: NETWORKS.devnet.mint,
    amount: 400000n,
    reference,
  })
  const [create, transfer, memo] = built.instructions
  assert.equal(built.instructions.length, 3)
  assert.equal(create.programId, ASSOCIATED_TOKEN_PROGRAM)
  assert.deepEqual([...create.data], [1])
  assert.equal(transfer.programId, TOKEN_PROGRAM)
  assert.deepEqual([...transfer.data], [12, 0x80, 0x1a, 0x06, 0, 0, 0, 0, 0, 6])
  assert.deepEqual(
    transfer.keys.map((k) => k.pubkey),
    [built.source, NETWORKS.devnet.mint, built.destination, payer.publicKey.toBase58(), reference]
  )
  assert.deepEqual(
    transfer.keys.map((k) => k.isSigner),
    [false, false, false, true, false]
  )
  assert.equal(memo.programId, MEMO_PROGRAM)
  assert.equal(new TextDecoder().decode(memo.data), reference)
  await assert.rejects(
    settlementInstructions({ payer: payee, payee, mint: NETWORKS.devnet.mint, amount: 0n, reference })
  )

  // the signed wire bytes carry the signature, fee payer and blockhash the server binds
  const blockhash = Keypair.generate().publicKey.toBase58()
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight: 1 })
  for (const ix of built.instructions)
    tx.add(
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })),
        data: Buffer.from(ix.data),
      })
    )
  assert.equal(
    readSignedTransaction(new Uint8Array(tx.serialize({ requireAllSignatures: false }))),
    null,
    'unsigned'
  )
  tx.sign(payer)
  const read = readSignedTransaction(new Uint8Array(tx.serialize()))
  assert.deepEqual(read, {
    signature: base58Encode(tx.signature),
    signatures: 1,
    feePayer: payer.publicKey.toBase58(),
    blockhash,
  })
  assert.equal(readSignedTransaction(new Uint8Array(1300)), null)
})

test('receipt links name the right cluster', () => {
  assert.equal(explorerUrl('devnet', 'abc'), 'https://explorer.solana.com/tx/abc?cluster=devnet')
  assert.equal(explorerUrl('mainnet', 'abc'), 'https://explorer.solana.com/tx/abc')
})

test('verification accepts the real finalized transfer', () => {
  assert.deepEqual(verifyTransfer(real, want), { ok: true, slot: real.slot, blockTime: real.blockTime })
})

test('verification rejects a missing, malformed or failed transaction', () => {
  assert.equal(code(null), 'not_found')
  assert.equal(code({ meta: {} }), 'malformed')
  const failed = copy()
  failed.meta.err = { InstructionError: [1, { Custom: 1 }] }
  assert.equal(code(failed), 'failed')
})

test('verification rejects the wrong recipient', () => {
  assert.equal(code(real, { ...want, payee: want.payer }), 'wrong_recipient')
  const redirected = copy()
  redirected.meta.postTokenBalances[0].owner = Keypair.generate().publicKey.toBase58()
  assert.equal(code(redirected), 'wrong_recipient')
})

test('verification rejects the wrong mint, including mainnet USDC expected on a devnet transfer', () => {
  assert.equal(code(real, { ...want, mint: NETWORKS.mainnet.mint }), 'wrong_mint')
  const other = copy()
  other.transaction.message.instructions[1].programId = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
  assert.equal(code(other), 'unexpected_transfer')
})

test('verification rejects any other amount, decimals or balance movement', () => {
  assert.equal(code(real, { ...want, amount: '950001' }), 'wrong_amount')
  assert.equal(code(real, { ...want, amount: '95000' }), 'wrong_amount')
  const decimals = copy()
  decimals.transaction.message.instructions[1].parsed.info.tokenAmount.decimals = 9
  assert.equal(code(decimals), 'wrong_amount')
  const short = copy()
  short.meta.postTokenBalances[0].uiTokenAmount.amount = '26128999'
  assert.equal(code(short), 'wrong_amount')
  const twice = copy()
  twice.meta.innerInstructions = [
    { index: 0, instructions: [structuredClone(real.transaction.message.instructions[1])] },
  ]
  assert.equal(code(twice), 'unexpected_transfer')
  const plain = copy()
  plain.transaction.message.instructions[1].parsed.type = 'transfer'
  assert.equal(code(plain), 'unexpected_transfer')
})

test("verification rejects a transfer the buyer's wallet did not sign", () => {
  assert.equal(code(real, { ...want, payer: Keypair.generate().publicKey.toBase58() }), 'wrong_signer')
  const unsigned = copy()
  unsigned.transaction.message.accountKeys[1].signer = false
  assert.equal(code(unsigned), 'wrong_signer')
  const delegate = copy()
  delegate.meta.preTokenBalances[1].owner = Keypair.generate().publicKey.toBase58()
  assert.equal(code(delegate), 'wrong_signer')
})

test("verification rejects a missing reference and a replay under another payment's reference", () => {
  const bare = copy()
  bare.transaction.message.instructions.pop()
  assert.equal(code(bare), 'missing_reference')
  assert.equal(code(real, { ...want, reference: newReference() }), 'missing_reference')
  assert.equal(code(real, { ...want, signature: '5'.repeat(88) }), 'malformed')
})

test('verification reads the authority of a transfer that carries a reference key', () => {
  const keyed = copy()
  const info = keyed.transaction.message.instructions[1].parsed.info
  info.multisigAuthority = info.authority
  info.signers = [newReference()]
  delete info.authority
  assert.equal(code(keyed), 'ok')
})

import { solanaRpc } from '../server/solana-rpc.server.ts'
import { matchesSignedTransfer, unsignedTransfer } from '../src/engine/settlement-wire.js'

test('The server refuses a different cluster before reading or broadcasting', async () => {
  const methods = []
  const mock = async (_url, { body }) => {
    methods.push(JSON.parse(body).method)
    return Response.json({ jsonrpc: '2.0', id: 1, result: NETWORKS.devnet.genesis })
  }
  const rpc = solanaRpc('mainnet', mock)
  await assert.rejects(rpc.send('fixture'), /expected network/)
  assert.deepEqual(methods, ['getGenesisHash'])
})
test('Only the exact signed transfer can be submitted, without hidden instructions', async () => {
  const key = Keypair.generate()
  const a = {
    network: 'devnet',
    mint: NETWORKS.devnet.mint,
    payer: key.publicKey.toBase58(),
    payee: Keypair.generate().publicKey.toBase58(),
    amount: '50000',
    reference: newReference(),
    blockhash: Keypair.generate().publicKey.toBase58(),
    lastValidBlockHeight: 100,
  }
  const tx = await unsignedTransfer(a)
  tx.sign(key)
  const bytes = tx.serialize()
  assert(await matchesSignedTransfer(bytes.toString('base64'), a))
  bytes[10] ^= 42
  assert(!(await matchesSignedTransfer(bytes.toString('base64'), a)))
  tx.add(tx.instructions[2])
  tx.sign(key)
  assert(!(await matchesSignedTransfer(tx.serialize().toString('base64'), a)))
})
