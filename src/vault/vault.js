// SOURCE vault: client-side authenticated encryption. Pure ES module (WebCrypto +
// @noble/post-quantum); runs in the browser and under node:test.
//
// Per record:
//   1. ML-KEM-768 encapsulation to the vault public key → fresh 32-byte shared secret
//   2. HKDF-SHA-256(shared secret, random 32-byte salt, fixed info) → AES-256 key
//   3. AES-256-GCM with a random 96-bit nonce; the record header is bound as AAD
//
// The decapsulation key is derived from a 64-byte recovery secret. At rest that
// secret exists only wrapped under a passphrase (PBKDF2-SHA-256 → AES-256-GCM)
// or in the recovery file the user exports and keeps elsewhere.

import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'

export const VAULT_FORMAT = 'source-vault/1'
export const RECOVERY_FORMAT = 'source-recovery/1'
export const DEFAULT_ITERATIONS = 600000
export const RECORD_KINDS = Object.freeze(['run', 'ruleset', 'cases'])
export const MAX_VAULT_BYTES = 4_000_000

const HKDF_INFO = new TextEncoder().encode('SOURCE vault record key v1')
const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true })
const subtle = () => globalThis.crypto.subtle
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))

export function toBase64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
export function fromBase64(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text))
    throw new VaultError('corrupt', 'Not valid base64')
  const s = atob(text)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}
const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

export class VaultError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'VaultError'
    this.code = code
  }
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

function keysFromSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== 64)
    throw new VaultError('bad_recovery', 'Recovery secret must be 64 bytes')
  const { publicKey, secretKey } = ml_kem768.keygen(seed)
  return { seed, publicKey, secretKey }
}

async function passphraseKey(passphrase, salt, iterations) {
  const material = await subtle().importKey(
    'raw',
    enc.encode(passphrase.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

const wrapAad = (vaultId) => enc.encode(`${VAULT_FORMAT}|wrap|${vaultId}`)

async function wrapSeed(seed, passphrase, vaultId, iterations) {
  if (typeof passphrase !== 'string' || passphrase.length < 10) {
    throw new VaultError('weak_passphrase', 'Use a passphrase of at least 10 characters')
  }
  const salt = random(16)
  const iv = random(12)
  const key = await passphraseKey(passphrase, salt, iterations)
  const ct = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: wrapAad(vaultId) }, key, seed)
  )
  return { kdf: 'PBKDF2-SHA-256', iterations, salt: toBase64(salt), iv: toBase64(iv), ct: toBase64(ct) }
}

export async function fingerprint(publicKey) {
  const digest = new Uint8Array(await subtle().digest('SHA-256', publicKey))
  return toHex(digest.subarray(0, 8)).replace(/(.{4})(?=.)/g, '$1-')
}

/** Create an empty vault. Returns the vault (safe to store) and the unlocked keys (memory only). */
export async function createVault({
  passphrase,
  iterations = DEFAULT_ITERATIONS,
  now = new Date().toISOString(),
}) {
  const keys = keysFromSeed(random(64))
  const vaultId = toHex(random(12))
  const vault = {
    format: VAULT_FORMAT,
    vaultId,
    createdAt: now,
    kem: 'ML-KEM-768',
    publicKey: toBase64(keys.publicKey),
    wrap: await wrapSeed(keys.seed, passphrase, vaultId, iterations),
    records: [],
  }
  return { vault, keys }
}

function checkKeysMatch(vault, keys) {
  if (!equalBytes(keys.publicKey, fromBase64(vault.publicKey))) {
    throw new VaultError('wrong_key', 'That secret does not belong to this vault')
  }
  return keys
}

