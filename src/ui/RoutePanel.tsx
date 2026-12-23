import { useEffect, useMemo, useRef, useState } from 'react'
import {
  REPLAY_PROVIDERS,
  TINFOIL_MODEL,
  decisionMessages,
  readDecisionText,
  runRules,
  type ReplayRun,
  type RunScore,
} from '../engine/replay.js'
import {
  rankRoutes,
  type RankedRoute,
  type RouteCandidate,
  type RoutePriority,
  type RoutePrivacy,
  type RouteSample,
} from '../engine/routing.js'
import type { ChallengeConfig, Entry, LabelledCase } from '../engine/scoring.js'
import type { AddRun, EngineId, RunPayload, Variant } from './ReplayEngines'
import { WEBLLM_MODELS, type WebGpuSupport, type WebLlmLib, type WebLlmSession } from './webllm'
import './route.css'
import { PleasePanel, type Measurement, type TestEngine } from './PleasePanel'

export const NOLI_VERSION = '1.4'

export interface RoutePanelProps {
  truth?: Pick<LabelledCase, 'label' | 'baseline'>[]
  entries: Entry[]
  config: ChallengeConfig
  /** The exact input under review. Route only ever runs this one. */
  variant: Variant | null
  confirmed: boolean
  /** Scored runs kept in this tab. Only those on the same exact input count as history. */
  runs: ReplayRun[]
  scores: ReadonlyMap<string, RunScore>
  addRun: AddRun
  loadLib: () => Promise<WebLlmLib>
  detectGpu: () => Promise<WebGpuSupport>
  /** Changes whenever the cases, fields, task, masking or review change. */
  cancelKey: string
  /** Opens one of the existing engine tabs for a manual hand-off. */
  onOpenEngine: (engine: EngineId) => void
}

interface Candidate extends RouteCandidate {
  label: string
  where: string
  /** True when this tab can run it by itself. File runners never are. */
  auto: boolean
  engine: EngineId
  /** Shown when the route is not available. */
  why: string
  samples: RouteSample[]
  entry?: Entry
}
type Phase = 'idle' | 'checking' | 'checked' | 'loading' | 'ready'
type Outcome =
  | { kind: 'done'; decisions: boolean[]; elapsedMs: number }
  | { kind: 'unavailable'; why: string }
  | { kind: 'invalid'; row: string }
  | { kind: 'stopped' }

const PRIORITIES: { id: RoutePriority; label: string; unit: string }[] = [
  { id: 'stability', label: 'Stability', unit: 'most cases correct across all four passes' },
  { id: 'accuracy', label: 'Accuracy', unit: 'highest share of rows right' },
  { id: 'latency', label: 'Latency', unit: 'fewest ms per row' },
  { id: 'value', label: 'USD per correction', unit: 'fewest USD per correction' },
]
const FILE_KINDS: { engine: EngineId; name: string; providers: string[]; fallback: string }[] = [
  {
    engine: 'ollama',
    name: 'Ollama',
    providers: [REPLAY_PROVIDERS.ollama],
    fallback: 'your local model',
  },
  {
    engine: 'tinfoil',
    name: 'Tinfoil',
    providers: [REPLAY_PROVIDERS.tinfoil],
    fallback: TINFOIL_MODEL,
  },
  {
    engine: 'orbio',
    name: 'Orbio Incognito',
    providers: ['orbio-private', 'near', 'phala'],
    fallback: 'a private catalogue model',
  },
]
const REASONS: Record<string, string> = {
  'Test required': 'Run The Please Test on this input first.',
  'No stable correct cases': 'No row stayed correct on every pass.',
  'Off-device': 'Leaves this device, and the policy is device only.',
  'Attestation required':
    'This page holds no verified attestation for it. A result file is user supplied, not attested here.',
  'No hard price limit':
    'Paid by you in your own terminal. This page cannot enforce a maximum there, and a quote is not a cap.',
  'Over budget': 'Its enforced maximum is above your limit.',
  'Unsupported provider': 'Not a provider Route knows.',
}
const pct = (n: number) => `${(n * 100).toFixed(1)}%`
const perRow = (ms: number) =>
  ms < 1000
    ? `${ms < 10 ? ms.toFixed(3) : Math.round(ms)} ms / row`
    : `${(ms / 1000).toFixed(1)} s / row`
