import { createHash } from 'node:crypto'
import { runPleaseTest, datasetId } from '../src/engine/stability.js'
import { canonicalJson, precheckEntry } from '../src/engine/scoring.js'
import { rankRoutes } from '../src/engine/routing.js'
import {
  replayRequest,
  projectReplay,
  readReplayResult,
  runRules,
  ollamaModelProblem,
  OLLAMA_URL,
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
    revision: createHash('sha256').update(canonicalJson(data.entry.spec)).digest('hex'),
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

// Run a fixed local rule four times against the exact approved job. No provider dispatch.
export async function benchmarkRules({ job, entry, config, field = 'instruction', signal }) {
  const pinned = structuredClone({ job, entry, config })
  const projection = projectReplay(pinned.job)
  const route = rulesRoute(pinned)
  const { model, provider, revision } = route
  const labels = pinned.job.cases.map((c) => c.label)
  const report = await runPleaseTest({
    projection,
    field,
    labels,
    model,
    provider,
    revision,
    signal,
    evaluate: (batch) => runRules({ entry: pinned.entry, config: pinned.config, projection: batch }),
  })
  const { correct, caseCount } = report.metrics
  const corrected = pinned.job.cases.filter(
    (row, i) =>
      typeof row.baseline === 'boolean' &&
      row.label !== row.baseline &&
      report.passes[0][i] === row.label
  ).length
  const history = [{ correct, caseCount, corrected, costUsd: 0 }]
  return { route: { ...route, history, stability: { ...report.metrics } }, report }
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

// The local tag may be repointed between runs. Read its installed digest around every pass.
async function localDigest(model, signal) {
  const timeout = AbortSignal.timeout(10000)
  const res = await fetch(OLLAMA_URL + '/api/tags', {
    redirect: 'error',
    credentials: 'omit',
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  })
  if (!res.ok) bad('Cannot check local model revision.')
  const list = (await res.json()).models
  const target = list.find((row) => row.name === model || row.name === model + ':latest')
  if (!target || !/^[a-f0-9]{64}$/i.test(target.digest))
    bad('A locally installed model with a digest is required.')
  return target.digest
}

export async function benchmarkOllama({
  job,
  model,
  field = 'instruction',
  signal,
  expectedDigest,
  onProgress,
}) {
  const adapter = ollamaRoute(model)
  const snapshot = structuredClone(job)
  const projection = projectReplay(snapshot)
  const revision = await localDigest(model, signal)
  if (expectedDigest !== undefined && revision !== expectedDigest)
    bad('Installed model differs from expected revision.')
  const check = async (signal) => {
    if ((await localDigest(model, signal)) !== revision)
      bad('Local model revision changed. Rerun The Please Test.')
  }
  let first
  const report = await runPleaseTest({
    projection,
    field,
    labels: snapshot.cases.map((c) => c.label),
    model,
    provider: adapter.provider,
    revision,
    signal,
    onProgress,
    evaluate: async (batch) => {
      await check(signal)
      const result = await routeInference({
        job: { ...batch, allowedFields: batch.fields },
        routes: [adapter],
        signal,
        timeoutMs: 1800000,
      })
      await check(signal)
      first ??= result.meta
      return batch.cases.map((row) => result.decisions[row.id])
    },
  })
  const { correct, caseCount } = report.metrics
  const corrected = snapshot.cases.filter(
    (row, i) =>
      typeof row.baseline === 'boolean' &&
      row.baseline !== row.label &&
      report.passes[0][i] === row.label
  ).length
  const history = [{ correct, caseCount, corrected, costUsd: 0, elapsedMs: first?.elapsedMs }]
  const route = {
    ...adapter,
    history,
    revision,
    stability: { ...report.metrics },
    async run(request, context) {
      await check(context.signal)
      const out = await adapter.run(request, context)
      await check(context.signal)
      return out
    },
  }
  return { route, report }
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
  const snapshot = structuredClone(job)
  const projection = projectReplay(snapshot)
  const list = routes.map((r) => ({ ...r, stability: structuredClone(r.stability) }))
  const ranking = rankRoutes(list, options)
  if (options.priority === 'stability') {
    const labels = snapshot.cases.map((row) => row.label)
    const first = list.find((r) => r.stability)
    if (first) {
      const expected = await datasetId(projection, labels, first.stability.field)
      for (const r of list) {
        const m = r.stability
        if (
          m &&
          (m.field !== first.stability.field ||
            !projection.fields.includes(m.field) ||
            m.caseCount !== labels.length ||
            labels.some((x) => typeof x !== 'boolean') ||
            m.dataset !== expected ||
            m.revision !== r.revision)
        )
          bad('Stale stability evidence. Rerun The Please Test.')
      }
    }
  }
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
