import { precheckEntry } from '../src/engine/scoring.js'
import { rankRoutes } from '../src/engine/routing.js'
import {
  replayRequest,
  projectReplay,
  readReplayResult,
  runRules,
  ollamaModelProblem,
} from '../src/engine/replay.js'
import { buildResult, readRequest, runOllama } from '../public/noli-replay.mjs'
import { hashRequest } from '../src/engine/protocol.js'

// Only a definitive availability failure allows a second dispatch. Errors of unknown
// status (including a wallet or network timeout) must be reconciled by the caller.
export class RouteUnavailable extends Error {}
const micros = (x) => Math.round(x * 1e6)
const bad = (msg) => {
  throw new Error(msg)
}
export function rulesRoute({ entry, config, history = [] }) {
  const data = structuredClone({ entry, config })
  const model = data.entry.spec.id + '@' + data.entry.spec.version
  return Object.freeze({
    id: 'rules:' + data.entry.id,
    provider: 'local-rules',
    model,
    capUsd: 0,
    history,
    available: data.entry.kind !== 'decisions' && precheckEntry(data.entry, data.config).eligible,
    async run(request) {
      if (data.entry.spec.requires.some((field) => !request.fields.includes(field)))
        throw new RouteUnavailable()
      const start = performance.now()
      const decisions = runRules({ ...data, projection: request })
      return buildResult(request, await hashRequest(request), decisions, {
        elapsedMs: performance.now() - start,
        promptTokens: null,
        completionTokens: null,
        costUsd: 0,
      })
    },
  })
}

export function ollamaRoute(model, history = []) {
  const err = ollamaModelProblem(model)
  if (err) throw new TypeError(err)
  return Object.freeze({
    id: 'ollama:' + model,
    provider: 'ollama',
    model,
    capUsd: 0,
    history,
    available: true,
    async run(request, { signal }) {
      const { requestHash } = readRequest(JSON.stringify(request), 'ollama')
      const { decisions, meta } = await runOllama(request, {
        async fetcher(url, options) {
          const combined = AbortSignal.any([signal, options.signal])
          let response
          try {
            response = await fetch(url, { ...options, signal: combined })
          } catch (e) {
            if (!signal.aborted && url.endsWith('/api/show')) throw new RouteUnavailable()
            throw e
          }
          if (url.endsWith('/api/show') && [404, 503].includes(response.status))
            throw new RouteUnavailable()
          return response
        },
      })
      return buildResult(request, requestHash, decisions, meta)
    },
  })
}

async function cancellable(signal, task) {
  signal.throwIfAborted()
  let stop
  const cancelled = new Promise((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([cancelled, task()])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/**
 * Supply trusted adapters from application code only. capUsd must be an enforced
 * per-job ceiling, never a price estimate. Reserve it before each dispatch, even
 * if the adapter later reports unavailability. Never retry a route, auto-expand
 * permissions, pass private labels to adapters, or accept unverified output.
 */
export async function routeInference({
  job,
  routes,
  policy = {},
  signal,
  approve,
  timeoutMs = 120000,
}) {
  const options = structuredClone(policy)
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1800000)
    throw new TypeError('Invalid deadline')
  const projection = projectReplay(structuredClone(job))
  const list = routes.map((r) => ({ ...r }))
  const ranking = rankRoutes(list, options)
  const attempts = []
  let left = micros(options.maxUsd ?? 0)
  const deadline = AbortSignal.timeout(timeoutMs)
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline
  active.throwIfAborted()
  for (const choice of ranking) {
    const { id, provider, model, capUsd, device, reason } = choice
    const adapter = list.find((r) => r.id === id)
    if (reason || micros(capUsd) > left || typeof adapter.run !== 'function') continue
    if (provider === 'ollama' && ollamaModelProblem(model)) continue
    const attest = options.requireAttestation === true
    if (
      attest &&
      (typeof adapter.checkEnvironment !== 'function' || typeof adapter.verifyEvidence !== 'function')
    )
      continue
    const request = replayRequest({ provider, model, projection })
    const hash = await hashRequest(request)
    if (!device || capUsd > 0) {
      if (
        !approve ||
        (await cancellable(active, () =>
          approve({
            id,
            request: structuredClone(request),
            requestHash: hash,
            capUsd,
            remainingUsd: left / 1e6,
            signal: active,
          })
        )) !== true
      )
        bad('Route approval required or declined.')
    }
    if (
      attest &&
      (await cancellable(active, () =>
        adapter.checkEnvironment({ provider, model, requestHash: hash, signal: active })
      )) !== true
    )
      bad('Route environment verification failed.')
    let result
    left -= micros(capUsd)
    try {
      result = structuredClone(
        await cancellable(active, () =>
          adapter.run(structuredClone(request), { signal: active, capUsd, requestHash: hash })
        )
      )
    } catch (error) {
      active.throwIfAborted()
      if (!(error instanceof RouteUnavailable)) bad('Route stopped. Check status before retrying.')
      attempts.push({ id, status: 'unavailable', capUsd })
      continue
    }
    const verdict = await readReplayResult(request, result)
    if (!verdict.ok) bad('Rejected inference response.')
    if (verdict.meta?.costUsd != null && verdict.meta.costUsd > capUsd)
      bad('Reported charge exceeds the approved limit.')
    if (
      attest &&
      (await cancellable(active, () =>
        adapter.verifyEvidence({
          request: structuredClone(request),
          result: structuredClone(result),
          requestHash: hash,
          signal: active,
        })
      )) !== true
    )
      bad('Result evidence verification failed.')
    active.throwIfAborted()
    attempts.push({ id, status: 'verified', capUsd })
    return {
      id,
      provider,
      model,
      requestHash: hash,
      decisions: verdict.decisions,
      meta: verdict.meta,
      attempts,
      remainingUsd: left / 1e6,
      attested: attest,
    }
  }
  active.throwIfAborted()
  bad('No eligible route available within the remaining budget.')
}