const usd = (n: number) => (n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(6)}` : `$${n.toFixed(2)}`)
const readMax = (text: string) => {
  const t = text.trim()
  if (!/^\d{1,7}(\.\d{1,6})?$/.test(t)) return null
  const n = Number(t)
  return n <= 1_000_000 ? n : null
}

/**
 * NOLI 1.4 Route. Ranks the engines by what they measurably did on this exact reviewed input, in
 * this tab, then runs the best one the policy allows. Only engines inside this tab are ever started:
 * file runners are listed for a manual hand-off and nothing paid is started from here. Nothing is
 * stored, logged or sent.
 */
export function RoutePanel({
  entries,
  truth,
  config,
  variant,
  confirmed,
  runs,
  scores,
  addRun,
  loadLib,
  detectGpu,
  cancelKey,
  onOpenEngine,
}: RoutePanelProps) {
  const [priority, setPriority] = useState<RoutePriority>('accuracy')
  const [privacy, setPrivacy] = useState<RoutePrivacy>('device')
  const [attest, setAttest] = useState(false)
  const [maxText, setMaxText] = useState('0')
  const [phase, setPhase] = useState<Phase>('idle')
  const [gpu, setGpu] = useState<WebGpuSupport | null>(null)
  const [lib, setLib] = useState<WebLlmLib | null>(null)
  const [modelId, setModelId] = useState<string>(WEBLLM_MODELS[0].id)
  const [consent, setConsent] = useState(false)
  const [progress, setProgress] = useState(0)
  const [webNote, setWebNote] = useState('')
  const [busy, setBusy] = useState<{ label: string; done: number; total: number } | null>(null)
  const [log, setLog] = useState<string[]>([])
  const setupTicket = useRef(0)
  const runTicket = useRef(0)
  const running = useRef(false)
  const session = useRef<WebLlmSession | null>(null)
  const loading = useRef<{ cancel(): void } | null>(null)
  const alive = useRef(true)
  const model = WEBLLM_MODELS.find((m) => m.id === modelId) ?? WEBLLM_MODELS[0]
  const usable = gpu?.ok === true && (!model.f16 || gpu.f16)

  useEffect(() => {
    alive.current = true
    return () => {
      // leaving stops everything: no late answer lands and the GPU memory is given back
      alive.current = false
      setupTicket.current += 1
      runTicket.current += 1
      loading.current?.cancel()
      session.current?.stop()
      void session.current?.release().catch(() => {})
    }
  }, [])
  // an edit or a withdrawn review stops a route run at once; its answers are never kept
  useEffect(() => {
    if (!running.current) return
    runTicket.current += 1
    running.current = false
    session.current?.stop()
    setBusy(null)
    setLog(['Input or review changed. The route run was cancelled and its answers were discarded.'])
  }, [cancelKey])

  const maxUsd = readMax(maxText)
  const webReady = phase === 'ready'
  const [measurements, setMeasurements] = useState<{ scope: string; reports: Measurement[] } | null>(
    null
  )
  const [testing, setTesting] = useState(false)
  const scope = JSON.stringify([cancelKey, modelId, webReady, attest, maxUsd, privacy])
  const reports = useMemo(
    () => (measurements?.scope === scope ? measurements.reports : []),
    [measurements, scope]
  )
  useEffect(() => {
    setMeasurements(null)
    setTesting(false)
  }, [scope])
  const candidates = useMemo(() => {
    const comparable = variant
      ? runs.filter(
          (r) =>
            r.inputKey === variant.inputKey && r.masked === variant.masked && r.task === variant.task
        )
      : []
    const history = (provider: string, name: string): RouteSample[] =>
      comparable.flatMap((r) => {
        const s = r.provider === provider && r.model === name ? scores.get(r.id) : undefined
        return s
          ? [
              {
                correct: s.correct,
                caseCount: s.caseCount,
                corrected: s.corrected,
                elapsedMs: r.elapsedMs,
                costUsd: r.costUsd,
              },
            ]
          : []
      })
    const out: Candidate[] = []
    for (const entry of entries) {
      if (entry.kind === 'decisions') continue
      const name = `${entry.spec.id}@${entry.spec.version}`
      const samples = history(REPLAY_PROVIDERS.rules, name)
      out.push({
        id: `${REPLAY_PROVIDERS.rules}|${entry.id}`,
        provider: REPLAY_PROVIDERS.rules,
        model: name,
        label: `Local rules · ${entry.spec.name} v${entry.spec.version}`,
        where: 'This tab · fixed rules, no model',
        auto: true,
        engine: 'rules',
        available: variant !== null,
        attested: false,
        capUsd: 0,
        history: samples,
        samples,
        why: 'There is no input to run yet.',
        entry,
      })
    }
    const webSamples = history(REPLAY_PROVIDERS.webllm, model.id)
    out.push({
      id: `${REPLAY_PROVIDERS.webllm}|${model.id}`,
      provider: REPLAY_PROVIDERS.webllm,
      model: model.id,
      label: `In-browser · ${model.name}`,
      where: 'This tab · WebGPU',
      auto: true,
      engine: 'webllm',
      available: variant !== null && webReady && confirmed,
      attested: false,
      capUsd: 0,
      history: webSamples,
      samples: webSamples,
      why: !webReady
        ? 'Not loaded. Check the browser, choose a model and agree to its download under In-browser model for Route.'
        : 'The reviewed preview in step 3 is not confirmed. A model never runs on unreviewed input.',
    })
    for (const kind of FILE_KINDS) {
      const seen = new Map<string, { provider: string; name: string }>()
      for (const r of comparable)
        if (kind.providers.includes(r.provider))
          seen.set(`${r.provider}|${r.model}`, { provider: r.provider, name: r.model })
      const list = seen.size
        ? [...seen.values()]
        : [{ provider: kind.providers[0] ?? '', name: kind.fallback }]
      for (const target of list) {
        const samples = history(target.provider, target.name)
        const local = kind.engine === 'ollama'
        out.push({
          id: `${target.provider}|${target.name}`,
          provider: target.provider,
          model: target.name,
          label: `${kind.name} · ${target.name}`,
          where: local
            ? 'Your computer · loopback only'
            : 'Hosted private model · your terminal, your key',
          auto: false,
          engine: kind.engine,
          available: variant !== null,
          attested: false,
          // loopback Ollama has no metered charge; nothing here can cap a hosted provider
          ...(local ? { capUsd: 0 } : {}),
          history: samples,
          samples,
          why: 'There is no input to hand off yet.',
        })
      }
    }
    return out
  }, [entries, runs, scores, variant, model, webReady, confirmed])

  const testEngines: TestEngine[] = candidates.flatMap((c) => {
    if (!c.auto || !c.available || c.entry?.kind === 'decisions') return []
    return [{ id: c.id, model: c.model, provider: c.provider, label: c.label, entry: c.entry }]
  })
  const ranking = useMemo(() => {
    if (maxUsd === null) return { list: [] as RankedRoute[], error: 'budget' }
    try {
      return {
        list: rankRoutes(
          candidates.map((c) => {
            const measured = reports.find((m) => !m.demo && m.id === c.id)
            if (!measured || !truth) return c
            const stability = measured.result.metrics
            const corrected = truth.filter(
              (row, i) => row.baseline !== row.label && measured.result.passes[0][i] === row.label
            ).length
            return {
              ...c,
              stability,
              history: [
                ...c.samples,
                {
                  correct: stability.correct,
                  corrected,
                  caseCount: stability.caseCount,
                  elapsedMs: measured.elapsedMs,
                  costUsd: 0,
                },
              ],
            }
          }),
          { priority, maxUsd, privacy, requireAttestation: attest }
        ),
        error: '',
      }
    } catch {
      return { list: [] as RankedRoute[], error: 'routes' }
    }
  }, [candidates, priority, maxUsd, privacy, attest, reports, truth])
  const byId = useMemo(() => new Map(candidates.map((c) => [c.id, c])), [candidates])
  const eligible = ranking.list.filter((r) => !r.reason)
  const queue = eligible.filter((r) => byId.get(r.id)?.auto)
  const first = queue[0] ? byId.get(queue[0].id) : undefined

  const check = async () => {
    const mine = ++setupTicket.current
    setPhase('checking')
    setWebNote('')
    try {
      const [support, library] = await Promise.all([detectGpu(), loadLib()])
      if (setupTicket.current !== mine) return
      setGpu(support)
      setLib(library)
      setPhase('checked')
    } catch {
      if (setupTicket.current !== mine) return
      setWebNote('The in-browser model library could not be loaded. Nothing was downloaded.')
      setPhase('idle')
    }
  }
  const load = async () => {
    if (!lib || !usable || !consent) return
    const mine = ++setupTicket.current
    setPhase('loading')
    setProgress(0)
    setWebNote('')
    const job = lib.load(modelId, (fraction) => {
      if (setupTicket.current === mine) setProgress(Math.max(0, Math.min(1, fraction)))
    })
    loading.current = job
    try {
      const ready = await job.ready
      if (setupTicket.current !== mine) {
        void ready.release().catch(() => {})
        return
      }
      session.current = ready
      setPhase('ready')
    } catch {
      if (setupTicket.current !== mine) return
      setWebNote('The model could not be loaded in this browser. Nothing was run.')
      setPhase('checked')
    } finally {
      if (loading.current === job) loading.current = null
    }
  }
  const cancelLoad = () => {
    setupTicket.current += 1
    loading.current?.cancel()
    loading.current = null
    setPhase('checked')
    setWebNote('Download cancelled.')
  }
  const release = async () => {
    setupTicket.current += 1
    const held = session.current
    session.current = null
    setPhase('checked')
    setConsent(false)
    await held?.release().catch(() => {})
    if (alive.current)
      setWebNote(
        "Model released from GPU memory. Its downloaded weights stay in this browser's cache; delete them under the In-browser model tab."
      )
  }

  const attempt = async (c: Candidate, at: Variant, mine: number): Promise<Outcome> => {
    if (c.entry) {
      try {
        const started = performance.now()
        const decisions = runRules({ entry: c.entry, config, projection: at.projection })
        return {
          kind: 'done',
          decisions,
          elapsedMs: Math.round((performance.now() - started) * 100) / 100,
        }
      } catch {
        return { kind: 'unavailable', why: 'this rule set cannot read the approved fields' }
      }
    }
    const held = session.current
    if (!held) return { kind: 'unavailable', why: 'the model is no longer loaded' }
    const decisions: boolean[] = []
    const started = performance.now()
    try {
      for (const row of at.projection.cases) {
        const answer = readDecisionText(await held.ask(decisionMessages(at.projection.task, row.input)))
        if (runTicket.current !== mine) return { kind: 'stopped' }
        if (!answer.ok) return { kind: 'invalid', row: row.id }
        decisions.push(answer.decision)
        setBusy({ label: c.label, done: decisions.length, total: at.projection.cases.length })
      }
    } catch {
      return runTicket.current !== mine
        ? { kind: 'stopped' }
        : { kind: 'unavailable', why: 'the model stopped before finishing' }
    }
    return { kind: 'done', decisions, elapsedMs: Math.round(performance.now() - started) }
  }
  const start = async () => {
    if (!variant || running.current || queue.length === 0) return
    const at = variant
    const plan = queue.flatMap((r) => {
      const c = byId.get(r.id)
      return c ? [c] : []
    })
    const mine = ++runTicket.current
    running.current = true
    const lines: string[] = []
    setLog([])
    const finish = () => {
      running.current = false
      setBusy(null)
      setLog(lines)
    }
    for (const c of plan) {
      setBusy({ label: c.label, done: 0, total: at.projection.cases.length })
      const out = await attempt(c, at, mine)
      if (runTicket.current !== mine || !alive.current) return
      if (out.kind === 'stopped') return
      if (out.kind === 'unavailable') {
        lines.push(`${c.label} was unavailable: ${out.why}. Nothing from it was kept.`)
        continue
      }
      if (out.kind === 'invalid') {
        lines.push(
          `${c.label} answered row ${out.row} with something other than one true or false. The whole run was discarded. A wrong answer is not unavailability, so Route did not fall back.`
        )
        finish()
        return
      }
      const payload: RunPayload = {
        provider: c.provider,
        model: c.model,
        label: c.label,
        decisions: out.decisions,
        elapsedMs: out.elapsedMs,
        costUsd: 0,
        trust: `${c.entry ? 'This tab · fixed rules, no model' : 'This tab · WebGPU · weights from the model host, not attested'} · chosen by Route`,
      }
      lines.push(
        addRun(at, payload)
          ? `${lines.length ? 'Fell back to' : 'Ran'} ${c.label}. Its run is scored under Compare.`
          : 'The cases, fields, task or masking changed while this was running, so its answers were discarded.'
      )
      finish()
      return
    }
    lines.push(
      'Every eligible route in this tab was unavailable. Nothing ran, and nothing outside the policy was tried.'
    )
    finish()
  }
  const cancelRun = () => {
    runTicket.current += 1
    running.current = false
    session.current?.stop()
    setBusy(null)
    setLog(['Route run cancelled. Its answers were discarded; no partial score is kept.'])
  }

  const policyLine = `${PRIORITIES.find((p) => p.id === priority)?.label ?? ''} first · ${privacy === 'device' ? 'device only' : 'private provider allowed'} · max ${maxUsd === null ? '?' : usd(maxUsd)} · attestation ${attest ? 'required' : 'not required'}`
  const next = !variant
    ? 'Fix the input in step 1 first.'
    : ranking.error === 'budget'
      ? 'Enter the maximum as plain USD, 0 to 1000000 with at most six decimals.'
      : ranking.error
        ? 'The line-up holds two routes with the same name. Remove one under Line-up.'
        : !first
          ? 'No route that runs in this tab is eligible under this policy. Nothing will run.'
          : `Next: press Run best eligible route. First in line: ${first.label}.`

  const rank = (r: RankedRoute) => eligible.indexOf(r) + 1
  const row = (r: RankedRoute) => {
    const c = byId.get(r.id)
    if (!c) return null
    const unknownCost = c.samples.some((s) => typeof s.costUsd !== 'number')
    return (
      <li
        key={r.id}
        className="rt-route"
        data-state={r.reason ? 'excluded' : 'eligible'}
        data-first={first?.id === r.id}
      >
        <span className="rt-rank" aria-hidden>
          {r.reason ? '–' : rank(r)}
        </span>
        <div className="rt-body">
          <p className="rt-title">
            <span>{c.label}</span>
            {first?.id === r.id && <span className="tag tag-ink">Runs first</span>}
            {!c.auto && <span className="tag">Manual hand-off</span>}
          </p>
          <p className="rt-state">
            <span className="strong">
              {r.reason
                ? `Excluded · ${r.reason}.`
                : c.auto
                  ? `Eligible · rank ${rank(r)}.`
                  : `Eligible by policy · rank ${rank(r)}. Never started for you.`}
            </span>{' '}
            {r.reason === 'Unavailable' ? c.why : r.reason ? (REASONS[r.reason] ?? '') : c.where}
          </p>
          <dl className="rt-metrics">
            <div>
              <dt>Stable &amp; right</dt>
              <dd>{r.stability === null ? 'not measured' : pct(r.stability)}</dd>
            </div>
            <div>
              <dt>Accuracy</dt>
              <dd>{r.accuracy === null ? 'not measured' : pct(r.accuracy)}</dd>
            </div>
            <div>
              <dt>Latency</dt>
              <dd>
                {r.latency !== null ? perRow(r.latency) : r.observations ? 'unknown' : 'not measured'}
              </dd>
            </div>
            <div>
              <dt>USD / correction</dt>
              <dd>
                {r.value !== null
                  ? usd(r.value)
                  : !r.observations
                    ? 'not measured'
                    : unknownCost
                      ? 'unknown cost'
                      : 'no corrections'}
              </dd>
            </div>
            <div>
              <dt>Hard maximum</dt>
              <dd>
                {typeof r.capUsd === 'number'
                  ? `${usd(r.capUsd)}${r.capUsd === 0 ? ' · no charge' : ''}`
                  : 'none enforceable'}
              </dd>
            </div>
            <div>
              <dt>Measured runs</dt>
              <dd>{r.observations}</dd>
            </div>
          </dl>
          {!c.auto && (
            <div className="row">
              <button type="button" className="btn btn-sm" onClick={() => onOpenEngine(c.engine)}>
                Hand off to {FILE_KINDS.find((k) => k.engine === c.engine)?.name ?? 'runner'}
              </button>
            </div>
          )}
        </div>
      </li>
    )
  }
  const autos = ranking.list.filter((r) => byId.get(r.id)?.auto)
  const manual = ranking.list.filter((r) => byId.get(r.id)?.auto === false)

  return (
    <section className="rt" aria-label="Route">
      <div className="rt-head">
        <h3 className="label label-lg">Route · let a policy pick the engine</h3>
        <span className="tag tag-ink">NOLI {NOLI_VERSION}</span>
      </div>
      <p className="small" style={{ maxWidth: '80ch' }}>
        Route ranks the engines by what each one measurably did on this exact reviewed input, in this
        tab, then runs the best one your policy allows. If that engine turns out to be unavailable it
        moves to the next eligible one, and only then. It starts engines inside this tab only. Your
        labels score the answers afterwards; no engine is ever shown them.
      </p>

      {variant && truth && (
        <PleasePanel
          key={scope}
          engines={testEngines}
          projection={variant.projection}
          truth={truth}
          config={config}
          session={webReady && confirmed ? session.current : null}
          locked={busy !== null || attest || maxUsd === null || !!ranking.error}
          working={setTesting}
          record={(reports) => setMeasurements({ scope, reports })}
          reports={reports}
        />
      )}
      <fieldset className="rt-policy" disabled={busy !== null}>
        <legend>Policy</legend>
        <div className="rt-knob">
          <span className="label">Rank by</span>
          <div className="row" role="group" aria-label="Rank by">
            {PRIORITIES.map((p) => (
              <button
                key={p.id}
                type="button"
                className="chip"
                aria-pressed={priority === p.id}
                onClick={() => setPriority(p.id)}
              >
                <span className="chip-label">{p.label}</span>
              </button>
            ))}
          </div>
          <span className="small">
            {PRIORITIES.find((p) => p.id === priority)?.unit}.{' '}
            {priority === 'stability'
              ? 'Only tested routes with at least one stable correct case qualify.'
              : 'Unmeasured routes rank last.'}
          </span>
        </div>
        <div className="rt-knob">
          <span className="label">Data boundary</span>
          <div className="row" role="group" aria-label="Data boundary">
            <button
              type="button"
              className="chip"
              aria-pressed={privacy === 'device'}
              onClick={() => setPrivacy('device')}
            >
              <span className="chip-label">Device only</span>
            </button>
            <button
              type="button"
              className="chip"
              aria-pressed={privacy === 'private'}
              onClick={() => setPrivacy('private')}
            >
              <span className="chip-label">Private provider allowed</span>
            </button>
          </div>
          <span className="small">
            {privacy === 'device'
              ? 'Rows stay on this device: this tab, or Ollama on loopback.'
              : 'Hosted private providers may be listed. Route still never calls one.'}
          </span>
        </div>
        <label className="rt-knob">
          <span className="label">Strict maximum, USD, whole job</span>
          <input
            className="input"
            inputMode="decimal"
            value={maxText}
            spellCheck={false}
            aria-invalid={maxUsd === null}
            onChange={(e) => setMaxText(e.target.value)}
          />
          <span className="small">
            Compared with a maximum the route enforces, never with an estimate.
          </span>
        </label>
        <div className="rt-knob">
          <span className="label">Attestation</span>
          <div className="row">
            <button
              type="button"
              className="chip"
              aria-pressed={attest}
              onClick={() => setAttest(!attest)}
            >
              <span className="chip-box" aria-hidden />
              <span className="chip-label">Require verified attestation</span>
            </button>
          </div>
          <span className="small">
            {attest
              ? 'Nothing here is verified by this page, so every route is excluded.'
              : 'Off. No route in this page carries a verified attestation.'}
          </span>
        </div>
      </fieldset>

      <p className="rt-summary" role="status" aria-live="polite" aria-label="Route next step">
        <span aria-hidden>▸</span>
        <span>{next}</span>
      </p>
      {ranking.error === 'budget' && (
        <p className="error-line" role="alert">
          The maximum is not a valid amount, so nothing is ranked and nothing can run.
        </p>
      )}

      <div className="rt-web" role="group" aria-label="In-browser model for Route">
        <p className="label">In-browser model for Route · optional</p>
        <p className="small">
          Local rules need nothing. To let Route also use a small model inside this tab, choose it and
          agree to its download here. Route never downloads a model by itself.
        </p>
        {phase === 'idle' || phase === 'checking' ? (
          <div className="row">
            <button
              type="button"
              className="btn btn-sm"
              disabled={phase === 'checking'}
              onClick={() => void check()}
            >
              {phase === 'checking' ? 'Checking…' : 'Check WebGPU for Route'}
            </button>
            <span className="small">Loads the WebLLM script only. No model is downloaded.</span>
          </div>
        ) : !gpu?.ok ? (
          <p className="small strong" role="status">
            WebGPU is not available in this browser, so Route can use local rules only here.
          </p>
        ) : (
          <>
            <label className="field">
              <span className="label">Route model</span>
              <select
                className="select"
                value={modelId}
                disabled={phase !== 'checked' || testing}
                onChange={(e) => {
                  setModelId(e.target.value)
                  setConsent(false)
                }}
              >
                {WEBLLM_MODELS.map((m) => (
                  <option key={m.id} value={m.id} disabled={m.f16 && !gpu.f16}>
                    {m.name} · {m.id}
                  </option>
                ))}
              </select>
            </label>
            <p className="small">
              WebGPU is available{gpu.f16 ? '' : ', without 16-bit float shaders'}.{' '}
              {(() => {
                const mb = lib?.vramMb(modelId) ?? null
                return mb !== null
                  ? `The library lists about ${Math.round(mb)} MB of GPU memory for this model; the one-time weight download from huggingface.co is of the same order.`
                  : 'The library lists no size for this model.'
              })()}
              {!usable && ' This model needs 16-bit float shaders, which this browser lacks.'}
            </p>
            {phase === 'checked' && (
              <div className="row">
                <button
                  type="button"
                  className="chip"
                  aria-pressed={consent}
                  disabled={!usable}
                  onClick={() => setConsent(!consent)}
                >
                  <span className="chip-box" aria-hidden />
                  <span className="chip-label">Route may fetch and load {model.name}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ink"
                  disabled={!consent || !usable || testing}
                  onClick={() => void load()}
                >
                  Load route model
                </button>
              </div>
            )}
            {phase === 'loading' && (
              <div className="row">
                <span
                  className="bar"
                  role="progressbar"
                  aria-label="Route model download and load"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(progress * 100)}
                  style={{ flex: '1 1 160px' }}
                >
                  <span style={{ width: `${Math.round(progress * 100)}%` }} />
                </span>
                <span className="small num">{Math.round(progress * 100)}%</span>
                <button type="button" className="btn btn-sm" onClick={cancelLoad}>
                  Cancel route download
                </button>
              </div>
            )}
            {phase === 'ready' && (
              <div className="row">
                <span className="small strong" role="status">
                  {model.name} is loaded for Route.
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy !== null || testing}
                  onClick={() => void release()}
                >
                  Release route model
                </button>
              </div>
            )}
          </>
        )}
        {webNote && (
          <p className="small strong" role="status">
            {webNote}
          </p>
        )}
      </div>

      {!ranking.error && (
        <>
          <div className="rt-group">
            <p className="label">Runs in this tab · Route can start these</p>
            <ol className="rt-list" aria-label="Routes that run in this tab">
              {autos.map(row)}
            </ol>
          </div>
          <div className="rt-group">
            <p className="label">Manual hand-off · your own runner, never started by Route</p>
            <ol className="rt-list" aria-label="Manual hand-off routes">
              {manual.map(row)}
            </ol>
            <p className="small">
              These use the existing engine tabs: you download a request, run it yourself and load the
              result. A measured run then counts in this ranking. Route never spends, and it does not
              treat a quote as a limit or a result file as an attestation.
            </p>
          </div>
        </>
      )}

      <div className="row">
        <button
          type="button"
          className="btn btn-ink"
          disabled={!variant || busy !== null || testing || !first}
          onClick={() => void start()}
        >
          {busy ? `Running ${busy.label} ${busy.done}/${busy.total}…` : 'Run best eligible route'}{' '}
          <span aria-hidden>▸</span>
        </button>
        {busy && (
          <button type="button" className="btn btn-sm" onClick={cancelRun}>
            Cancel route run
          </button>
        )}
        <span className="small">Policy: {policyLine}.</span>
      </div>
      {log.length > 0 && (
        <ul className="rt-log" role="status" aria-label="Route result">
          {log.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p className="small">
        Measures come only from runs in this tab on the same rows, masking and task. Latency is the
        run's time divided by its rows. Unknown stays unknown: a run without a cost is not free, and a
        route with no run is not ranked on a guess.
      </p>
    </section>
  )
}
