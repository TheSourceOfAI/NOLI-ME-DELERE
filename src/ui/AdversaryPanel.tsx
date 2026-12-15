import {
  useDesk,
  download as downloadText,
  message as errorText,
  money as usd,
  type Desk,
} from '../models'
import { fileStamp, type ReviewDraft } from './review'
import './adversary.css'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Sprite } from './parts'
import {
  ADV_LIMITS,
  EXIT_DEMO,
  admitTarget,
  challengeTerms,
  confirmCounterexample,
  decisionWords,
  diffWords,
  exitDemo,
  fieldDomains,
  promoteCounterexamples,
  regressionSet,
  reviewState,
  runAdversary,
  type AdversaryRun,
  type Counterexample,
  type Finding,
  type ManualEdit,
  type Review,
} from '../engine/adversary.js'
import { cloneCases, getMarket } from '../engine/markets.js'
import type { CaseInput, Scalar } from '../engine/rules.js'
import {
  canonicalJson,
  type ChallengeConfig,
  type Entry,
  type LabelledCase,
} from '../engine/scoring.js'
import { HuntTool } from './HuntTool'
import { SuggestTool } from './SuggestTool'

interface Held {
  signature: string
  result: AdversaryRun
  entry: Entry
  config: ChallengeConfig
  input: CaseInput
  sourceId: string
}
const NO_REVIEW: Review = { correct: null, agent: null, unclear: false }
const show = (value: Scalar) => (typeof value === 'string' ? value : String(value))
const fromSelect = (value: string) => (value === 'true' ? true : value === 'false' ? false : null)
const STATE_TAG: Record<string, string> = {
  unreviewed: '',
  needs_clarification: 'Needs clarification',
  handled: 'Handled',
  incorrect: 'Incorrect',
}

