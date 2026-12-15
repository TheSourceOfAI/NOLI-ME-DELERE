import { download as downloadText } from '../models'
import helperSource from '../../runner/source-adversary.mjs?raw'
import { readRoutes, type Model as OrbioModel } from './Orbio'
import { useEffect, useRef, useState } from 'react'
import { Sprite } from './parts'
import { ADV_LIMITS } from '../engine/adversary.js'
import type { CaseInput } from '../engine/rules.js'
import type { ChallengeConfig, Entry } from '../engine/scoring.js'
import {
  SUGGEST_LIMITS,
  SUGGEST_MODEL_RE,
  SUGGEST_PROVIDERS,
  buildSeed,
  readSuggestions,
  seedDigest,
  seedFields,
} from '../engine/suggest.js'

const COMPANION_FILE = 'SOURCE-Companion.zip'
const COMPANION_PATH = '/' + COMPANION_FILE
async function fetchBrowserCatalogue() {
  const response = await fetch('https://api.orbio.so/api/v1/incognito/models', {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(18000),
  })
  if (!response.ok) throw Error('Catalogue unavailable.')
  const rows = readRoutes(await response.json())
  if (!rows.length) throw Error('No live routes.')
  return rows
}

/**
 * Orbio suggestions: export one reviewed text field as seed.json, run the local helper on the
 * user's own computer, then load the variants.json it wrote. No key, prompt or request passes
 * through this app; loaded texts are only candidate edits for the local rule evaluation.
 */
