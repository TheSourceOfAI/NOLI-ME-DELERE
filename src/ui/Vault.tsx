import { useEffect, useState, useRef } from 'react'
import * as safe from '../vault/vault.js'
import { useDesk, download, message, fresh, checkedCases, checkedSpec, type Desk } from '../models'
import { reproduceReport, type Report, type RulesEntry } from '../engine/scoring.js'
import { replayMarket } from './review'
import type { ChallengeConfig } from '../engine/scoring.js'
import { Panel, Head, Upload, Sprite, InlineError } from './parts'
const key = 'source:encrypted:1'
export function useVault(notify: (text: string) => void) {
  const [vault, setVault] = useState<safe.Vault | null>(() => {
    try {
      const v = localStorage.getItem(key)
      return v ? safe.parseVault(v) : null
    } catch {
      return null
    }
  })
  const [secret, setSecret] = useState<safe.VaultKeys | null>(null)
  const active = useRef(vault)
  const keys = useRef(secret)
  const [pending, setPending] = useState<{
    kind: safe.RecordKind
    title: string
    payload: unknown
  } | null>(null)
  const lock = () => {
    safe.wipeKeys(keys.current)
    keys.current = null
    setSecret(null)
    setPending(null)
  }
  function persist(v: safe.Vault, k?: safe.VaultKeys) {
    const old = localStorage.getItem(key)
    if (old && (!active.current || safe.exportCiphertext(active.current) !== old))
      throw Error('The stored vault changed. Reload this page to avoid overwriting it.')
    const data = safe.exportCiphertext(v)
    safe.parseVault(data)
    localStorage.setItem(key, data)
    active.current = v
    setVault(v)
    if (k) {
      safe.wipeKeys(keys.current)
      keys.current = k
      setSecret(k)
    }
  }
  function unlock(k: safe.VaultKeys) {
    keys.current = k
    setSecret(k)
  }
  const save = async (kind: safe.RecordKind, title: string, payload: unknown) => {
    const v = active.current
    if (!v || !keys.current) {
      setPending({ kind, title, payload })
      location.hash = 'vault'
      notify('Unlock or create your vault to save this item.')
      return
    }
    const record = await safe.sealRecord(v, { kind, title, payload })
    if (active.current !== v || !keys.current) throw Error('Vault changed while sealing. Try again.')
    persist(safe.addRecord(v, record))
    setPending(null)
    notify('Encrypted and saved on this device.')
  }
  useEffect(() => {
    if (!secret) return
    let timer: ReturnType<typeof setTimeout>
    const reset = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        lock()
        notify('Vault locked after ten minutes of inactivity.')
      }, 600000)
    }
    reset()
    addEventListener('pointerdown', reset)
    addEventListener('keydown', reset)
    addEventListener('pagehide', lock)
    return () => {
      clearTimeout(timer)
      removeEventListener('pointerdown', reset)
      removeEventListener('keydown', reset)
      removeEventListener('pagehide', lock)
    }
  }, [secret])
  return { vault, secret, save, lock, persist, unlock, pending, discard: () => setPending(null) }
}

