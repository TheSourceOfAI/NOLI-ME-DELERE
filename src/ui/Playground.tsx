import { Connect, useConnection } from './Connect'
import { ReplayPanel } from './ReplayPanel'
import { AdversaryPanel } from './AdversaryPanel'
import { parseCases, replayMarket, type ReviewDraft } from './review'
import { useState, useRef, useEffect } from 'react'
import { MARKETS, getMarket } from '../engine/markets.js'
import {
  buildReport,
  precheckEntry,
  reproduceReport,
  type Report,
  type Entry,
  type RulesEntry,
} from '../engine/scoring.js'
import { describeSpec } from '../engine/rules.js'
import {
  fresh,
  checkedCases,
  checkedSpec,
  download,
  pretty,
  message,
  money,
  useDesk,
  type Desk,
} from '../models'
import { Panel, Sprite, Head, Price, Upload, InlineError, Modal } from './parts'
import { Results } from './Results'
import { Orbio } from './Orbio'
import { PostChallenge } from './Exchange'

function Cases({ update }: { update: (d: Partial<Desk>) => void }) {
  const { desk, notify, save } = useDesk()
  const [json, setJson] = useState(''),
    [issue, setIssue] = useState('')
  const [limit, setLimit] = useState(15)
  const apply = (text: string) => {
    const cases = parseCases(text)
    update({ cases, example: false, entries: desk.entries.filter((e) => e.kind !== 'decisions') })
    setJson('')
    setIssue('')
    notify('Loaded ' + cases.length + ' cases on this device.')
  }
  return (
    <Panel title={'Test cases · ' + desk.cases.length} no="02">
      <div className="row">
        <button className="btn btn-sm" onClick={() => setJson(pretty(desk.cases))}>
          Edit JSON
        </button>
        <button
          className="btn btn-sm"
          onClick={() =>
            setJson(
              pretty([
                ...desk.cases,
                {
                  id: 'new-' + (desk.cases.length + 1),
                  label: false,
                  baseline: false,
                  input: desk.cases[0].input,
                },
              ])
            )
          }
        >
          + Add case
        </button>
        <Upload onRead={apply}>Load JSON</Upload>
        <button className="textbtn small" onClick={() => download('source-cases.json', desk.cases)}>
          Export cases ↓
        </button>
        <button
          className="textbtn small"
          onClick={() =>
            save('cases', desk.market.title, { marketId: desk.market.id, cases: desk.cases }).catch(
              (e) => notify(message(e))
            )
          }
        >
          Seal cases
        </button>
      </div>
      {json !== '' && (
        <Modal
          title="Edit cases"
          close={() => {
            setJson('')
            setIssue('')
          }}
        >
          <div className="stack">
            <p>
              Keep <b>label</b> for the correct decision and <b>baseline</b> for your original agent.
              Only fields inside <b>input</b> can reach a specialist.
            </p>
            <textarea
              aria-label="Cases JSON"
              className="textarea tall"
              spellCheck={false}
              value={json}
              onChange={(e) => setJson(e.target.value || ' ')}
            />
            <InlineError text={issue} />
            <button
              className="btn btn-ink"
              onClick={() => {
                try {
                  apply(json)
                } catch (e) {
                  setIssue(message(e))
                }
              }}
            >
              Apply cases
            </button>
          </div>
        </Modal>
      )}
      <p className="small">{desk.market.decisionMeaning}</p>
      {desk.cases.slice(0, limit).map((c, i) => (
        <details className="case" key={c.id}>
          <summary>
            <b>{c.id}</b> · {c.label === c.baseline ? 'Correct' : 'Missed'} ·{' '}
            {String(
              Object.values(c.input).find((v) => typeof v === 'string') ?? c.note ?? 'Inspect case'
            ).slice(0, 76)}
          </summary>
          <div className="row">
            {(['baseline', 'label'] as const).map((k) => (
              <button
                className="chip"
                key={k}
                aria-pressed={c[k]}
                onClick={() =>
                  update({
                    cases: desk.cases.map((x, j) => (i === j ? { ...x, [k]: !x[k] } : x)),
                    example: false,
                  })
                }
              >
                {k === 'label' ? 'Answer' : 'Agent'} · {String(c[k])}
              </button>
            ))}
          </div>
          <pre>{pretty(c.input)}</pre>
          {c.note && <p className="small">{c.note}</p>}
        </details>
      ))}
      {desk.cases.length > limit && (
        <button className="btn" onClick={() => setLimit(limit + 30)}>
          Load more
        </button>
      )}
    </Panel>
  )
}
function Specialists({ update }: { update: (d: Partial<Desk>) => void }) {
  const { desk, notify, save } = useDesk()
  const [draft, setDraft] = useState(''),
    [price, setPrice] = useState(0.25),
    [error, setError] = useState(''),
    [old, setOld] = useState('')
  function edit(entry?: RulesEntry) {
    const base = entry?.spec ?? desk.market.specialists[0].spec
    const isOwn = entry?.source === 'custom'
    setDraft(
      pretty(
        isOwn
          ? base
          : {
              ...base,
              id: 'custom-' + crypto.randomUUID().slice(0, 6),
              name: 'My specialist',
              version: '1.0.0',
            }
      )
    )
    setOld(isOwn ? entry!.id : '')
    setPrice(entry?.priceUsd ?? 0.25)
    setError('')
  }
  const remove = (id: string) => update({ entries: desk.entries.filter((e) => e.id !== id) })
  return (
    <Panel
      title="Specialists"
      no="02"
      action={
        <button className="btn btn-sm" onClick={() => edit()}>
          + Write rules
        </button>
      }
    >
      <p className="small">
        Only approved fields are visible to each specialist. The first matching rule decides the answer.
      </p>
      {desk.entries.map((e) => {
        const info = precheckEntry(e, desk.config)
        return (
          <details className="case" key={e.id}>
            <summary>
              {e.label} · {money(e.priceUsd)} · {info.eligible ? 'Eligible' : 'Excluded'}
            </summary>
            <p className="small">
              {info.exclusions.map((x) => x.detail).join(' · ') ||
                'Reads ' + (info.fieldsDeclared.join(', ') || 'no fields')}
            </p>
            {e.kind !== 'decisions' && (
              <>
                <p>{e.spec.description}</p>
                {describeSpec(e.spec).map((r) => (
                  <p key={r.id} className="small">
                    <b>{r.id}</b> {r.text}
                  </p>
                ))}
                <div className="row">
                  <button className="btn btn-sm" onClick={() => edit(e)}>
                    {e.source === 'custom' ? 'Edit' : 'Duplicate'}
                  </button>
                  <button
                    className="textbtn small"
                    onClick={() => download('source-rules.json', e.spec)}
                  >
                    Download rules
                  </button>
                  <button
                    className="textbtn small"
                    onClick={() => save('ruleset', e.spec.name, e).catch((err) => notify(message(err)))}
                  >
                    Seal rules
                  </button>
                </div>
              </>
            )}
            <button className="textbtn small" onClick={() => remove(e.id)}>
              Remove from run
            </button>
          </details>
        )
      })}
      {draft && (
        <Modal title="Rule editor" close={() => setDraft('')}>
          <div className="stack">
            <p>
              Use fields listed in <b>requires</b>. Conditions support all, any, not, eq, neq, gt, gte,
              lt, lte, exists, contains, startsWith, endsWith and in.
            </p>
            <div className="row">
              <Upload onRead={(t) => setDraft(pretty(checkedSpec(JSON.parse(t))))}>
                Import rule set
              </Upload>
              <Price label="Price per review · USD" value={price} set={setPrice} />
            </div>
            <textarea
              aria-label="Rule JSON"
              className="textarea tall"
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value || ' ')}
            />
            <InlineError text={error} />
            <button
              className="btn btn-ink"
              onClick={() => {
                try {
                  const spec = checkedSpec(JSON.parse(draft))
                  if (!Number.isFinite(price) || price < 0) throw Error('Enter a valid quote.')
                  const id = 'custom:' + spec.id
                  if (desk.entries.some((e) => e.id === id && e.id !== old))
                    throw Error('Choose a distinct rule set id.')
                  const addition: RulesEntry = {
                    id,
                    label: spec.name,
                    source: 'custom',
                    kind: 'rules',
                    priceUsd: price,
                    spec,
                  }
                  update({ entries: [...desk.entries.filter((e) => e.id !== old), addition] })
                  setDraft('')
                  notify('Rules validated and added to this run.')
                } catch (e) {
                  setError(message(e))
                }
              }}
            >
              Validate & add
            </button>
          </div>
        </Modal>
      )}
    </Panel>
  )
}