export async function unlockWithPassphrase(vault, passphrase) {
  const { wrap } = vault
  let seed
  try {
    const key = await passphraseKey(passphrase, fromBase64(wrap.salt), wrap.iterations)
    seed = new Uint8Array(
      await subtle().decrypt(
        { name: 'AES-GCM', iv: fromBase64(wrap.iv), additionalData: wrapAad(vault.vaultId) },
        key,
        fromBase64(wrap.ct)
      )
    )
  } catch {
    throw new VaultError('wrong_passphrase', 'Wrong passphrase, or the vault file was altered')
  }
  return checkKeysMatch(vault, keysFromSeed(seed))
}

/** The recovery file: the only copy of the secret outside the passphrase wrap. */
export async function exportRecovery(vault, keys) {
  return JSON.stringify(
    {
      format: RECOVERY_FORMAT,
      vaultId: vault.vaultId,
      publicKeyFingerprint: await fingerprint(keys.publicKey),
      secret: toBase64(keys.seed),
      warning:
        'Anyone holding this file can read every record in the vault. Keep it offline and apart from the ciphertext export.',
    },
    null,
    2
  )
}

export function parseRecovery(text) {
  let obj
  try {
    obj = JSON.parse(text)
  } catch {
    throw new VaultError('bad_recovery', 'Recovery file is not valid JSON')
  }
  if (!obj || obj.format !== RECOVERY_FORMAT || typeof obj.secret !== 'string') {
    throw new VaultError('bad_recovery', 'Not a SOURCE recovery file')
  }
  const seed = fromBase64(obj.secret)
  if (seed.length !== 64) throw new VaultError('bad_recovery', 'Recovery secret has the wrong length')
  return seed
}

export function unlockWithRecovery(vault, recoveryText) {
  return checkKeysMatch(vault, keysFromSeed(parseRecovery(recoveryText)))
}

/** Replace the passphrase wrap. Requires unlocked keys. */
export async function changePassphrase(vault, keys, passphrase, iterations = vault.wrap.iterations) {
  checkKeysMatch(vault, keys)
  return { ...vault, wrap: await wrapSeed(keys.seed, passphrase, vault.vaultId, iterations) }
}

const recordAad = (vaultId, r) =>
  enc.encode(JSON.stringify([VAULT_FORMAT, vaultId, r.id, r.kind, r.createdAt]))

async function recordKey(sharedSecret, salt, usage) {
  const ikm = await subtle().importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey'])
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: HKDF_INFO },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage]
  )
}

/**
 * Encrypt one record to the vault's public key. Works while the vault is
 * locked: sealing needs no secret. The title is encrypted with the payload.
 */
export async function sealRecord(vault, { kind, title, payload, now = new Date().toISOString() }) {
  if (!RECORD_KINDS.includes(kind)) throw new VaultError('bad_record', `Unknown record kind "${kind}"`)
  const head = { id: toHex(random(10)), kind, createdAt: now }
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(fromBase64(vault.publicKey))
  const salt = random(32)
  const iv = random(12)
  const key = await recordKey(sharedSecret, salt, 'encrypt')
  sharedSecret.fill(0)
  const plaintext = enc.encode(JSON.stringify({ title: String(title ?? ''), payload }))
  const ct = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv, additionalData: recordAad(vault.vaultId, head) },
      key,
      plaintext
    )
  )
  plaintext.fill(0)
  return {
    ...head,
    kemCt: toBase64(cipherText),
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(ct),
  }
}

/** Decrypt and authenticate one record. Any altered byte, header included, is rejected. */
export async function openRecord(vault, keys, record) {
  try {
    const sharedSecret = ml_kem768.decapsulate(fromBase64(record.kemCt), keys.secretKey)
    const key = await recordKey(sharedSecret, fromBase64(record.salt), 'decrypt')
    sharedSecret.fill(0)
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: fromBase64(record.iv), additionalData: recordAad(vault.vaultId, record) },
      key,
      fromBase64(record.ct)
    )
    const { title, payload } = JSON.parse(dec.decode(plain))
    return { id: record.id, kind: record.kind, createdAt: record.createdAt, title, payload }
  } catch {
    throw new VaultError(
      'tampered',
      'Record failed authentication: wrong key, or the ciphertext was altered'
    )
  }
}

