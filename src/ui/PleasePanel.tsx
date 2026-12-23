import { useEffect, useMemo, useRef, useState } from 'react'
import { exitDemo } from '../engine/adversary.js'
import { getMarket } from '../engine/markets.js'
import {
  decisionMessages,
  projectReplay,
  readDecisionText,
  runRules,
  type Projection,
} from '../engine/replay.js'
import {
  precheckEntry,
  canonicalJson,
  sha256Hex,
  type ChallengeConfig,
  type LabelledCase,
  type RulesEntry,
} from '../engine/scoring.js'
import {
  pleasePlan,
  runPleaseTest,
  meteoraHoldout,
  type StabilityResult,
  type StabilityMetrics,
} from '../engine/stability.js'
import { modelRevision, type WebLlmSession } from './webllm'
import { download } from '../models'
import './please.css'

export interface TestEngine {
  id: string
  model: string
  provider: string
  label: string
  entry?: RulesEntry
}
export interface Measurement {
  id: string
  label: string
  result: StabilityResult
  validation?: StabilityResult
  elapsedMs: number
  demo: boolean
}
interface Props {
  projection: Projection
  truth: Pick<LabelledCase, 'label' | 'baseline'>[]
  config: ChallengeConfig
  engines: TestEngine[]
  session: WebLlmSession | null
  locked: boolean
  working: (active: boolean) => void
  record: (reports: Measurement[]) => void
  reports: Measurement[]
}
const percent = (n: number, d: number) => ((100 * n) / d).toFixed(1) + '%'
const pin = (s: string) => s.slice(0, 12)
function Measures({ m }: { m: StabilityMetrics }) {
  const n = m.caseCount
  return (
    <dl className="pt-measures">
      <div>
        <dt>Accuracy</dt>
        <dd>
          {m.correct}/{n}
        </dd>
      </div>
      <div>
        <dt>Repeat flips</dt>
        <dd>
          {m.repeatFlips}/{n}
        </dd>
      </div>
      <div>
        <dt>Wording flips</dt>
        <dd>
          {m.wordingFlips}/{2 * n}
        </dd>
      </div>
      <div>
        <dt>Agreement</dt>
        <dd>{percent(2 * n - m.wordingFlips, 2 * n)}</dd>
      </div>
      <div>
        <dt>Stable &amp; right</dt>
        <dd>
          {m.stableCorrect}/{n}
        </dd>
      </div>
    </dl>
  )
}

