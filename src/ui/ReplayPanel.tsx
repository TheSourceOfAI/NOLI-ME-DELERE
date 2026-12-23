import { NOLI_VERSION, RoutePanel } from './RoutePanel'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Sprite } from './parts'
import {
  hashRequest,
  serializeRequest,
  validateRequest,
  type RunnerRequest,
} from '../engine/protocol.js'
import {
  buildScan,
  quickScan,
  readSpans,
  scanDigest,
  REDACT_LIMITS,
  type Span,
} from '../engine/redact.js'
import {
  REPLAY_LIMITS,
  REPLAY_PROVIDERS,
  aggregateReport,
  comparePairs,
  decisionsInOrder,
  disagreements,
  inputKey,
  maskProjection,
  parseResultText,
  projectReplay,
  readReplayResult,
  replayRequest,
  scoreRun,
  textItems,
  usdPerCorrection,
  type Projection,
  type ReplayRun,
  type RunScore,
} from '../engine/replay.js'
import {
  downloadText,
  fileStamp,
  readFileText,
  errorText,
  signed,
  fetchBrowserCatalogue,
  PRIVATE_PROVIDERS,
  type OrbioModel,
  type ReplayState,
} from './replay-support'
import './replay.css'
import {
  ENGINES,
  FileEngine,
  RulesEngine,
  WebLlmEngine,
  type AddRun,
  type EngineId,
  type FileTarget,
  type Variant,
} from './ReplayEngines'
import { detectWebGpu, loadWebLlm, type WebGpuSupport, type WebLlmLib } from './webllm'

export const REDACT_HELPER_PATH = '/noli-redact.py'
const MAX_RUNS = 24
const PREVIEW_ROWS = 25
const SPAN_ROWS = 150

