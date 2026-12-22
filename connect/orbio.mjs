import { randomBytes, createHash } from 'node:crypto'
import { check, random, api, Notice } from './common.mjs'
import { estimate, validate, digest, classify } from '../runner/protocol.mjs'
import { createIncognitoClient, createEvidenceCache } from '../runner/client.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

const issuer = 'https://www.orbio.so'
export const gateway = 'https://api.orbio.so/api/v1'
export function orbio(env, callback, request = api()) {
  let pending, token, refreshing
  const client_id = env.ORBIO_CLIENT_ID
  const pkce = () => randomBytes(48).toString('base64url')
  function authorize() {
    check(client_id, 'Set ORBIO_CLIENT_ID for a registered public Orbio app.')
    const verifier = pkce()
    pending = { state: random(), verifier, expires: Date.now() + 300000 }
    const url = new URL(issuer + '/oauth/authorize')
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id,
      redirect_uri: callback,
      scope: 'balance inference',
      state: pending.state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })
    return { url: url.href }
  }
  async function exchange(params) {
    const json = await request('Orbio OAuth', issuer + '/api/oauth/token', {
      body: new URLSearchParams({ client_id, ...params }),
    })
    check(
      typeof json?.access_token === 'string' &&
        json.access_token &&
        json.token_type?.toLowerCase() === 'bearer' &&
        Number(json.expires_in) > 0,
      'Invalid Orbio token response.'
    )
    token = {
      access: json.access_token,
      refresh: json.refresh_token,
      expires: Date.now() + json.expires_in * 1000,
    }
  }
  async function complete(params) {
    check(
      pending &&
        pending.expires > Date.now() &&
        params.get('state') === pending.state &&
        params.get('iss') === issuer,
      'Invalid or expired OAuth response.'
    )
    const p = pending
    pending = null
    check(params.get('code') && !params.has('error'), 'Sign-in cancelled.')
    await exchange({
      grant_type: 'authorization_code',
      code: params.get('code'),
      code_verifier: p.verifier,
      redirect_uri: callback,
    })
  }
  async function key() {
    if (!token) {
      check(env.ORBIO_API_KEY, 'Connect Orbio in the panel or set ORBIO_API_KEY locally.')
      return env.ORBIO_API_KEY
    }
    if (token.expires < Date.now() + 45000) {
      check(token.refresh, 'Sign in to Orbio again.')
      refreshing ??= exchange({ grant_type: 'refresh_token', refresh_token: token.refresh })
        .catch((err) => {
          token = null
          throw err
        })
        .finally(() => {
          refreshing = null
        })
      await refreshing
    }
    return token.access
  }
  async function revoke() {
    const old = token
    pending = null
    token = null
    if (old?.refresh) {
      const r = await fetch(issuer + '/api/oauth/revoke', {
        method: 'POST',
        body: new URLSearchParams({ token: old.refresh, client_id }),
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      })
      check(r.ok, 'Check connected apps in Orbio to finish revoking access.')
    }
    return { disconnected: true }
  }
  async function balance() {
    const r = await request('Orbio', gateway + '/key', {
      headers: { Authorization: 'Bearer ' + (await key()) },
    })
    check(
      r?.balance?.available != null && Number.isFinite(Number(r.balance.available)),
      'Missing balance.'
    )
    return {
      available: String(r.balance.available),
      currency: r.balance.currency ?? 'USD',
      feeBps: r.app?.fee_bps ?? null,
    }
  }
  return {
    authorize,
    complete,
    key,
    balance,
    revoke,
    active: () => Boolean(token || env.ORBIO_API_KEY),
  }
}

export async function quote(request, call = api()) {
  validate(request)
  return {
    requestHash: digest(request),
    ...estimate(request, await call('Orbio', gateway + '/incognito/models')),
  }
}
export async function infer(
  request,
  { authorize, auth, signal, env, call = api(), clientFactory = createIncognitoClient, store = true }
) {
  const req = validate(structuredClone(request))
  const q = await quote(req, call)
  check(auth.active(), 'Connect an Orbio account first.')
  check(await authorize(q, req), 'Cancelled before using your Orbio balance.')
  const dir = join(
    env.NOLI_RECEIPTS || env.SOURCE_RECEIPTS || join(homedir(), '.noli', 'receipts'),
    q.requestHash + '-' + random(6)
  )
  if (store) await mkdir(dir, { recursive: true, mode: 0o700 })
  const client = clientFactory({
    apiKey: auth.key,
    evidenceCache: createEvidenceCache(),
    timeoutMs: 120000,
  })
  try {
    return await classify(req, client, {
      signal,
      afterCase: async (entry) => {
        if (store)
          await writeFile(join(dir, String(entry.index) + '.json'), JSON.stringify(entry), {
            flag: 'wx',
            mode: 0o600,
          })
      },
    })
  } catch {
    throw new Notice('Private inference stopped. Check receipts and charges before any retry.')
  }
}

// Return only the public fields used by the route picker. Never send credentials.
export async function catalogue(call = api()) {
  const listing = await call('Orbio', gateway + '/incognito/models')
  const data = []
  const seen = new Set()
  const rate = (x) =>
    ['string', 'number'].includes(typeof x) && String(x).trim() && Number.isFinite(+x) && +x >= 0
  for (const m of Array.isArray(listing?.data) ? listing.data : []) {
    if (
      !['phala', 'near', 'orbio-private'].includes(m?.provider) ||
      typeof m.id !== 'string' ||
      !/^[\w./:-]{1,160}$/.test(m.id) ||
      !Number.isSafeInteger(m.maxOutput) ||
      m.maxOutput < 256 ||
      !Number.isSafeInteger(m.context) ||
      m.context < 1 ||
      !rate(m.pricing?.prompt) ||
      !rate(m.pricing?.completion)
    )
      continue
    const id = m.provider + ':' + m.id
    if (seen.has(id)) continue
    seen.add(id)
    data.push({
      provider: m.provider,
      id: m.id,
      context: m.context,
      maxOutput: m.maxOutput,
      pricing: { prompt: String(m.pricing.prompt), completion: String(m.pricing.completion) },
      uncensored: m.uncensored === true,
    })
  }
  check(data.length, 'No usable private routes. Retry the catalogue.')
  return { data }
}