export function Playground() {
  const { desk, setDesk, account, signIn, notify, go } = useDesk()
  const { market, config, cases, entries, challenge } = desk
  const pair = useConnection()
  const [showConnect, setShowConnect] = useState(false)
  const [casesEpoch, setCasesEpoch] = useState(0)
  const [showReplay, setShowReplay] = useState(location.hash === '#playground/replay')
  useEffect(() => {
    const sync = () => setShowReplay(location.hash === '#playground/replay')
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])
  useEffect(() => {
    if (!showReplay) return
    const id = requestAnimationFrame(() => document.getElementById('replay')?.scrollIntoView())
    return () => cancelAnimationFrame(id)
  }, [showReplay])
  const [showAdversary, setShowAdversary] = useState(location.hash === '#playground/adversary')
  const [draft, setDraft] = useState<ReviewDraft>()
  useEffect(() => {
    const sync = () => setShowAdversary(location.hash === '#playground/adversary')
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])
  useEffect(() => {
    if (!showAdversary) return
    const id = requestAnimationFrame(() =>
      document.getElementById('adversary')?.scrollIntoView({ block: 'start' })
    )
    return () => cancelAnimationFrame(id)
  }, [showAdversary])
  const toggleAdversary = (open: boolean) => {
    setShowAdversary(open)
    history.replaceState(history.state, '', open ? '#playground/adversary' : '#playground')
  }
  const [tab, setTab] = useState('Cases'),
    [running, setRunning] = useState(false),
    [post, setPost] = useState(false)
  const deskRef = useRef(desk)
  deskRef.current = desk
  const update = (d: Partial<Desk>) => {
    if (d.cases && d.cases !== desk.cases) {
      setCasesEpoch((x) => x + 1)
      d = { ...d, entries: (d.entries ?? desk.entries).filter((e) => e.kind !== 'decisions') }
    }
    setDesk({ ...desk, report: undefined, ...d })
  }
  const setConfig = (d: Partial<Desk['config']>) => update({ config: { ...config, ...d } })
  const changeMarket = (id: string) => {
    const m = getMarket(id)
    if (m) {
      setCasesEpoch((x) => x + 1)
      setDesk(fresh(m))
      setTab('Cases')
    }
  }
  const allowed = config.allowedFields
  const fields = Array.from(
    new Set([...market.fields.map((f) => f.name), ...cases.flatMap((c) => Object.keys(c.input))])
  )
  const eligible = entries.filter((e) => precheckEntry(e, config).eligible).length
  const ready =
    Number.isFinite(config.maxPriceUsd) &&
    config.maxPriceUsd >= 0 &&
    Number.isFinite(config.regressionPenalty) &&
    config.regressionPenalty >= 0 &&
    config.regressionPenalty <= 100
  async function run() {
    try {
      setRunning(true)
      const report = await buildReport({
        market: { id: market.id, title: market.title, decisionMeaning: market.decisionMeaning },
        config,
        cases,
        entries,
        createdAt: new Date().toISOString(),
        origin: challenge ? 'exchange' : 'playground',
      })
      if (deskRef.current !== desk) return
      setDesk({ ...desk, report })
      requestAnimationFrame(() =>
        document.getElementById('results')?.scrollIntoView({ block: 'start' })
      )
    } catch (e) {
      notify(message(e))
    } finally {
      setRunning(false)
    }
  }
  async function importReport(text: string) {
    const report = JSON.parse(text) as Report
    const ok = await reproduceReport(report)
    if (!ok.ok) throw Error(ok.problems.join(' · '))
    checkedCases(report.cases)
    for (const e of report.entries) {
      if (e.kind !== 'decisions') checkedSpec(e.spec)
      if (e.label != null && typeof e.label !== 'string') throw Error('Invalid label.')
    }
    const m = replayMarket(report.market.id, report.cases, report.config)
    if (!m) throw Error('Unknown market.')
    setCasesEpoch((x) => x + 1)
    setDesk({
      ...fresh(m),
      config: report.config,
      cases: report.cases,
      entries: report.entries,
      report,
      example: false,
    })
    notify('Verified the report by replaying its inputs locally.')
  }
  function addResult(entry: Entry) {
    if (deskRef.current !== desk) throw Error('Cases changed. Import against the original request.')
    update({ entries: [...entries.filter((e) => e.id !== entry.id), entry] })
    notify('Imported decisions added. Run the comparison to score them.')
  }
  const offerChallengeDraft = (terms: ReviewDraft) => {
    if (!account) {
      signIn()
      return
    }
    setDraft(terms)
    setPost(true)
  }
  return (
    <>
      <Head no="02" title={challenge ? 'Bid review' : 'Playground'}>
        {challenge
          ? 'These are real submissions. Scoring stays local until you choose to publish totals.'
          : 'Compare each specialist with your agent on the same labelled cases. Only a confirmed Phala run exports the answer key to its verified worker.'}
      </Head>
      <div className="deskbar">
        <button
          className="btn btn-sm"
          aria-controls="adversary"
          aria-expanded={showAdversary}
          onClick={() => toggleAdversary(!showAdversary)}
        >
          <Sprite name="mirror" size={16} /> Adversary
        </button>
        {challenge ? (
          <>
            <b>{challenge.title}</b>
            <button
              className="btn"
              onClick={() => {
                setDesk(fresh())
                go('challenges')
              }}
            >
              Leave review
            </button>
          </>
        ) : (
          <>
            <select
              aria-label="Market"
              className="select"
              value={market.id}
              onChange={(e) => changeMarket(e.target.value)}
            >
              {!getMarket(market.id) && <option value={market.id}>{market.title}</option>}
              {MARKETS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
            <span className="label">{desk.example ? 'Example cases' : 'Local cases'}</span>
            <button
              className="textbtn small"
              onClick={() => changeMarket(getMarket(market.id)?.id ?? MARKETS[0].id)}
            >
              Reset example
            </button>
            <button
              className="btn btn-ink btn-sm"
              aria-expanded={showConnect}
              onClick={() => setShowConnect(!showConnect)}
            >
              {pair.link ? '■ ' : ''}Connect {showConnect ? '−' : '+'}
            </button>
            <Upload onRead={importReport}>Verify report</Upload>
            <button
              className="btn btn-sm"
              disabled={!ready || config.maxPriceUsd <= 0 || !allowed.length}
              onClick={() => (account ? setPost(true) : signIn())}
            >
              Post challenge ↗
            </button>
          </>
        )}
      </div>
      {!challenge && showConnect && (
        <Connect
          pair={pair}
          key={market.id}
          update={update}
          goOrbio={() => {
            setTab('Orbio Incognito')
            setShowConnect(false)
          }}
        />
      )}
      {post && (
        <PostChallenge
          draft={draft}
          close={() => {
            setPost(false)
            setDraft(undefined)
          }}
        />
      )}
      <div className="grid-2 workarea">
        <div className="stack">
          <Panel title="Review terms" no="01">
            <p>{market.short}</p>
            <p className="small">{market.decisionMeaning}</p>
            {!challenge ? (
              <>
                <div className="pair">
                  <Price
                    label="Review cap · USD"
                    value={config.maxPriceUsd}
                    set={(n) => setConfig({ maxPriceUsd: n })}
                  />
                  <Price
                    label="Penalty per new error"
                    value={config.regressionPenalty}
                    max={100}
                    set={(n) => setConfig({ regressionPenalty: n })}
                  />
                </div>
                <div className="label">
                  Approved input fields · {allowed.length} / {fields.length}
                </div>
                <div className="row chips">
                  {fields.map((f) => (
                    <button
                      key={f}
                      className="chip"
                      title={market.fields.find((x) => x.name === f)?.description}
                      aria-pressed={allowed.includes(f)}
                      onClick={() =>
                        setConfig({
                          allowedFields: allowed.includes(f)
                            ? allowed.filter((x) => x !== f)
                            : [...allowed, f],
                        })
                      }
                    >
                      <span className="chip-box" />
                      {f}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p>
                {money(config.maxPriceUsd)} cap · {config.regressionPenalty}× penalty ·{' '}
                {allowed.join(', ')}
              </p>
            )}
            <div className="equation">
              Score = fixes − {ready ? config.regressionPenalty : '?'} × new errors
            </div>
            <div className="small">
              {eligible} of {entries.length} specialists eligible · {cases.length} cases ·{' '}
              {cases.filter((c) => c.label !== c.baseline).length} missed
            </div>
            {!ready && <InlineError text="Enter a non-negative cap and a penalty between 0 and 100." />}
            <button
              className="btn btn-ink btn-lg btn-block"
              disabled={!ready || running || !entries.length || !cases.length}
              onClick={run}
            >
              <Sprite name="play" size={14} />
              {running ? 'Scoring…' : 'Run comparison'}
            </button>
          </Panel>
          {challenge && (
            <Panel title="Submissions">
              {entries.map((e) => (
                <details className="case" key={e.id}>
                  <summary>
                    {e.label} · {money(e.priceUsd)}
                  </summary>
                  <pre>{pretty(e.kind === 'decisions' ? e.fields : e.spec)}</pre>
                </details>
              ))}
            </Panel>
          )}
        </div>
        <div key={market.id}>
          {!challenge && (
            <div className="tabs">
              {['Cases', 'Specialists', 'Orbio Incognito'].map((t) => (
                <button
                  key={t}
                  className="tab"
                  data-status={tab === t ? 'active' : ''}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </div>
          )}
          {challenge ? (
            <Panel no="02" title="Private cases">
              <p>
                {cases.length} cases loaded for local scoring. No answers or case inputs go to the
                exchange.
              </p>
              <details className="case">
                <summary>Review cases</summary>
                <pre>{pretty(cases)}</pre>
              </details>
            </Panel>
          ) : tab === 'Cases' ? (
            <Cases update={update} />
          ) : tab === 'Specialists' ? (
            <Specialists update={update} />
          ) : (
            <Orbio key={casesEpoch} onImport={addResult} link={pair.link} />
          )}
        </div>
      </div>
      <div id="adversary">
        <Panel no="05" title="Adversary" action={<span className="coord">Local rule tests</span>}>
          <AdversaryPanel
            casesEpoch={casesEpoch}
            update={update}
            open={showAdversary}
            onOpen={toggleAdversary}
            onRerun={run}
            offerChallengeDraft={offerChallengeDraft}
            onOpenOrbio={() => {
              if (challenge) return
              setTab('Orbio Incognito')
              requestAnimationFrame(() =>
                document.querySelector('.workarea .tabs')?.scrollIntoView({ block: 'start' })
              )
            }}
          />
        </Panel>
      </div>
      <div id="replay">
        <Panel no="06" title="NOLI Replay" action={<span className="coord">Compare engines</span>}>
          <ReplayPanel
            state={{ ...desk, casesEpoch }}
            open={showReplay}
            onOpen={(open) => {
              setShowReplay(open)
              history.replaceState(history.state, '', open ? '#playground/replay' : '#playground')
            }}
          />
        </Panel>
      </div>
      {desk.report && <Results key={desk.report.resultDigest} report={desk.report} />}
    </>
  )
}
