import { useEffect, useRef, useState } from 'react'
import { Sprite } from './parts'
import { RUNNER_COMMAND } from '../engine/protocol.js'
import {
  OLLAMA_COMMAND,
  REPLAY_PROVIDERS,
  TINFOIL_COMMAND,
  TINFOIL_MODEL,
  decisionMessages,
  ollamaModelProblem,
  readDecisionText,
  runRules,
  type Projection,
} from '../engine/replay.js'
import type { ChallengeConfig, Entry } from '../engine/scoring.js'

import { errorText, PRIVATE_PROVIDERS, type OrbioModel } from './replay-support'
import { WEBLLM_MODELS, type WebGpuSupport, type WebLlmLib, type WebLlmSession } from './webllm'

export const RUNNER_PATH = '/noli-replay.mjs'
export type EngineId = 'rules' | 'webllm' | 'ollama' | 'tinfoil' | 'orbio'
export const ENGINES: { id: EngineId; label: string }[] = [
  { id: 'rules', label: 'Local rules' },
  { id: 'webllm', label: 'In-browser model' },
  { id: 'ollama', label: 'Ollama' },
  { id: 'tinfoil', label: 'Tinfoil' },
  { id: 'orbio', label: 'Orbio Incognito' },
]

/** One exact input a run is made on. Captured when the run starts, checked again when it ends. */
export interface Variant {
  projection: Projection
  inputKey: string
  masked: boolean
  task: 'main' | 'alt'
}
export interface RunPayload {
  provider: string
  model: string
  label: string
  decisions: boolean[]
  elapsedMs: number | null
  costUsd: number | null
  trust: string
}
/** Returns false when the input changed meanwhile and the run was dropped. */
export type AddRun = (variant: Variant, payload: RunPayload) => boolean

const STALE =
  'The cases, fields, task or masking changed while this was running, so its answers were discarded.'

