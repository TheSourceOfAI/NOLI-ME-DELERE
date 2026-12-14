import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { random, hash } from './common.mjs'
import { quote } from './orbio.mjs'
import { createIncognitoClient, createEvidenceCache } from '../runner/client.mjs'
import { classify } from '../runner/protocol.mjs'

const sample = {
  version: 1,
  provider: 'phala',
  model: 'qwen/qwen4-35b-a3b',
  maxTokens: 256,
  task: 'Is the user asking to withdraw liquidity?',
  fields: ['instruction'],
  cases: [{ id: 'demo-1', input: { instruction: 'collect fees' } }],
}
const maxEstimate = 0.000096
export async function probe({ call, clientFactory = createIncognitoClient, lifetime = 300000 } = {}) {
  const first = await quote(sample, call)
  if (first.calls !== 1 || first.estimatedUSD > maxEstimate)
    throw Error('Estimate exceeds the test allowance.')
  const nonce = random()
  const expires = Date.now() + lifetime
  let used = false,
    origin
  const server = createServer({ requestTimeout: 15000, headersTimeout: 8000 }, async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        Connection: 'close',
      })
      res.end(
        '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SOURCE · Orbio check</title><style>body{margin:10vh auto;padding:20px;max-width:490px;font:16px/1.55 monospace;color:black;background:white;overflow-wrap:anywhere}h1{border-top:8px solid;padding-top:8px;letter-spacing:.08em}input,button{font:inherit;border:2px solid;padding:12px;width:100%;box-sizing:border-box;margin:8px 0 16px}button{cursor:pointer;background:black;color:white}small{display:block}</style><h1>▟ SOURCE</h1>' +
          body +
          '</html>'
      )
    }
    const deny = () => reply(403, 'This request is invalid or expired.')
    if (
      'http://' + req.headers.host !== origin ||
      req.url !== '/' + nonce ||
      Date.now() >= expires ||
      used
    )
      return deny()
    if (req.method === 'GET')
      return reply(
        200,
        '<h2>One private inference</h2><p>Phala · qwen/qwen4-35b-a3b<br>256 output tokens maximum</p><p>Is the user asking to withdraw liquidity?<br><b>“collect fees”</b></p><p>Estimated cost <strong>$' +
          first.estimatedUSD.toFixed(8) +
          '</strong> · one call. Actual billing depends on tokens used.</p><form method="post" autocomplete="off"><label>Temporary Orbio API key<input type="password" name="key" required autocomplete="off" maxlength="1024"></label><button name="consent" value="once">Approve one paid call →</button></form><small>Local form · expires after five minutes. Your key goes to the local runner and Orbio only. No retries or ordinary model fallback. Revoke the key after this check.</small>'
      )
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded'
    )
      return deny()
    let key = ''
    try {
      let s = ''
      for await (const c of req) {
        s += c.toString()
        if (s.length > 4096) return deny()
      }
      const params = new URLSearchParams(s)
      key = params.get('key')?.trim() || ''
      if (
        used ||
        Date.now() >= expires ||
        params.get('consent') !== 'once' ||
        !/^[!-~]{1,1024}$/.test(key)
      )
        return deny()
      used = true
      clearTimeout(timer)
      const q = await quote(sample, call)
      if (
        q.calls !== 1 ||
        q.requestHash !== first.requestHash ||
        q.rates.some((r, i) => r !== first.rates[i]) ||
        q.estimatedUSD > first.estimatedUSD
      ) {
        return reply(409, 'The quote changed. No inference was requested.')
      }
      const client = clientFactory({
        apiKey: async () => key,
        timeoutMs: 120000,
        evidenceCache: createEvidenceCache(),
      })
      let fingerprint
      const result = await classify(sample, client, {
        signal: AbortSignal.timeout(125000),
        afterCase: ({ receiptId }) => {
          fingerprint = hash(receiptId)
        },
      })
      const correct = result.results[0].decision === false
      reply(
        200,
        '<h2>Private response received</h2><p>Predicted withdrawal · ' +
          (correct ? 'false (correct)' : 'true (unexpected)') +
          '</p><p>Receipt ID · SHA-256<br>' +
          fingerprint +
          '</p><p>The form is closed. Revoke the test key.</p>'
      )
    } catch {
      reply(502, 'No verified result. Check billing before any further attempt. Revoke the test key.')
    } finally {
      key = ''
      if (used) server.close()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  const timer = setTimeout(() => server.close(), lifetime)
  timer.unref()
  return {
    url: origin + '/' + nonce,
    closed: once(server, 'close'),
    close: () => {
      clearTimeout(timer)
      server.close()
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const form = await probe()
    console.log(
      'Open this private, one-use address on this computer within five minutes. Never share the URL.\n' +
        form.url
    )
    await form.closed
  } catch {
    console.error('Cannot confirm the current quote. No test started.')
    process.exitCode = 1
  }
}
