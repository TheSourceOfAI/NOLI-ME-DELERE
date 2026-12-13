import test from 'node:test'
import assert from 'node:assert/strict'
import { MARKETS, starterEntries } from '../../src/engine/markets.js'
import { evaluator } from '../worker.mjs'
import { attest, checkSignature, projection, summary, verifyProof } from '../attest.mjs'

const m = MARKETS[0],
  job = { cases: m.cases, entries: starterEntries(m), config: m.defaults }
const pins = Array.from({ length: 5 }, (_, i) => Buffer.alloc(48, i + 1))
const env = {
  PHALA_TDX_PINS: pins.map((b) => b.toString('hex')).join(','),
  PHALA_WORKER_URL: 'https://worker.test',
}
function harness(change = (v) => v) {
  let payload,
    data,
    sends = 0
  const engine = evaluator({
    async getQuote(d) {
      data = d
      return { quote: 'fe'.repeat(1200) }
    },
  })
  const request = async (_, url, { body }) => {
    if (url.endsWith('keys')) return engine.keys(body)
    payload = body
    sends++
    return engine.score(body)
  }
  const dcap = async () =>
    change({
      status: 'UpToDate',
      report: {
        type: 'td10',
        data: {
          tdAttributes: Buffer.alloc(8),
          mrTd: pins[0],
          rtMr0: pins[1],
          rtMr1: pins[2],
          rtMr2: pins[3],
          rtMr3: pins[4],
          reportData: data,
        },
      },
    })
  return {
    run: () => attest(job, env, request, dcap),
    body: () => payload,
    sends: () => sends,
    replay: () => engine.score(payload),
  }
}
test('Encrypted two-party ML-KEM flow with a simulated TDX quote, no private fields on wire', async () => {
  const h = harness()
  const proof = await h.run()
  assert.equal(proof.verified, true)
  assert.deepEqual(proof.receipt, summary(job))
  assert(!JSON.stringify(h.body()).includes('instruction'))
  assert(!JSON.stringify(proof).includes('wallet_note'))
  assert(!JSON.stringify(projection(job).cases).includes('wallet_note'))
  assert.throws(h.replay)
  assert.throws(
    () => checkSignature({ ...proof, receipt: { ...proof.receipt, caseCount: 101 } }),
    /signature/
  )
  assert.throws(() => checkSignature({ ...proof, digest: 'b'.repeat(64) }), /signature/)
  // The production verifier never accepts simulated evidence.
  await assert.rejects(verifyProof(proof, env))
})
for (const [name, change] of Object.entries({
  'wrong TCB': (v) => {
    v.status = 'OutOfDate'
    return v
  },
  'wrong worker': (v) => {
    v.report.data.rtMr3 = Buffer.alloc(48, 7)
    return v
  },
  'different session key': (v) => {
    v.report.data.reportData = Buffer.alloc(64, 9)
    return v
  },
  'debug mode': (v) => {
    v.report.data.tdAttributes[0] = 1
    return v
  },
})) {
  test(name + ' fails before the encrypted payload is sent', async () => {
    const h = harness(change)
    await assert.rejects(h.run())
    assert.equal(h.sends(), 0)
  })
}
test('Third party bids and external predictions are excluded from remote jobs', () => {
  for (const bad of [{ source: 'bid' }, { kind: 'decisions' }])
    assert.throws(() => projection({ ...job, entries: [{ ...job.entries[0], ...bad }] }))
})
test('Signed receipt survives the browser export shape and omits excluded rules', async () => {
  const proof = await harness().run()
  const { caseCount, winnerId, ranking, scores } = proof.receipt
  assert.deepEqual(scores.map((s) => s.id).sort(), [...ranking].sort())
  assert(scores.length < job.entries.length)
  const exported = JSON.parse(
    JSON.stringify({
      marketId: m.id,
      kind: 'source-connect-attestation',
      receivedAt: new Date().toISOString(),
      verified: true,
      digest: proof.digest,
      evidence: proof.evidence,
      receipt: {
        caseCount,
        winnerId,
        ranking,
        scores: scores.map(({ id, score, fixes, regressions }) => ({ id, score, fixes, regressions })),
      },
    })
  )
  checkSignature(exported)
  assert(!JSON.stringify(exported).includes('"cases"'))
  exported.receipt.scores[0].score++
  assert.throws(() => checkSignature(exported))
})
