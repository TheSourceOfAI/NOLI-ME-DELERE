// NOLI 1.4. Pure policy logic for the browser and Node SDK. Dollar values have six decimals.
const price = (value) =>
  Number.isFinite(value) && value >= 0 && value <= 1000000 && Math.round(value * 1e6) / 1e6 === value
const providers = new Set([
  'local-rules',
  'webllm',
  'ollama',
  'tinfoil',
  'near',
  'phala',
  'orbio-private',
])
const priorities = ['accuracy', 'latency', 'value']
const ratio = (x, y) => (y > 0 ? x / y : null)
const finite = (x) => Number.isFinite(x) && x >= 0

/** Aggregate observations for ONE model on comparable cases. A missing cost is not free. */
export function routeStats(samples = []) {
  let correct = 0,
    n = 0,
    cost = 0,
    fixes = 0,
    ms = 0,
    timed = 0,
    priced = true
  for (const s of samples) {
    if (
      ![s.correct, s.caseCount, s.corrected].every(Number.isSafeInteger) ||
      s.caseCount < 1 ||
      s.correct < 0 ||
      s.correct > s.caseCount ||
      s.corrected < 0 ||
      s.corrected > s.correct
    )
      throw new TypeError('Invalid route observation')
    correct += s.correct
    n += s.caseCount
    fixes += s.corrected
    if (finite(s.elapsedMs)) {
      ms += s.elapsedMs
      timed += s.caseCount
    }
    if (finite(s.costUsd)) cost += s.costUsd
    else priced = false
  }
  return {
    accuracy: ratio(correct, n),
    latency: ratio(ms, timed),
    value: priced ? ratio(cost, fixes) : null,
    observations: samples.length,
  }
}

// Stability is correct on the original, an identical control and BOTH wording edits.
// The old priorities never change order based on unrequested benchmark data.
function stableRate(r) {
  const m = r.stability
  if (m == null) return null
  const n = m.caseCount
  if (
    m.version !== '1.4.0' ||
    m.provider !== r.provider ||
    m.model !== r.model ||
    typeof m.revision !== 'string' ||
    !m.revision.trim() ||
    typeof m.field !== 'string' ||
    !m.field.trim() ||
    typeof m.dataset !== 'string' ||
    !/^[a-f0-9]{64}$/.test(m.dataset) ||
    !Number.isSafeInteger(n) ||
    n < 1 ||
    n > 1000 ||
    ![m.correct, m.repeatFlips, m.wordingFlips, m.stableCorrect].every(
      (x) => Number.isSafeInteger(x) && x >= 0
    ) ||
    m.correct > n ||
    m.stableCorrect > m.correct ||
    m.repeatFlips > n - m.stableCorrect ||
    m.wordingFlips > 2 * (n - m.stableCorrect) ||
    m.stableCorrect < m.correct - m.repeatFlips - m.wordingFlips
  )
    throw new TypeError('Invalid stability observation')
  return m.stableCorrect / n
}

/** Only trusted application adapters may define routes and their enforced whole-job maximums. */
export function rankRoutes(routes, policy = {}) {
  const { priority = 'accuracy', maxUsd = 0, privacy = 'device', requireAttestation = false } = policy
  if (
    (!priorities.includes(priority) && priority !== 'stability') ||
    !['device', 'private'].includes(privacy) ||
    !price(maxUsd) ||
    typeof requireAttestation !== 'boolean' ||
    !Array.isArray(routes)
  )
    throw new TypeError('Invalid routing policy')
  const ids = new Set()
  const datasets = new Set()
  const ranked = routes.map((r) => {
    if (
      typeof r.id !== 'string' ||
      !r.id.trim() ||
      ids.has(r.id) ||
      typeof r.model !== 'string' ||
      !r.model.trim()
    )
      throw new TypeError('Invalid or duplicate route')
    ids.add(r.id)
    const device = ['local-rules', 'webllm', 'ollama'].includes(r.provider)
    const stability = stableRate(r)
    let reason = !providers.has(r.provider)
      ? 'Unsupported provider'
      : privacy === 'device' && !device
        ? 'Off-device'
        : r.available !== true
          ? 'Unavailable'
          : requireAttestation && r.attested !== true
            ? 'Attestation required'
            : !price(r.capUsd)
              ? 'No hard price limit'
              : r.capUsd > maxUsd
                ? 'Over budget'
                : null
    if (!reason && priority === 'stability') {
      if (stability === null) reason = 'Test required'
      else if (stability === 0) reason = 'No stable correct cases'
      else datasets.add(r.stability.dataset)
    }
    return {
      stability,
      id: r.id,
      provider: r.provider,
      model: r.model,
      capUsd: r.capUsd,
      device,
      reason,
      ...routeStats(r.history),
    }
  })
  if (datasets.size > 1) throw new TypeError('Stability measurements use different datasets')
  const order = [priority, ...priorities.filter((p) => p !== priority)]
  return ranked.sort((a, b) => {
    if (!!a.reason !== !!b.reason) return a.reason ? 1 : -1
    for (const p of order) {
      if (a[p] === b[p]) continue
      if (a[p] === null || b[p] === null) return a[p] === null ? 1 : -1
      return p === 'accuracy' || p === 'stability' ? b[p] - a[p] : a[p] - b[p]
    }
    return a.capUsd - b.capUsd || Number(b.device) - Number(a.device) || (a.id < b.id ? -1 : 1)
  })
}