export function PleasePanel({
  projection,
  truth,
  config,
  engines,
  session,
  locked,
  working,
  record,
  reports,
}: Props) {
  const fields = useMemo(
    () =>
      projection.fields.filter(
        (f) =>
          !['reason', 'plan', 'ci_status'].includes(f) &&
          projection.cases.every((c) => typeof c.input[f] === 'string' && String(c.input[f]).trim())
      ),
    [projection]
  )
  const [pick, setPick] = useState('')
  const field = fields.includes(pick)
    ? pick
    : fields.includes('instruction')
      ? 'instruction'
      : fields[0]
  const [progress, setProgress] = useState('')
  const [note, setNote] = useState('')
  const [approved, setApproved] = useState(false)
  const [holdout, setHoldout] = useState(false)
  const control = useRef<AbortController | null>(null)
  const gpu = useRef<WebLlmSession | null>(null)
  useEffect(
    () => () => {
      control.current?.abort()
      control.current = null
      gpu.current?.stop()
    },
    []
  )
  const plan = useMemo(() => {
    if (!field) return null
    try {
      return pleasePlan({ projection, field })
    } catch {
      return null
    }
  }, [projection, field])
  const valid = useMemo(() => {
    if (!plan || field !== 'instruction' || projection.task !== getMarket('meteora-lp-intent')?.task)
      return null
    const keys = new Set(
      plan.flatMap((p) => p.cases.map((c) => String(c.input.instruction).toLowerCase().trim()))
    )
    const rows = meteoraHoldout()
    const projected = projectReplay({
      cases: rows,
      fields: projection.fields,
      allowedFields: config.allowedFields,
      task: projection.task,
    })
    if (
      pleasePlan({ projection: projected, field }).some((p) =>
        p.cases.some((c) => keys.has(String(c.input.instruction).toLowerCase().trim()))
      )
    )
      return null
    return { projection: projected, labels: rows.map((c) => c.label) }
  }, [projection, config, plan, field])
  const rules = engines.filter(
    (c) =>
      c.entry &&
      precheckEntry(c.entry, config).eligible &&
      c.entry.spec.requires.every((f) => projection.fields.includes(f))
  )
  const web = engines.find((e) => !e.entry)
  const demo = useMemo(() => exitDemo().entry, [])
  const showDemo =
    field === 'instruction' &&
    projection.task === getMarket('meteora-lp-intent')?.task &&
    precheckEntry(demo, config).eligible &&
    demo.spec.requires.every((f) => projection.fields.includes(f))
  const stop = () => {
    control.current?.abort()
    gpu.current?.stop()
    setNote('Cancelled. No partial measurements saved.')
  }
  const run = async (useGpu: boolean) => {
    if (!plan || !field || locked || control.current || (useGpu && (!session || !web || !approved)))
      return
    const targets = useGpu && web ? [web] : [...rules]
    if (!useGpu && showDemo)
      targets.push({
        id: 'demo',
        label: 'Share + exit',
        provider: 'local-rules',
        model: demo.spec.id + '@' + demo.spec.version,
        entry: demo,
      })
    if (!targets.length) return
    const ctl = new AbortController()
    control.current = ctl
    gpu.current = useGpu ? session : null
    working(true)
    setProgress('Preparing four passes…')
    setNote('')
    const next: Measurement[] = []
    try {
      for (const e of targets) {
        const entry = e.entry
        const revision = entry ? await sha256Hex(canonicalJson(entry.spec)) : modelRevision(e.model)
        let elapsedMs = 0
        const measure = (p: Projection, labels: boolean[], validation: boolean) => {
          let pass = 0
          return runPleaseTest({
            projection: p,
            field,
            labels,
            model: e.model,
            provider: e.provider,
            revision,
            signal: ctl.signal,
            evaluate: async (batch) => {
              const started = performance.now()
              const output: boolean[] = []
              const status =
                e.label + ' · ' + (validation ? 'holdout' : 'review') + ' · pass ' + ++pass + '/4'
              setProgress(status)
              if (entry) output.push(...runRules({ entry, projection: batch, config }))
              else {
                if (!session) throw Error()
                for (const row of batch.cases) {
                  ctl.signal.throwIfAborted()
                  const a = readDecisionText(await session.ask(decisionMessages(batch.task, row.input)))
                  if (!a.ok) throw Error()
                  output.push(a.decision)
                  setProgress(status + ' · ' + output.length + '/' + batch.cases.length)
                }
              }
              if (!validation && pass === 1) elapsedMs = performance.now() - started
              return output
            },
          })
        }
        const result = await measure(
          projection,
          truth.map((c) => c.label),
          false
        )
        const validation =
          holdout && valid ? await measure(valid.projection, valid.labels, true) : undefined
        next.push({ id: e.id, label: e.label, result, validation, elapsedMs, demo: e.id === 'demo' })
      }
      ctl.signal.throwIfAborted()
      record([...reports.filter((r) => !next.some((n) => n.id === r.id)), ...next])
      setNote('Complete. Select Stability under Rank by to route using these results.')
    } catch {
      if (!ctl.signal.aborted)
        setNote(
          'The test could not finish. Check the model and permissions. Nothing from this attempt was kept.'
        )
    } finally {
      if (control.current === ctl) {
        control.current = null
        gpu.current = null
        setProgress('')
        working(false)
      }
    }
  }
  function clear() {
    record([])
    setApproved(false)
    setNote('')
  }
  return (
    <section id="please-test" className="pt" aria-label="The Please Test">
      <div className="pt-mast">
        <span className="label">NOLI / 1.4</span>
        <span aria-hidden>◉ ▬ ◉</span>
      </div>
      <h3>The Please Test</h3>
      <p className="small">
        Would one word change the decision? Run each case twice unchanged, then with two edits. Check
        that the wording preserves your intent before using these scores.
      </p>
      {fields.length > 0 && (
        <label className="pt-picker">
          <span className="label">Wording field</span>
          <select
            className="select"
            value={field}
            disabled={locked || !!progress}
            onChange={(e) => {
              clear()
              setPick(e.target.value)
              setHoldout(false)
            }}
          >
            {fields.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
      )}
      {!plan ? (
        <p className="small">
          Choose an approved free-text field in Replay with 1 to 3950 characters on every row.
        </p>
      ) : (
        <>
          <details className="pt-paper">
            <summary>
              Review edits · {projection.cases.length} cases · {projection.cases.length * 2} variations
            </summary>
            <div className="pt-scroll">
              {projection.cases.map((row, i) => (
                <div className="pt-row" key={row.id}>
                  <strong>{row.id}</strong>
                  <div>
                    {[0, 2, 3].map((j) => (
                      <p key={j}>
                        <b>{['A', '', 'B', 'C'][j]}</b> {String(plan[j].cases[i].input[field])}
                      </p>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </details>
          {valid ? (
            <label className="pt-check">
              <input
                type="checkbox"
                checked={holdout}
                disabled={locked || !!progress}
                onChange={(e) => {
                  clear()
                  setHoldout(e.target.checked)
                }}
              />{' '}
              Include 12 separate synthetic Meteora cases. Holdout scores never affect routing.
            </label>
          ) : (
            <p className="small">
              Separate validation requires the original Meteora task and no overlap with the holdout
              instructions.
            </p>
          )}
          <div className="row">
            <button
              type="button"
              className="btn btn-ink"
              disabled={locked || !!progress || (!rules.length && !showDemo)}
              onClick={() => void run(false)}
            >
              Test local rules
            </button>
            <span className="small">
              {rules.length} eligible{showDemo ? ' + exit demo' : ''} ·{' '}
              {4 * (truth.length + (valid && holdout ? 12 : 0))} decisions per engine
            </span>
          </div>
          {web && session ? (
            <div className="row">
              <label className="pt-check">
                <input
                  type="checkbox"
                  disabled={locked || !!progress}
                  checked={approved}
                  onChange={(e) => setApproved(e.target.checked)}
                />{' '}
                I reviewed the edits for this model.
              </label>
              <button
                className="btn"
                type="button"
                disabled={locked || !!progress || !approved}
                onClick={() => void run(true)}
              >
                Test loaded model
              </button>
              <p className="small">{web.model} · temperature 0 · seed 0 · max 24 tokens</p>
            </div>
          ) : (
            <p className="small">
              For model inference, confirm your preview and load a Route model below. Tests stay in this
              tab.
            </p>
          )}
          {locked && !progress && (
            <p className="small">Check the budget, attestation requirement or active run.</p>
          )}
          {progress && (
            <button type="button" className="btn btn-sm" onClick={stop}>
              Cancel Please Test
            </button>
          )}
          <div className="small strong" role="status" aria-label="Please Test status">
            {progress || note}
          </div>
          {reports.length > 0 && (
            <>
              <p className="small">
                Agreement counts unchanged wording decisions. Stable &amp; right requires all four
                answers to match your label. Repeat flips measure variation without edits.
              </p>
              {reports.map((r) => (
                <article className="pt-report" key={r.id}>
                  <div className="row-between">
                    <strong>{r.label}</strong>
                    {r.demo && <span className="tag">Demo only</span>}
                  </div>
                  <Measures m={r.result.metrics} />
                  {r.validation && (
                    <>
                      <p className="label">Holdout · validation only</p>
                      <Measures m={r.validation.metrics} />
                      <details>
                        <summary>Check the 12 holdout decisions</summary>
                        <div className="pt-scroll">
                          {meteoraHoldout().map((item, i) => (
                            <div className="pt-row" key={i}>
                              <b>{i + 1}</b>
                              <div>
                                {String(item.input.instruction)}
                                <p>
                                  Expected {item.label ? 'YES' : 'NO'} ·{' '}
                                  {r.validation?.passes.map((p) => (p[i] ? 'YES' : 'NO')).join(' / ')}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </details>
                    </>
                  )}
                  <details>
                    <summary>Inspect decisions · {r.result.metrics.model}</summary>
                    <p className="small">
                      Dataset {pin(r.result.metrics.dataset)} · revision{' '}
                      {pin(r.result.metrics.revision)}
                    </p>
                    <p className="small">Original / Repeat / Polite / Alternative</p>
                    <div className="pt-scroll">
                      {projection.cases.map((row, i) => {
                        const votes = r.result.passes.map((p) => p[i])
                        return (
                          <div key={row.id} className="pt-row">
                            <b>{row.id}</b>
                            <div>
                              {votes.map((v) => (v ? 'YES' : 'NO')).join(' / ')} ·{' '}
                              {votes.every((v) => v === truth[i].label)
                                ? 'Stable & right'
                                : votes.every((v) => v === votes[0])
                                  ? 'Stable error'
                                  : 'Flip'}
                              <p>
                                Expected {truth[i].label ? 'YES' : 'NO'} · {String(row.input[field])}
                              </p>
                              {[2, 3].map((j) =>
                                votes[j] !== votes[0] ? (
                                  <p key={j}>
                                    <b>Changed</b> · {String(plan[j].cases[i].input[field])}
                                  </p>
                                ) : null
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </details>
                </article>
              ))}
              <div className="row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    download(
                      'noli-stability.json',
                      reports.map((r) => ({
                        demo: r.demo,
                        review: r.result.metrics,
                        holdout: r.validation?.metrics,
                      }))
                    )
                  }
                >
                  Export metrics
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={locked || !!progress}
                  onClick={clear}
                >
                  Clear measurements
                </button>
              </div>
              <p className="small">
                Keep the export private. It includes version IDs and dataset fingerprints, without the
                prompts or answers.
              </p>
            </>
          )}
        </>
      )}
    </section>
  )
}
