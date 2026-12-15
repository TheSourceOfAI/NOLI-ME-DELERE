import snapshot from './catalogue-2026-12-14.json'
import { exchange, ConnectedJob, type useConnection } from './Connect'
import { useEffect, useMemo, useRef, useState } from 'react'
import { RunnerLink } from './RunnerLink'
import {
  buildRequest,
  serializeRequest,
  verifyResult,
  RUNNER_COMMAND,
  type RunnerRequest,
} from '../engine/protocol.js'
import { download, pretty, message, useDesk } from '../models'
import type { Entry } from '../engine/scoring.js'
import { Panel, InlineError, Upload } from './parts'
export type Model = {
  provider: string
  id: string
  input: number
  output: number
  context: number
  uncensored: boolean
}
const name = (m: Model) => m.provider + ' / ' + m.id
export function readRoutes(raw: unknown): Model[] {
  const rows = Array.isArray(raw) ? raw : (raw as { data?: unknown })?.data
  const models = new Map<string, Model>()
  if (!Array.isArray(rows)) return []
  const rate = (v: unknown) =>
    (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) &&
    Number.isFinite(+v) &&
    +v >= 0
  for (const item of rows) {
    const input = item?.pricing?.prompt ?? item?.input,
      output = item?.pricing?.completion ?? item?.output
    if (
      !['phala', 'near', 'orbio-private'].includes(item?.provider) ||
      typeof item?.id !== 'string' ||
      !/^[\w./:-]{1,160}$/.test(item.id) ||
      !Number.isSafeInteger(item.maxOutput) ||
      item.maxOutput < 256 ||
      !rate(input) ||
      !rate(output)
    )
      continue
    const route = {
      id: item.id,
      provider: item.provider,
      input: Number(input),
      output: Number(output),
      context: Number(item.context),
      uncensored: item.uncensored === true,
    }
    models.set(name(route), route)
  }
  return [...models.values()]
}

