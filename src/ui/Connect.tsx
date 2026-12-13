import { useState, useRef, useEffect } from 'react'
import { useDesk, checkedCases, download, pretty, message, type Desk } from '../models'
import { projectInput, type LabelledCase } from '../engine/scoring.js'
import { hashRequest, type RunnerRequest } from '../engine/protocol.js'
import '../styles/connect.css'

const services = [
  [
    'langfuse',
    'Langfuse',
    'Trace decisions',
    'Use structured observations and the source_expected boolean score. Review private text before import.',
  ],
  [
    'helius',
    'Helius',
    'DLMM history',
    'Inspect recent transactions touching an address. Enter the original intent separately. To watch live, run node connect/cli.mjs watch ADDRESS.',
  ],
  [
    'meteora',
    'Meteora',
    'Pool explorer',
    'Inspect current DLMM pools. A live price or bin is context only and will never replace a historical decision.',
  ],
  [
    'github',
    'GitHub',
    'Code review',
    'Fetch a pull request and check results. Only a redacted title and aggregate metadata enter review. Public repositories work without a token.',
  ],
  [
    'zendesk',
    'Zendesk',
    'Refund reviews',
    'Read a ticket and its audit trail. Map pre-decision custom fields in your settings. Ticket comments stay out.',
  ],
  [
    'orbio',
    'Orbio',
    'Private inference',
    'Use a public OAuth client or a local API key. Confirm model requests and costs in your terminal.',
  ],
  [
    'phala',
    'Phala',
    'Attested scoring',
    'Check the pinned evaluator and its session keys. Compare the signed totals with a local replay. No proof of label quality.',
  ],
  [
    'x402',
    'x402',
    'Devnet pricing',
    'Inspect a price in devnet USDC. A purchase requires a separate SDK signer. The seller receives any purchased input in readable form.',
  ],
  [
    'mcp',
    'SDK + MCP',
    'Agent tools',
    'Add the stdio entry point to your agent. Private imports and writes are off by default.',
  ],
] as const
type Service = (typeof services)[number][0]
type Status = { services: Record<Service | 'oauth', boolean>; expiresAt: string }
type Link = { code: string; status: Status }
type Row = {
  context: string
  input: Record<string, number | string | boolean>
  label: boolean | null
  baseline: boolean | null
}
type Candidate = { selected: boolean; input: string; context: string; label: string; baseline: string }
type Pool = { address: string; name: string; price: number | null; binStep: number }
type Proof = {
  verified: boolean
  digest: string
  receipt: {
    winnerId: string | null
    caseCount: number
    scores: Array<{ id: string; score: number; fixes: number; regressions: number }>
  }
}
export async function exchange<T>(code: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const match = /^(\d{4,5}):([0-9a-f]{48})$/.exec(code)
  if (!match || +match[1] < 1024 || +match[1] > 65535)
    throw Error('Paste the temporary Connect code from your terminal. Keep API keys out of this form.')
  let res: Response
  try {
    res = await fetch('http://127.0.0.1:' + match[1] + '/v1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + match[2] },
      body: JSON.stringify(body),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal,
    })
  } catch {
    throw Error(
      'Could not reach the companion. Check the code, allowed origin and local network permission.'
    )
  }
  const v = await res.json()
  if (!res.ok) throw Error(v.error || 'The companion refused this operation.')
  return v as T
}
export function useConnection() {
  const [link, setLink] = useState<Link | null>(null)
  useEffect(() => {
    if (!link) return
    const timer = setTimeout(
      () => setLink(null),
      Math.max(0, Date.parse(link.status.expiresAt) - Date.now())
    )
    return () => clearTimeout(timer)
  }, [link])
  return { link, setLink }
}
type Pair = ReturnType<typeof useConnection>
export function ConnectedJob({
  link,
  request,
  accept,
}: {
  link: Link
  request: RunnerRequest
  accept: (r: unknown) => Promise<void>
}) {
  const [job, setJob] = useState<{ requestHash: string; estimatedUSD: number } | null>(null)
  const [progress, show] = useState(''),
    [busy, setBusy] = useState(false)
  const current = useRef<AbortController | null>(null)
  useEffect(() => {
    show('')
    setJob(null)
    return () => current.current?.abort()
  }, [request])
  async function send() {
    const controller = new AbortController()
    current.current = controller
    try {
      setBusy(true)
      if (!job) {
        const v = await exchange<{ requestHash: string; estimatedUSD: number }>(
          link.code,
          { op: 'quote', request },
          controller.signal
        )
        if (v.requestHash !== (await hashRequest(request)))
          throw Error('Request changed during pricing.')
        controller.signal.throwIfAborted()
        setJob(v)
        show('')
      } else {
        show('Confirm the digest and cost in your terminal. Type RUN there to approve.')
        const answer = await exchange(link.code, { op: 'inference', request }, controller.signal)
        controller.signal.throwIfAborted()
        await accept(answer)
        setJob(null)
        show('Added for comparison. Receipts are on your machine.')
      }
    } catch (e) {
      if (!controller.signal.aborted) show(message(e))
    } finally {
      if (current.current === controller) setBusy(false)
    }
  }
  return (
    <div className="cx-job stack">
      <span className="label">Device paired · Orbio</span>
      {job && (
        <>
          <p>Estimated ${job.estimatedUSD.toFixed(8)} · actual charges may differ</p>
          <code>{job.requestHash}</code>
        </>
      )}
      <button type="button" className="btn btn-ink" disabled={busy} onClick={send}>
        {job ? 'Review in terminal ↗' : 'Get private run estimate'}
      </button>
      {progress && <p role="status">{progress}</p>}
    </div>
  )
}
const requirements: Partial<Record<Service, string>> = {
  github: 'code-regression-review',
  helius: 'meteora-lp-intent',
  zendesk: 'refund-exceptions',
}
const argNames: Partial<Record<Service, [string, string]>> = {
  langfuse: ['traceId', 'Trace ID'],
  github: ['repo', 'Repository · owner/name'],
  helius: ['wallet', 'Wallet or position address'],
  zendesk: ['ticket', 'Ticket number'],
}
const values = (v: boolean | null) => (v === null ? '' : String(v))