interface SpanRow extends Span {
  key: string
  ref: string
  source: 'quick' | 'opf'
  text: string
}
interface Exported {
  request: RunnerRequest
  variant: Variant
  target: FileTarget
}
interface Props {
  state: ReplayState
  open: boolean
  onOpen: (open: boolean) => void
  /** Loads the WebLLM library; replaced in tests. */
  loadLib?: () => Promise<WebLlmLib>
  detectGpu?: () => Promise<WebGpuSupport>
  loadModels?: () => Promise<OrbioModel[]>
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`
const latency = (ms: number | null) =>
  ms === null
    ? 'unknown'
    : ms < 1000
      ? `${ms < 10 ? ms.toFixed(2) : Math.round(ms)} ms`
      : `${(ms / 1000).toFixed(1)} s`
const money = (n: number | null) =>
  n === null ? 'unknown' : n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(6)}` : `$${n.toFixed(2)}`
const typedNumber = (text: string) =>
  text.trim() === ''
    ? null
    : /^\d{1,7}(\.\d{1,6})?$/.test(text.trim())
      ? Number(text.trim())
      : Number.NaN
const words = (decision: boolean) => (decision ? 'true' : 'false')

/**
 * NOLI Replay with NOLI Redact. Everything here lives in this tab's memory: nothing is written to
 * the address, to browser storage or to a server, and nothing is logged. A changed case set or
 * market starts the panel afresh, which also cancels whatever was still running.
 */
export function ReplayPanel(props: Props) {
  const { state, open, onOpen } = props
  const [epoch, setEpoch] = useState(0)
  if (!open) {
    return (
      <div className="adv-teaser">
        <Sprite name="tape" size={36} />
        <div className="stack" style={{ ['--gap' as string]: '4px' }}>
          <p className="strong">Which engine would have caught what your agent missed?</p>
          <p className="small">
            Replay runs the same reviewed rows through local rules and models side by side, and scores
            them here against your labels.
          </p>
        </div>
        <div className="row">
          <button type="button" className="btn btn-sm btn-ink" onClick={() => onOpen(true)}>
            Open Replay
          </button>
        </div>
      </div>
    )
  }
  return (
    <ReplayBody
      key={`${state.challenge ? 'challenge' : 'market'}:${state.market.id}:${state.challenge?.id ?? ''}:${state.casesEpoch}:${epoch}`}
      {...props}
      onReset={() => setEpoch((n) => n + 1)}
    />
  )
}

function ReplayBody({
  state,
  onOpen,
  onReset,
  loadLib = loadWebLlm,
  detectGpu = detectWebGpu,
  loadModels = fetchBrowserCatalogue,
}: Props & { onReset: () => void }) {
  const config = state.config
  const [task, setTask] = useState(state.task)
  const [altTask, setAltTask] = useState('')
  const [picked, setPicked] = useState<string[]>(state.config.allowedFields)
  const [scanOn, setScanOn] = useState(false)
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  const [opf, setOpf] = useState<{ scanJson: string; spans: Record<string, Span[]> } | null>(null)
  const [scanHash, setScanHash] = useState<{ json: string; hash: string } | null>(null)
  const [redactProblem, setRedactProblem] = useState('')
  const [redactNote, setRedactNote] = useState('')
  const [mode, setMode] = useState<'masked' | 'raw'>('masked')
  const [taskPick, setTaskPick] = useState<'main' | 'alt'>('main')
  const [confirmedKey, setConfirmedKey] = useState('')
  const [spanPage, setSpanPage] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const [fileTargetKey, setFileTargetKey] = useState('')
  const [engine, setEngine] = useState<EngineId>('rules')
  const [runs, setRuns] = useState<ReplayRun[]>([])
  const [exported, setExported] = useState<Record<string, Exported>>({})
  const [fileProblems, setFileProblems] = useState<string[]>([])
  const [fileNote, setFileNote] = useState('')
  const alive = useRef(true)
  const fileTicket = useRef(0)
  const runNo = useRef(0)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      fileTicket.current += 1
    }
  }, [])

  // fields that left the allowlist can no longer be read
  const fields = useMemo(
    () => picked.filter((f) => state.config.allowedFields.includes(f)),
    [picked, state.config.allowedFields]
  )
  const raw = useMemo(() => {
    try {
      const main = projectReplay({
        cases: state.cases,
        fields,
        allowedFields: state.config.allowedFields,
        task,
      })
      const wording = altTask.trim()
      if (wording.length > 4000) throw new Error('The alternate task is longer than 4000 characters.')
      const alt: Projection | null =
        wording && wording !== main.task
          ? { task: wording, fields: main.fields, cases: main.cases }
          : null
      return { main, alt, error: '' }
    } catch (error) {
      return { main: null, alt: null, error: errorText(error) }
    }
  }, [state.cases, fields, state.config.allowedFields, task, altTask])

  const scan = useMemo(() => {
    if (!raw.main) return null
    try {
      const items = [
        ...textItems(raw.main),
        ...(raw.alt ? [{ ref: 'task.alt', text: raw.alt.task }] : []),
      ]
      return { items, json: buildScan(items).json, error: '' }
    } catch (error) {
      return { items: [], json: '', error: errorText(error) }
    }
  }, [raw])
  const scanJson = scan?.json ?? ''
  const scanNow = useRef(scanJson)
  scanNow.current = scanJson

  // Privacy Filter spans belong to one exact scan; any change to the text retires them
  const opfLive = opf !== null && opf.scanJson === scanJson ? opf.spans : null
  const spanRows = useMemo(() => {
    const rows: SpanRow[] = []
    for (const item of scan?.items ?? []) {
      if (scanOn)
        for (const s of quickScan(item.text))
          rows.push({
            ...s,
            key: `q|${item.ref}|${s.start}|${s.end}|${s.label}`,
            ref: item.ref,
            source: 'quick',
            text: item.text,
          })
      for (const s of opfLive?.[item.ref] ?? [])
        rows.push({
          ...s,
          key: `o|${item.ref}|${s.start}|${s.end}|${s.label}`,
          ref: item.ref,
          source: 'opf',
          text: item.text,
        })
    }
    return rows
  }, [scan, scanOn, opfLive])
  const onCount = spanRows.filter((r) => !off.has(r.key)).length

  const variants = useMemo(() => {
    const out: Variant[] = []
    let error = ''
    if (!raw.main) return { list: out, error }
    const byRef: Record<string, Span[]> = {}
    for (const row of spanRows)
      if (!off.has(row.key))
        (byRef[row.ref] ??= []).push({ start: row.start, end: row.end, label: row.label })
    const add = (projection: Projection, task: 'main' | 'alt') => {
      const rawKey = inputKey(projection)
      out.push({ projection, inputKey: rawKey, masked: false, task })
      try {
        const masked = maskProjection(projection, byRef, task === 'alt' ? 'task.alt' : 'task')
        const key = inputKey(masked)
        if (key !== rawKey) out.push({ projection: masked, inputKey: key, masked: true, task })
      } catch (e) {
        error = errorText(e)
      }
    }
    add(raw.main, 'main')
    if (raw.alt) add(raw.alt, 'alt')
    return { list: out, error }
  }, [raw, spanRows, off])

  const pickTask = taskPick === 'alt' && raw.alt ? 'alt' : 'main'
  const maskedExists = variants.list.some((v) => v.task === pickTask && v.masked)
  const current =
    variants.list.find(
      (v) => v.task === pickTask && v.masked === (mode === 'masked' && maskedExists)
    ) ?? null
  // Approval includes all edits, not just the fields sent: a changed label or rule book asks again too.
  const reviewKey = JSON.stringify({
    cases: state.cases,
    entries: state.entries,
    penalty: state.config.regressionPenalty,
    cap: state.config.maxPriceUsd,
    taskText: task,
    altTask,
    fields,
    off: [...off].sort(),
    scanOn,
    opf,
    mode,
    task: pickTask,
    input: current?.inputKey,
  })
  const confirmed = current !== null && confirmedKey === reviewKey
  useEffect(() => {
    setConfirmedKey('')
  }, [reviewKey])
  const asyncKey = JSON.stringify([reviewKey, confirmed, engine, fileTargetKey])
  const asyncNow = useRef(asyncKey)
  asyncNow.current = asyncKey
  useEffect(() => {
    fileTicket.current += 1
    setFileProblems([])
    setFileNote('')
  }, [asyncKey])
  const isLive = (v: { masked: boolean; task: 'main' | 'alt'; inputKey: string }) =>
    variants.list.some((x) => x.masked === v.masked && x.task === v.task && x.inputKey === v.inputKey)
  const liveNow = useRef(isLive)
  liveNow.current = isLive

  // a run answers one exact input; when that input is gone, so is the run
  const liveRuns = useMemo(
    () =>
      runs.filter((r) =>
        variants.list.some(
          (x) => x.masked === r.masked && x.task === r.task && x.inputKey === r.inputKey
        )
      ),
    [runs, variants]
  )
  useEffect(() => {
    if (liveRuns.length !== runs.length) setRuns(liveRuns)
  }, [liveRuns, runs.length])

  const addRun: AddRun = (variant, payload) => {
    if (!alive.current || !liveNow.current(variant)) return false
    runNo.current += 1
    const run: ReplayRun = {
      ...payload,
      id: `run-${runNo.current}`,
      masked: variant.masked,
      task: variant.task,
      inputKey: variant.inputKey,
    }
    setRuns((prev) => [...prev, run].slice(-MAX_RUNS))
    return true
  }

  const scores = useMemo(() => {
    const map = new Map<string, RunScore>()
    for (const run of liveRuns) {
      if (run.decisions.length === state.cases.length)
        map.set(
          run.id,
          scoreRun({
            cases: state.cases,
            decisions: run.decisions,
            penalty: state.config.regressionPenalty,
          })
        )
    }
    return map
  }, [liveRuns, state.cases, state.config.regressionPenalty])
  const scored = useMemo(() => liveRuns.filter((r) => scores.has(r.id)), [liveRuns, scores])
  const scoreOf = (run: ReplayRun) => scores.get(run.id) as RunScore
  const pairs = useMemo(
    () => comparePairs(scored, (run) => scores.get(run.id) as RunScore),
    [scored, scores]
  )
  const split = useMemo(() => disagreements(scored), [scored])
  const agentCorrect = state.cases.filter((c) => c.baseline === c.label).length

  const loadSpans = async (file: File | undefined) => {
    const mine = ++fileTicket.current
    const bound = asyncNow.current
    const cur = () => alive.current && fileTicket.current === mine && asyncNow.current === bound
    setRedactProblem('')
    setRedactNote('')
    if (!file || !scan || !scan.json) return
    const json = scan.json
    const items = scan.items
    let text: string
    try {
      if (file.size > REDACT_LIMITS.maxFileChars) throw new Error('large')
      text = await readFileText(file, REDACT_LIMITS.maxFileChars)
    } catch {
      if (cur()) setRedactProblem('That file could not be read, or is too large to be a spans file.')
      return
    }
    const hash = await scanDigest(json)
    if (!cur()) return
    if (scanNow.current !== json) {
      setRedactProblem('The text changed while the file was being read. Export the scan again.')
      return
    }
    const out = readSpans(text, { scanHash: hash, items })
    if (!out.ok) {
      setRedactProblem(out.error)
      return
    }
    setOpf({ scanJson: json, spans: out.spans })
    setRedactNote(
      `${out.count} span suggestion${out.count === 1 ? '' : 's'} loaded from a user-supplied file. Each one is listed below and switched on; review them and the masked preview.`
    )
  }
  const exportScan = async () => {
    if (!scan?.json) return
    const json = scan.json
    const hash = await scanDigest(json)
    if (!alive.current) return
    setScanHash({ json, hash })
    downloadText('scan.json', json)
  }

  const exportRequest = async (target: FileTarget) => {
    if (!current || !confirmed) return
    const at = current
    const bound = asyncNow.current
    try {
      const request = replayRequest({
        provider: target.provider,
        model: target.model,
        projection: at.projection,
      })
      const hash = await hashRequest(request)
      if (!alive.current || !liveNow.current(at) || asyncNow.current !== bound) return
      setExported((prev) => ({ ...prev, [hash]: { request, variant: at, target } }))
      setFileProblems([])
      setFileNote('request.json downloaded. Nothing was sent anywhere.')
      downloadText('request.json', serializeRequest(request))
    } catch (error) {
      if (alive.current && asyncNow.current === bound) setFileProblems([errorText(error)])
    }
  }
  const exportedNow = useRef(exported)
  exportedNow.current = exported
  const importResult = async (file: File | undefined, typed: { seconds: string; usd: string }) => {
    const mine = ++fileTicket.current
    const bound = asyncNow.current
    const cur = () => alive.current && fileTicket.current === mine && asyncNow.current === bound
    setFileProblems([])
    setFileNote('')
    if (!file) return
    if (!confirmed) {
      setFileProblems(['Confirm the reviewed input before loading its result.'])
      return
    }
    const seconds = typedNumber(typed.seconds)
    const usd = typedNumber(typed.usd)
    if (Number.isNaN(seconds) || Number.isNaN(usd)) {
      setFileProblems(['Seconds and USD must be plain numbers, or left empty for unknown.'])
      return
    }
    let text: string
    try {
      if (file.size > REPLAY_LIMITS.maxResultChars) throw new Error('large')
      text = await readFileText(file, REPLAY_LIMITS.maxResultChars)
    } catch {
      if (cur()) setFileProblems(['That file could not be read, or is too large to be a result.'])
      return
    }
    if (!cur()) return
    const parsed = parseResultText(text)
    if (!parsed.ok) {
      setFileProblems([parsed.error])
      return
    }
    const value = parsed.value as { requestHash?: unknown } | null
    const hash =
      value !== null && typeof value === 'object' && typeof value.requestHash === 'string'
        ? value.requestHash
        : ''
    const held = Object.prototype.hasOwnProperty.call(exportedNow.current, hash)
      ? exportedNow.current[hash]
      : undefined
    if (!held) {
      setFileProblems([
        "This result does not answer a request exported from this tab. Requests are kept in this tab's memory only: re-load the request.json it answers, then load the result again.",
      ])
      return
    }
    if (!liveNow.current(held.variant)) {
      setFileProblems([
        'That result answers an input that has changed since (cases, fields, task or masking). Export a new request.',
      ])
      return
    }
    const verdict = await readReplayResult(held.request, parsed.value)
    if (!cur()) return
    const decisions = verdict.ok ? decisionsInOrder(held.request, verdict.decisions) : null
    if (!verdict.ok || !decisions) {
      setFileProblems(
        verdict.errors.length ? verdict.errors : ['The result does not answer every row.']
      )
      return
    }
    if (
      (seconds !== null && seconds * 1000 > REPLAY_LIMITS.maxElapsedMs) ||
      (usd !== null && usd > REPLAY_LIMITS.maxCostUsd)
    ) {
      setFileProblems(['Timing or cost is above the supported limit.'])
      return
    }
    const elapsedMs = verdict.meta?.elapsedMs ?? (seconds !== null ? seconds * 1000 : null)
    const costUsd = verdict.meta?.costUsd ?? usd
    const kept = addRun(held.variant, { ...held.target, decisions, elapsedMs, costUsd })
    if (!kept) {
      setFileProblems(['That result answers an input that has changed since. Export a new request.'])
      return
    }
    setFileNote(
      `Result verified against the request hash and added as user supplied. Timing: ${verdict.meta?.elapsedMs != null ? 'from the file' : seconds !== null ? 'typed by you' : 'unknown'}. Cost: ${verdict.meta?.costUsd != null ? 'from the file' : usd !== null ? 'typed by you' : 'unknown'}.`
    )
  }
  const reloadRequest = async (file: File | undefined) => {
    const mine = ++fileTicket.current
    const bound = asyncNow.current
    const cur = () => alive.current && fileTicket.current === mine && asyncNow.current === bound
    setFileProblems([])
    setFileNote('')
    if (!file) return
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFileText(file))
    } catch {
      if (cur()) setFileProblems(['That file is not a readable request.json.'])
      return
    }
    if (!cur()) return
    const check = validateRequest(parsed)
    if (!check.ok) {
      setFileProblems(check.errors)
      return
    }
    const request = parsed as RunnerRequest
    const known: readonly string[] = [
      REPLAY_PROVIDERS.ollama,
      REPLAY_PROVIDERS.tinfoil,
      ...PRIVATE_PROVIDERS,
    ]
    const variant = variants.list.find(
      (v) =>
        v.inputKey === inputKey({ task: request.task, fields: request.fields, cases: request.cases })
    )
    if (!known.includes(request.provider) || !variant) {
      setFileProblems([
        'That request is not the reviewed input currently in this tab. Its rows, fields, task or masking differ, so a result for it cannot be scored here.',
      ])
      return
    }
    const hash = await hashRequest(request)
    if (!cur()) return
    const name =
      request.provider === REPLAY_PROVIDERS.ollama
        ? 'Ollama'
        : request.provider === REPLAY_PROVIDERS.tinfoil
          ? 'Tinfoil'
          : 'Orbio Incognito'
    setExported((prev) => ({
      ...prev,
      [hash]: {
        request,
        variant,
        target: {
          provider: request.provider,
          model: request.model,
          label: `${name} · ${request.model}`,
          trust: 'Called by your runner · result file is user supplied, not attested here',
        },
      },
    }))
    setFileNote(
      'Request recognised as the current reviewed input. Now load the result that answers it.'
    )
  }
  const hashFor = (target: FileTarget) => {
    if (!current) return null
    const hit = Object.entries(exported).find(
      ([, e]) =>
        e.variant.inputKey === current.inputKey &&
        e.target.provider === target.provider &&
        e.target.model === target.model
    )
    return hit ? hit[0] : null
  }

  const preview = useMemo(() => {
    if (!current) return ''
    const shown =
      showAll || current.projection.cases.length <= PREVIEW_ROWS
        ? current.projection
        : { ...current.projection, cases: current.projection.cases.slice(0, PREVIEW_ROWS) }
    return JSON.stringify(shown, null, 2)
  }, [current, showAll])
  const hidden = current && !showAll ? Math.max(0, current.projection.cases.length - PREVIEW_ROWS) : 0

  const next = !current
    ? raw.error || 'Fix the input above.'
    : scored.length === 0 && engine === 'rules'
      ? 'Next: press Run local rules for a baseline that needs no model.'
      : !confirmed && engine !== 'rules'
        ? 'Next: read the preview in step 3 and confirm it. Model engines stay locked until you do.'
        : scored.length < 2
          ? 'Next: run a second engine on the same rows to compare.'
          : 'Compare the runs below, or run another engine.'

  return (
    <div className="stack adv rp" style={{ ['--gap' as string]: '22px' }}>
      <div className="row-between" style={{ alignItems: 'flex-start' }}>
        <p className="small" style={{ maxWidth: '74ch' }}>
          Replay sends the same reviewed rows to more than one engine and scores each answer here,
          against your own labels. An engine sees the task, the fields you approve and rows renamed
          c0001, c0002 and so on. It never sees a case id, a note, the correct answer or what your agent
          decided. Nothing runs until you press a button, and nothing is paid from this page.
        </p>
        <div className="row">
          <span className="tag tag-ink">NOLI {NOLI_VERSION}</span>
          <button
            type="button"
            className="btn btn-sm btn-ink"
            onClick={() => document.getElementById('please-test')?.scrollIntoView?.({ block: 'start' })}
          >
            The Please Test ↓
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => document.querySelector('.rt')?.scrollIntoView?.({ block: 'start' })}
          >
            Route ↓
          </button>
          <button type="button" className="btn btn-sm" onClick={onReset}>
            Reset Replay
          </button>
          <button type="button" className="link small" onClick={() => onOpen(false)}>
            close
          </button>
        </div>
      </div>
      <p className="rp-next" role="status" aria-live="polite">
        <Sprite name="arrow" size={12} /> {next}
      </p>

      <details className="adv-more">
        <summary>Setup guide · what runs where</summary>
        <div className="adv-more-body small stack" style={{ ['--gap' as string]: '6px' }}>
          <p>
            <span className="strong">Local rules.</span> In this tab, at once. A fixed rule set from the
            line-up, not a model.
          </p>
          <p>
            <span className="strong">In-browser model.</span> In this tab, on your GPU, after a one-time
            weight download you agree to. Needs WebGPU.
          </p>
          <p>
            <span className="strong">Ollama.</span> On your computer. Download a request file and{' '}
            <code>noli-replay.mjs</code>, run one command, load the result file.
          </p>
          <p>
            <span className="strong">Tinfoil.</span> A hosted model in an enclave, called from your
            terminal with your key. Paid by you, only after you type RUN.
          </p>
          <p>
            <span className="strong">Orbio Incognito.</span> The local runner, with the same request and
            result files.
          </p>
          <p>
            Before running a model, pick the fields, mask sensitive text and approve the preview. Any
            edit asks you to confirm again.
          </p>
        </div>
      </details>

      <section className="rp-step" aria-label="Input">
        <h3 className="label label-lg">1 · What an engine may read</h3>
        <div className="grid-2">
          <div className="stack">
            <label className="field">
              <span className="label">Task</span>
              <textarea
                className="textarea textarea-wrap"
                style={{ minHeight: 110 }}
                value={task}
                onChange={(e) => setTask(e.target.value)}
              />
            </label>
            <details className="adv-more">
              <summary>Alternate task wording · optional sensitivity check</summary>
              <div className="adv-more-body stack" style={{ ['--gap' as string]: '8px' }}>
                <label className="field">
                  <span className="label">Alternate wording of the same task</span>
                  <textarea
                    className="textarea textarea-wrap"
                    style={{ minHeight: 90 }}
                    value={altTask}
                    onChange={(e) => setAltTask(e.target.value)}
                  />
                </label>
                <p className="small">
                  Run the same engine once on each wording, and Replay shows how many decisions moved.
                  Nothing runs on it by itself.
                </p>
              </div>
            </details>
          </div>
          <div className="stack" style={{ ['--gap' as string]: '8px' }}>
            <p className="label">Approved fields · subset of the allowlist</p>
            <div className="row" role="group" aria-label="Fields an engine may read">
              {state.config.allowedFields.length === 0 && (
                <span className="small">The allowlist is empty. Allow a field under Terms.</span>
              )}
              {state.config.allowedFields.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="chip"
                  aria-pressed={fields.includes(name)}
                  onClick={() =>
                    setPicked(
                      fields.includes(name) ? fields.filter((f) => f !== name) : [...fields, name]
                    )
                  }
                >
                  <span className="chip-box" aria-hidden />
                  {name}
                </button>
              ))}
            </div>
            <p className="small">
              {state.cases.length} labelled case{state.cases.length === 1 ? '' : 's'} from the Cases
              panel · penalty {state.config.regressionPenalty} per new error. Edit cases, the allowlist
              and the penalty in their own panels above; Replay takes at most {REPLAY_LIMITS.maxCases}{' '}
              rows.
            </p>
            {raw.error && (
              <p className="error-line" role="alert">
                {raw.error}
              </p>
            )}
          </div>
        </div>
      </section>

      <section className="rp-step" aria-label="Redact">
        <h3 className="label label-lg">2 · Redact · mask before anything leaves</h3>
        <p className="small" style={{ maxWidth: '80ch' }}>
          Scan the task and every text value of the approved fields, here in the tab. You can toggle
          each finding. Enabled matches are replaced by their labels in brackets.{' '}
          <span className="strong">No scan finds everything.</span> Check the full preview in step 3
          before approving it.
        </p>
        <div className="row">
          <button
            type="button"
            className={scanOn ? 'btn btn-sm' : 'btn btn-sm btn-ink'}
            disabled={!scan?.json}
            onClick={() => {
              setScanOn(true)
              setRedactNote('')
            }}
          >
            {scanOn ? 'Quick patterns are on' : 'Scan with quick patterns'}
          </button>
          {spanRows.length > 0 && (
            <>
              <button type="button" className="btn btn-sm" onClick={() => setOff(new Set())}>
                All on
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setOff(new Set(spanRows.map((r) => r.key)))}
              >
                All off
              </button>
            </>
          )}
          <span className="small" role="status">
            {!scanOn && !opfLive
              ? 'Not scanned yet.'
              : spanRows.length === 0
                ? 'No match. That is not proof the text is free of personal data: quick patterns do not know names or addresses.'
                : `${onCount} of ${spanRows.length} spans masked.`}
          </span>
        </div>
        {scan?.error && (
          <p className="error-line" role="alert">
            {scan.error}
          </p>
        )}
        {variants.error && (
          <p className="error-line" role="alert">
            {variants.error}
          </p>
        )}
        {spanRows.length > 0 && (
          <ul className="rp-spans" aria-label="Detected spans">
            {spanRows
              .slice(
                Math.min(spanPage, Math.floor((spanRows.length - 1) / SPAN_ROWS)) * SPAN_ROWS,
                (Math.min(spanPage, Math.floor((spanRows.length - 1) / SPAN_ROWS)) + 1) * SPAN_ROWS
              )
              .map((row) => {
                const isOn = !off.has(row.key)
                return (
                  <li key={row.key}>
                    <button
                      type="button"
                      className="rp-span"
                      aria-pressed={isOn}
                      aria-label={`${isOn ? 'Masked' : 'Not masked'}: ${row.label} in ${row.ref}`}
                      onClick={() =>
                        setOff((prev) => {
                          const out = new Set(prev)
                          if (isOn) out.add(row.key)
                          else out.delete(row.key)
                          return out
                        })
                      }
                    >
                      <span className="chip-box" aria-hidden />
                      <span className="tag">{row.label}</span>
                      <span className={row.source === 'opf' ? 'tag tag-ink' : 'tag'}>
                        {row.source === 'opf' ? 'Privacy Filter file' : 'Quick pattern'}
                      </span>
                      <span className="coord">{row.ref}</span>
                      <span className="rp-excerpt">
                        {row.start > 24 ? '…' : ''}
                        {row.text.slice(Math.max(0, row.start - 24), row.start)}
                        <mark className={isOn ? 'adv-add' : 'adv-del'}>
                          {row.text.slice(row.start, row.end)}
                        </mark>
                        {row.text.slice(row.end, row.end + 24)}
                        {row.text.length > row.end + 24 ? '…' : ''}
                      </span>
                    </button>
                  </li>
                )
              })}
          </ul>
        )}
        {spanRows.length > SPAN_ROWS && (
          <div className="row">
            <button
              type="button"
              className="btn btn-sm"
              disabled={spanPage === 0}
              onClick={() => setSpanPage((p) => Math.max(0, p - 1))}
            >
              Previous spans
            </button>
            <span className="small">
              Page {Math.min(spanPage, Math.floor((spanRows.length - 1) / SPAN_ROWS)) + 1} of{' '}
              {Math.ceil(spanRows.length / SPAN_ROWS)} · {spanRows.length} spans
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={(spanPage + 1) * SPAN_ROWS >= spanRows.length}
              onClick={() => setSpanPage((p) => p + 1)}
            >
              Next spans
            </button>
          </div>
        )}
        <p className="small">
          <span className="strong">Quick patterns</span> are fixed rules in this page: email addresses,
          links, phone, card and IP numbers, wallet addresses and key-like strings. They are not OpenAI
          Privacy Filter and do not recognise names, places or dates.
        </p>
        <details className="adv-more">
          <summary>OpenAI Privacy Filter · optional, on your own computer</summary>
          <div className="adv-more-body stack" style={{ ['--gap' as string]: '10px' }}>
            <p className="small">
              Privacy Filter is an open model from OpenAI that labels names, addresses, emails, phones,
              links, dates, account numbers and secrets. It does not run in this page. You run it
              yourself with a small Python helper, and load back a file that holds only labels and
              positions.
            </p>
            <div className="rp-notice">
              <Sprite name="lock" size={24} />
              <div className="stack small" style={{ ['--gap' as string]: '6px' }}>
                <p>
                  <span className="strong">scan.json holds your text in the clear</span>: the task and
                  every text value of the approved fields, unmasked. Keep it on your own computer and
                  delete it afterwards.
                </p>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-sm btn-ink"
                    disabled={!scan?.json}
                    onClick={() => void exportScan()}
                  >
                    Download scan.json
                  </button>
                  <a className="btn btn-sm" href={REDACT_HELPER_PATH} download="noli-redact.py">
                    Download noli-redact.py
                  </a>
                </div>
                {scanHash && (
                  <p className="adv-hash">
                    SHA-256{' '}
                    {scanHash.json === scanJson
                      ? scanHash.hash
                      : 'of an older export; the text changed, export again'}
                  </p>
                )}
              </div>
            </div>
            <pre
              className="codeblock codeblock-wrap adv-pre"
              tabIndex={0}
              aria-label="Privacy Filter commands"
            >
              {
                'pip install git+https://github.com/openai/privacy-filter.git\npython noli-redact.py scan.json spans.json'
              }
            </pre>
            <p className="small">
              Needs Python 3.10 or newer. The helper runs the model on the CPU. Its first run downloads
              the model weights from OpenAI's public release into <code>~/.opf/privacy_filter</code>;
              later runs work offline. spans.json must not exist yet.
            </p>
            <label className="field">
              <span className="label">Load spans.json</span>
              <input
                className="input"
                type="file"
                accept="application/json,.json"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  void loadSpans(file)
                }}
              />
            </label>
            <p className="small">
              Accepted only with the exact expected keys, the SHA-256 of the scan you exported, the
              eight Privacy Filter labels, and spans that sit inside their text without overlapping. It
              is user supplied: the file is not proof that the model ran. Editing any text retires it.
            </p>
            {redactProblem && (
              <p className="error-line" role="alert">
                {redactProblem}
              </p>
            )}
            {redactNote && (
              <p className="small strong" role="status">
                {redactNote}
              </p>
            )}
          </div>
        </details>
      </section>

      <section className="rp-step" aria-label="Review">
        <h3 className="label label-lg">3 · Review exactly what leaves</h3>
        <div className="row" role="group" aria-label="Input to review">
          <button
            type="button"
            className="chip"
            aria-pressed={mode === 'masked'}
            onClick={() => setMode('masked')}
          >
            <span className="chip-label">Masked</span>
          </button>
          <button
            type="button"
            className="chip"
            aria-pressed={mode === 'raw'}
            onClick={() => setMode('raw')}
          >
            <span className="chip-label">Raw, unmasked</span>
          </button>
          {raw.alt && (
            <>
              <button
                type="button"
                className="chip"
                aria-pressed={pickTask === 'main'}
                onClick={() => setTaskPick('main')}
              >
                <span className="chip-label">Task</span>
              </button>
              <button
                type="button"
                className="chip"
                aria-pressed={pickTask === 'alt'}
                onClick={() => setTaskPick('alt')}
              >
                <span className="chip-label">Alternate task</span>
              </button>
            </>
          )}
        </div>
        <p className="small">
          {mode === 'raw'
            ? 'Raw input: nothing is masked. A raw run happens only if you choose this, confirm it and start it yourself; Replay never runs it to fill in a comparison.'
            : maskedExists
              ? 'Masked input: every span that is switched on is replaced.'
              : 'Nothing is masked right now, so this is the same as the raw input.'}
        </p>
        {current ? (
          <>
            <pre className="codeblock rp-preview" tabIndex={0} aria-label="Exact input preview">
              {preview}
            </pre>
            {hidden > 0 && (
              <div className="row">
                <span className="small">
                  Showing {PREVIEW_ROWS} of {current.projection.cases.length} rows.
                </span>
                <button type="button" className="btn btn-sm" onClick={() => setShowAll(true)}>
                  Show all {current.projection.cases.length} rows
                </button>
              </div>
            )}
            <div className="row">
              <button
                type="button"
                className="chip"
                aria-pressed={confirmed}
                onClick={() => setConfirmedKey(confirmed ? '' : reviewKey)}
              >
                <span className="chip-box" aria-hidden />
                <span className="chip-label">
                  I reviewed all {current.projection.cases.length} rows and the task as shown
                </span>
              </button>
              <span className="small" role="status">
                {confirmed ? 'Confirmed for this exact input. Any edit asks again.' : 'Not confirmed.'}
              </span>
            </div>
          </>
        ) : (
          <div className="empty">
            <p className="small">{raw.error || 'Nothing to review yet.'}</p>
          </div>
        )}
      </section>

      <section className="rp-step" id="replay-engines" aria-label="Engines">
        <h3 className="label label-lg">4 · Run an engine</h3>
        <div className="row" role="tablist" aria-label="Engine">
          {ENGINES.map((e) => (
            <button
              key={e.id}
              type="button"
              role="tab"
              aria-selected={engine === e.id}
              className="chip"
              aria-pressed={engine === e.id}
              onClick={() => {
                setEngine(e.id)
                setFileProblems([])
                setFileNote('')
              }}
            >
              <span className="chip-label">{e.label}</span>
            </button>
          ))}
        </div>
        <div
          className="rp-engine"
          role="tabpanel"
          aria-label={ENGINES.find((e) => e.id === engine)?.label ?? 'Engine'}
        >
          {engine === 'rules' && (
            <RulesEngine entries={state.entries} config={config} variant={current} addRun={addRun} />
          )}
          {/* kept mounted once opened so a loaded model survives a look at another engine */}
          <div hidden={engine !== 'webllm'}>
            <WebLlmEngine
              variant={current}
              confirmed={confirmed}
              addRun={addRun}
              loadLib={loadLib}
              detectGpu={detectGpu}
              cancelKey={asyncKey}
            />
          </div>
          {(engine === 'ollama' || engine === 'tinfoil' || engine === 'orbio') && (
            <FileEngine
              key={engine}
              kind={engine}
              variant={current}
              confirmed={confirmed}
              hash={hashFor}
              onTargetChange={setFileTargetKey}
              onExport={(target) => void exportRequest(target)}
              onResult={(file, typed) => void importResult(file, typed)}
              onReloadRequest={(file) => void reloadRequest(file)}
              problems={fileProblems}
              note={fileNote}
              loadModels={loadModels}
            />
          )}
        </div>
      </section>

      <RoutePanel
        truth={state.cases}
        entries={state.entries}
        config={config}
        variant={current}
        confirmed={confirmed}
        runs={scored}
        scores={scores}
        addRun={addRun}
        loadLib={loadLib}
        detectGpu={detectGpu}
        cancelKey={JSON.stringify([reviewKey, confirmed])}
        onOpenEngine={(id) => {
          setEngine(id)
          setFileProblems([])
          setFileNote('')
          const target = document.getElementById('replay-engines')
          if (target && typeof target.scrollIntoView === 'function')
            target.scrollIntoView({ block: 'start' })
        }}
      />

      <section className="rp-step" aria-label="Comparison">
        <h3 className="label label-lg">5 · Compare</h3>
        <p className="small">
          Scored in this browser only. Corrected = your agent was wrong and the engine is right. New
          error = your agent was right and the engine is wrong. Net = corrected −{' '}
          {state.config.regressionPenalty} × new errors. No payout follows from any of it.
        </p>
        <div className="ledger-wrap">
          <table className="ledger ledger-cards" aria-label="Runs side by side">
            <thead>
              <tr>
                <th>Run</th>
                <th>Input</th>
                <th className="r">Corrected</th>
                <th className="r">New errors</th>
                <th className="r">Accuracy</th>
                <th className="r">Net</th>
                <th className="r">Latency</th>
                <th className="r">USD / correction</th>
                <th>Where it ran · trust</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="card-title strong">Your agent, as recorded</td>
                <td data-th="Input">the original cases</td>
                <td data-th="Corrected" className="r num">
                  0
                </td>
                <td data-th="New errors" className="r num">
                  0
                </td>
                <td data-th="Accuracy" className="r num">
                  {state.cases.length ? pct(agentCorrect / state.cases.length) : '—'}
                </td>
                <td data-th="Net" className="r num">
                  0
                </td>
                <td data-th="Latency" className="r">
                  not measured
                </td>
                <td data-th="USD / correction" className="r">
                  not applicable
                </td>
                <td data-th="Trust">Your own record</td>
                <td className="card-actions" />
              </tr>
              {scored.map((run) => {
                const s = scoreOf(run)
                const per = usdPerCorrection(run.costUsd, s.corrected)
                return (
                  <tr key={run.id}>
                    <td className="card-title strong">{run.label}</td>
                    <td data-th="Input">
                      {run.masked ? 'masked' : 'raw'}
                      {run.task === 'alt' ? ' · alternate task' : ''}
                    </td>
                    <td data-th="Corrected" className="r num">
                      {s.corrected}
                    </td>
                    <td data-th="New errors" className="r num">
                      {s.newErrors}
                    </td>
                    <td data-th="Accuracy" className="r num">
                      {pct(s.accuracy)}
                    </td>
                    <td data-th="Net" className="r num strong">
                      {signed(s.net)}
                    </td>
                    <td data-th="Latency" className="r num">
                      {latency(run.elapsedMs)}
                    </td>
                    <td data-th="USD / correction" className="r num">
                      {per !== null
                        ? money(per)
                        : run.costUsd === null
                          ? 'unknown cost'
                          : 'no corrections'}
                      <span className="sub">total {money(run.costUsd)}</span>
                    </td>
                    <td data-th="Trust" className="small">
                      {run.trust}
                    </td>
                    <td className="card-actions tight">
                      <button
                        type="button"
                        className="link small"
                        aria-label={`Remove ${run.label}`}
                        onClick={() => setRuns((prev) => prev.filter((r) => r.id !== run.id))}
                      >
                        remove
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {scored.length === 0 && (
          <p className="small">
            No run yet. The quickest start is Local rules, which needs no model and no confirmation.
          </p>
        )}
        {scored.length > 0 && (
          <>
            <details className="adv-more">
              <summary>Rows where runs disagree · {split.length}</summary>
              <div className="adv-more-body">
                {scored.length < 2 ? (
                  <p className="small">Needs at least two runs.</p>
                ) : split.length === 0 ? (
                  <p className="small">Every run gave the same answer on every row.</p>
                ) : (
                  <div
                    className="ledger-wrap"
                    tabIndex={0}
                    role="region"
                    aria-label="Disagreements, scrollable"
                  >
                    <table className="ledger ledger-dense">
                      <thead>
                        <tr>
                          <th>Row</th>
                          <th>Correct</th>
                          <th>Agent</th>
                          {scored.map((r) => (
                            <th key={r.id}>
                              {r.label}
                              {r.masked ? ' · masked' : ''}
                              {r.task === 'alt' ? ' · alt' : ''}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {split.slice(0, 60).map((row) => {
                          const c = state.cases[row.index]
                          return (
                            <tr key={row.id}>
                              <td className="num">{row.id}</td>
                              <td>{c ? words(c.label) : ''}</td>
                              <td>{c ? words(c.baseline) : ''}</td>
                              {row.decisions.map((d, i) => (
                                <td
                                  key={scored[i]?.id ?? i}
                                  className={c && d === c.label ? '' : 'strong'}
                                >
                                  {words(d)}
                                  {c && d !== c.label ? ' ✕' : ''}
                                </td>
                              ))}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {split.length > 60 && (
                  <p className="small">Showing the first 60 of {split.length} rows.</p>
                )}
              </div>
            </details>
            <details className="adv-more">
              <summary>Consistency, task wording and masking</summary>
              <div className="adv-more-body small stack" style={{ ['--gap' as string]: '8px' }}>
                <p className="label">Repeated runs on identical input</p>
                {pairs.consistency.length === 0 ? (
                  <p>
                    Run the same engine twice on the same input to see whether it answers the same way.
                  </p>
                ) : (
                  <ul className="stack" style={{ ['--gap' as string]: '4px' }}>
                    {pairs.consistency.map((c) => (
                      <li key={`${c.label}|${c.masked}|${c.task}`}>
                        · {c.label} ({c.masked ? 'masked' : 'raw'}
                        {c.task === 'alt' ? ', alternate task' : ''}): {c.same} of {c.total} rows
                        identical across {c.runs} runs, {pct(c.rate)}.
                      </li>
                    ))}
                  </ul>
                )}
                <p className="label">Task wording</p>
                {pairs.sensitivity.length === 0 ? (
                  <p>
                    {raw.alt
                      ? 'Run the same engine on the task and on the alternate task.'
                      : 'Write an alternate task wording in step 1, then run the same engine on both.'}
                  </p>
                ) : (
                  <ul className="stack" style={{ ['--gap' as string]: '4px' }}>
                    {pairs.sensitivity.map((s) => (
                      <li key={`${s.label}|${s.masked}`}>
                        · {s.label} ({s.masked ? 'masked' : 'raw'}): {s.flips} of {s.total} decisions
                        changed with the wording. Net {signed(s.netMain)} with the task,{' '}
                        {signed(s.netAlt)} with the alternate.
                      </li>
                    ))}
                  </ul>
                )}
                <p className="label">Masked against raw</p>
                {pairs.masking.length === 0 ? (
                  <p>
                    Shown only when you chose to run the same engine on both the masked and the raw
                    input. Replay never runs the raw input for you.
                  </p>
                ) : (
                  <ul className="stack" style={{ ['--gap' as string]: '4px' }}>
                    {pairs.masking.map((m) => (
                      <li key={`${m.label}|${m.task}`}>
                        · {m.label}
                        {m.task === 'alt' ? ' (alternate task)' : ''}: masking changed {m.flips} of{' '}
                        {m.total} decisions. Corrected {signed(m.correctedDelta)}, new errors{' '}
                        {signed(m.newErrorsDelta)}, net {signed(m.netDelta)}, accuracy{' '}
                        {signed(Math.round(m.accuracyDelta * 1000) / 10)} points.
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
            <div className="row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  downloadText(
                    `noli-me-delere-replay-${fileStamp()}.json`,
                    JSON.stringify(
                      aggregateReport({
                        createdAt: new Date().toISOString(),
                        cases: state.cases,
                        penalty: state.config.regressionPenalty,
                        fieldCount: fields.length,
                        runs: scored,
                      }),
                      null,
                      2
                    )
                  )
                }
              >
                Download totals only
              </button>
              <span className="small">
                Counts, rates, timing and cost per run. No row, text, field name, task or answer is in
                the file.
              </span>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
