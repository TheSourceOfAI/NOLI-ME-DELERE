import { api, basic, check, httpsOrigin, integer, redact } from './common.mjs'
import { getMarket } from '../src/engine/markets.js'
import { history } from './solana.mjs'

function parse(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}
const boolean = (value) => (typeof value === 'boolean' ? value : null)
const candidate = (input, context, label = null, baseline = null) => ({
  input,
  context,
  label,
  baseline,
})
export function cleanFields(market, record) {
  const out = {}
  for (const f of market.fields) {
    if (!market.defaults.allowedFields.includes(f.name)) continue
    const v = record?.[f.name]
    if (
      (f.type === 'number' && Number.isFinite(v)) ||
      (f.type === 'true/false' && typeof v === 'boolean')
    )
      out[f.name] = v
    else if (f.type === 'text' && typeof v === 'string') out[f.name] = redact(v)
  }
  return out
}
export async function traces(params, env, request) {
  const { traceId } = params
  check(
    typeof traceId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(traceId),
    'Enter one Langfuse trace ID.'
  )
  const host = httpsOrigin(env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com')
  check(env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY, 'Set both Langfuse keys locally.')
  const headers = { Authorization: basic(env.LANGFUSE_PUBLIC_KEY, env.LANGFUSE_SECRET_KEY) }
  const labelName = env.LANGFUSE_DECISION_SCORE || 'source_expected'
  async function page(path, fields, extra = {}) {
    let cursor
    const data = []
    for (let i = 0; i < 4; i++) {
      const v = await request('Langfuse', host + '/api/public/' + path, {
        headers,
        query: { traceId, fields, limit: '100', ...extra, ...(cursor ? { cursor } : {}) },
      })
      check(Array.isArray(v?.data), 'Unexpected Langfuse response.')
      data.push(...v.data)
      cursor = v.meta?.cursor
      if (!cursor) return data
    }
    check(!cursor, 'Trace too large. Select a smaller trace.')
  }
  const [records, scores] = await Promise.all([
    page('v2/observations', 'core,basic,io'),
    page('v3/scores', 'subject', { name: labelName, dataType: 'BOOLEAN' }),
  ])
  const rows = []
  for (const item of records) {
    if (item.traceId !== traceId) continue
    const input = parse(item.input),
      output = parse(item.output)
    const baseline = boolean(output?.decision ?? output)
    const expected = scores.filter(
      (s) =>
        s.subject?.kind === 'observation' &&
        (s.subject.traceId == null || s.subject.traceId === traceId) &&
        s.subject.id === item.id &&
        s.name === labelName &&
        s.dataType === 'BOOLEAN'
    )
    const answers = new Set(expected.map((s) => boolean(s.value)))
    const label = answers.size === 1 ? [...answers][0] : null
    const fields = cleanFields(getMarket(params.marketId), input?.input ?? input)
    if (!Object.keys(fields).length) continue
    rows.push(
      candidate(
        fields,
        'Observation ' +
          (rows.length + 1) +
          (label === null
            ? ' · confirm expected decision'
            : ' · explicit ' + redact(labelName) + ' score'),
        label,
        baseline
      )
    )
  }
  return {
    rows,
    warnings: [
      'Only matching, structured inputs are shown. A score must represent the expected yes/no decision, not accuracy. Check all free text.',
    ],
  }
}
export function repoName(value) {
  check(
    typeof value === 'string' && /^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(value),
    'Use owner/repo.'
  )
  return value
}
function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    'User-Agent': 'noli-connect/1.3',
  }
}
async function github({ repo, pr }, env, request) {
  const base = 'https://api.github.com/repos/' + repoName(repo)
  const path = base + '/pulls/' + integer(pr, 'pull request number')
  const headers = githubHeaders(env.GITHUB_READ_TOKEN)
  const p = await request('GitHub', path, { headers })
  check(/^[a-f0-9]{40}$/.test(p.head?.sha), 'Missing PR commit.')
  const [files, checks] = await Promise.all([
    request('GitHub', path + '/files', { headers, query: { per_page: '100' } }),
    request('GitHub', base + '/commits/' + p.head.sha + '/check-runs', {
      headers,
      query: { per_page: '100', filter: 'latest' },
    }),
  ])
  check(Array.isArray(files) && Array.isArray(checks?.check_runs), 'Unexpected GitHub response.')
  const complete = files.length === p.changed_files
  const runs = checks.check_runs.filter((c) => !['NOLI review', 'SOURCE review'].includes(c.name))
  const input = {
    diff_summary: redact(p.title),
    lines_changed: p.additions + p.deletions,
    files_changed: p.changed_files,
  }
  if (complete) {
    input.touches_tests = files.some((f) => /(^|[/.])(__tests__|tests?|spec)([/.]|$)/i.test(f.filename))
    input.has_migration = files.some((f) => /(^|\/)migrations?\//i.test(f.filename))
  }
  if (runs.some((c) => ['failure', 'timed_out', 'action_required'].includes(c.conclusion)))
    input.ci_status = 'red'
  else if (
    runs.length &&
    runs.every((c) => c.conclusion === 'success') &&
    checks.total_count === checks.check_runs.length
  )
    input.ci_status = 'green'
  return {
    rows: [
      candidate(input, 'PR #' + pr + ' · ' + p.head.sha.slice(0, 10) + ' · ' + runs.length + ' checks'),
    ],
    warnings: [
      'PR title and aggregate metadata only. Fill the agent and reviewed decisions.' +
        (!complete ? ' File list incomplete. Test and migration flags omitted.' : ''),
    ],
  }
}
// Explicit CLI action only. A separate, short-lived app installation token has write access.
export async function publishCheck({ repo, sha, summary }, env, request = api()) {
  check(
    env.GITHUB_CHECKS_TOKEN && env.GITHUB_CHECKS_REPO === repoName(repo),
    'Configure the exact destination and a Checks write token.'
  )
  check(/^[a-f0-9]{40}$/.test(sha), 'Expected a full commit SHA.')
  check(
    [summary.cases, summary.fixes, summary.regressions].every((n) => Number.isSafeInteger(n) && n >= 0),
    'Invalid totals.'
  )
  const output = {
    title: 'NOLI · buyer-reported review',
    summary:
      summary.cases +
      ' cases · ' +
      summary.fixes +
      ' corrections · ' +
      summary.regressions +
      ' new errors. Advisory only.',
  }
  const r = await request('GitHub Checks', 'https://api.github.com/repos/' + repo + '/check-runs', {
    headers: githubHeaders(env.GITHUB_CHECKS_TOKEN),
    body: { name: 'NOLI review', head_sha: sha, status: 'completed', conclusion: 'neutral', output },
  })
  check(
    r?.head_sha === sha && Number.isSafeInteger(r.id),
    'Check response did not match the selected commit.'
  )
  return { id: r.id, sha }
}
async function zendesk({ ticket }, env, request) {
  const domain = env.ZENDESK_SUBDOMAIN
  check(
    domain && /^[a-z0-9][a-z0-9-]{0,61}$/.test(domain) && env.ZENDESK_EMAIL && env.ZENDESK_API_TOKEN,
    'Configure the Zendesk subdomain, email and API token.'
  )
  const base = 'https://' + domain + '.zendesk.com/api/v2/tickets/' + integer(ticket, 'ticket ID')
  const headers = { Authorization: basic(env.ZENDESK_EMAIL + '/token', env.ZENDESK_API_TOKEN) }
  const [t, a] = await Promise.all([
    request('Zendesk', base + '.json', { headers }),
    request('Zendesk', base + '/audits.json', { headers, query: { per_page: '100' } }),
  ])
  check(t.ticket?.id === ticket && Array.isArray(a.audits), 'Unexpected ticket response.')
  const fields = new Map(t.ticket.custom_fields?.map((f) => [String(f.id), f.value]) ?? [])
  const mapping = JSON.parse(env.ZENDESK_FIELDS || '{}')
  const input = {}
  for (const f of getMarket('refund-exceptions').fields) {
    if (f.name === 'customer_message') continue
    const v = fields.get(String(mapping[f.name]))
    if (v == null) continue
    if (f.type === 'number' && /^-?\d+(\.\d+)?$/.test(String(v))) input[f.name] = Number(v)
    if (f.type === 'true/false' && [true, false, 'true', 'false'].includes(v))
      input[f.name] = String(v) === 'true'
    if (f.type === 'text') input[f.name] = redact(v)
  }
  const decision = (k) => {
    const v = fields.get(String(mapping[k]))
    return v === 'true' ? true : v === 'false' ? false : boolean(v)
  }
  const changes = a.audits
    .flatMap((x) => x.events ?? [])
    .filter((e) => e.type === 'Change' && e.field_name === 'status').length
  return {
    rows: [
      candidate(
        input,
        'Ticket ' + ticket + ' · ' + changes + ' status changes in ' + a.audits.length + ' audits',
        decision('label'),
        decision('baseline')
      ),
    ],
    warnings: [
      'Only mapped custom fields are included. Confirm the values available before the decision. Comments and identities are excluded.',
    ],
  }
}

export async function importRows(params, env, request = api()) {
  const market = getMarket(params.marketId)
  check(market, 'Select an existing market.')
  const driver = { langfuse: traces, github: github, zendesk: zendesk, helius: history }[
    params.provider
  ]
  check(
    Object.hasOwn({ langfuse: 1, github: 1, zendesk: 1, helius: 1 }, params.provider),
    'Unsupported service.'
  )
  check(
    params.provider === 'langfuse' ||
      { github: 'code-regression-review', zendesk: 'refund-exceptions', helius: 'meteora-lp-intent' }[
        params.provider
      ] === market.id,
    'Wrong market for this source.'
  )
  const { rows, warnings } = await driver(params, env, request)
  return {
    rows: rows.map((item, i) => ({
      ...item,
      id: 'draft-' + (i + 1),
      input: cleanFields(market, item.input),
    })),
    warnings,
  }
}