export function Connect({
  pair,
  update,
  goOrbio,
}: {
  pair: Pair
  update: (d: Partial<Desk>) => void
  goOrbio: () => void
}) {
  const { desk, notify } = useDesk()
  const { link, setLink } = pair
  const [key, setKey] = useState(''),
    [service, setService] = useState<Service>(
      desk.market.id === 'meteora-lp-intent'
        ? 'meteora'
        : desk.market.id === 'code-regression-review'
          ? 'github'
          : 'zendesk'
    )
  const [arg, setArg] = useState(''),
    [pr, setPr] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [auth, setAuth] = useState(''),
    [info, setInfo] = useState('')
  const [rows, setRows] = useState<Candidate[]>([]),
    [warnings, setWarnings] = useState<string[]>([])
  const [pools, setPools] = useState<Pool[]>([]),
    [proof, setProof] = useState<Proof | null>(null)
  const [consent, setConsent] = useState(false)
  const current = useRef<AbortController | null>(null)
  const { market, config, cases, entries } = desk
  const [, , title, description] = services.find((s) => s[0] === service)!
  const available = link?.status.services[service]
  const required = requirements[service],
    argument = argNames[service]
  const setup = [
    'npm ci --prefix runner',
    'npm ci --prefix connect',
    'node connect/start.mjs ' + window.location.origin,
  ]
  const change = (name: Service) => {
    current.current?.abort()
    setService(name)
    setBusy(false)
    setError('')
    setRows([])
    setPools([])
    setProof(null)
    setConsent(false)
    setArg('')
    setPr('')
    setAuth('')
    setInfo('')
    setWarnings([])
  }
  useEffect(() => () => current.current?.abort(), [])
  useEffect(() => {
    if (!link) change(service)
  }, [link === null])
  useEffect(() => {
    setProof(null)
    setConsent(false)
  }, [cases, entries, config])
  const live = useRef(desk)
  live.current = desk
  async function task(fn: (signal: AbortSignal) => Promise<void>) {
    if (busy) return
    const control = new AbortController()
    current.current = control
    setBusy(true)
    setError('')
    setInfo('')
    try {
      await fn(control.signal)
    } catch (e) {
      if (!control.signal.aborted) setError(message(e))
    } finally {
      if (current.current === control) setBusy(false)
    }
  }
  function pairNow() {
    const code = link?.code ?? key.trim()
    setKey('')
    void task(async (signal) => {
      const status = await exchange<Status>(code, { op: 'status' }, signal)
      if (!status.services || !(Date.parse(status.expiresAt) > Date.now()))
        throw Error('Create a fresh pairing code.')
      setLink({ code, status })
    })
  }
  function run(op: string, args: Record<string, unknown> = {}) {
    if (!link) return
    void task(async (signal) => {
      if (op === 'import') {
        setRows([])
        setWarnings([])
      }
      if (op === 'attest') {
        setProof(null)
        setConsent(false)
      }
      const v = await exchange<Record<string, unknown>>(link.code, { op, ...args }, signal)
      signal.throwIfAborted()
      if (live.current !== desk) throw Error('Review changed. Request fresh data.')
      switch (op) {
        case 'import': {
          const drafts = v.rows as Row[]
          setWarnings(v.warnings as string[])
          setRows(
            drafts.map((r) => ({
              context: r.context,
              input: pretty(projectInput(r.input, config.allowedFields)),
              label: values(r.label),
              baseline: values(r.baseline),
              selected: false,
            }))
          )
          setInfo(
            drafts.length
              ? drafts.length + ' candidate(s) · select and review before replacing cases.'
              : 'No matching records found.'
          )
          break
        }
        case 'pools':
          setPools(v.pools as Pool[])
          break
        case 'pool':
          setPools([v.pool as Pool])
          break
        case 'oauth': {
          const url = new URL(String(v.url))
          if (url.origin !== 'https://www.orbio.so' || url.pathname !== '/oauth/authorize')
            throw Error('Unexpected OAuth address.')
          setAuth(url.href)
          break
        }
        case 'balance':
          setInfo(
            String(v.available) +
              ' ' +
              v.currency +
              ' available' +
              (v.feeBps != null ? ' · app fee ' + Number(v.feeBps) / 100 + '%' : '')
          )
          break
        case 'revoke':
          setAuth('')
          setInfo('OAuth session revoked. Refresh status.')
          break
        case 'attest':
          const returned = v as Proof
          if (
            returned.verified !== true ||
            returned.receipt.caseCount !== job.cases.length ||
            !Array.isArray(returned.receipt.scores) ||
            !/^[0-9a-f]{64}$/.test(returned.digest)
          )
            throw Error('Verification failed.')
          setProof(v as Proof)
          break
        case 'paymentQuote':
          setInfo(
            (Number(v.amount) / 1e6).toFixed(6) +
              ' devnet USDC per request\nPayee ' +
              v.payTo +
              '\n' +
              v.resource
          )
          break
      }
    })
  }
  function patch(index: number, value: Partial<Candidate>) {
    setRows((old) => old.map((r, i) => (i === index ? { ...r, ...value } : r)))
  }
  function apply() {
    try {
      const result = rows
        .filter((r) => r.selected)
        .map((r, i) => {
          const input = JSON.parse(r.input)
          if (
            !input ||
            Array.isArray(input) ||
            typeof input !== 'object' ||
            !Object.keys(input).length ||
            Object.keys(input).some(
              (k) => !market.defaults.allowedFields.includes(k) || !config.allowedFields.includes(k)
            )
          )
            throw Error('Use only approved market fields and include at least one.')
          for (const [name, value] of Object.entries(input)) {
            const field = market.fields.find((f) => f.name === name)
            const type =
              field?.type === 'number' ? 'number' : field?.type === 'true/false' ? 'boolean' : 'string'
            if (typeof value !== type || (typeof value === 'string' && !value.trim()))
              throw Error('Check the type and value of ' + name + '.')
          }
          if (!r.label || !r.baseline)
            throw Error('Choose the original decision and correct answer for every selected case.')
          return {
            id: 'case-' + (i + 1),
            label: r.label === 'true',
            baseline: r.baseline === 'true',
            input,
          }
        })
      const fresh = checkedCases(result)
      update({ cases: fresh, example: false, entries: entries.filter((e) => e.kind !== 'decisions') })
      setRows([])
      setWarnings([])
      setInfo('Loaded ' + fresh.length + ' reviewed cases.')
      setError('')
      notify('Ready for comparison.')
    } catch (e) {
      setError(message(e))
    }
  }
  const selected = rows.filter((r) => r.selected).length
  const job = {
    config,
    entries: entries.filter((e) => e.kind !== 'decisions' && e.source !== 'bid'),
    cases: cases.map((c: LabelledCase, i) => ({
      id: 'c' + String(i + 1).padStart(Math.max(2, String(cases.length).length), '0'),
      input: projectInput(c.input, config.allowedFields),
      label: c.label,
      baseline: c.baseline,
    })),
  }
  return (
    <section className="cx" aria-label="Source Connect">
      <div className="cx-head">
        <strong>Connect</strong>
        <span>
          {link
            ? 'Paired until ' + new Date(link.status.expiresAt).toLocaleTimeString()
            : 'Local companion'}
        </span>
        {link ? (
          <>
            <button className="textbtn" disabled={busy} onClick={pairNow}>
              Refresh status
            </button>
            <button
              className="textbtn"
              onClick={() => {
                change(service)
                setLink(null)
              }}
            >
              Disconnect
            </button>
          </>
        ) : (
          <>
            <input
              className="input"
              type="password"
              autoComplete="off"
              aria-label="Pairing code"
              value={key}
              placeholder="Temporary code"
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') pairNow()
              }}
            />
            <button className="btn btn-ink" disabled={busy || !key} onClick={pairNow}>
              Pair device
            </button>
          </>
        )}
      </div>
      {!link && (
        <details className="cx-start" open>
          <summary>Start on this device</summary>
          <p>
            Open the SOURCE folder in your kit, or extract the{' '}
            <a href="/SOURCE-Companion.zip" download>
              companion ZIP ↓
            </a>
            . Use Node 24. Set keys only in <code>connect/.env.local</code>. Run the first two commands
            once.
          </p>
          <div className="cx-setup">
            <pre>{setup.join('\n')}</pre>
            <button
              className="btn btn-sm"
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(setup.join(' && '))
                  notify('Setup commands copied.')
                } catch {
                  notify('Select the commands to copy them manually.')
                }
              }}
            >
              Copy commands
            </button>
          </div>
          <p>
            Paste the temporary code above. Pairing lets this site read enabled sources for 30 minutes.
            Stop the process to end access.
          </p>
        </details>
      )}
      <div className="cx-main">
        <nav aria-label="Connections">
          {services.map(([s, name]) => (
            <button key={s} aria-pressed={s === service} onClick={() => change(s)}>
              <span>{name}</span>
              <small>{!link ? '·' : link.status.services[s] ? '■' : '□'}</small>
            </button>
          ))}
          <p>
            ■ Available or configured
            <br />□ Needs settings
          </p>
        </nav>
        <div className="cx-body">
          <strong>{title}</strong>
          <p>{description}</p>
          {busy && (
            <div className="label" role="status">
              Waiting for device…
            </div>
          )}
          {link && !available && service !== 'orbio' && (
            <p>Set up {service} in the companion guide and restart your connection.</p>
          )}
          {argument &&
            (required && required !== market.id ? (
              <p>
                Choose the <b>{required}</b> market to review this source.
              </p>
            ) : (
              <div className="row">
                <label>
                  {argument[1]}
                  <input className="input" value={arg} onChange={(e) => setArg(e.target.value)} />
                </label>
                {service === 'github' && (
                  <label>
                    PR number
                    <input
                      type="number"
                      className="input"
                      value={pr}
                      min={1}
                      onChange={(e) => setPr(e.target.value)}
                    />
                  </label>
                )}
                <button
                  className="btn btn-ink"
                  disabled={!available || busy || !arg || (service === 'github' && !pr)}
                  onClick={() =>
                    run('import', {
                      provider: service,
                      marketId: market.id,
                      [argument[0]]: service === 'zendesk' ? Number(arg) : arg.trim(),
                      ...(service === 'github' ? { pr: Number(pr) } : {}),
                    })
                  }
                >
                  Preview records
                </button>
              </div>
            ))}
          {service === 'meteora' && (
            <>
              <div className="row">
                <button className="btn btn-ink" disabled={!link || busy} onClick={() => run('pools')}>
                  Read live pools
                </button>
                <input
                  className="input"
                  aria-label="DLMM pool address"
                  placeholder="Pool address"
                  value={arg}
                  onChange={(e) => setArg(e.target.value)}
                />
                <button
                  className="btn"
                  disabled={!arg || busy || !link}
                  onClick={() => run('pool', { address: arg.trim() })}
                >
                  Inspect pool
                </button>
              </div>
              {pools.map((p) => (
                <div key={p.address} className="cx-pool">
                  <b>{p.name}</b>
                  <span>{p.binStep} bps</span>
                  <span>{p.price?.toPrecision(6) ?? '—'}</span>
                  <button title={p.address} onClick={() => setArg(p.address)}>
                    {p.address.slice(0, 7)}… ↖
                  </button>
                </div>
              ))}
            </>
          )}
          {service === 'orbio' && (
            <>
              <div className="row">
                <button
                  className="btn"
                  disabled={busy || !link?.status.services.oauth}
                  onClick={() => run('oauth')}
                >
                  Prepare sign-in
                </button>
                <button className="btn" disabled={!available || busy} onClick={() => run('balance')}>
                  Balance
                </button>
                <button className="btn btn-ink" onClick={goOrbio}>
                  Select model ↗
                </button>
              </div>
              {auth && (
                <p>
                  <a href={auth} target="_blank" rel="noreferrer">
                    Continue to Orbio ↗
                  </a>{' '}
                  · Refresh status when you return.
                </p>
              )}
              {link?.status.services.oauth && available && (
                <button
                  className="textbtn"
                  disabled={busy}
                  onClick={() => {
                    if (confirm('Revoke the active Orbio OAuth connection?')) run('revoke')
                  }}
                >
                  Revoke OAuth session
                </button>
              )}
            </>
          )}
          {service === 'x402' && (
            <button className="btn" disabled={!available || busy} onClick={() => run('paymentQuote')}>
              Read price only
            </button>
          )}
          {service === 'mcp' && <pre>node connect/mcp.mjs</pre>}
          {service === 'phala' && (
            <>
              <details>
                <summary>Review encrypted job · {cases.length} cases</summary>
                <pre>{pretty(job)}</pre>
              </details>
              <label>
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />{' '}
                Send approved inputs, answers, original decisions and owned rules to the pinned
                evaluator for this run.
              </label>
              <button
                className="btn btn-ink"
                disabled={busy || !available || !consent}
                onClick={() => run('attest', { job })}
              >
                Verify worker & score
              </button>
              {proof && (
                <>
                  <p>
                    Verified · {proof.receipt.caseCount} cases · {proof.receipt.winnerId ?? 'No winner'}
                  </p>
                  <div className="cx-results">
                    {proof.receipt.scores.map(({ id, score, fixes, regressions }) => (
                      <p key={id}>
                        <b>{id}</b> · score {score} · {fixes} fixes · {regressions} new errors
                      </p>
                    ))}
                    {!proof.receipt.scores.length && <p>No rules met the review terms.</p>}
                  </div>
                  <code>{proof.digest}</code>
                  <button className="btn" onClick={() => download('source-receipt.json', proof)}>
                    Download receipt
                  </button>
                </>
              )}
            </>
          )}
          {info && (
            <p role="status" className="cx-info">
              {info}
            </p>
          )}
          {warnings.map((w) => (
            <p className="small" key={w}>
              {w}
            </p>
          ))}
          {rows.length > 0 && (
            <>
              <p>{market.decisionMeaning}</p>
              <div className="cx-rows">
                {rows.map((r, i) => (
                  <div className="cx-draft" key={i}>
                    <label>
                      <input
                        type="checkbox"
                        checked={r.selected}
                        onChange={(e) => patch(i, { selected: e.target.checked })}
                      />{' '}
                      {r.context}
                    </label>
                    <textarea
                      spellCheck={false}
                      aria-label={'Inputs ' + (i + 1)}
                      className="textarea"
                      rows={5}
                      value={r.input}
                      onChange={(e) => patch(i, { input: e.target.value })}
                    />
                    <div className="row">
                      {(['baseline', 'label'] as const).map((k) => (
                        <label key={k}>
                          {k === 'baseline' ? 'Agent decision' : 'Correct answer'}
                          <select
                            className="select"
                            value={r[k]}
                            onChange={(e) => patch(i, { [k]: e.target.value })}
                          >
                            <option value="">Choose</option>
                            <option value="true">True</option>
                            <option value="false">False</option>
                          </select>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <button className="btn btn-ink" disabled={busy || !selected} onClick={apply}>
                Replace cases with {selected} reviewed
              </button>
            </>
          )}
          {error && (
            <p className="cx-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
