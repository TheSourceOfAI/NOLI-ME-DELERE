import { ConnectedJob, type useConnection } from './Connect'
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
type Model = {
  provider: string
  id: string
  input: number
  output: number
  context: number
  uncensored: boolean
}
const name = (m: Model) => m.provider + ' / ' + m.id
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
    [retry, setRetry] = useState(0)
  const [fields, setFields] = useState(desk.config.allowedFields),
    [task, setTask] = useState(desk.task),
    [imported, setImported] = useState('')
  const model = models.find((m) => name(m) === selected)
  const allowed = desk.config.allowedFields
  const enabled = fields.filter((f) => allowed.includes(f))
  useEffect(() => {
    const abort = new AbortController()
    setError('')
    fetch('/api/models', { signal: abort.signal, credentials: 'omit' })
      .then((r) => {
        if (!r.ok) throw Error()
        return r.json()
      })
      .then((list: Model[]) => {
        if (!Array.isArray(list) || !list.length) throw Error()
        setModels(list)
        setSelected(
          name(
            list.find((m) => m.provider === 'phala' && m.id === 'qwen/qwen4-35b-a3b') ??
              list.find((m) => !m.uncensored) ??
              list[0]
          )
        )
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('The private catalogue is unavailable. No cases were sent.')
      })
    return () => abort.abort()
  }, [retry])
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
          <label className="field">
            Private route · {models.length} models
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
