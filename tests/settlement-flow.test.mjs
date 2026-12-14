import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NETWORKS, base58Encode } from '../src/engine/settlement.js'
import { begin, recheck, submit } from '../server/settlement.server.ts'
const real = JSON.parse(readFileSync(new URL('./devnet-usdc-transfer.json', import.meta.url), 'utf8'))
const SIGNATURE = real.transaction.signatures[0]
const REFERENCE = real.transaction.message.instructions[2].parsed
const PAYER = 'GCpjtRz1JEh5Q9arYzeJBntiBCjHhSxK22xUff5GaTFX'
const PAYEE = 'Bn5RWg1JvUVuE5pWPvABCAxzm5aNyqUW3G2i3uqQADAP'
const winner = {
  challengeId: 'c1',
  submissionId: 's1',
  buyerId: 'buyer',
  sellerId: 'seller',
  amount: 950000n,
  payee: PAYEE,
}
function memoryStore() {
  const rows = []
  const store = {
    find: async (submissionId, network) =>
      rows.find((r) => r.submission_id === submissionId && r.network === network) ?? null,
    byId: async (id) => rows.find((r) => r.id === id) ?? null,
    async create(input) {
      const existing = rows.find(
        (r) => r.submission_id === input.submission_id && r.network === input.network
      )
      if (existing) return existing
      const row = {
        ...input,
        id: `row-${rows.length + 1}`,
        reference: REFERENCE,
        status: 'awaiting',
        payer: null,
        attempt_id: null,
        attempt_blockhash: null,
        attempt_last_valid_height: null,
        signature: null,
        rejected_signature: null,
        slot: null,
        block_time: null,
        note: '',
        created_at: '',
        updated_at: '',
        submitted_at: null,
        verified_at: null,
      }
      rows.push(row)
      return row
    },
    async patch(seen, patch) {
      const at = rows.findIndex((r) => r.id === seen.id)
      const current = rows[at]
      if (
        !current ||
        current.status !== seen.status ||
        current.attempt_id !== seen.attempt_id ||
        current.signature !== seen.signature
      )
        return null
      if (current.status === 'paid') throw new Error('settlement_final')
      if (patch.signature && rows.some((r) => r.id !== seen.id && r.signature === patch.signature))
        return null
      const next = {
        ...current,
        ...patch,
      }
      rows[at] = next
      return next
    },
  }
  return {
    rows,
    store,
  }
}
function fakeRpc(chain) {
  let n = 0
  return {
    latestBlockhash: async () => ({
      blockhash: base58Encode(
        Uint8Array.from(
          {
            length: 32,
          },
          () => ++n
        )
      ),
      lastValidBlockHeight: chain.height + 150,
    }),
    finalizedHeight: async () => chain.height,
    transaction: async (signature) => chain.landed.get(signature) ?? null,
    seen: async (signature) => chain.seen.has(signature),
    signaturesFor: async () => chain.byReference,
    lamports: async () => 0,
    tokenUnits: async () => '0',
    exists: async () => true,
    tokenAccountRent: async () => 2039280,
    async send(base64) {
      if (chain.sendThrows) throw new Error('network')
      if (chain.refuse)
        return {
          sent: false,
          reason: chain.refuse,
        }
      chain.sends.push(base64)
      return {
        sent: true,
      }
    },
  }
}
function setup() {
  const chain = {
    height: 1000,
    landed: new Map(),
    seen: new Set(),
    byReference: [],
    sends: [],
    refuse: null,
    sendThrows: false,
  }
  const memory = memoryStore()
  let id = 0
  const deps = {
    store: memory.store,
    rpc: fakeRpc(chain),
    uuid: () => `attempt-${++id}`,
  }
  return {
    chain,
    deps,
    rows: memory.rows,
  }
}
function signedWire(signature58, feePayer58, blockhash58) {
  const decode = (s) => {
    let v = 0n
    for (const c of s)
      v = v * 58n + BigInt('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(c))
    return v
  }
  const bytes = (s, length) =>
    Uint8Array.from(
      {
        length,
      },
      (_, i) => Number((decode(s) >> BigInt(8 * (length - 1 - i))) & 0xffn)
    )
  const wire = new Uint8Array([
    1,
    ...bytes(signature58, 64),
    1,
    0,
    0,
    1,
    ...bytes(feePayer58, 32),
    ...bytes(blockhash58, 32),
    0,
  ])
  return btoa(String.fromCharCode(...wire))
}
async function ready(deps, attemptId = null) {
  const out = await begin(deps, winner, 'devnet', PAYER, attemptId)
  if (out.state !== 'ready') throw new Error(`expected ready, got ${out.state}`)
  return out.attempt
}
describe('settlement flow', () => {
  it('binds winner, exact amount, devnet mint, payee, payer and a reference when an attempt opens', async () => {
    const { deps, rows } = setup()
    const attempt = await ready(deps)
    assert.equal(rows.length, 1)
    assert.partialDeepStrictEqual(rows[0], {
      submission_id: 's1',
      buyer_id: 'buyer',
      seller_id: 'seller',
      network: 'devnet',
      mint: NETWORKS.devnet.mint,
      amount_base: 950000,
      payee: PAYEE,
      payer: PAYER,
      status: 'awaiting',
    })
    assert.partialDeepStrictEqual(attempt, {
      amount: '950000',
      payer: PAYER,
      payee: PAYEE,
      reference: REFERENCE,
      lastValidBlockHeight: 1150,
    })
  })
  it("refuses an off-curve payer, the seller's own wallet and a zero price", async () => {
    const { deps, rows } = setup()
    assert.equal(
      (await begin(deps, winner, 'devnet', '8fkWHe91R3FVaJx63aYfBTY2acsQ1MKRyCQhdWsTrh7W', null)).state,
      'invalid'
    )
    assert.equal((await begin(deps, winner, 'devnet', PAYEE, null)).state, 'invalid')
    assert.equal(
      (
        await begin(
          deps,
          {
            ...winner,
            amount: 0n,
          },
          'devnet',
          PAYER,
          null
        )
      ).state,
      'invalid'
    )
    assert.equal(rows.length, 0)
  })
  it('gives a racing second session no attempt while the first can still land, and the first session its own attempt back', async () => {
    const { deps, rows } = setup()
    const first = await ready(deps)
    const second = await begin(deps, winner, 'devnet', PAYER, null)
    assert.equal(second.state, 'locked')
    assert.equal(rows.length, 1)
    const again = await ready(deps, first.attemptId)
    assert.deepEqual(again, first)
  })
  it('a wallet rejection leaves the payment unpaid and retryable', async () => {
    const { chain, deps, rows } = setup()
    const first = await ready(deps)
    chain.height = first.lastValidBlockHeight + 1
    const next = await ready(deps)
    assert.notEqual(next.attemptId, first.attemptId)
    assert.equal(next.reference, first.reference)
    assert.equal(rows[0]?.status, 'awaiting')
    assert.equal(chain.sends.length, 0)
  })
  it('records the signature before broadcasting once, then marks paid only after the finalized transfer verifies', async () => {
    const { chain, deps, rows } = setup()
    const attempt = await ready(deps)
    const wire = signedWire(SIGNATURE, PAYER, attempt.blockhash)
    const sent = await submit(deps, rows[0], attempt.attemptId, wire)
    assert.equal(sent.state, 'submitted')
    assert.deepEqual(chain.sends, [wire])
    assert.partialDeepStrictEqual(rows[0], {
      status: 'submitted',
      signature: SIGNATURE,
      verified_at: null,
    })
    assert.equal((await recheck(deps, rows[0])).state, 'submitted')
    chain.seen.add(SIGNATURE)
    assert.equal((await recheck(deps, rows[0])).state, 'submitted')
    chain.landed.set(SIGNATURE, real)
    assert.equal((await recheck(deps, rows[0])).state, 'paid')
    assert.partialDeepStrictEqual(rows[0], {
      status: 'paid',
      signature: SIGNATURE,
      slot: real.slot,
    })
    assert.equal((await begin(deps, winner, 'devnet', PAYER, null)).state, 'paid')
    assert.equal((await submit(deps, rows[0], attempt.attemptId, wire)).state, 'paid')
    assert.equal(chain.sends.length, 1)
  })
  it('does not broadcast a transaction for another attempt, payer or blockhash, or after expiry', async () => {
    const { chain, deps, rows } = setup()
    const attempt = await ready(deps)
    const wire = signedWire(SIGNATURE, PAYER, attempt.blockhash)
    assert.equal((await submit(deps, rows[0], 'attempt-other', wire)).state, 'invalid')
    assert.equal(
      (await submit(deps, rows[0], attempt.attemptId, signedWire(SIGNATURE, PAYEE, attempt.blockhash)))
        .state,
      'invalid'
    )
    assert.equal(
      (await submit(deps, rows[0], attempt.attemptId, signedWire(SIGNATURE, PAYER, PAYEE))).state,
      'invalid'
    )
    assert.equal((await submit(deps, rows[0], attempt.attemptId, 'not base64 !!')).state, 'invalid')
    chain.height = attempt.lastValidBlockHeight + 1
    assert.equal((await submit(deps, rows[0], attempt.attemptId, wire)).state, 'invalid')
    assert.equal(chain.sends.length, 0)
    assert.equal(rows[0]?.status, 'awaiting')
  })
  it('returns to unpaid when the node refuses the transaction before forwarding it', async () => {
    const { chain, deps, rows } = setup()
    const attempt = await ready(deps)
    chain.refuse = 'the wallet does not hold enough USDC or SOL'
    const out = await submit(
      deps,
      rows[0],
      attempt.attemptId,
      signedWire(SIGNATURE, PAYER, attempt.blockhash)
    )
    assert.partialDeepStrictEqual(out, {
      state: 'awaiting',
      detail: 'Not sent: the wallet does not hold enough USDC or SOL.',
    })
    assert.partialDeepStrictEqual(rows[0], {
      status: 'awaiting',
      signature: null,
    })
  })
  it('an ambiguous broadcast stays pending, blocks a second payment, and reconciles by signature', async () => {
    const { chain, deps, rows } = setup()
    const attempt = await ready(deps)
    chain.sendThrows = true
    const out = await submit(
      deps,
      rows[0],
      attempt.attemptId,
      signedWire(SIGNATURE, PAYER, attempt.blockhash)
    )
    assert.equal(out.state, 'submitted')
    assert.equal((await begin(deps, winner, 'devnet', PAYER, null)).state, 'submitted')
    chain.landed.set(SIGNATURE, real)
    assert.equal((await begin(deps, winner, 'devnet', PAYER, null)).state, 'paid')
  })
  it('a signature that never lands is released only after its blockhash expired', async () => {
    const { chain, deps, rows } = setup()
    const attempt = await ready(deps)
    await submit(deps, rows[0], attempt.attemptId, signedWire(SIGNATURE, PAYER, attempt.blockhash))
    assert.equal((await recheck(deps, rows[0])).state, 'submitted')
    chain.height = attempt.lastValidBlockHeight + 1
    assert.equal((await recheck(deps, rows[0])).state, 'awaiting')
    assert.partialDeepStrictEqual(rows[0], {
      status: 'awaiting',
      signature: null,
      rejected_signature: SIGNATURE,
      note: 'expired',
    })
  })
  it('finds a payment by its reference when the browser never reported the signature', async () => {
    const { chain, deps, rows } = setup()
    const attempt = await ready(deps)
    chain.byReference = [
      {
        signature: 'failed-one',
        failed: true,
      },
      {
        signature: SIGNATURE,
        failed: false,
      },
    ]
    chain.landed.set(SIGNATURE, real)
    assert.equal((await begin(deps, winner, 'devnet', PAYER, null)).state, 'locked')
    chain.height = attempt.lastValidBlockHeight + 1
    const out = await begin(deps, winner, 'devnet', PAYER, null)
    assert.equal(out.state, 'paid')
    assert.partialDeepStrictEqual(rows[0], {
      status: 'paid',
      signature: SIGNATURE,
    })
  })
  it('rejects a finalized transaction that failed or does not match, and never marks it paid', async () => {
    for (const [mutate, note] of [
      [
        (tx) => {
          tx.meta.err = {
            InstructionError: [1, 'Custom'],
          }
        },
        'failed',
      ],
      [
        (tx) => {
          tx.transaction.message.instructions[1].parsed.info.tokenAmount.amount = '1'
        },
        'wrong_amount',
      ],
      [
        (tx) => {
          tx.meta.postTokenBalances[0].owner = PAYER
        },
        'wrong_recipient',
      ],
      [
        (tx) => {
          tx.transaction.message.instructions[1].parsed.info.mint = NETWORKS.mainnet.mint
        },
        'wrong_mint',
      ],
      [
        (tx) => {
          tx.transaction.message.instructions.pop()
        },
        'missing_reference',
      ],
      [
        (tx) => {
          tx.transaction.message.accountKeys[1].signer = false
        },
        'wrong_signer',
      ],
    ]) {
      const { chain, deps, rows } = setup()
      const attempt = await ready(deps)
      await submit(deps, rows[0], attempt.attemptId, signedWire(SIGNATURE, PAYER, attempt.blockhash))
      const tx = structuredClone(real)
      mutate(tx)
      chain.landed.set(SIGNATURE, tx)
      assert.equal((await recheck(deps, rows[0])).state, 'awaiting')
      assert.partialDeepStrictEqual(rows[0], {
        status: 'awaiting',
        signature: null,
        rejected_signature: SIGNATURE,
        note,
        verified_at: null,
      })
    }
  })
  it('keeps devnet and mainnet as separate records, and a devnet transfer cannot settle mainnet', async () => {
    const { chain, deps, rows } = setup()
    const dev = await ready(deps)
    const main = await begin(deps, winner, 'mainnet', PAYER, null)
    assert.equal(main.state, 'ready')
    assert.deepEqual(
      rows.map((r) => [r.network, r.mint]),
      [
        ['devnet', NETWORKS.devnet.mint],
        ['mainnet', NETWORKS.mainnet.mint],
      ]
    )
    if (main.state !== 'ready') return
    await submit(
      deps,
      rows[1],
      main.attempt.attemptId,
      signedWire(SIGNATURE, PAYER, main.attempt.blockhash)
    )
    chain.landed.set(SIGNATURE, real)
    assert.equal((await recheck(deps, rows[1])).state, 'awaiting')
    assert.partialDeepStrictEqual(rows[1], {
      status: 'awaiting',
      note: 'wrong_mint',
    })
    assert.equal(dev.reference, REFERENCE)
  })
})