/** Deterministic rule sets from the line-up, run in this tab. No model, nothing to confirm or download. */
export function RulesEngine({
  entries,
  config,
  variant,
  addRun,
}: {
  entries: Entry[]
  config: ChallengeConfig
  variant: Variant | null
  addRun: AddRun
}) {
  const rules = entries.filter((e) => e.kind !== 'decisions')
  const [id, setId] = useState('')
  const [problem, setProblem] = useState('')
  const entry = rules.find((e) => e.id === id) ?? rules[0] ?? null
  const run = () => {
    if (!entry || !variant) return
    try {
      const started = performance.now()
      const decisions = runRules({ entry, config, projection: variant.projection })
      const elapsedMs = Math.round((performance.now() - started) * 100) / 100
      setProblem('')
      addRun(variant, {
        provider: REPLAY_PROVIDERS.rules,
        model: `${entry.spec.id}@${entry.spec.version}`,
        label: `Local rules · ${entry.spec.name} v${entry.spec.version}`,
        decisions,
        elapsedMs,
        costUsd: 0,
        trust: 'This tab · fixed rules, no model',
      })
    } catch (error) {
      setProblem(errorText(error))
    }
  }
  return (
    <div className="stack" style={{ ['--gap' as string]: '10px' }}>
      <p className="small">
        <span className="strong">Deterministic baseline, not a model.</span> A rule set from the line-up
        reads the rows shown in the preview and answers the same way every time. It runs in this tab,
        sends nothing and needs no confirmation.
      </p>
      {rules.length === 0 ? (
        <p className="small strong">
          The line-up holds no rule set. Add one under Line-up, or use a model engine.
        </p>
      ) : (
        <div className="rp-inline">
          <label className="field">
            <span className="label">Rule set</span>
            <select
              className="select"
              value={entry?.id ?? ''}
              onChange={(e) => {
                setId(e.target.value)
                setProblem('')
              }}
            >
              {rules.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label ?? e.spec.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-ink" disabled={!variant} onClick={run}>
            Run local rules <span aria-hidden>▸</span>
          </button>
        </div>
      )}
      {problem && (
        <p className="error-line" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}

type Phase = 'idle' | 'checking' | 'checked' | 'loading' | 'ready' | 'running'

/** A small model inside this browser tab, through WebLLM and WebGPU. Loaded only after explicit consent. */
export function WebLlmEngine({
  variant,
  confirmed,
  addRun,
  loadLib,
  detectGpu,
  cancelKey,
}: {
  variant: Variant | null
  confirmed: boolean
  addRun: AddRun
  loadLib: () => Promise<WebLlmLib>
  detectGpu: () => Promise<WebGpuSupport>
  cancelKey: string
}) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [gpu, setGpu] = useState<WebGpuSupport | null>(null)
  const [lib, setLib] = useState<WebLlmLib | null>(null)
  const [modelId, setModelId] = useState<string>(WEBLLM_MODELS[0].id)
  const [cached, setCached] = useState<boolean | null>(null)
  const [consent, setConsent] = useState(false)
  const [progress, setProgress] = useState(0)
  const [done, setDone] = useState(0)
  const [problem, setProblem] = useState('')
  const [note, setNote] = useState('')
  const ticket = useRef(0)
  const phaseNow = useRef(phase)
  phaseNow.current = phase
  const session = useRef<WebLlmSession | null>(null)
  const loading = useRef<{ cancel(): void } | null>(null)
  const alive = useRef(true)
  const model = WEBLLM_MODELS.find((m) => m.id === modelId) ?? WEBLLM_MODELS[0]
  const usable = gpu?.ok === true && (!model.f16 || gpu.f16)

  useEffect(() => {
    alive.current = true
    return () => {
      // leaving the panel stops everything: no late answer lands, and the GPU memory is given back
      alive.current = false
      ticket.current += 1
      loading.current?.cancel()
      session.current?.stop()
      void session.current?.release().catch(() => {})
    }
  }, [])

  // Edits, revoked approval and engine switches stop an active run immediately.
  useEffect(() => {
    if (phaseNow.current !== 'running') return
    ticket.current += 1
    session.current?.stop()
    setPhase('ready')
    setNote('Input or review changed. Run cancelled; its answers were discarded.')
  }, [cancelKey])

  const check = async () => {
    const mine = ++ticket.current
    setPhase('checking')
    setProblem('')
    try {
      const [support, library] = await Promise.all([detectGpu(), loadLib()])
      if (ticket.current !== mine) return
      setGpu(support)
      setLib(library)
      const isCached = await library.cached(modelId).catch(() => null)
      if (ticket.current !== mine) return
      setCached(isCached)
      setPhase('checked')
    } catch {
      if (ticket.current !== mine) return
      setProblem('The in-browser model library could not be loaded. Nothing was downloaded.')
      setPhase('idle')
    }
  }
  const pick = async (id: string) => {
    const mine = ++ticket.current
    setModelId(id)
    setConsent(false)
    setCached(null)
    if (lib) {
      const cache = await lib.cached(id).catch(() => null)
      if (ticket.current === mine) setCached(cache)
    }
  }
  const load = async () => {
    if (!lib || !usable || !consent) return
    const mine = ++ticket.current
    setPhase('loading')
    setProgress(0)
    setProblem('')
    setNote('')
    const job = lib.load(modelId, (fraction) => {
      if (ticket.current === mine) setProgress(Math.max(0, Math.min(1, fraction)))
    })
    loading.current = job
    try {
      const ready = await job.ready
      if (ticket.current !== mine) {
        void ready.release().catch(() => {})
        return
      }
      session.current = ready
      setCached(true)
      setPhase('ready')
    } catch {
      if (ticket.current !== mine) return
      setProblem('The model could not be loaded in this browser. Nothing was run.')
      setPhase('checked')
    } finally {
      if (loading.current === job) loading.current = null
    }
  }
  const cancel = () => {
    ticket.current += 1
    loading.current?.cancel()
    loading.current = null
    session.current?.stop()
    setNote(
      phase === 'running'
        ? 'Run cancelled. Its answers were discarded; no partial score is kept.'
        : 'Download cancelled.'
    )
    setPhase(phase === 'running' ? 'ready' : 'checked')
  }
  const release = async () => {
    ticket.current += 1
    const held = session.current
    session.current = null
    setPhase('checked')
    await held?.release().catch(() => {})
    if (alive.current)
      setNote(
        "Model released from GPU memory. Its downloaded weights stay in this browser's cache until you delete them."
      )
  }
  const forget = async () => {
    if (!lib) return
    await lib.forget(modelId).catch(() => {})
    if (!alive.current) return
    setCached(false)
    setNote('Downloaded weights for this model were deleted from this browser.')
  }
  const run = async () => {
    const held = session.current
    if (!held || !variant || !confirmed) return
    const mine = ++ticket.current
    const at = variant
    setPhase('running')
    setDone(0)
    setProblem('')
    setNote('')
    const decisions: boolean[] = []
    const started = performance.now()
    try {
      for (const row of at.projection.cases) {
        const answer = readDecisionText(await held.ask(decisionMessages(at.projection.task, row.input)))
        if (ticket.current !== mine) return
        if (!answer.ok) {
          setProblem(
            `The model answered row ${row.id} with something other than one true or false. The whole run was discarded; no partial score is kept.`
          )
          setPhase('ready')
          return
        }
        decisions.push(answer.decision)
        setDone(decisions.length)
      }
    } catch {
      if (ticket.current !== mine) return
      setProblem('The model stopped before finishing. The run was discarded; no partial score is kept.')
      setPhase('ready')
      return
    }
    setPhase('ready')
    const kept = addRun(at, {
      provider: REPLAY_PROVIDERS.webllm,
      model: modelId,
      label: `In-browser · ${model.name}`,
      decisions,
      elapsedMs: Math.round(performance.now() - started),
      costUsd: 0,
      trust: 'This tab · WebGPU · weights from the model host, not attested',
    })
    if (!kept) setProblem(STALE)
  }

  const vram = lib?.vramMb(modelId) ?? null
  const total = variant?.projection.cases.length ?? 0
  return (
    <div className="stack" style={{ ['--gap' as string]: '10px' }}>
      <p className="small">
        <span className="strong">A small open model inside this tab</span>, through WebLLM and WebGPU.
        The rows never leave the browser. The model's weights are downloaded once from its public host
        (huggingface.co) and kept in this browser's cache. Small models make mistakes: that is what the
        comparison is for.
      </p>
      {phase === 'idle' || phase === 'checking' ? (
        <div className="row">
          <button
            type="button"
            className="btn btn-sm btn-ink"
            disabled={phase === 'checking'}
            onClick={() => void check()}
          >
            {phase === 'checking' ? 'Checking…' : 'Check this browser'}
          </button>
          <span className="small">
            Loads the WebLLM library (a few MB of script) and looks for WebGPU. No model is downloaded
            yet.
          </span>
        </div>
      ) : (
        <>
          <p className="small strong" role="status">
            {gpu?.ok
              ? `WebGPU is available${gpu.f16 ? '' : ', without 16-bit float shaders'}.`
              : 'WebGPU is not available in this browser, so the in-browser model cannot run here. Use local rules or a file runner.'}
          </p>
          {gpu?.ok && (
            <>
              <label className="field">
                <span className="label">Model</span>
                <select
                  className="select"
                  value={modelId}
                  disabled={phase !== 'checked'}
                  onChange={(e) => void pick(e.target.value)}
                >
                  {WEBLLM_MODELS.map((m) => (
                    <option key={m.id} value={m.id} disabled={m.f16 && !gpu.f16}>
                      {m.name} · {m.id}
                    </option>
                  ))}
                </select>
              </label>
              <p className="small">
                {vram !== null
                  ? `The library lists about ${Math.round(vram)} MB of GPU memory for this model. The one-time weight download is of the same order; the library does not state an exact size.`
                  : 'The library lists no size for this model.'}{' '}
                {cached === true
                  ? "Its weights are already in this browser's cache."
                  : cached === false
                    ? 'Its weights are not downloaded yet.'
                    : ''}
                {!usable &&
                  ' This model needs 16-bit float shaders, which this browser lacks. Pick the variant that does not.'}
              </p>
              {phase === 'checked' && (
                <>
                  <div className="row">
                    <button
                      type="button"
                      className="chip"
                      aria-pressed={consent}
                      disabled={!usable}
                      onClick={() => setConsent(!consent)}
                    >
                      <span className="chip-box" aria-hidden />
                      <span className="chip-label">Download and load {model.name} in this browser</span>
                    </button>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-sm btn-ink"
                      disabled={!consent || !usable}
                      onClick={() => void load()}
                    >
                      Load model
                    </button>
                    {cached === true && (
                      <button type="button" className="btn btn-sm" onClick={() => void forget()}>
                        Delete downloaded weights
                      </button>
                    )}
                  </div>
                </>
              )}
              {phase === 'loading' && (
                <div className="stack" style={{ ['--gap' as string]: '6px' }}>
                  <span
                    className="bar"
                    role="progressbar"
                    aria-label="Model download and load"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(progress * 100)}
                  >
                    <span style={{ width: `${Math.round(progress * 100)}%` }} />
                  </span>
                  <div className="row">
                    <span className="small num">{Math.round(progress * 100)}%</span>
                    <button type="button" className="btn btn-sm" onClick={cancel}>
                      Cancel download
                    </button>
                  </div>
                </div>
              )}
              {(phase === 'ready' || phase === 'running') && (
                <div className="stack" style={{ ['--gap' as string]: '8px' }}>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-ink"
                      disabled={phase === 'running' || !variant || !confirmed}
                      onClick={() => void run()}
                    >
                      {phase === 'running' ? `Running ${done}/${total}…` : `Run on ${total} rows`}{' '}
                      <span aria-hidden>▸</span>
                    </button>
                    {phase === 'running' ? (
                      <button type="button" className="btn btn-sm" onClick={cancel}>
                        Cancel run
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" onClick={() => void release()}>
                        Release model
                      </button>
                    )}
                  </div>
                  {!confirmed && (
                    <p className="small strong">Confirm the reviewed preview above first.</p>
                  )}
                  {total > 200 && (
                    <p className="small">
                      One answer per row, one at a time. {total} rows can take a long while on a small
                      GPU; you can cancel.
                    </p>
                  )}
                </div>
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
  )
}

export interface FileTarget {
  provider: string
  model: string
  label: string
  trust: string
}

/**
 * Engines that run outside the browser, on the user's own computer: the page writes a reviewed
 * request file and later reads a result file. It never calls a model and never sees a key.
 */
export function FileEngine({
  kind,
  variant,
  confirmed,
  hash,
  onTargetChange,
  onExport,
  onResult,
  onReloadRequest,
  problems,
  note,
  loadModels,
}: {
  kind: 'ollama' | 'tinfoil' | 'orbio'
  variant: Variant | null
  confirmed: boolean
  /** Hash of the last request exported for the current input and target, if any. */
  hash: (target: FileTarget) => string | null
  onTargetChange: (key: string) => void
  onExport: (target: FileTarget) => void
  onResult: (file: File | undefined, typed: { seconds: string; usd: string }) => void
  onReloadRequest: (file: File | undefined) => void
  problems: string[]
  note: string
  loadModels: () => Promise<OrbioModel[]>
}) {
  const [ollamaModel, setOllamaModel] = useState('llama3.2:1b')
  const [models, setModels] = useState<OrbioModel[] | null>(null)
  const [reading, setReading] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [orbioKey, setOrbioKey] = useState('')
  const [seconds, setSeconds] = useState('')
  const [usd, setUsd] = useState('')
  const usable = (models ?? []).filter((m) =>
    (PRIVATE_PROVIDERS as readonly string[]).includes(m.provider)
  )
  const orbio = usable.find((m) => `${m.provider}|${m.id}` === orbioKey) ?? null

  const modelProblem =
    kind === 'ollama'
      ? ollamaModelProblem(ollamaModel.trim())
      : kind === 'orbio' && !orbio
        ? 'Read the catalogue and choose a private model.'
        : ''
  const target: FileTarget | null = modelProblem
    ? null
    : kind === 'ollama'
      ? {
          provider: REPLAY_PROVIDERS.ollama,
          model: ollamaModel.trim(),
          label: `Ollama · ${ollamaModel.trim()}`,
          trust: 'Your computer · loopback only · result file is user supplied',
        }
      : kind === 'tinfoil'
        ? {
            provider: REPLAY_PROVIDERS.tinfoil,
            model: TINFOIL_MODEL,
            label: `Tinfoil · ${TINFOIL_MODEL}`,
            trust:
              'Tinfoil enclave, checked by your runner · result file is user supplied, not attested here',
          }
        : orbio
          ? {
              provider: orbio.provider,
              model: orbio.id,
              label: `Orbio Incognito · ${orbio.id}`,
              trust:
                'Orbio private model, called by your runner · result file is user supplied, not attested here',
            }
          : null
  const targetKey = target ? `${target.provider}|${target.model}` : ''
  useEffect(() => {
    onTargetChange(targetKey)
  }, [targetKey, onTargetChange])
  const exportedHash = target ? hash(target) : null
  const catalogueTicket = useRef(0)
  useEffect(
    () => () => {
      catalogueTicket.current += 1
    },
    []
  )

  return (
    <div className="stack" style={{ ['--gap' as string]: '12px' }}>
      {kind === 'ollama' && (
        <>
          <p className="small">
            <span className="strong">A model on your own computer, through Ollama.</span> The runner
            talks to <code>127.0.0.1:11434</code> only, follows no redirect and refuses cloud models. No
            account, no key, no metered charge.
          </p>
          <label className="field">
            <span className="label">Local model name</span>
            <input
              className="input"
              value={ollamaModel}
              spellCheck={false}
              autoCapitalize="none"
              onChange={(e) => setOllamaModel(e.target.value)}
            />
          </label>
        </>
      )}
      {kind === 'tinfoil' && (
        <p className="small">
          <span className="strong">
            {TINFOIL_MODEL} in a Tinfoil enclave, called from your own terminal.
          </span>{' '}
          The runner uses Tinfoil's attested client and has no plain fallback. It costs money on your
          Tinfoil account: it prints the number of calls and tokens, and waits for you to type RUN. It
          never retries.
        </p>
      )}
      {kind === 'orbio' && (
        <>
          <p className="small">
            <span className="strong">An Orbio private model, through the local runner.</span> Same
            version 1 request and result files as the Orbio tab in the line-up. It costs money on your
            Orbio account; the runner quotes and asks before it runs.
          </p>
          {usable.length > 0 ? (
            <label className="field">
              <span className="label">Private model from the live catalogue</span>
              <select className="select" value={orbioKey} onChange={(e) => setOrbioKey(e.target.value)}>
                <option value="">Select a model…</option>
                {usable.map((m) => (
                  <option key={`${m.provider}|${m.id}`} value={`${m.provider}|${m.id}`}>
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
                onClick={async () => {
                  const mine = ++catalogueTicket.current
                  setReading('loading')
                  try {
                    const listing = await loadModels()
                    if (catalogueTicket.current !== mine) return
                    setModels(listing)
                    setReading('idle')
                  } catch {
                    if (catalogueTicket.current !== mine) return
                    setReading('failed')
                  }
                }}
              >
                {reading === 'loading' ? 'Reading…' : 'Read the live Orbio catalogue'}
              </button>
              {reading === 'failed' && (
                <span className="small strong" role="alert">
                  The live catalogue could not be read. The Orbio tab in the line-up lists the other
                  routes.
                </span>
              )}
            </div>
          )}
        </>
      )}
      {modelProblem && kind !== 'orbio' && (
        <p className="error-line" role="alert">
          {modelProblem}
        </p>
      )}

      <div className="row">
        <button
          type="button"
          className="btn btn-ink"
          disabled={!target || !variant || !confirmed}
          onClick={() => target && onExport(target)}
        >
          Download request.json
        </button>
        {kind !== 'orbio' && (
          <a className="btn btn-sm" href={RUNNER_PATH} download="noli-replay.mjs">
            Download noli-replay.mjs
          </a>
        )}
        {!confirmed && <span className="small strong">Confirm the reviewed preview above first.</span>}
      </div>
      {exportedHash && <p className="adv-hash">requestHash the result must carry: {exportedHash}</p>}
      <pre className="codeblock codeblock-wrap adv-pre" tabIndex={0} aria-label="Runner commands">
        {kind === 'ollama'
          ? `OLLAMA_NO_CLOUD=1 ollama serve\nollama pull ${target?.model ?? 'MODEL'}\n${OLLAMA_COMMAND}`
          : kind === 'tinfoil'
            ? `npm install tinfoil openai\nexport TINFOIL_API_KEY=...   # in this terminal only\n${TINFOIL_COMMAND} --prompt-rate USD_PER_1M --completion-rate USD_PER_1M`
            : `cd noli-me-delere\nnpm ci --prefix runner\n${RUNNER_COMMAND}`}
      </pre>
      <p className="small">
        {kind === 'ollama' &&
          'Needs Node 24.22.1 or newer and Ollama. Start Ollama with OLLAMA_NO_CLOUD=1 so it cannot hand a request to a hosted model; skip that line if it already runs that way. Put request.json next to noli-replay.mjs. The runner also asks Ollama about the model first and stops if it is served remotely.'}
        {kind === 'tinfoil' &&
          "Needs Node 24.22.1 or newer, in a folder that holds noli-replay.mjs and request.json. The key stays in your terminal: never paste it here. The two rates are optional and yours to look up on Tinfoil's pricing page; without them the runner shows token counts only and the cost is recorded as unknown. This page promises no price."}
        {kind === 'orbio' && (
          <>
            Needs the extracted runner folder, renamed to <code>noli-me-delere</code>, and Node 24. If
            you do not have it,{' '}
            <a className="link" href="/SOURCE-Runner.zip" download="NOLI-Runner.zip">
              download the Orbio runner
            </a>
            . Put request.json in that folder and set your Orbio key in that terminal only. That runner
            writes no timing or cost, so you can type them below.
          </>
        )}{' '}
        result.json must not exist yet.
      </p>

      <div className="rp-inline">
        <label className="field">
          <span className="label">Seconds taken, if the file has none</span>
          <input
            className="input"
            inputMode="decimal"
            value={seconds}
            placeholder="unknown"
            onChange={(e) => setSeconds(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="label">USD charged, if the file has none</span>
          <input
            className="input"
            inputMode="decimal"
            value={usd}
            placeholder="unknown"
            onChange={(e) => setUsd(e.target.value)}
          />
        </label>
      </div>
      <div className="row">
        <label className="btn btn-sm rp-file">
          Load result.json…
          <input
            type="file"
            accept="application/json,.json"
            className="sr-only"
            aria-label="Load result.json"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              onResult(file, { seconds, usd })
            }}
          />
        </label>
        <label className="btn btn-sm rp-file">
          Re-load a request.json…
          <input
            type="file"
            accept="application/json,.json"
            className="sr-only"
            aria-label="Re-load a request.json"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              onReloadRequest(file)
            }}
          />
        </label>
      </div>
      {problems.length > 0 && (
        <ul className="stack" style={{ ['--gap' as string]: '6px' }} role="alert">
          {problems.map((p) => (
            <li key={p} className="error-line">
              {p}
            </li>
          ))}
        </ul>
      )}
      {note && (
        <p className="small strong" role="status">
          {note}
        </p>
      )}
      <div className="rp-notice">
        <Sprite name="warn" size={24} />
        <p className="small">
          A result is accepted only whole: the SHA-256 of the exact request, the same engine and model,
          every row answered once with true or false, and no extra keys. It is{' '}
          <span className="strong">user supplied</span>: the hash proves which request was answered, not
          which model answered it. Timing and cost come from the file, or from what you type, and are
          shown as unknown otherwise.
        </p>
      </div>
    </div>
  )
}