export function SuggestTool({
  entry,
  config,
  input,
  onImport,
  loadModels = fetchBrowserCatalogue,
}: {
  entry: Entry
  config: ChallengeConfig
  input: CaseInput
  onImport: (field: string, texts: string[]) => { added: number; skipped: number }
  loadModels?: () => Promise<OrbioModel[]>
}) {
  const [open, setOpen] = useState(false)
  const [field, setField] = useState('')
  const [approvedJson, setApprovedJson] = useState('')
  const [digest, setDigest] = useState<{ json: string; hash: string } | null>(null)
  const [models, setModels] = useState<OrbioModel[] | null>(null)
  const [reading, setReading] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [modelKey, setModelKey] = useState('')
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState('')

  const fields = open ? seedFields({ entry, config, input }) : []
  const active = fields.includes(field) ? field : (fields[0] ?? '')
  const made = active ? buildSeed({ entry, config, input, field: active }) : null
  const seed = made?.ok ? made : null
  // approval and digest belong to one exact seed; any other field or text is unapproved again
  const approved = seed !== null && approvedJson === seed.json
  const usable = (models ?? []).filter(
    (m) => SUGGEST_PROVIDERS.includes(m.provider) && SUGGEST_MODEL_RE.test(m.id)
  )
  const picked = usable.find((m) => `${m.provider} ${m.id}` === modelKey) ?? usable[0] ?? null

  // A file read and its hash take time. Whatever was true when a load started may be gone when it
  // ends, so each load holds a ticket; anything that changes what the file would be imported into
  // tears the ticket up, and a late answer or a late error is then dropped without a trace.
  const ticket = useRef(0)
  const cancelLoads = () => {
    ticket.current += 1
  }
  // the import always goes through the callback of the latest committed render, never a captured one
  const importNow = useRef(onImport)
  useEffect(() => {
    importNow.current = onImport
  })
  const seedJson = seed?.json ?? ''
  // a changed rule set, terms or source case remounts this tool; within one mount the seed, its approval and the section decide
  useEffect(() => cancelLoads, [seedJson, approved, open])

  const approve = async () => {
    if (!seed) return
    cancelLoads()
    if (approved) {
      setApprovedJson('')
      return
    }
    setApprovedJson(seed.json)
    setNote('')
    setProblem('')
    const hash = await seedDigest(seed.seed)
    setDigest({ json: seed.json, hash })
  }
  const readCatalogue = async () => {
    setReading('loading')
    try {
      setModels(await loadModels())
      setReading('idle')
    } catch {
      setReading('failed')
    }
  }
  const load = async (file: File | undefined) => {
    cancelLoads()
    const mine = ticket.current
    const current = () => ticket.current === mine
    setNote('')
    setProblem('')
    if (!file || !seed || !approved) return
    if (file.size > SUGGEST_LIMITS.maxFileChars) {
      setProblem('That file is too large to be a suggestions file.')
      return
    }
    let text: string
    try {
      text = await file.text()
    } catch {
      if (current()) setProblem('That file could not be read.')
      return
    }
    if (!current()) return
    const seedHash = await seedDigest(seed.seed)
    if (!current()) return
    const out = readSuggestions(text, { seedHash, original: seed.seed.text })
    if (!out.ok) {
      setProblem(out.error)
      return
    }
    const { added, skipped } = importNow.current(seed.seed.field, out.variants)
    if (added === 0) {
      setProblem(
        `Nothing new to test. Those texts are already among the variants, or the limit of ${ADV_LIMITS.maxSuggested} supplied suggestions per test is reached.`
      )
      return
    }
    setNote(
      `${added} candidate variant${added === 1 ? '' : 's'} added from a user-supplied file${skipped > 0 ? `, ${skipped} skipped as already tested or over the limit` : ''}. ` +
        `The file names ${out.provider} ${out.model}. SOURCE cannot check that, or any receipt. Each one was run through the rule set here and waits for your review like any other variant.`
    )
  }

  return (
    <details className="adv-more" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Orbio suggestions · optional, on your own computer</summary>
      {open && (
        <div className="stack adv-more-body" style={{ ['--gap' as string]: '12px' }}>
          <p className="small">
            The edits above come from fixed tables. If you want a private model to propose wordings as
            well, export one short text field, run a small helper next to your local runner, and load
            what it wrote. Nothing is sent from this page. No key, prompt or request passes through
            SOURCE.
          </p>
          {fields.length === 0 ? (
            <p className="small strong">
              This rule set reads no short text field of this case (instruction, reason or diff_summary,
              at most {SUGGEST_LIMITS.maxText} characters). Use your own edits instead.
            </p>
          ) : (
            <>
              <label className="field">
                <span className="label">1 · Text field to export, one at a time</span>
                <select
                  className="select"
                  value={active}
                  onChange={(e) => {
                    cancelLoads()
                    setField(e.target.value)
                    setNote('')
                    setProblem('')
                  }}
                >
                  {fields.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
              {seed && (
                <>
                  <div className="stack" style={{ ['--gap' as string]: '6px' }}>
                    <p className="label">2 · The whole seed, exactly as exported</p>
                    <pre
                      className="codeblock codeblock-wrap adv-pre"
                      tabIndex={0}
                      aria-label="Seed preview"
                    >
                      {seed.json}
                    </pre>
                    <p className="small">
                      Nothing else of the case goes in: no other field, no answer, no note, no rule.
                    </p>
                    <div className="row">
                      <button
                        type="button"
                        className="chip"
                        aria-pressed={approved}
                        onClick={() => void approve()}
                      >
                        <span className="chip-box" aria-hidden />
                        <span className="chip-label">
                          I reviewed this text and it holds nothing sensitive
                        </span>
                      </button>
                    </div>
                  </div>
                  {approved && (
                    <>
                      <div className="adv-note">
                        <Sprite name="lock" size={24} />
                        <div className="stack small" style={{ ['--gap' as string]: '6px' }}>
                          <p>
                            <span className="strong">seed.json is unencrypted.</span> The helper sends
                            this text to the provider you name, once, only after you type RUN in your
                            terminal. Delete the file afterwards.
                          </p>
                          <div className="row">
                            <button
                              type="button"
                              className="btn btn-sm btn-ink"
                              onClick={() => downloadText('seed.json', seed.json)}
                            >
                              Download seed.json
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => downloadText('source-adversary.mjs', helperSource)}
                            >
                              Download the helper
                            </button>
                          </div>
                          <p className="adv-hash">
                            SHA-256 {digest && digest.json === seed.json ? digest.hash : '…'}
                          </p>
                          <p>
                            The helper prints the same digest and writes it into variants.json. A file
                            made for another field or text is refused here.
                          </p>
                        </div>
                      </div>
                      <div className="stack" style={{ ['--gap' as string]: '6px' }}>
                        <p className="label">3 · Provider and model</p>
                        {usable.length > 0 ? (
                          <label className="field">
                            <span className="label">Model from the live Orbio catalogue</span>
                            <select
                              className="select"
                              value={picked ? `${picked.provider} ${picked.id}` : ''}
                              onChange={(e) => {
                                cancelLoads()
                                setNote('')
                                setProblem('')
                                setModelKey(e.target.value)
                              }}
                            >
                              {usable.map((m) => (
                                <option key={`${m.provider} ${m.id}`} value={`${m.provider} ${m.id}`}>
                                  {m.provider} · {m.id}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : (
                          <div className="row">
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={reading === 'loading'}
                              onClick={() => void readCatalogue()}
                            >
                              {reading === 'loading' ? 'Reading…' : 'Read the live Orbio catalogue'}
                            </button>
                            {reading === 'failed' && (
                              <span className="small strong" role="alert">
                                The live catalogue could not be read. The Orbio tab lists the other
                                routes; you can also type a provider and model yourself.
                              </span>
                            )}
                          </div>
                        )}
                        <pre
                          className="codeblock codeblock-wrap adv-pre"
                          tabIndex={0}
                          aria-label="Helper commands"
                        >{`cd SOURCE\nnpm ci --prefix runner\nnode runner/source-adversary.mjs seed.json variants.json ${picked ? `${picked.provider} ${picked.id}` : 'PROVIDER MODEL'}`}</pre>
                        <p className="small">
                          Needs the extracted companion and Node 24. If you do not have it yet,{' '}
                          <a className="link" href={COMPANION_PATH} download={COMPANION_FILE}>
                            download {COMPANION_FILE}
                          </a>
                          . Put seed.json in SOURCE/ and save the helper as
                          SOURCE/runner/source-adversary.mjs, next to runner/source.mjs. The archive
                          ships without installed packages, so run npm ci --prefix runner once after
                          extracting; skip that line afterwards. Set ORBIO_API_KEY in that terminal only
                          and never paste a key here. The helper reads one live quote, prints the exact
                          request and its estimate, then waits for you to type RUN: one paid request, no
                          retry. No price is promised on this page. variants.json must not exist yet.
                        </p>
                      </div>
                      <label className="field">
                        <span className="label">4 · Load variants.json</span>
                        <input
                          className="input"
                          type="file"
                          accept="application/json,.json"
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            e.target.value = ''
                            void load(file)
                          }}
                        />
                      </label>
                      <p className="small">
                        At most {ADV_LIMITS.maxSuggested} texts are taken, as candidate edits of{' '}
                        {active} only. They are user-supplied: the file is not proof of a model, a route
                        or a receipt. Each is run through the rule set here and stays unreviewed until
                        you review it. Nothing is labelled or confirmed for you.
                      </p>
                    </>
                  )}
                </>
              )}
            </>
          )}
          {problem && (
            <p className="error-line" role="alert">
              {problem}
            </p>
          )}
          {note && (
            <p className="small strong" role="status">
              {note}
            </p>
          )}
        </div>
      )}
    </details>
  )
}
