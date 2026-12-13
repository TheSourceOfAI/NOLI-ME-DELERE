import { createServer } from 'node:http'
import { generateKeyPairSync, sign } from 'node:crypto'
import { DstackClientV0 } from '@phala/dstack-sdk'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { binding, projection, commitment, summary, enc, dec, seal, unseal, signed } from './attest.mjs'
import { readBody, check } from './common.mjs'
import { pathToFileURL } from 'node:url'
export function evaluator(provider) {
  const sessions = new Map()
  async function keys({ nonce }) {
    check(/^[a-f0-9]{64}$/.test(nonce) && sessions.size < 32 && !sessions.has(nonce))
    const { publicKey, secretKey } = ml_kem768.keygen()
    const { publicKey: pub, privateKey } = generateKeyPairSync('ed25519')
    const info = {
      nonce,
      kem: enc(publicKey),
      signer: enc(pub.export({ type: 'spki', format: 'der' })),
    }
    const remove = () => {
      sessions.delete(nonce)
      secretKey.fill(0)
    }
    const expiry = setTimeout(remove, 120000)
    expiry.unref()
    const state = { secretKey, privateKey, expiry, ready: false }
    sessions.set(nonce, state)
    try {
      const result = await provider.getQuote(binding(info))
      state.ready = true
      return { ...info, quote: result.quote.replace(/^0x/, '') }
    } catch (e) {
      clearTimeout(expiry)
      remove()
      throw e
    }
  }
  function score({ nonce, kem, box }) {
    const active = sessions.get(nonce)
    check(active?.ready)
    sessions.delete(nonce)
    clearTimeout(active.expiry)
    let ss
    try {
      ss = ml_kem768.decapsulate(dec(kem), active.secretKey)
      const payload = unseal(box, ss, nonce, 'input')
      const job = projection(payload.job)
      check(/^[a-f0-9]{64}$/.test(payload.salt))
      const receipt = summary(job),
        digest = commitment(payload.salt, job)
      const signature = enc(sign(null, signed({ nonce, digest, receipt }), active.privateKey))
      return { box: seal({ receipt, digest, signature }, ss, nonce, 'output') }
    } finally {
      active.secretKey.fill(0)
      ss?.fill(0)
    }
  }
  return { keys, score }
}
export function worker(provider = new DstackClientV0('/var/run/dstack.sock')) {
  const engine = evaluator(provider)
  return createServer({ requestTimeout: 15000, headersTimeout: 8000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json')
    try {
      check(req.method === 'POST' && req.headers['content-type'] === 'application/json')
      check(req.url === '/v1/keys' || req.url === '/v1/score')
      const payload = await readBody(req, req.url === '/v1/keys' ? 200 : 2300000)
      const out = req.url === '/v1/keys' ? await engine.keys(payload) : engine.score(payload)
      res.end(JSON.stringify(out))
    } catch {
      res.writeHead(400).end('{"error":"Evaluation refused."}')
    }
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  worker().listen(8080, '0.0.0.0')