export const addRecord = (vault, record) => ({ ...vault, records: [...vault.records, record] })
export const removeRecord = (vault, id) => ({
  ...vault,
  records: vault.records.filter((r) => r.id !== id),
})

/** Ciphertext export: everything in storage, nothing readable without the passphrase or recovery secret. */
export function exportCiphertext(vault) {
  return JSON.stringify(vault, null, 2)
}

const isB64 = (v, min = 1) =>
  typeof v === 'string' && v.length >= min && /^[A-Za-z0-9+/]*={0,2}$/.test(v)

/** Strictly parse an untrusted vault file. Throws VaultError("corrupt") with the reason. */
export function parseVault(text) {
  const bad = (why) => new VaultError('corrupt', `Not a usable vault file: ${why}`)
  if (typeof text !== 'string' || text.length > MAX_VAULT_BYTES) throw bad('too large')
  let v
  try {
    v = JSON.parse(text)
  } catch {
    throw bad('not JSON')
  }
  if (!v || typeof v !== 'object' || v.format !== VAULT_FORMAT) throw bad('wrong format marker')
  if (typeof v.vaultId !== 'string' || !/^[0-9a-f]{24}$/.test(v.vaultId)) throw bad('vault id')
  if (typeof v.createdAt !== 'string' || v.kem !== 'ML-KEM-768') throw bad('header')
  if (!isB64(v.publicKey) || fromBase64(v.publicKey).length !== 1184) throw bad('public key')
  const w = v.wrap
  if (
    !w ||
    w.kdf !== 'PBKDF2-SHA-256' ||
    !Number.isInteger(w.iterations) ||
    w.iterations < 1000 ||
    w.iterations > 10_000_000
  )
    throw bad('key wrap')
  if (!isB64(w.salt) || !isB64(w.iv) || !isB64(w.ct)) throw bad('key wrap')
  if (!Array.isArray(v.records) || v.records.length > 5000) throw bad('records')
  const ids = new Set()
  const records = v.records.map((r) => {
    if (!r || typeof r.id !== 'string' || !/^[0-9a-f]{20}$/.test(r.id) || ids.has(r.id))
      throw bad('record id')
    ids.add(r.id)
    if (!RECORD_KINDS.includes(r.kind) || typeof r.createdAt !== 'string') throw bad('record header')
    if (!isB64(r.kemCt) || !isB64(r.salt) || !isB64(r.iv) || !isB64(r.ct)) throw bad('record body')
    return {
      id: r.id,
      kind: r.kind,
      createdAt: r.createdAt,
      kemCt: r.kemCt,
      salt: r.salt,
      iv: r.iv,
      ct: r.ct,
    }
  })
  return {
    format: VAULT_FORMAT,
    vaultId: v.vaultId,
    createdAt: v.createdAt,
    kem: v.kem,
    publicKey: v.publicKey,
    wrap: { kdf: w.kdf, iterations: w.iterations, salt: w.salt, iv: w.iv, ct: w.ct },
    records,
  }
}

/**
 * Safe restore: nothing is returned unless the file parses, the recovery
 * secret matches its public key and every record authenticates. The caller
 * replaces local storage only after this resolves.
 */
export async function restoreVault({
  ciphertext,
  recovery,
  passphrase,
  iterations = DEFAULT_ITERATIONS,
}) {
  const parsed = parseVault(ciphertext)
  const keys = unlockWithRecovery(parsed, recovery)
  for (const record of parsed.records) await openRecord(parsed, keys, record)
  const vault = await changePassphrase(parsed, keys, passphrase, iterations)
  return { vault, keys, recordCount: parsed.records.length }
}

/** Best-effort zeroing of key material held in memory. */
export function wipeKeys(keys) {
  keys?.seed?.fill(0)
  keys?.secretKey?.fill(0)
}