export function VaultPage({ store }: { store: ReturnType<typeof useVault> }) {
  const { vault, secret, pending } = store
  const [phrase, setPhrase] = useState(''),
    [again, setAgain] = useState(''),
    [fail, setFail] = useState(''),
    [busy, setBusy] = useState(false)
  const [records, setRecords] = useState<safe.OpenedRecord[]>([]),
    [cipher, setCipher] = useState(''),
    [recovery, setRecovery] = useState('')
  const { notify, setDesk, go, desk } = useDesk()
  useEffect(() => {
    let live = true
    setRecords([])
    if (secret && vault)
      Promise.all(vault.records.map((r) => safe.openRecord(vault, secret, r)))
        .then((data) => {
          if (live) setRecords(data)
        })
        .catch(() => {
          if (live) setFail('One or more records failed authentication.')
        })
    return () => {
      live = false
    }
  }, [vault, secret])
  async function action(fn: () => Promise<void>) {
    setBusy(true)
    setFail('')
    try {
      await fn()
      setPhrase('')
      setAgain('')
      setCipher('')
      setRecovery('')
    } catch (e) {
      setFail(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function load(r: safe.OpenedRecord) {
    if (r.kind === 'run') {
      const report = r.payload as Report
      const check = await reproduceReport(report)
      if (!check.ok) throw Error('Reproduction failed. ' + check.problems.join(' '))
      const m = replayMarket(report.market.id, report.cases, report.config)
      if (!m) throw Error('Unknown market. Download the report to inspect it.')
      setDesk({
        ...fresh(m),
        cases: checkedCases(report.cases),
        config: report.config,
        example: false,
        entries: report.entries,
        report,
      })
    } else if (r.kind === 'ruleset') {
      if (desk.challenge) throw Error('Leave the bid review before loading personal rules.')
      const entry = r.payload as RulesEntry
      const spec = checkedSpec(entry.spec)
      setDesk({
        ...desk,
        entries: [...desk.entries.filter((e) => e.id !== entry.id), { ...entry, spec }],
        report: undefined,
      })
    } else {
      const data = r.payload as { marketId: string; cases: unknown; config?: ChallengeConfig }
      const cases = checkedCases(data.cases)
      const m = replayMarket(data.marketId, cases, data.config)
      if (!m) throw Error('Unknown market.')
      setDesk({ ...fresh(m), cases, example: false })
    }
    go('playground')
  }
  const newVault = !vault || !!cipher
  return (
    <>
      <Head no="04" title="Vault">
        Keep a private collection of cases, rules and reports. Only ciphertext is saved in this browser.
      </Head>
      <div className="grid-2 workarea">
        <div className="stack">
          {pending && (
            <Panel title="Waiting to save">
              <p>{pending.title} · In memory</p>
              <div className="row">
                <button
                  className="btn btn-ink"
                  disabled={!secret || busy}
                  onClick={() => action(() => store.save(pending.kind, pending.title, pending.payload))}
                >
                  Seal record
                </button>
                <button className="textbtn" onClick={store.discard}>
                  Discard pending copy
                </button>
              </div>
            </Panel>
          )}
          <Panel
            title={secret ? 'Unlocked' : vault ? 'Vault locked' : 'Create a vault'}
            action={<Sprite name={secret ? 'unlock' : 'lock'} />}
          >
            {secret && vault ? (
              <>
                <div className="row">
                  <button className="btn btn-ink" onClick={store.lock}>
                    Lock vault
                  </button>
                  <button
                    className="btn"
                    onClick={() =>
                      action(async () =>
                        download('source-recovery.secret', await safe.exportRecovery(vault, secret))
                      )
                    }
                  >
                    Export recovery key
                  </button>
                </div>
                <p className="small">
                  Store the recovery key separately. Locking clears the key from the vault. Anything
                  opened in the Playground remains there until you reset or reload.
                </p>
                {records.length === 0 && (
                  <p className="empty">No records yet. Save a private run from the Playground.</p>
                )}
                {records.map((r) => (
                  <div className="record" key={r.id}>
                    <span className="label">
                      {r.kind} / {new Date(r.createdAt).toLocaleDateString()}
                    </span>
                    <strong>{r.title}</strong>
                    <div className="row">
                      <button className="btn btn-sm" onClick={() => action(() => load(r))}>
                        {r.kind === 'run' ? 'Verify & reopen' : 'Open'}
                      </button>
                      <button
                        className="textbtn small"
                        onClick={() => {
                          if (confirm('Download this record as readable JSON?'))
                            download('source-record.json', r.payload)
                        }}
                      >
                        Export plaintext
                      </button>
                      <button
                        className="textbtn small"
                        onClick={() =>
                          action(async () => {
                            if (confirm('Remove this encrypted record from this browser?'))
                              store.persist(safe.removeRecord(vault, r.id))
                          })
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  void action(async () => {
                    if (newVault && phrase !== again) throw Error('The passphrases differ.')
                    if (cipher) {
                      const next = await safe.restoreVault({
                        ciphertext: cipher,
                        recovery,
                        passphrase: phrase,
                      })
                      if (
                        vault &&
                        !confirm(
                          'Replace the local vault with this verified backup? Export the old vault first.'
                        )
                      ) {
                        safe.wipeKeys(next.keys)
                        return
                      }
                      store.persist(next.vault, next.keys)
                    } else if (!vault) {
                      const next = await safe.createVault({ passphrase: phrase })
                      store.persist(next.vault, next.keys)
                      notify('Vault created. Save a recovery key now.')
                    } else store.unlock(await safe.unlockWithPassphrase(vault, phrase))
                  })
                }}
              >
                {cipher && <p>Restoring from encrypted backup. Choose a new passphrase.</p>}
                <label className="field">
                  {newVault ? 'New passphrase' : 'Passphrase'}
                  <input
                    className="input"
                    autoComplete={newVault ? 'new-password' : 'current-password'}
                    type="password"
                    value={phrase}
                    required
                    minLength={10}
                    placeholder="At least 10 characters"
                    onChange={(e) => setPhrase(e.target.value)}
                  />
                </label>
                {newVault && (
                  <label className="field">
                    Repeat passphrase
                    <input
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={10}
                      className="input"
                      value={again}
                      onChange={(e) => setAgain(e.target.value)}
                    />
                  </label>
                )}
                <button className="btn btn-ink" disabled={busy || (!!cipher && !recovery)}>
                  {busy
                    ? 'Working…'
                    : cipher
                      ? 'Restore backup'
                      : vault
                        ? 'Unlock vault'
                        : 'Create vault'}
                </button>
              </form>
            )}
            <InlineError text={fail} />
          </Panel>
        </div>
        <div className="stack">
          <Panel title="Backup & recovery">
            <p>
              Save both files separately. A recovery key and encrypted backup together unlock all saved
              records.
            </p>
            {vault && (
              <button
                className="btn"
                onClick={() => download('source-encrypted.vault', safe.exportCiphertext(vault))}
              >
                Download encrypted vault ↓
              </button>
            )}
            {!secret && (
              <>
                <div className="row">
                  <Upload
                    onRead={(text) => {
                      safe.parseVault(text)
                      setCipher(text)
                      setRecovery('')
                    }}
                  >
                    {cipher ? 'Backup loaded ✓' : 'Import backup'}
                  </Upload>
                  {(vault || cipher) && (
                    <Upload
                      onRead={(text) => {
                        safe.parseRecovery(text)
                        if (cipher) setRecovery(text)
                        else if (vault) store.unlock(safe.unlockWithRecovery(vault, text))
                      }}
                    >
                      {recovery ? 'Key loaded ✓' : 'Use recovery key'}
                    </Upload>
                  )}
                </div>
                {cipher && (
                  <button
                    className="textbtn"
                    onClick={() => {
                      setCipher('')
                      setRecovery('')
                    }}
                  >
                    Cancel restore
                  </button>
                )}
              </>
            )}
          </Panel>
          <Panel title="How it works">
            <p>
              ML-KEM-768 establishes a fresh shared secret for each record. HKDF derives its key.
              AES-256-GCM encrypts the content and detects changes.
            </p>
            <p className="small">
              Record type, date and count remain visible. Unlocked devices and exported JSON are
              readable. Keep your key safe. SOURCE can’t reset a lost passphrase without it.
            </p>
          </Panel>
        </div>
      </div>
    </>
  )
}
