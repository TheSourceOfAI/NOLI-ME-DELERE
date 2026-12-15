import { parseCases, type ReviewDraft } from './review'
import { Settlement, type PaymentRequest } from './Settlement'
import { useEffect, useState } from 'react'
import { db, type Bid, type Challenge } from '../lib/cloud'
import type { Json } from '../lib/database'
import { getMarket } from '../engine/markets.js'
import { blankSpec } from '../engine/rules.js'
import {
  precheckEntry,
  canonicalJson,
  type LabelledCase,
  type Report,
  type RulesEntry,
} from '../engine/scoring.js'
import {
  useDesk,
  checkedCases,
  checkedSpec,
  pretty,
  fresh,
  money,
  message,
  fromChallenge,
} from '../models'
import { Upload, Modal, Panel, Head, InlineError, Price, Sprite } from './parts'

function asEntries(bids: Bid[]): RulesEntry[] {
  return bids
    .filter((b) => b.status === 'submitted')
    .map<RulesEntry>((b) => {
      const spec = checkedSpec(b.spec)
      return {
        id: b.id,
        label: spec.name + ' · ' + b.id.slice(0, 6),
        priceUsd: b.price_usd,
        spec,
        source: 'bid',
        kind: 'rules',
      }
    })
    .sort((a, b) => a.id.localeCompare(b.id))
}
function dollars(n: number) {
  return Number.isFinite(n) && n >= 0 && Number(n.toFixed(2)) === n
}
const localDate = (s: string) =>
  new Date(s).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
const status = (c: Challenge) =>
  c.status === 'open' && Date.parse(c.deadline) <= Date.now() ? 'Awaiting review' : c.status
