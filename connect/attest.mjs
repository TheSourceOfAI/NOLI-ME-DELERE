import { getCollateralAndVerify } from '@phala/dcap-qvl'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import {
  createPublicKey,
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  verify,
} from 'node:crypto'
import {
  canonicalJson,
  evaluateChallenge,
  projectInput,
  validateCases,
  normalizeConfig,
} from '../src/engine/scoring.js'
import { FIELD_RE, validateSpec } from '../src/engine/rules.js'
import { api, check, hash, httpsOrigin, random } from './common.mjs'

export const domain = 'SOURCE/score/v1'
const message = (x) => Buffer.from(canonicalJson(x))
const hex = (b) => Buffer.from(b).toString('hex')
export const enc = (b) => Buffer.from(b).toString('base64url')
export const dec = (s) => Buffer.from(s, 'base64url')
export const binding = ({ nonce, kem, signer }) =>
  Buffer.from(hash(message({ domain, nonce, kem, signer }), 'sha512'), 'hex')
export function projection({ cases, entries, config }) {
  check(
    Array.isArray(cases) && cases.length && cases.length <= 500 && validateCases(cases).ok,
    'Use 1–500 labelled cases.'
  )
  check(
    Array.isArray(entries) &&
      entries.length > 0 &&
      entries.length <= 32 &&
      new Set(entries.map((e) => e.id)).size === entries.length,
    'Use 1–32 distinct rule specialists.'
  )
  check(
    config &&
      Array.isArray(config.allowedFields) &&
      config.allowedFields.length > 0 &&
      config.allowedFields.every(
        (f) =>
          typeof f === 'string' &&
          FIELD_RE.test(f) &&
          !/^(label|baseline|note|password|secret|private_key|target|answer|token|api_key|constructor|prototype)$/.test(
            f
          )
      ),
    'Check permitted fields.'
  )
  check(
    [config.maxPriceUsd, config.regressionPenalty].every((n) => Number.isFinite(n) && n >= 0),
    'Invalid review terms.'
  )
  const terms = normalizeConfig(config)
  const rules = entries.map((e) => {
    check(
      !['bid', 'user-supplied'].includes(e.source) &&
        ['rules', undefined].includes(e.kind) &&
        validateSpec(e.spec).ok &&
        typeof e.id === 'string' &&
        e.id.length <= 100 &&
        Number.isFinite(e.priceUsd) &&
        e.priceUsd >= 0,
      'Only owned, valid, priced rule sets can be exported.'
    )
    return { id: e.id, kind: 'rules', priceUsd: e.priceUsd, spec: e.spec }
  })
  const rows = cases.map((c, i) => ({
    id: 'c' + String(i + 1).padStart(Math.max(2, String(cases.length).length), '0'),
    input: projectInput(c.input, terms.allowedFields),
    label: c.label,
    baseline: c.baseline,
  }))
  const job = { cases: rows, entries: rules, config: terms }
  check(message(job).length <= 1500000, 'Reduce the job to under 1.5 MB.')
  return job
}
export function summary(job) {
  const r = evaluateChallenge(job)
  return {
    caseCount: r.caseCount,
    winnerId: r.winnerId,
    ranking: r.ranking,
    scores: r.entries
      .filter((e) => e.status === 'scored')
      .map(({ id, score, fixes, regressions }) => ({
        id,
        score,
        fixes,
        regressions,
      })),
  }
}
export const commitment = (salt, job) => hash(message({ domain, salt, job }))
export const signed = ({ nonce, digest, receipt }) => message({ domain, nonce, digest, receipt })
const measurements = ['mrTd', 'rtMr0', 'rtMr1', 'rtMr2', 'rtMr3']
export function policy(env) {
  const pins = String(env.PHALA_TDX_PINS || '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
  check(
    pins.length === 5 &&
      pins.every((v) => /^[a-f0-9]{96}$/.test(v)) &&
      !/^0+$/.test(pins[0]) &&
      !/^0+$/.test(pins[4]),
    'Pin the reviewed worker’s MRTD and four RTMR measurements.'
  )
  return pins
}
export function verifyMeasurements(verified, evidence, pins) {
  const report = verified?.report
  const t =
    report?.type === 'td10'
      ? report.data
      : report?.type === 'td15'
        ? report.data.base
        : report?.type === 'td15ex'
          ? report.data.base.base
          : null
  check(
    verified.status === 'UpToDate' && t && t.tdAttributes?.length === 8 && !(t.tdAttributes[0] & 1),
    'A current non-debug TDX quote is required.'
  )
  check(
    measurements.every((k, i) => hex(t[k]) === pins[i]),
    'Evaluator measurements differ from the pinned release.'
  )
  check(
    hex(t.reportData) === hex(binding(evidence)),
    'TDX quote does not bind this session and its keys.'
  )
}
export async function verifyAttestation(evidence, nonce, pins, dcap = getCollateralAndVerify) {
  check(
    evidence?.nonce === nonce &&
      /^[a-f0-9]{64}$/.test(nonce) &&
      typeof evidence.quote === 'string' &&
      /^[0-9a-f]{1800,65536}$/i.test(evidence.quote) &&
      evidence.quote.length % 2 === 0,
    'Malformed or stale quote.'
  )
  check(
    dec(evidence.kem).length === 1184 && dec(evidence.signer).length === 44,
    'Invalid evaluator keys.'
  )
  const verified = await dcap(Buffer.from(evidence.quote, 'hex'), undefined, {
    signal: AbortSignal.timeout(30000),
  })
  verifyMeasurements(verified, evidence, pins)
}
function aesKey(ss, nonce, purpose) {
  return Buffer.from(hkdfSync('sha256', ss, Buffer.from(nonce, 'hex'), domain + '/' + purpose, 32))
}
export function seal(value, ss, nonce, purpose) {
  const iv = randomBytes(12),
    key = aesKey(ss, nonce, purpose)
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(nonce))
    return {
      iv: enc(iv),
      data: enc(Buffer.concat([cipher.update(message(value)), cipher.final()])),
      tag: enc(cipher.getAuthTag()),
    }
  } finally {
    key.fill(0)
  }
}
export function unseal(box, ss, nonce, purpose) {
  const key = aesKey(ss, nonce, purpose)
  try {
    check(dec(box.iv).length === 12 && dec(box.tag).length === 16)
    const cipher = createDecipheriv('aes-256-gcm', key, dec(box.iv), { authTagLength: 16 })
    cipher.setAAD(Buffer.from(nonce))
    cipher.setAuthTag(dec(box.tag))
    return JSON.parse(Buffer.concat([cipher.update(dec(box.data)), cipher.final()]).toString('utf8'))
  } finally {
    key.fill(0)
  }
}
export function checkSignature({ evidence, receipt, digest }) {
  const key = createPublicKey({ key: dec(evidence.signer), type: 'spki', format: 'der' })
  check(
    key.asymmetricKeyType === 'ed25519' &&
      /^[a-f0-9]{64}$/.test(digest) &&
      verify(null, signed({ nonce: evidence.nonce, digest, receipt }), key, dec(evidence.signature)),
    'Invalid score signature.'
  )
}
export async function verifyProof(proof, env) {
  await verifyAttestation(proof.evidence, proof.evidence.nonce, policy(env))
  checkSignature(proof)
  return { signatureAndMeasurements: true, digest: proof.digest, receipt: proof.receipt }
}
// Trust is established before transmitting the job. A fresh random salt protects low-entropy labels.
export async function attest(input, env, request = api(), dcap = getCollateralAndVerify) {
  const job = projection(input),
    pins = policy(env),
    origin = httpsOrigin(env.PHALA_WORKER_URL)
  const nonce = random()
  const e = await request('Phala worker', origin + '/v1/keys', { body: { nonce } })
  const evidence = { nonce: e.nonce, kem: e.kem, signer: e.signer, quote: e.quote }
  await verifyAttestation(evidence, nonce, pins, dcap)
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(dec(evidence.kem))
  try {
    const salt = random(),
      digest = commitment(salt, job)
    const body = { nonce, kem: enc(cipherText), box: seal({ job, salt }, sharedSecret, nonce, 'input') }
    const res = await request('Phala evaluator', origin + '/v1/score', { body, timeout: 40000 })
    const v = unseal(res.box, sharedSecret, nonce, 'output')
    check(
      v.digest === digest && canonicalJson(v.receipt) === canonicalJson(summary(job)),
      'Receipt disagrees with local scoring or inputs.'
    )
    const proof = { digest, receipt: v.receipt, evidence: { ...evidence, signature: v.signature } }
    checkSignature(proof)
    return { ...proof, verified: true }
  } finally {
    sharedSecret.fill(0)
  }
}