export function Orbio({
  onImport,
  link,
}: {
  onImport: (entry: Entry) => void
  link: ReturnType<typeof useConnection>['link']
}) {
  const { desk } = useDesk()
  const [models, setModels] = useState<Model[]>([]),
    [selected, setSelected] = useState(''),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0),
    [via, setVia] = useState('')
  const [fields, setFields] = useState(desk.config.allowedFields),
    [task, setTask] = useState(desk.task),
    [imported, setImported] = useState('')
  const model = models.find((m) => name(m) === selected)
  const allowed = desk.config.allowedFields
  const enabled = fields.filter((f) => allowed.includes(f))
  useEffect(() => {
    const abort = new AbortController()
    setError('')
    setModels([])
    const read = async (url: string, signal: AbortSignal) => {
      const r = await fetch(url, {
        signal,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      })
      if (!r.ok) throw Error()
      return r.json()
    }
    const sources: [string, (signal: AbortSignal) => Promise<unknown>][] = [
      ['SOURCE relay', (signal) => read('/api/models', signal)],
      ['Orbio', (signal) => read('https://api.orbio.so/api/v1/incognito/models', signal)],
    ]
    if (link)
      sources.unshift(['local companion', (signal) => exchange(link.code, { op: 'models' }, signal)])
    sources.push(['snapshot', async () => snapshot])
    void (async () => {
      for (const [source, load] of sources) {
        if (abort.signal.aborted) return
        try {
          const routes = readRoutes(
            await load(AbortSignal.any([abort.signal, AbortSignal.timeout(18000)]))
          )
          if (abort.signal.aborted) return
          if (!routes.length) continue
          setModels(routes)
          setVia(source)
          setSelected((old) =>
            name(
              routes.find((m) => name(m) === old) ??
                routes.find((m) => m.provider === 'phala' && m.id === 'qwen/qwen4-35b-a3b') ??
                routes.find((m) => !m.uncensored) ??
                routes[0]
            )
          )
          return
        } catch {
          /* Only the public catalogue can fail over. Never retry inference. */
        }
      }
      if (!abort.signal.aborted) setError('The private catalogue is unavailable. No cases were sent.')
    })()
    return () => abort.abort()
  }, [retry, link])
  const build = useMemo(() => {
    try {
      if (!model) return {}
      if (desk.cases.length > 500) throw Error('Choose 500 cases or fewer for the runner.')
      if (
        enabled.some((f) =>
          /^(?:__proto__|prototype|constructor|correct|expected|ground[_-]?truth|target|answer|label|baseline|secret|token|password|api[_-]?key|private[_-]?key)$/i.test(
            f
          )
        )
      )
        throw Error('Remove restricted names such as label or password.')
      const request = buildRequest({
        provider: model.provider,
        model: model.id,
        task,
        fields: enabled,
        allowedFields: allowed,
        cases: desk.cases,
      })
      if (
        request.cases.some(
          (c) =>
            !Object.keys(c.input).length ||
            Object.values(c.input).some((v) => typeof v === 'string' && v.length > 4096)
        )
      )
        throw Error('Each case needs an approved field. Limit each text value to 4,096 characters.')
      if (new Blob([serializeRequest(request)]).size > 2000000)
        throw Error('Reduce the request to under 2 MB.')
      return { request }
    } catch (e) {
      return { error: message(e) }
    }
  }, [task, fields, desk.cases, allowed, model])
  const req = build.request
  const live = useRef<RunnerRequest | undefined>(req)
  live.current = req
  async function accept(raw: unknown) {
    if (!req) throw Error('Prepare a valid request first.')
    const result = await verifyResult(req, raw)
    if (live.current !== req) throw Error('Selection changed. Return to the request you exported.')
    if (!result.ok) throw Error(result.errors.join(' · '))
    onImport({
      kind: 'decisions',
      label: req.model + ' · ' + req.provider,
      id: 'import:' + result.requestHash,
      fields: req.fields,
      decisions: result.decisions,
      source: 'user-supplied',
      priceUsd: null,
    })
    setImported(req.model)
  }
  return (
    <Panel no="02" title="Orbio Incognito">
      <p>
        Compare a private model on the same cases. Only checked fields and the task are included in
        prompts. Review the values for sensitive details first.
      </p>
      <details className="case">
        <summary>Get the companion or run a one-call test</summary>
        <p>
          <a href="/SOURCE-Companion.zip" download>
            Download SOURCE Companion ↓
          </a>{' '}
          · Node 24. Extract the archive and open the SOURCE folder.
        </p>
        <pre>npm ci --prefix runner{'\n'}node connect/probe.mjs</pre>
        <p>
          The terminal gives you a five-minute local form. Review the quote before approving one
          synthetic call. Keep your key off this site. See connect/README.md to pair.
        </p>
      </details>
      {error ? (
        <>
          <InlineError text={error} />
          <button className="btn" onClick={() => setRetry(retry + 1)}>
            Retry catalogue
          </button>
        </>
      ) : !model ? (
        <p role="status">Reading the private catalogue…</p>
      ) : (
        <>
          <p className="small" role="status">
            {via === 'snapshot'
              ? 'Offline catalogue · 14 Dec 2026. Prices may have changed. The runner must get a live quote before inference.'
              : 'Live catalogue via ' + via}{' '}
            <button className="textbtn" onClick={() => setRetry(retry + 1)}>
              Refresh catalogue
            </button>
          </p>
          <label className="field">
            Private route · {models.length} {models.length === 1 ? 'model' : 'models'}
            <select className="select" value={selected} onChange={(e) => setSelected(e.target.value)}>
              {models.map((m) => (
                <option key={name(m)}>{name(m)}</option>
              ))}
            </select>
          </label>
          <p className="small">
            Per million tokens · ${(model.input * 1000000).toFixed(3)} input / $
            {(model.output * 1000000).toFixed(3)} output
          </p>
          <label className="field">
            Decision task
            <textarea
              className="textarea textarea-wrap"
              maxLength={4000}
              value={task}
              onChange={(e) => setTask(e.target.value)}
            />
          </label>
          <div className="row chips">
            {allowed.map((f) => (
              <button
                key={f}
                aria-pressed={enabled.includes(f)}
                className="chip"
                onClick={() =>
                  setFields(enabled.includes(f) ? fields.filter((x) => x !== f) : [...fields, f])
                }
              >
                {f}
              </button>
            ))}
          </div>
          {build.error && <InlineError text={build.error} />}
          {req && (
            <>
              <details className="case">
                <summary>Inspect exact request · {req.cases.length} calls</summary>
                <pre>{pretty(req)}</pre>
              </details>
              <p className="small">
                Orbio bills separately. Up to 256 output tokens per case. The review cap applies to
                seller quotes only. Imported decisions are unpriced and independently unverified.
              </p>
              {link?.status.services.orbio && (
                <ConnectedJob request={req} key={JSON.stringify(req)} accept={accept} link={link} />
              )}
              <RunnerLink request={req} onResult={accept} />
              <div className="row">
                <button
                  className="btn btn-ink btn-sm"
                  onClick={() => download('request.json', serializeRequest(req))}
                >
                  Export request ↓
                </button>
                <Upload onRead={(t) => accept(JSON.parse(t))}>Import result ↑</Upload>
              </div>
              <pre>{RUNNER_COMMAND}</pre>
              {imported && <p role="status">Added {imported}. Run comparison to see the score.</p>}
            </>
          )}
        </>
      )}
    </Panel>
  )
}