export function PostChallenge({ close, draft }: { close: () => void; draft?: ReviewDraft }) {
  const { desk, account, go, notify } = useDesk()
  const [err, error] = useState(''),
    [busy, setBusy] = useState(false)
  const { market, cases } = desk
  const hunt = draft && 'hunt' in draft ? draft.hunt : undefined
  const [cap, setCap] = useState(draft?.capUsd || desk.config.maxPriceUsd || 1)
  const [penalty, setPenalty] = useState(draft?.penalty ?? desk.config.regressionPenalty)
  const config = draft
    ? { allowedFields: draft.allowedFields, maxPriceUsd: cap, regressionPenalty: penalty }
    : desk.config
  const caseCount = draft?.caseCount ?? cases.length
  const date = new Date(Date.now() + 3 * 86400000)
  const defaultEnd = new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  return (
    <Modal title="Post a challenge" close={close}>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          setBusy(true)
          error('')
          try {
            if (!db || !account) throw Error('Sign in to post a challenge.')
            if (
              !dollars(config.maxPriceUsd) ||
              config.maxPriceUsd <= 0 ||
              !dollars(config.regressionPenalty)
            )
              throw Error('Use up to two decimals for the cap and penalty. The cap must be positive.')
            if (config.regressionPenalty > 100 || config.regressionPenalty < (hunt?.minPenalty ?? 0))
              throw Error('The penalty must be between ' + (hunt?.minPenalty ?? 0) + ' and 100.')
            if (!config.allowedFields.length || config.allowedFields.length > 24)
              throw Error('Approve 1–24 public field names.')
            const title = String(form.get('title')).trim(),
              brief = String(form.get('brief')).trim()
            if (title.length < 4 || !brief)
              throw Error('Give your listing a specific title and a public brief.')
            const { error: failure } = await db.from('challenges').insert({
              owner_id: account,
              title,
              brief,
              market_key: draft?.marketKey ?? market.id,
              decision_meaning: String(form.get('meaning')).trim(),
              allowed_fields: config.allowedFields,
              case_count: caseCount,
              cap_usd: config.maxPriceUsd,
              regression_penalty: config.regressionPenalty,
              deadline: new Date(String(form.get('deadline'))).toISOString(),
            })
            if (failure) throw failure
            close()
            go('challenges')
            notify('Challenge posted. Keep your private cases to score incoming bids.')
          } catch (e) {
            error(message(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        <p className="small">
          Everything in this form is public. Only post the field names, terms and a generic description.
          Save your cases before leaving this browser.
        </p>
        {draft && (
          <>
            <p>
              <strong>{hunt ? 'Failure hunt' : 'Confirmed Adversary cases'}</strong> · {draft.marketKey}
            </p>
            {hunt && (
              <p>
                {hunt.misses} confirmed misses · {hunt.controls} controls. Each false alarm costs at
                least {hunt.minPenalty}.
              </p>
            )}
            <div className="pair">
              <Price label="Review cap · USD" value={cap} set={setCap} />
              <Price label="Penalty per new error" value={penalty} max={100} set={setPenalty} />
            </div>
            <label className="check">
              <input type="checkbox" required /> I have kept a private copy of the {caseCount} cases for
              scoring.
            </label>
          </>
        )}
        <label className="field">
          Public title
          <input
            className="input"
            name="title"
            defaultValue={draft ? (hunt?.title ?? '') : market.title}
            required
            maxLength={120}
          />
        </label>
        <label className="field">
          Brief
          <textarea
            className="textarea textarea-wrap"
            name="brief"
            required
            maxLength={1200}
            defaultValue={draft ? (hunt?.brief ?? '') : market.summary}
          />
        </label>
        <label className="field">
          What counts as true?
          <input
            className="input"
            name="meaning"
            defaultValue={draft?.decisionMeaning ?? market.decisionMeaning}
            required
            maxLength={240}
          />
        </label>
        <label className="field">
          Deadline · your time
          <input
            className="input"
            name="deadline"
            type="datetime-local"
            required
            defaultValue={defaultEnd}
          />
        </label>
        <p>
          {caseCount} cases · {money(config.maxPriceUsd)} cap · {config.regressionPenalty}× penalty
        </p>
        <p>Allowed fields · {config.allowedFields.join(', ')}</p>
        <label className="check">
          <input type="checkbox" required /> I reviewed the public terms. Closing selects a winner.
          Paying in USDC requires a separate wallet approval.
        </label>
        <InlineError text={err} />
        <button className="btn btn-ink" disabled={busy}>
          {busy ? 'Posting…' : 'Post listing'}
        </button>
      </form>
    </Modal>
  )
}

function BidForm({
  challenge: c,
  existing,
  refresh,
}: {
  challenge: Challenge
  existing?: Bid
  refresh: () => void
}) {
  const { account, notify, desk } = useDesk()
  const [json, setJson] = useState(pretty(existing?.spec ?? blankSpec(c.allowed_fields))),
    [note, setNote] = useState(existing?.note ?? ''),
    [price, setPrice] = useState(existing?.price_usd ?? c.cap_usd)
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function submit(withdraw: boolean) {
    if (!db || !account) return
    setBusy(true)
    setError('')
    try {
      const spec = checkedSpec(JSON.parse(withdraw ? pretty(existing?.spec) : json))
      if (!withdraw) {
        const pre = precheckEntry(
          { id: spec.id, priceUsd: price, spec },
          {
            allowedFields: c.allowed_fields,
            maxPriceUsd: c.cap_usd,
            regressionPenalty: c.regression_penalty,
          }
        )
        if (!pre.eligible) throw Error(pre.exclusions[0].detail)
        if (!dollars(price)) throw Error('Use a USD quote with up to two decimals.')
      }
      const body = {
        price_usd: price,
        note,
        spec: spec as unknown as NonNullable<Json>,
        status: 'submitted',
      }
      const result = existing
        ? await db
            .from('submissions')
            .update(withdraw ? { status: 'withdrawn' } : body)
            .eq('id', existing.id)
            .eq('updated_at', existing.updated_at)
            .select('id')
            .single()
        : await db
            .from('submissions')
            .insert({ ...body, challenge_id: c.id, seller_id: account })
            .select('id')
            .single()
      if (result.error) throw result.error
      notify(withdraw ? 'Quote withdrawn.' : 'Specialist submitted.')
      refresh()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        void submit(false)
      }}
    >
      <h3 className="h3">{existing ? 'Your bid · ' + existing.status : 'Offer a specialist'}</h3>
      <p>
        The buyer can read and run your rules. Other bidders cannot read them. Your submission may still
        be visible to the buyer after withdrawal.
      </p>
      <div className="row">
        <Upload onRead={(t) => setJson(pretty(checkedSpec(JSON.parse(t))))}>Import rules</Upload>
        {desk.entries
          .filter((e) => e.kind !== 'decisions' && e.source === 'custom')
          .map((e) => (
            <button
              className="textbtn"
              type="button"
              key={e.id}
              onClick={() => {
                if (e.kind !== 'decisions') setJson(pretty(e.spec))
              }}
            >
              Use {e.label}
            </button>
          ))}
      </div>
      <label className="field">
        Rule set
        <textarea
          className="textarea tall"
          required
          value={json}
          onChange={(e) => setJson(e.target.value)}
          spellCheck={false}
        />
      </label>
      <Price label="USD per review" value={price} set={setPrice} max={c.cap_usd} />
      <label className="field">
        Note to buyer
        <input
          className="input"
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <InlineError text={error} />
      <div className="row">
        <button className="btn btn-ink" disabled={busy}>
          {existing ? 'Update bid' : 'Submit bid'}
        </button>
        {existing?.status === 'submitted' && (
          <button type="button" className="textbtn" disabled={busy} onClick={() => void submit(true)}>
            Withdraw bid
          </button>
        )}
      </div>
    </form>
  )
}
function Inspect({ c, close, reload }: { c: Challenge; close: () => void; reload: () => void }) {
  const { account, signIn, desk, go, setDesk, notify } = useDesk()
  const [bids, setBids] = useState<Bid[] | null>(null),
    [error, setError] = useState(''),
    [cases, setCases] = useState<LabelledCase[] | null>(null)
  const mine = account === c.owner_id
  const winner = bids?.find((b) => b.id === c.winner_submission_id)
  const request: PaymentRequest = async (action, network, body) => {
    const session = (await db.auth.getSession()).data.session
    if (!session || session.user.id !== account) throw Error('Sign in to this account to continue.')
    const response = await fetch('/api/settlement', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(35000),
      body: JSON.stringify({ ...body, challengeId: c.id, action, network }),
    })
    const out = await response.json()
    if (!response.ok || !out.ok) throw Error(out.error || 'Payment status unavailable.')
    return out
  }
  const refresh = () => {
    close()
    reload()
  }
  useEffect(() => {
    if (!db || !account) return
    let active = true
    db.from('submissions')
      .select('*')
      .eq('challenge_id', c.id)
      .then(({ data, error }) => {
        if (!active) return
        if (error) setError(error.message)
        else setBids(data)
      })
    return () => {
      active = false
    }
  }, [account, c.id])
  const active = bids?.filter((b) => b.status === 'submitted') ?? []
  const review = () => {
    try {
      const input = checkedCases(cases ?? desk.cases)
      if (!cases && desk.market.id !== c.market_key)
        throw Error('Choose the corresponding market or upload the case file.')
      if (input.length !== c.case_count) throw Error('Expected ' + c.case_count + ' cases.')
      if (c.allowed_fields.some((f) => !input.some((x) => Object.hasOwn(x.input, f))))
        throw Error('The cases are missing one of the published fields.')
      setDesk(fromChallenge(c, input, asEntries(active)))
      close()
      go('playground')
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Modal title={c.title} close={close}>
      <div className="stack">
        <p className="label">
          {status(c)} · {localDate(c.deadline)}
        </p>
        <p>{c.brief}</p>
        <p>{c.decision_meaning}</p>
        <p className="small">
          {money(c.cap_usd)} per review · {c.case_count} cases · {c.regression_penalty}× penalty
        </p>
        <p>Allowed · {c.allowed_fields.join(', ')}</p>
        <InlineError text={error} />
        {c.status === 'closed' && (
          <p>
            Buyer reported {c.result_fixes ?? 0} fixes, {c.result_regressions ?? 0} new errors.{' '}
            {c.winner_submission_id
              ? 'Winning submission ' + c.winner_submission_id.slice(0, 8)
              : 'No winner.'}
          </p>
        )}
        {account && winner && (mine || account === winner.seller_id) && c.status !== 'open' && (
          <Settlement
            key={account + winner.id}
            buyer={mine}
            price={winner.price_usd}
            request={request}
          />
        )}
        {!account && status(c) === 'open' && (
          <button
            className="btn btn-ink"
            onClick={() => {
              close()
              signIn()
            }}
          >
            Sign in to bid
          </button>
        )}
        {account && !bids && !error && <p>Loading your access…</p>}
        {account && bids && mine && (
          <>
            <h3 className="h3">Your listing · {active.length} active bids</h3>
            {active.map((b) => (
              <details className="case" key={b.id}>
                <summary>
                  {b.id.slice(0, 6)} · {money(b.price_usd)}
                </summary>
                <p>{b.note}</p>
                <pre>{pretty(b.spec)}</pre>
              </details>
            ))}
            {c.status === 'open' && active.length > 0 && (
              <>
                <p>
                  Review using the original labelled cases. Keep a private copy. The board stores only
                  their count.
                </p>
                <div className="row">
                  <Upload onRead={(t) => setCases(parseCases(t))}>
                    {cases ? cases.length + ' cases loaded' : 'Load cases'}
                  </Upload>
                  <button className="btn btn-ink" onClick={review}>
                    {cases ? 'Review loaded cases' : 'Review Playground cases'}
                  </button>
                </div>
              </>
            )}
            {c.status !== 'archived' && (!c.winner_submission_id || winner?.price_usd === 0) && (
              <button
                className="textbtn"
                onClick={async () => {
                  if (
                    !confirm(
                      'Archive this listing? It will leave the public board and stop accepting bids.'
                    )
                  )
                    return
                  const { error } = await db!
                    .from('challenges')
                    .update({ status: 'archived' })
                    .eq('id', c.id)
                    .eq('status', c.status)
                    .select('id')
                    .single()
                  if (error) setError(error.message)
                  else {
                    notify('Archived.')
                    refresh()
                  }
                }}
              >
                Archive challenge
              </button>
            )}
          </>
        )}
        {account && bids && !mine && status(c) === 'open' && (
          <BidForm existing={bids[0]} challenge={c} refresh={refresh} />
        )}
        {account && bids && !mine && status(c) !== 'open' && bids[0] && (
          <p>Your bid · {bids[0].id === c.winner_submission_id ? 'Selected' : bids[0].status}</p>
        )}
      </div>
    </Modal>
  )
}
export function CloseChallenge({ challenge: c, report }: { challenge: Challenge; report: Report }) {
  const { account, notify, go, setDesk } = useDesk()
  const [busy, setBusy] = useState(false)
  const r = report.result,
    win = r.entries.find((x) => x.id === r.winnerId)
  if (r.caseCount !== c.case_count)
    return (
      <Panel title="Local experiment">
        <p>
          The case count differs from the published terms. Reopen the listing with its original private
          cases before choosing a winner.
        </p>
      </Panel>
    )
  async function close() {
    if (!db || account !== c.owner_id) return
    if (
      !confirm('Close the listing and publish only the winner ID and aggregate totals? This is final.')
    )
      return
    setBusy(true)
    try {
      const { data, error } = await db.from('submissions').select('*').eq('challenge_id', c.id)
      if (error) throw error
      if (canonicalJson(asEntries(data)) !== canonicalJson(report.entries))
        throw Error('Bids changed. Open the listing and compare again.')
      const { data: closed, error: failure } = await db
        .from('challenges')
        .update({
          status: 'closed',
          winner_submission_id: r.winnerId,
          result_cases: r.caseCount,
          result_entries: r.entries.length,
          result_excluded: r.entries.length - r.ranking.length,
          result_fixes: win?.fixes ?? 0,
          result_regressions: win?.regressions ?? 0,
          result_score: win?.score ?? 0,
        })
        .eq('id', c.id)
        .eq('status', 'open')
        .eq('bid_revision', c.bid_revision)
        .select('id')
        .maybeSingle()
      if (failure) throw failure
      if (!closed)
        throw Error('The challenge changed before closing. Refresh the board and compare again.')
      notify(
        win
          ? 'Winner selected. Open Closed → your challenge to review payment.'
          : 'Closed without a winner.'
      )
      setDesk(fresh())
      go('challenges')
    } catch (e) {
      notify(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel title="Publish outcome">
      <p>
        {win
          ? 'Select ' + win.label + ' at ' + money(win.priceUsd) + ' per review.'
          : 'No eligible specialist improved the score.'}{' '}
        Only totals and the winning bid ID will be public. No funds will move.
      </p>
      <button className="btn btn-ink" disabled={busy || account !== c.owner_id} onClick={close}>
        {win ? 'Select winner & close' : 'Close without a winner'}
      </button>
    </Panel>
  )
}
export function Challenges() {
  const { account, signIn, desk } = useDesk()
  const [rows, setRows] = useState<Challenge[]>([]),
    [counts, setCounts] = useState<Record<string, number>>({}),
    [handles, setHandles] = useState<Record<string, string>>({})
  const [selected, select] = useState<Challenge | null>(null),
    [filter, setFilter] = useState('Open'),
    [error, setError] = useState(''),
    [post, setPost] = useState(false),
    [loading, setLoading] = useState(true),
    [version, refresh] = useState(0)
  function load() {
    refresh((v) => v + 1)
  }
  useEffect(() => {
    if (!db) {
      setError('Connect a database to read or post exchange listings.')
      setLoading(false)
      return
    }
    let active = true
    setRows([])
    setLoading(true)
    setError('')
    Promise.all([
      db.from('challenges').select('*').order('created_at', { ascending: false }),
      db.rpc('challenge_bid_counts'),
    ])
      .then(async ([ch, b]) => {
        if (ch.error || b.error) throw ch.error || b.error
        const owners = Array.from(new Set(ch.data.map((c) => c.owner_id)))
        const profiles = owners.length
          ? await db!.from('profiles').select('id,handle').in('id', owners)
          : null
        if (!active) return
        setRows(ch.data)
        setHandles(Object.fromEntries(profiles?.data?.map((h) => [h.id, h.handle]) ?? []))
        setCounts(Object.fromEntries(b.data.map((x) => [x.challenge_id, x.bids])))
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [account, version])
  const filtered = rows.filter((c) =>
    filter === 'Mine'
      ? c.owner_id === account
      : filter === 'Open'
        ? status(c) === 'open'
        : filter === 'Closed'
          ? c.status === 'closed'
          : status(c) === 'Awaiting review'
  )
  return (
    <>
      <Head no="03" title="Challenges">
        Post a question for specialists or quote a price to solve one. Buyers keep the answer key. After
        a challenge closes, the buyer can pay its winner in Solana USDC.
      </Head>
      <div className="deskbar">
        <div className="row chips">
          {['Open', 'Awaiting review', 'Closed', ...(account ? ['Mine'] : [])].map((f) => (
            <button className="chip" key={f} aria-pressed={f === filter} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
        <button className="textbtn" onClick={load}>
          Refresh
        </button>
        {!desk.challenge ? (
          <button className="btn btn-ink" onClick={() => (account ? setPost(true) : signIn())}>
            + Post challenge
          </button>
        ) : (
          <a className="btn" href="#playground">
            Back to review
          </a>
        )}
      </div>
      <InlineError text={error} />
      {loading ? (
        <p>Reading listings…</p>
      ) : !error && !filtered.length ? (
        <div className="empty">
          <Sprite name="flag" size={42} />
          <h2 className="h3">
            {filter === 'Open' ? 'No open challenges yet' : 'No matching challenges'}
          </h2>
          <p>Set up your cases and review terms in the Playground.</p>
          <a className="btn" href="#playground">
            Go to Playground ↗
          </a>
        </div>
      ) : (
        filtered.map((c) => (
          <button key={c.id} className="market-link listing" onClick={() => select(c)}>
            <span>
              <strong>{c.title}</strong>
              <small>
                @{handles[c.owner_id] ?? c.owner_id.slice(0, 8)} · {status(c)} · {localDate(c.deadline)}
              </small>
            </span>
            <span>{c.case_count} cases</span>
            <span>
              {counts[c.id] ?? 0} {counts[c.id] === 1 ? 'bid' : 'bids'}
            </span>
            <span>{money(c.cap_usd)} cap</span>
            <span>↗</span>
          </button>
        ))
      )}
      {selected && <Inspect c={selected} close={() => select(null)} reload={load} />}
      {post && (
        <PostChallenge
          close={() => {
            setPost(false)
            load()
          }}
        />
      )}
    </>
  )
}
export function Observatory() {
  const [data, setData] = useState<Record<string, unknown> | null>(null),
    [err, setErr] = useState(''),
    [rev, update] = useState(0)
  useEffect(() => {
    let active = true
    if (!db) {
      setErr('Connect the exchange database to see reported totals.')
      return
    }
    setErr('')
    setData(null)
    db.rpc('observatory_stats').then(({ error, data }) => {
      if (active) {
        if (error) setErr(error.message)
        else setData(data as Record<string, unknown>)
      }
    })
    return () => {
      active = false
    }
  }, [rev])
  const metrics = [
    ['open', 'Unclosed'],
    ['bids', 'Submitted bids'],
    ['sellers', 'Sellers'],
    ['buyers', 'Buyers'],
    ['closed_with_winner', 'Winners'],
    ['closed_no_winner', 'No winner'],
    ['reported_cases', 'Cases reviewed'],
    ['reported_fixes', 'Fixes'],
    ['reported_regressions', 'New errors'],
    ['reported_excluded', 'Excluded entries'],
  ]
  const groups = (data?.by_market ?? []) as { market: string; open: number; closed: number }[]
  return (
    <>
      <Head no="05" title="Observatory">
        Public exchange activity, excluding examples and archived listings. Buyers report closed
        results. The exchange cannot independently verify private case labels.
      </Head>
      <div className="deskbar">
        <span className="label">Market totals</span>
        <button className="btn btn-sm" onClick={() => update(rev + 1)}>
          Refresh
        </button>
      </div>
      <InlineError text={err} />
      {!data && !err && <p>Reading the exchange…</p>}
      {data && (
        <>
          <section className="metrics">
            {metrics.map(([k, l]) => (
              <div key={k}>
                <strong>{String(data[k])}</strong>
                <span>{l}</span>
              </div>
            ))}
          </section>
          {groups.length ? (
            <Panel title="Activity by market">
              {groups.map((g) => (
                <p key={g.market}>
                  {getMarket(g.market)?.title ?? g.market} · {g.open} unclosed / {g.closed} closed
                </p>
              ))}
            </Panel>
          ) : (
            <div className="empty">
              <Sprite name="scope" size={42} />
              <p>No public challenges have been posted yet.</p>
              <a className="btn" href="#challenges">
                View challenge board
              </a>
            </div>
          )}
        </>
      )}
    </>
  )
}
