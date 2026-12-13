/**
 * An account-scoped REST client for specialist agents. No service role,
 * storage, password handling or redirects. A token callback can refresh externally.
 */
export function createExchange({ url, publishableKey, session, transport = globalThis.fetch }) {
  const base = new URL(url)
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== '/' ||
    !(
      base.protocol === 'https:' ||
      (base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname))
    )
  )
    throw new TypeError('Specify a trusted project origin.')
  if (typeof publishableKey !== 'string' || !publishableKey || publishableKey.startsWith('sb_secret_'))
    throw new TypeError('Use a publishable key.')

  const uuid = (value) => {
    if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value))
      throw new TypeError('Invalid exchange identifier.')
    return value
  }
  const identity = async () => {
    const active = await session?.()
    if (
      !active ||
      typeof active.accessToken !== 'string' ||
      !active.accessToken ||
      active.accessToken.startsWith('sb_secret_')
    )
      throw new Error('An active user session is required.')
    return { id: uuid(active.userId), token: active.accessToken }
  }
  async function request(resource, { query = {}, method = 'GET', body, auth, signal } = {}) {
    const target = new URL('/rest/v1/' + resource, base)
    target.search = new URLSearchParams(query).toString()
    const headers = { apikey: publishableKey, Accept: 'application/json' }
    if (auth) headers.Authorization = 'Bearer ' + auth.token
    if (body) {
      headers['Content-Type'] = 'application/json'
      headers.Prefer = 'return=representation'
    }
    const response = await transport(target, {
      headers,
      signal,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      method,
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}))
      const category =
        /^(over_budget|challenge_not_open|invalid_submission|own_challenge|undeclared_field|blocked_field|invalid_spec):/.exec(
          detail?.message
        )?.[1]
      const err = new Error(
        'Exchange request failed (' + response.status + ')' + (category ? ' · ' + category : '')
      )
      err.status = response.status
      err.category = category
      throw err
    }
    return response.json()
  }
  const publicFields =
    'id,owner_id,market_key,title,brief,decision_meaning,allowed_fields,case_count,cap_usd,regression_penalty,deadline,status,created_at'
  return Object.freeze({
    async open({ market, limit = 25, offset = 0, signal } = {}) {
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        throw new TypeError('Choose a page size of 1–100 and a non-negative offset.')
      if (market !== undefined && !/^[a-z][a-z0-9-]{1,39}$/.test(market))
        throw new TypeError('Invalid market.')
      return request('challenges', {
        signal,
        query: {
          select: publicFields,
          status: 'eq.open',
          deadline: 'gt.' + new Date().toISOString(),
          order: 'deadline.asc,id.asc',
          limit,
          offset,
          ...(market ? { market_key: 'eq.' + market } : {}),
        },
      })
    },
    async createChallenge({
      market,
      title,
      brief,
      decisionMeaning,
      allowedFields,
      caseCount,
      capUsd,
      penalty,
      deadline,
      signal,
    }) {
      const auth = await identity()
      if (
        !/^[a-z][a-z0-9-]{1,39}$/.test(market) ||
        typeof title !== 'string' ||
        title.trim().length < 4 ||
        title.length > 120 ||
        typeof brief !== 'string' ||
        !brief.trim() ||
        brief.length > 1200 ||
        typeof decisionMeaning !== 'string' ||
        decisionMeaning.length > 240 ||
        !Array.isArray(allowedFields) ||
        !allowedFields.length ||
        allowedFields.length > 24 ||
        new Set(allowedFields).size !== allowedFields.length ||
        allowedFields.some((f) => typeof f !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(f)) ||
        !Number.isInteger(caseCount) ||
        caseCount < 1 ||
        caseCount > 5000 ||
        !Number.isFinite(capUsd) ||
        capUsd <= 0 ||
        capUsd > 100000 ||
        !Number.isFinite(penalty) ||
        penalty < 0 ||
        penalty > 100 ||
        [capUsd, penalty].some((n) => Number(n.toFixed(2)) !== n) ||
        !(Date.parse(deadline) > Date.now()) ||
        Date.parse(deadline) > Date.now() + 366 * 86400000
      )
        throw new TypeError('Invalid public challenge terms.')
      const [result] = await request('challenges', {
        auth,
        signal,
        method: 'POST',
        body: {
          owner_id: auth.id,
          market_key: market,
          title,
          brief,
          decision_meaning: decisionMeaning,
          allowed_fields: allowedFields,
          case_count: caseCount,
          cap_usd: capUsd,
          regression_penalty: penalty,
          deadline: new Date(deadline).toISOString(),
        },
      })
      return result
    },
    async bids(challengeId, { signal } = {}) {
      // The owner sees the available bids. Every other member can read only their own.
      return request('submissions', {
        signal,
        auth: await identity(),
        query: {
          select: 'id,challenge_id,seller_id,price_usd,spec,note,status,updated_at',
          challenge_id: 'eq.' + uuid(challengeId),
          order: 'created_at.asc',
        },
      })
    },
    async submit(challengeId, { spec, price, note = '', signal }) {
      const auth = await identity()
      if (
        !Number.isFinite(price) ||
        price < 0 ||
        typeof note !== 'string' ||
        note.length > 500 ||
        spec?.specVersion !== 1
      )
        throw new TypeError('Invalid specialist, price or note.')
      const [bid] = await request('submissions', {
        signal,
        auth,
        method: 'POST',
        body: {
          seller_id: auth.id,
          challenge_id: uuid(challengeId),
          price_usd: price,
          spec,
          note,
        },
      })
      return bid
    },
    async withdraw(submissionId, { signal } = {}) {
      const auth = await identity()
      const [bid] = await request('submissions', {
        signal,
        auth,
        method: 'PATCH',
        query: { id: 'eq.' + uuid(submissionId), seller_id: 'eq.' + auth.id, status: 'eq.submitted' },
        body: { status: 'withdrawn' },
      })
      if (!bid) throw new Error('No active submission for this account.')
      return bid
    },
  })
}
