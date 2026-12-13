import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createVault,
  sealRecord,
  openRecord,
  addRecord,
  removeRecord,
  unlockWithPassphrase,
  unlockWithRecovery,
  exportRecovery,
  exportCiphertext,
  parseVault,
  restoreVault,
  changePassphrase,
  wipeKeys,
  fromBase64,
  toBase64,
  VaultError,
} from '../src/vault/vault.js'

const IT = 1200 // low PBKDF2 cost for tests only
const PASS = 'correct horse battery'
const secret = {
  cases: [{ id: 'm01', input: { instruction: 'claim my fees' }, label: false, baseline: true }],
}

async function fresh() {
  const { vault, keys } = await createVault({ passphrase: PASS, iterations: IT })
  const record = await sealRecord(vault, { kind: 'cases', title: 'Private set', payload: secret })
  return { vault: addRecord(vault, record), keys, record }
}
const flip = (b64, at = 5) => {
  const bytes = fromBase64(b64)
  bytes[at] ^= 1
  return toBase64(bytes)
}
const rejects = (p, code) => assert.rejects(p, (e) => e instanceof VaultError && e.code === code)

test('roundtrip: seal while locked, open with passphrase', async () => {
  const { vault, record } = await fresh()
  const keys = await unlockWithPassphrase(vault, PASS)
  const opened = await openRecord(vault, keys, record)
  assert.equal(opened.title, 'Private set')
  assert.deepEqual(opened.payload, secret)
})

test('stored form holds no plaintext', async () => {
  const { vault } = await fresh()
  const stored = exportCiphertext(vault)
  for (const leak of ['claim my fees', 'Private set', 'instruction', PASS])
    assert.equal(stored.includes(leak), false)
  assert.equal(fromBase64(vault.records[0].kemCt).length, 1088)
})

test('each record uses fresh key material', async () => {
  const { vault } = await fresh()
  const a = await sealRecord(vault, { kind: 'run', title: 't', payload: 1 })
  const b = await sealRecord(vault, { kind: 'run', title: 't', payload: 1 })
  assert.notEqual(a.kemCt, b.kemCt)
  assert.notEqual(a.salt, b.salt)
  assert.notEqual(a.ct, b.ct)
})

test('tampering is rejected: ciphertext, KEM ciphertext, salt, nonce and header', async () => {
  const { vault, keys, record } = await fresh()
  for (const field of ['ct', 'kemCt', 'salt', 'iv']) {
    await rejects(openRecord(vault, keys, { ...record, [field]: flip(record[field]) }), 'tampered')
  }
  await rejects(openRecord(vault, keys, { ...record, kind: 'run' }), 'tampered')
  await rejects(
    openRecord(vault, keys, { ...record, createdAt: '2000-01-01T00:00:00.000Z' }),
    'tampered'
  )
  await rejects(openRecord({ ...vault, vaultId: '0'.repeat(24) }, keys, record), 'tampered')
})

test('a record cannot be moved into another vault', async () => {
  const a = await fresh()
  const b = await fresh()
  await rejects(openRecord(b.vault, b.keys, a.record), 'tampered')
})

test('wrong passphrase and altered key wrap are rejected', async () => {
  const { vault } = await fresh()
  await rejects(unlockWithPassphrase(vault, 'wrong passphrase!'), 'wrong_passphrase')
  await rejects(
    unlockWithPassphrase({ ...vault, wrap: { ...vault.wrap, ct: flip(vault.wrap.ct) } }, PASS),
    'wrong_passphrase'
  )
  await rejects(createVault({ passphrase: 'short', iterations: IT }), 'weak_passphrase')
})

test("recovery secret unlocks; another vault's secret does not", async () => {
  const a = await fresh()
  const b = await fresh()
  const recovery = await exportRecovery(a.vault, a.keys)
  assert.equal(recovery.includes(PASS), false)
  const keys = unlockWithRecovery(a.vault, recovery)
  assert.deepEqual((await openRecord(a.vault, keys, a.record)).payload, secret)
  assert.throws(
    () => unlockWithRecovery(b.vault, recovery),
    (e) => e.code === 'wrong_key'
  )
  assert.throws(
    () => unlockWithRecovery(a.vault, '{}'),
    (e) => e.code === 'bad_recovery'
  )
})

test('export → import → restore with a new passphrase', async () => {
  const a = await fresh()
  const ciphertext = exportCiphertext(a.vault)
  const recovery = await exportRecovery(a.vault, a.keys)
  const { vault, recordCount } = await restoreVault({
    ciphertext,
    recovery,
    passphrase: 'a brand new phrase',
    iterations: IT,
  })
  assert.equal(recordCount, 1)
  await rejects(unlockWithPassphrase(vault, PASS), 'wrong_passphrase')
  const keys = await unlockWithPassphrase(vault, 'a brand new phrase')
  assert.deepEqual((await openRecord(vault, keys, vault.records[0])).payload, secret)
})

test('restore refuses a vault with any record that fails authentication', async () => {
  const a = await fresh()
  const recovery = await exportRecovery(a.vault, a.keys)
  const broken = { ...a.vault, records: [{ ...a.record, ct: flip(a.record.ct) }] }
  await rejects(
    restoreVault({
      ciphertext: JSON.stringify(broken),
      recovery,
      passphrase: 'a brand new phrase',
      iterations: IT,
    }),
    'tampered'
  )
})

test('untrusted vault files are parsed strictly', async () => {
  const { vault } = await fresh()
  assert.deepEqual(parseVault(exportCiphertext(vault)), vault)
  const bad = (v) =>
    assert.throws(
      () => parseVault(typeof v === 'string' ? v : JSON.stringify(v)),
      (e) => e.code === 'corrupt'
    )
  bad('not json')
  bad({ ...vault, format: 'other' })
  bad({ ...vault, publicKey: 'AAAA' })
  bad({ ...vault, records: [{ ...vault.records[0], kind: 'script' }] })
  bad({ ...vault, records: [vault.records[0], vault.records[0]] })
  bad({ ...vault, wrap: { ...vault.wrap, iterations: 1 } })
  const extra = parseVault(
    JSON.stringify({ ...vault, injected: 'x', records: [{ ...vault.records[0], plaintext: 'x' }] })
  )
  assert.equal('injected' in extra, false)
  assert.equal('plaintext' in extra.records[0], false)
})

test('change passphrase, remove record, wipe keys', async () => {
  const { vault, keys, record } = await fresh()
  const next = await changePassphrase(vault, keys, 'second passphrase')
  await rejects(unlockWithPassphrase(next, PASS), 'wrong_passphrase')
  assert.equal(removeRecord(next, record.id).records.length, 0)
  wipeKeys(keys)
  assert.equal(
    keys.seed.every((b) => b === 0),
    true
  )
  assert.equal(
    keys.secretKey.every((b) => b === 0),
    true
  )
  await rejects(openRecord(vault, keys, record), 'tampered')
})