export function AdversaryPanel({
  update,
  casesEpoch,
  open,
  onOpen,
  onRerun,
  onOpenOrbio,
  offerChallengeDraft,
}: {
  update: (change: Partial<Desk>) => void
  casesEpoch: number
  open: boolean
  onOpen: (open: boolean) => void
  onRerun: () => void
  onOpenOrbio: () => void
  offerChallengeDraft: (draft: ReviewDraft) => void
}) {
  const { desk, notify: say, save } = useDesk()
  const winnerId = desk.report?.result.winnerId ?? null
  const mode = desk.challenge ? 'challenge' : 'market'
  const example = useMemo(() => exitDemo(), [])
  const exampleCase = useMemo(
    () => getMarket(example.marketId)?.cases.find((c) => c.id === example.caseId) ?? null,
    [example]
  )
  // the isolated example brings its own sample cases as controls; it never reads the tab's cases
  const exampleControls = useMemo<LabelledCase[]>(() => {
    const market = getMarket(example.marketId)
    return market ? cloneCases(market) : []
  }, [example])
  const [demo, setDemo] = useState(false)
  const [targetId, setTargetId] = useState<string | null>(null)
  const [caseId, setCaseId] = useState<string | null>(null)
  const [manual, setManual] = useState<ManualEdit[]>([])
  const [held, setHeld] = useState<Held | null>(null)
  const [reviews, setReviews] = useState<Record<string, Review>>({})
  const [confirmed, setConfirmed] = useState<Record<string, Counterexample>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const [flipsOnly, setFlipsOnly] = useState(false)
  const [problem, setProblem] = useState('')
  const [cleared, setCleared] = useState(false)
  const [editField, setEditField] = useState('')
  const [editValue, setEditValue] = useState('')
  const [promoted, setPromoted] = useState<{ ids: string[]; skipped: number; before?: number } | null>(
    null
  )
  const [askPromote, setAskPromote] = useState(false)
  const [askPlain, setAskPlain] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  // what is being tested: the isolated example, or the Playground's own line-up and cases
  const config = demo ? example.config : desk.config
  const entries: Entry[] = demo ? [example.entry] : desk.entries
  const marketId = demo ? example.marketId : desk.market.id
  const words = decisionWords(marketId)
  const say2 = (d: boolean) => words[d ? 'true' : 'false']
  const admissions = entries.map((entry) => ({ entry, admission: admitTarget(entry, config) }))
  const firstOk = admissions.find((a) => a.admission.ok)?.entry.id ?? null
  const winnerOk =
    winnerId !== null && admissions.some((a) => a.entry.id === winnerId && a.admission.ok)
      ? winnerId
      : null
  const activeTarget = demo
    ? example.entry.id
    : targetId !== null && entries.some((e) => e.id === targetId)
      ? targetId
      : (winnerOk ?? firstOk ?? entries[0]?.id ?? null)
  const target = admissions.find((a) => a.entry.id === activeTarget) ?? null
  const activeCase = demo
    ? example.caseId
    : caseId !== null && desk.cases.some((c) => c.id === caseId)
      ? caseId
      : (desk.cases[0]?.id ?? null)
  const source = demo
    ? exampleCase && {
        id: exampleCase.id,
        input: example.input,
        label: exampleCase.label,
        baseline: exampleCase.baseline,
      }
    : (desk.cases.find((c) => c.id === activeCase) ?? null)
  const allowed = config.allowedFields
  const declared =
    target && target.entry.kind !== 'decisions' && Array.isArray(target.entry.spec?.requires)
      ? target.entry.spec.requires
      : []

  const signatureAt = (epoch: number) =>
    canonicalJson({
      demo,
      mode: mode,
      market: marketId,
      challenge: demo ? null : (desk.challenge?.id ?? null),
      config,
      revision: demo ? null : (desk.challenge?.bid_revision ?? null),
      epoch: demo ? 0 : epoch,
      target: target?.entry ?? null,
      source: source ? { id: source.id, input: source.input } : null,
    })
  const signature = signatureAt(casesEpoch)
  const live = held !== null && held.signature === signature ? held : null

  const reset = () => {
    setHeld(null)
    setReviews({})
    setConfirmed({})
    setManual([])
    setSelected(null)
    setProblem('')
    setPromoted(null)
    setAskPromote(false)
    setAskPlain(false)
  }
  // anything found for other inputs, terms, rules, bids or cases is let go, not kept around stale
  useEffect(() => {
    if (held !== null && held.signature !== signature) {
      reset()
      setCleared(true)
    }
  }, [held, signature])

  const test = (
    edits: ManualEdit[],
    keep: boolean,
    from?: {
      entry: Entry
      config: ChallengeConfig
      input: CaseInput
      id: string
      inputs: CaseInput[]
      signature: string
    }
  ) => {
    const use =
      from ??
      (target && source
        ? {
            entry: target.entry,
            config,
            input: source.input,
            id: source.id,
            inputs: demo ? example.inputs : desk.cases.map((c) => c.input),
            signature,
          }
        : null)
    if (!use) {
      setProblem(source ? 'Choose a rule set to test.' : 'Add or load a case first.')
      return null
    }
    const result = runAdversary({
      entry: use.entry,
      config: use.config,
      input: use.input,
      domains: fieldDomains(use.inputs, use.config.allowedFields),
      manual: edits,
    })
    if (!result.ok) {
      setProblem(`Not tested. ${result.detail}`)
      return null
    }
    setProblem('')
    setCleared(false)
    setHeld({
      signature: use.signature,
      result,
      entry: use.entry,
      config: use.config,
      input: { ...use.input },
      sourceId: use.id,
    })
    if (!keep) {
      setReviews({})
      setConfirmed({})
      setPromoted(null)
      setSelected(result.smallestFlipId ?? result.findings[0]?.id ?? null)
    }
    return result
  }

  const startExample = () => {
    onOpen(true)
    reset()
    setDemo(true)
    setCleared(false)
    setFlipsOnly(false)
    // the example's signature does not depend on the Playground's cases or line-up
    const sig = canonicalJson({
      demo: true,
      mode: mode,
      market: example.marketId,
      challenge: null,
      config: example.config,
      revision: null,
      epoch: 0,
      target: example.entry,
      source: { id: example.caseId, input: example.input },
    })
    const result = test([], false, {
      entry: example.entry,
      config: example.config,
      input: example.input,
      id: example.caseId,
      inputs: example.inputs,
      signature: sig,
    })
    const please = result?.findings.find((f) => f.to === EXIT_DEMO.highlight)
    if (please) setSelected(please.id)
  }
  const leaveExample = () => {
    reset()
    setDemo(false)
    setCleared(false)
  }

  // the example belongs to the view it was opened in; moving to another market or challenge leaves it
  const place = `${mode}:${desk.market.id}:${desk.challenge?.id ?? ''}`
  const lastPlace = useRef(place)
  useEffect(() => {
    if (lastPlace.current === place) return
    lastPlace.current = place
    if (demo) {
      leaveExample()
      setCleared(true)
    }
  }, [place, demo])

  const findings = live?.result.findings ?? []
  const visible = flipsOnly ? findings.filter((f) => f.flipped) : findings
  const current = findings.find((f) => f.id === selected) ?? null
  const smallest = findings.find((f) => f.id === live?.result.smallestFlipId) ?? null
  const confirmedList = useMemo(
    () =>
      (live?.result.findings ?? [])
        .filter((f) => confirmed[f.id])
        .map((f) => confirmed[f.id] as Counterexample),
    [live, confirmed]
  )
  const canPromoteHere = !demo || (mode === 'market' && desk.market.id === example.marketId)

  const setReview = (id: string, patch: Partial<Review>) => {
    setReviews((prev) => ({ ...prev, [id]: { ...(prev[id] ?? NO_REVIEW), ...patch } }))
    // a changed answer is a different claim; it has to be confirmed again
    setConfirmed((prev) => {
      if (!prev[id]) return prev
      const { [id]: _dropped, ...rest } = prev
      return rest
    })
    setProblem('')
  }
  const confirm = (finding: Finding) => {
    if (!live) return
    const out = confirmCounterexample({
      entry: live.entry,
      config: live.config,
      input: live.input,
      finding,
      review: reviews[finding.id],
      sourceId: live.sourceId,
    })
    if (!out.ok) {
      setProblem(out.detail)
      return
    }
    setProblem('')
    setConfirmed((prev) => ({ ...prev, [finding.id]: out.counterexample }))
  }

  const promote = () => {
    if (!live || !canPromoteHere) return
    const out = promoteCounterexamples({ cases: desk.cases, counterexamples: confirmedList })
    setAskPromote(false)
    if (!out.ok) {
      setProblem(
        out.rejected.some((r) => r.reason === 'duplicate')
          ? 'Those inputs are already in the case set. Nothing was added.'
          : out.error
      )
      return
    }
    // our own append moves the case set on by one; keep these findings attached to it
    setHeld({ ...live, signature: signatureAt(casesEpoch + 1) })
    update({
      cases: out.cases,
      example: false,
      entries: desk.entries.filter((e) => e.kind !== 'decisions'),
    })
    setPromoted({
      ids: out.added,
      skipped: out.rejected.length,
      before: desk.report?.result.entries.find((e) => e.id === live.entry.id && e.status === 'scored')
        ?.score,
    })
    setProblem('')
    say(`${out.added.length} confirmed case(s) added. Run the comparison again.`)
  }

  // texts from a user-supplied suggestions file: candidate edits only, run like any other edit, never reviewed for the buyer
  const importSuggestions = (field: string, texts: string[]) => {
    const room = ADV_LIMITS.maxSuggested - manual.filter((m) => m.supplied).length
    const take = texts
      .filter((t) => !findings.some((f) => f.field === field && f.to === t))
      .slice(0, Math.max(0, room))
    if (take.length === 0) return { added: 0, skipped: texts.length }
    const next: ManualEdit[] = [
      ...manual,
      ...take.map((value) => ({ field, value, supplied: true as const })),
    ]
    const result = test(next, true)
    const added =
      result?.findings.filter(
        (f) => f.kind === 'suggested' && f.field === field && take.includes(String(f.to))
      ) ?? []
    if (added.length > 0) {
      setManual(next)
      setSelected(added[0]?.id ?? null)
      setFlipsOnly(false)
    }
    return { added: added.length, skipped: texts.length - added.length }
  }

  // keep the selected variant visible inside the list without moving the page
  useEffect(() => {
    const list = listRef.current
    const item = selected ? list?.querySelector<HTMLElement>(`[data-finding="${selected}"]`) : null
    if (!list || !item) return
    const box = list.getBoundingClientRect()
    const row = item.getBoundingClientRect()
    if (row.top < box.top) list.scrollTop -= box.top - row.top
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom
  }, [selected, flipsOnly, held])

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = visible.findIndex((f) => f.id === selected)
    const to =
      event.key === 'ArrowDown'
        ? Math.min(visible.length - 1, index + 1)
        : event.key === 'ArrowUp'
          ? Math.max(0, index - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? visible.length - 1
              : -1
    const next = visible[to]
    if (to < 0 || !next) return
    event.preventDefault()
    setSelected(next.id)
    listRef.current?.querySelector<HTMLElement>(`[data-finding="${next.id}"]`)?.focus()
  }

  if (!open) {
    return (
      <div className="adv-teaser">
        <Sprite name="mirror" size={36} />
        <div className="stack" style={{ ['--gap' as string]: '4px' }}>
          <p className="strong">Does a small rewording change the decision?</p>
          <p className="small">
            Adversary edits one field of one case at a time and runs the rule set again, here in this
            tab. No model, no upload.
          </p>
        </div>
        <div className="row">
          <button type="button" className="btn btn-sm btn-ink" onClick={startExample}>
            Try the exit test
          </button>
          <button type="button" className="btn btn-sm" onClick={() => onOpen(true)}>
            Open Adversary
          </button>
        </div>
      </div>
    )
  }

  const review = current ? (reviews[current.id] ?? NO_REVIEW) : NO_REVIEW
  const standing = current ? reviewState(current, review) : 'unreviewed'
  const fieldRows = source ? Object.keys(source.input) : []
  const editable = fieldRows.filter((f) => allowed.includes(f))
  const editing = editable.includes(editField)
    ? editField
    : (editable.find((f) => declared.includes(f)) ?? editable[0] ?? '')

  return (
    <div className="stack adv">
      <div className="row-between" style={{ alignItems: 'flex-start' }}>
        <p className="small" style={{ maxWidth: '74ch' }}>
          Pick a rule set and a case. Adversary changes one allowed field at a time, using fixed edit
          tables written into this app, and evaluates the rule set again exactly as scoring does. It
          runs only when you press the button. Review each flip to decide whether the answer should have
          changed.
        </p>
        <div className="row">
          {demo ? (
            <button type="button" className="btn btn-sm" onClick={leaveExample}>
              Leave the example
            </button>
          ) : (
            <button type="button" className="btn btn-sm btn-ink" onClick={startExample}>
              Try the exit test
            </button>
          )}
          <button type="button" className="link small" onClick={() => onOpen(false)}>
            close
          </button>
        </div>
      </div>

      {demo && (
        <div className="adv-note">
          <Sprite name="mirror" size={24} />
          <div className="stack small" style={{ ['--gap' as string]: '6px' }}>
            <p>
              <span className="strong">Isolated example.</span> Sample case {example.caseId} of the
              Meteora example market and the rule set{' '}
              <span className="strong">
                {example.entry.spec.name} v{example.entry.spec.version}
              </span>{' '}
              at {usd(example.entry.priceUsd ?? 0)}. It is sample data, not a live trade, and it is not
              in your line-up or your cases.
            </p>
            <div className="row">
              {mode === 'market' && desk.market.id === example.marketId ? (
                desk.entries.some((e) => e.id === example.entry.id) ? (
                  <span>This rule set is in your local line-up.</span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      update({ entries: [...desk.entries, exitDemo().entry] })
                      say('Share + exit v1.1.0 added to the local example line-up.')
                    }}
                  >
                    Add this rule set to the local line-up
                  </button>
                )
              ) : (
                <span>To add this rule set to a line-up, open the Meteora example market.</span>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="adv-setup">
        <div className="stack" style={{ ['--gap' as string]: '10px' }}>
          <label className="field">
            <span className="label">Rule set to test</span>
            <select
              className="select"
              value={activeTarget ?? ''}
              disabled={demo}
              onChange={(e) => {
                setTargetId(e.target.value)
                setManual([])
              }}
            >
              {entries.length === 0 && <option value="">No rule sets in the line-up</option>}
              {admissions.map(({ entry, admission }) => (
                <option key={entry.id} value={entry.id} disabled={!admission.ok}>
                  {entry.label ?? entry.id}
                  {entry.kind !== 'decisions' && entry.spec?.version ? ` v${entry.spec.version}` : ''}
                  {entry.id === winnerOk ? ' · current winner' : ''}
                  {entry.source === 'bid' ? ' · bid' : entry.source === 'custom' ? ' · yours' : ''}
                  {admission.ok ? '' : ` · excluded: ${admission.detail}`}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="label">Source case</span>
            <select
              className="select"
              value={activeCase ?? ''}
              disabled={demo}
              onChange={(e) => {
                setCaseId(e.target.value)
                setManual([])
              }}
            >
              {demo ? (
                <option value={example.caseId}>{example.caseId} · exit the pool</option>
              ) : desk.cases.length === 0 ? (
                <option value="">No cases loaded</option>
              ) : (
                desk.cases.map((c) => {
                  const text = Object.values(c.input).find((v) => typeof v === 'string' && v !== '')
                  return (
                    <option key={c.id} value={c.id}>
                      {c.id}
                      {typeof text === 'string' ? ` · ${text.slice(0, 48)}` : ''}
                    </option>
                  )
                })
              )}
            </select>
          </label>
          {target && !target.admission.ok && (
            <p className="error-line" role="alert">
              This entry cannot be tested. {target.admission.detail}
            </p>
          )}
          <div className="row">
            <button
              type="button"
              className="btn btn-ink"
              disabled={!target?.admission.ok || !source}
              onClick={() => {
                setManual([])
                test([], false)
              }}
            >
              Test variants <span aria-hidden>▸</span>
            </button>
            <span className="coord">
              AT MOST {ADV_LIMITS.maxVariants} BUILT-IN EDITS · LOCAL RULE TESTS
            </span>
          </div>
        </div>

        <div className="stack" style={{ ['--gap' as string]: '8px' }}>
          <p className="label">Source case input</p>
          {source ? (
            <>
              <dl className="kv adv-kv">
                {fieldRows.map((name) => (
                  <div key={name} className="adv-kv-row" data-off={!allowed.includes(name)}>
                    <dt>
                      {name}
                      <span className="tag">
                        {!allowed.includes(name)
                          ? 'withheld'
                          : declared.includes(name)
                            ? 'read'
                            : 'allowed'}
                      </span>
                    </dt>
                    <dd className="adv-value">{show(source.input[name] as Scalar)}</dd>
                  </div>
                ))}
              </dl>
              <p className="small">
                For your eyes only: your agent decided{' '}
                <span className="strong">{say2(source.baseline)}</span>, the correct decision is{' '}
                <span className="strong">{say2(source.label)}</span>. Neither is passed to the rule set
                or used to build variants. Withheld fields are never edited.
              </p>
            </>
          ) : (
            <p className="small">No case selected.</p>
          )}
        </div>
      </div>

      {problem && (
        <p className="error-line" role="alert">
          {problem}
        </p>
      )}
      {cleared && !live && (
        <p className="small strong" role="status">
          Inputs changed. Earlier findings and reviews were cleared; test again.
        </p>
      )}

      {live && (
        <div className="stack reveal" key={live.signature}>
          <div className="adv-summary" role="status">
            <p>
              <span className="strong">{findings.length}</span> edits tested ·{' '}
              <span className="strong">{live.result.flips}</span> changed the decision · original:{' '}
              <Decision
                value={live.result.original.decision}
                word={say2(live.result.original.decision)}
              />{' '}
              <span className="small">
                {live.result.original.ruleId
                  ? `rule ${live.result.original.ruleId}`
                  : 'no rule fired, default'}
              </span>
            </p>
            {smallest ? (
              <p className="small">
                Smallest change that flipped it, among the edits tested:{' '}
                <span className="strong">
                  {smallest.size}{' '}
                  {typeof smallest.from === 'string'
                    ? smallest.size === 1
                      ? 'word'
                      : 'words'
                    : 'value'}
                </span>{' '}
                in {smallest.field} ·{' '}
                <button type="button" className="link" onClick={() => setSelected(smallest.id)}>
                  {show(smallest.to).slice(0, 80)}
                </button>
                . This is not a search for the smallest possible edit.
              </p>
            ) : (
              <p className="small">
                None of the tested edits changed the decision. That covers only these edits.
              </p>
            )}
            {(live.result.truncated ||
              live.result.skipped.length > 0 ||
              live.result.rejected.length > 0) && (
              <p className="small">
                {live.result.truncated &&
                  `Capped: ${findings.filter((f) => f.kind !== 'manual' && f.kind !== 'suggested').length} of ${live.result.generated} generated edits were run. `}
                {live.result.skipped.map((s) => `${s.field}: ${s.reason}. `)}
                {live.result.rejected.map((r) => `Manual edit of ${r.field} not run: ${r.error} `)}
              </p>
            )}
          </div>

          <div className="row" role="group" aria-label="Filter variants">
            <button
              type="button"
              className="chip"
              aria-pressed={!flipsOnly}
              onClick={() => setFlipsOnly(false)}
            >
              <span className="chip-label">All {findings.length}</span>
            </button>
            <button
              type="button"
              className="chip"
              aria-pressed={flipsOnly}
              onClick={() => setFlipsOnly(true)}
            >
              <span className="chip-label">Flips {live.result.flips}</span>
            </button>
            <span className="coord">↑ ↓ HOME END MOVE THROUGH THE LIST</span>
          </div>

          <div className="adv-grid">
            <div
              className="adv-list"
              ref={listRef}
              role="group"
              aria-label="Tested variants"
              onKeyDown={onListKey}
            >
              {visible.length === 0 && (
                <p className="small" style={{ padding: 12 }}>
                  No flips among the tested edits.
                </p>
              )}
              {visible.map((f) => {
                const tag = confirmed[f.id] ? 'Confirmed' : STATE_TAG[reviewState(f, reviews[f.id])]
                return (
                  <button
                    key={f.id}
                    type="button"
                    data-finding={f.id}
                    className="adv-item"
                    aria-current={f.id === selected}
                    onClick={() => setSelected(f.id)}
                  >
                    <span className="adv-item-top">
                      <span className="label">
                        {f.field} · {f.label}
                      </span>
                      <span className="row" style={{ ['--gap' as string]: '4px' }}>
                        {f.flipped && <span className="tag tag-ink">Flip</span>}
                        {f.kind === 'suggested' && <span className="tag">Supplied</span>}
                        {tag && <span className="tag">{tag}</span>}
                      </span>
                    </span>
                    <span className="adv-item-value">{show(f.to)}</span>
                    <span className="small">
                      {say2(f.decision)}
                      {f.id === smallest?.id ? ' · smallest flip tested' : ''}
                    </span>
                  </button>
                )
              })}
            </div>

            {current ? (
              <div
                className="stack adv-detail"
                key={current.id}
                style={{ ['--gap' as string]: '12px' }}
              >
                <div className="adv-diff">
                  <Side
                    title="Original"
                    field={current.field}
                    parts={diffWords(current.from, current.to).filter((p) => p.op !== 'added')}
                    word={say2(live.result.original.decision)}
                    decision={live.result.original.decision}
                    ruleId={live.result.original.ruleId}
                    read={live.result.original.fieldsRead}
                  />
                  <Side
                    title="Variant"
                    field={current.field}
                    parts={diffWords(current.from, current.to).filter((p) => p.op !== 'removed')}
                    word={say2(current.decision)}
                    decision={current.decision}
                    ruleId={current.ruleId}
                    read={current.fieldsRead}
                    flipped={current.flipped}
                  />
                </div>
                <p className="small">
                  {current.label} · only <span className="strong">{current.field}</span> changed
                  {current.declared
                    ? ''
                    : ', a field this rule set does not declare, so it cannot react to it'}{' '}
                  · {current.flipped ? 'the decision changed' : 'the decision stayed the same'}.
                </p>

                <div className="adv-review">
                  <p className="label">Your review</p>
                  <div className="adv-answers">
                    <label className="field">
                      <span className="label">Correct decision for this variant</span>
                      <select
                        className="select"
                        value={review.correct === null ? '' : String(review.correct)}
                        disabled={review.unclear}
                        onChange={(e) => setReview(current.id, { correct: fromSelect(e.target.value) })}
                      >
                        <option value="">Not set</option>
                        <option value="true">true · {words.true}</option>
                        <option value="false">false · {words.false}</option>
                      </select>
                    </label>
                    <label className="field">
                      <span className="label">What your agent actually decided</span>
                      <select
                        className="select"
                        value={review.agent === null ? '' : String(review.agent)}
                        disabled={review.unclear}
                        onChange={(e) => setReview(current.id, { agent: fromSelect(e.target.value) })}
                      >
                        <option value="">Not set</option>
                        <option value="true">true · {words.true}</option>
                        <option value="false">false · {words.false}</option>
                      </select>
                    </label>
                  </div>
                  <p className="small">
                    Nothing is filled in for you. Run the variant through your own agent to learn what
                    it decides; the original case's answers do not carry over.
                  </p>
                  <div className="row">
                    <button
                      type="button"
                      className="chip"
                      aria-pressed={review.unclear}
                      onClick={() => setReview(current.id, { unclear: !review.unclear })}
                    >
                      <span className="chip-box" aria-hidden />
                      <span className="chip-label">Needs clarification</span>
                    </button>
                    {confirmed[current.id] ? (
                      <>
                        <span className="tag tag-ink">Confirmed counterexample</span>
                        <button
                          type="button"
                          className="link small"
                          onClick={() => setReview(current.id, {})}
                        >
                          remove
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-ink"
                        disabled={standing !== 'incorrect' || review.agent === null}
                        onClick={() => confirm(current)}
                      >
                        Confirm counterexample
                      </button>
                    )}
                  </div>
                  <p className="small" aria-live="polite">
                    {standing === 'needs_clarification'
                      ? 'Marked ambiguous: a careful agent would ask the user. It stays out of the true/false scoring and cannot be confirmed.'
                      : standing === 'handled'
                        ? 'The rule set gives the decision you marked correct. Nothing to confirm.'
                        : standing === 'incorrect'
                          ? current.flipped
                            ? "The rule set gets this variant wrong. Set your agent's decision, then confirm."
                            : "The decision stayed the same, yet you marked the other one correct: the rule set missed the change. Set your agent's decision, then confirm."
                          : 'Set both answers to confirm, or mark the variant as needing clarification.'}
                  </p>
                </div>
              </div>
            ) : (
              <p className="small">Select a variant.</p>
            )}
          </div>

          <form
            className="adv-manual"
            onSubmit={(e) => {
              e.preventDefault()
              if (!editing || !source) return
              const raw = source.input[editing]
              const value: Scalar =
                typeof raw === 'number'
                  ? Number(editValue)
                  : typeof raw === 'boolean'
                    ? editValue.trim() === 'true'
                    : editValue
              if (
                typeof raw === 'number' &&
                (editValue.trim() === '' || !Number.isFinite(value as number))
              ) {
                setProblem('Enter a number.')
                return
              }
              if (typeof raw === 'boolean' && !/^(true|false)$/.test(editValue.trim())) {
                setProblem('Enter true or false.')
                return
              }
              if (manual.filter((m) => !m.supplied).length >= ADV_LIMITS.maxManual) {
                setProblem(`At most ${ADV_LIMITS.maxManual} manual edits per test.`)
                return
              }
              if (findings.some((f) => f.field === editing && f.to === value)) {
                setProblem('Already among the tested variants.')
                return
              }
              const next = [...manual, { field: editing, value }]
              const result = test(next, true)
              const mine = result?.findings
                .filter((f) => f.kind === 'manual')
                .find((f) => f.field === editing && f.to === value)
              if (result && !mine) {
                setProblem(
                  result.rejected[result.rejected.length - 1]?.error ?? 'That edit was not run.'
                )
                return
              }
              if (mine) {
                setManual(next)
                setSelected(mine.id)
                setFlipsOnly(false)
                setEditValue('')
              }
            }}
          >
            <label className="field">
              <span className="label">Your own edit: field</span>
              <select className="select" value={editing} onChange={(e) => setEditField(e.target.value)}>
                {editable.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="label">New value</span>
              <input
                className="input"
                value={editValue}
                maxLength={ADV_LIMITS.maxManualText}
                placeholder={
                  source && editing ? show(source.input[editing] as Scalar).slice(0, 60) : ''
                }
                onChange={(e) => setEditValue(e.target.value)}
              />
            </label>
            <button type="submit" className="btn btn-sm" disabled={!editing}>
              Test this edit
            </button>
          </form>

          <SuggestTool
            key={`s:${live.signature}`}
            entry={live.entry}
            config={live.config}
            input={live.input}
            onImport={importSuggestions}
          />

          <div className="adv-set">
            <div className="row-between" style={{ alignItems: 'center' }}>
              <p>
                <span className="label">Regression set</span>{' '}
                <span className="strong">{confirmedList.length}</span> confirmed counterexample
                {confirmedList.length === 1 ? '' : 's'}
              </p>
              <span className="coord">HELD IN THIS TAB ONLY</span>
            </div>
            {confirmedList.length === 0 ? (
              <p className="small">
                Confirm a variant the rule set gets wrong to start a regression set. Unreviewed and
                ambiguous variants never enter it.
              </p>
            ) : (
              <>
                <div className="row">
                  {askPromote ? (
                    <>
                      <button type="button" className="btn btn-sm btn-ink" onClick={promote}>
                        Confirm: add to my local cases
                      </button>
                      <button type="button" className="link small" onClick={() => setAskPromote(false)}>
                        cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-ink"
                      disabled={!canPromoteHere}
                      onClick={() => (mode === 'challenge' && !demo ? setAskPromote(true) : promote())}
                    >
                      Promote {confirmedList.length} to cases
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={async () => {
                      const set = regressionSet(confirmedList)
                      if (!set.ok) {
                        setProblem(set.error)
                        return
                      }
                      try {
                        await save(
                          'cases',
                          `${demo ? 'Meteora example' : desk.market.title} · Adversary regression set · ${set.cases.length} cases`,
                          { marketId, cases: set.cases, config }
                        )
                      } catch (error) {
                        say(errorText(error))
                      }
                    }}
                  >
                    Encrypt set to vault
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-expanded={askPlain}
                    onClick={() => setAskPlain((v) => !v)}
                  >
                    Download plaintext…
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      offerChallengeDraft(
                        challengeTerms({
                          marketId,
                          allowedFields: config.allowedFields.filter((f) =>
                            confirmedList.some((c) => Object.hasOwn(c.input, f))
                          ),
                          maxPriceUsd: config.maxPriceUsd,
                          regressionPenalty: config.regressionPenalty,
                          decisionMeaning: demo
                            ? (getMarket(marketId)?.decisionMeaning ?? '')
                            : desk.market.decisionMeaning,
                          caseCount: confirmedList.length,
                        })
                      )
                    }
                  >
                    Prepare a new challenge
                  </button>
                </div>
                {askPromote && (
                  <p className="small strong">
                    This adds {confirmedList.length} case(s) to the local set you score this challenge
                    with. The published terms stay as they are, including the case count sellers were
                    told. Nothing is uploaded.
                  </p>
                )}
                {!canPromoteHere && (
                  <p className="small">
                    The example is isolated. Open the Meteora example market to add these cases there,
                    or keep them with the vault or a download.
                  </p>
                )}
                {askPlain && (
                  <div className="adv-note">
                    <Sprite name="lock" size={24} />
                    <div className="stack small" style={{ ['--gap' as string]: '6px' }}>
                      <p>
                        <span className="strong">Unencrypted file.</span> It holds the case inputs and
                        both answers in the clear. Anyone who gets the file can read them. The vault
                        keeps the same set encrypted.
                      </p>
                      <div className="row">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            const set = regressionSet(confirmedList)
                            if (!set.ok) {
                              setProblem(set.error)
                              return
                            }
                            downloadText(
                              `source-adversary-set-${fileStamp()}.json`,
                              JSON.stringify(set.cases, null, 2)
                            )
                            setAskPlain(false)
                          }}
                        >
                          Download in the clear
                        </button>
                        <button type="button" className="link small" onClick={() => setAskPlain(false)}>
                          cancel
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                <p className="small">
                  Promoting appends fresh cases with neutral ids to the Cases panel, drops imported
                  decisions and clears the previous score. A new challenge takes only the market, field
                  names, cap, penalty and case count. You review and post it yourself, and the cases
                  stay here.
                </p>
              </>
            )}
            {confirmedList.length > 0 && (
              <HuntTool
                key={`h:${live.signature}`}
                offerChallengeDraft={offerChallengeDraft}
                entry={live.entry}
                config={live.config}
                confirmed={confirmedList}
                controls={demo ? exampleControls : desk.cases}
                name={demo ? 'Meteora example' : desk.market.title}
              />
            )}
            {promoted && (
              <div className="adv-note">
                <Sprite name="flag" size={24} />
                <div className="stack small" style={{ ['--gap' as string]: '6px' }}>
                  <p>
                    <span className="strong">Added {promoted.ids.join(', ')}.</span>
                    {promoted.skipped > 0 && ` ${promoted.skipped} already present and skipped.`} Run
                    the challenge again to see how every entry handles them.
                  </p>
                  <div className="row">
                    {promoted.before !== undefined &&
                      desk.report?.result.entries
                        .filter((e) => e.id === live.entry.id && e.status === 'scored')
                        .map((e) => (
                          <span key={e.id} className="strong">
                            Score before {promoted.before} · now {e.score}
                          </span>
                        ))}
                    <button type="button" className="btn btn-sm btn-ink" onClick={onRerun}>
                      Run challenge again
                    </button>
                    {!desk.challenge && (
                      <button type="button" className="btn btn-sm" onClick={onOpenOrbio}>
                        Open the Orbio tab
                      </button>
                    )}
                  </div>
                  <p>
                    The new cases stay on this device.{' '}
                    {desk.challenge
                      ? 'This is a local experiment. Reopen the original cases before closing the listing.'
                      : 'You can also review the allowed fields in Orbio Incognito before choosing whether to request model decisions.'}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function Decision({ value, word, flash }: { value: boolean; word: string; flash?: boolean }) {
  return (
    <span className={flash ? 'tag tag-ink flash' : 'tag tag-ink'} title={String(value)}>
      {word}
    </span>
  )
}

function Side({
  title,
  field,
  parts,
  word,
  decision,
  ruleId,
  read,
  flipped,
}: {
  title: string
  field: string
  parts: { op: string; text: string }[]
  word: string
  decision: boolean
  ruleId: string | null
  read: string[]
  flipped?: boolean
}) {
  return (
    <section className="adv-side" aria-label={title}>
      <header className="adv-side-head">
        <span className="label">{title}</span>
        <span className="coord">{field}</span>
      </header>
      <p className="adv-value adv-side-value">
        {parts.length === 0 && <span className="small">(empty)</span>}
        {parts.map((p, i) =>
          p.op === 'same' ? (
            <span key={i}>{p.text}</span>
          ) : p.op === 'added' ? (
            <ins key={i} className="adv-add">
              {p.text}
            </ins>
          ) : (
            <del key={i} className="adv-del">
              {p.text}
            </del>
          )
        )}
      </p>
      <dl className="kv">
        <dt>Decision</dt>
        <dd>
          <Decision value={decision} word={word} {...(flipped ? { flash: true } : {})} />{' '}
          <span className="small">({String(decision)})</span>
        </dd>
        <dt>Rule fired</dt>
        <dd>{ruleId ?? 'none · default applied'}</dd>
        <dt>Fields read</dt>
        <dd>{read.length ? read.join(', ') : 'none'}</dd>
      </dl>
    </section>
  )
}
