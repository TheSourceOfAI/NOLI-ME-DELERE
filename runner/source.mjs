#!/usr/bin/env node
import { open, mkdir, writeFile } from 'node:fs/promises'
import { listenOnce } from './link.mjs'
import { join } from 'node:path'
import { stdin, stderr } from 'node:process'
import { createInterface } from 'node:readline/promises'
import {
  createEvidenceCache,
  createIncognitoClient,
  DEFAULT_BASE_URL,
  IncognitoError,
} from '@orbiodotso/incognito'
import { classify, digest, estimate, RequestError, validate } from './protocol.mjs'

const aborter = new AbortController()
process.once('SIGINT', () => aborter.abort())
process.once('SIGTERM', () => aborter.abort())
const { signal } = aborter
const usage = `SOURCE · private inference
  node runner/source.mjs doctor [provider] [model]
  node runner/source.mjs link https://app.example.org
  node runner/source.mjs quote request.json
  node runner/source.mjs run request.json result.json
  node runner/source.mjs run request.json result.json --approve-hash <sha256>

Use Node 22.15+ and npm ci --prefix runner. Supply your own ORBIO_API_KEY only
through the local process environment. A run may spend your Orbio balance.
Quote and doctor do not generate responses. No ordinary model fallback.`

async function loadRequest(path) {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 2_000_000)
      throw new RequestError('Choose a JSON file under 2 MB.')
    let data
    try {
      data = JSON.parse(await file.readFile('utf8'))
    } catch {
      throw new RequestError('Cannot parse request JSON.')
    }
    return validate(data)
  } finally {
    await file.close()
  }
}

function client() {
  return createIncognitoClient({
    apiKey: () => Promise.resolve(process.env.ORBIO_API_KEY ?? ''),
    evidenceCache: createEvidenceCache(),
    timeoutMs: 120000,
  })
}

async function main(args) {
  if (!args.length || args[0] === '--help') return console.log(usage)
  const [command, source, dest, flag, approval] = args
  if (command === 'doctor' && args.length <= 3) {
    if (source === 'orbio-private' && !process.env.ORBIO_API_KEY?.trim())
      throw new RequestError(
        'Orbio-hosted evidence needs an authenticated relay. Set ORBIO_API_KEY in your local terminal.'
      )
    const check = await client().doctor({ provider: source ?? 'phala', model: dest, signal })
    console.log(
      JSON.stringify(
        {
          provider: check.provider,
          expiresAt: check.expiresAt,
          checks: check.checks,
          scope: check.scope,
        },
        null,
        2
      )
    )
    return
  }
  if (command === 'link' && args.length === 2) {
    if (!stdin.isTTY) throw new RequestError('Use an interactive terminal for linking.')
    if (!process.env.ORBIO_API_KEY?.trim())
      throw new RequestError('Set ORBIO_API_KEY in your local environment first.')
    const link = await listenOnce({
      origin: source,
      signal,
      handle: async (request, abort) => {
        try {
          const output = 'result-' + digest(request).slice(0, 12) + '-' + Date.now() + '.json'
          return await execute(request, output, null, abort)
        } catch (err) {
          report(err)
          throw err
        }
      },
    })
    console.log('One job from ' + link.origin + ' only. Link expires in five minutes.')
    console.log('Paste this temporary link code into the Orbio panel: ' + link.code)
    console.log('Keep this terminal open for confirmation. Never share the code.')
    await link.closed
    return
  }
  if (!(
    (command === 'quote' && args.length === 2) ||
    (command === 'run' && (args.length === 3 || (args.length === 5 && flag === '--approve-hash')))
  ))
    throw new RequestError(usage)
  const req = await loadRequest(source)
  await execute(req, dest, approval, signal, command === 'quote')
}

async function execute(req, dest, approval, signal, quoteOnly = false) {
  const hash = digest(req)
  if (approval && hash !== approval) throw new RequestError('Approval is for a different request.')
  const response = await fetch(DEFAULT_BASE_URL + '/incognito/models', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    redirect: 'error',
    cache: 'no-store',
  })
  if (!response.ok) throw new RequestError('Cannot check current rates. No jobs started.')
  const quote = estimate(req, await response.json())
  console.log(
    JSON.stringify(
      { provider: req.provider, model: req.model, fields: req.fields, requestHash: hash, ...quote },
      null,
      2
    )
  )
  console.log(
    'Estimate uses four input bytes per token and the full output allowance. Actual billing may vary.'
  )
  if (quoteOnly) return
  if (!process.env.ORBIO_API_KEY?.trim())
    throw new RequestError('Set ORBIO_API_KEY in your local environment first.')
  if (!approval) {
    if (!stdin.isTTY)
      throw new RequestError('Review the quote and approve its exact request hash for unattended runs.')
    const tty = createInterface({ input: stdin, output: stderr })
    try {
      const answer = await tty.question(
        'Check the request hash against your browser. Use your Orbio balance for this job? Type RUN to consent. ',
        { signal }
      )
      if (answer.trim() !== 'RUN') throw new RequestError('Cancelled before inference.')
    } finally {
      tty.close()
    }
  }
  // Never overwrite an existing result. Keep partial receipts after errors so operators can reconcile charges.
  const target = await open(dest, 'wx', 0o600)
  const evidenceDir = dest + '.receipts'
  try {
    await mkdir(evidenceDir, { mode: 0o700 })
    const result = await classify(req, client(), {
      signal,
      afterCase: async (entry) => {
        const path = join(evidenceDir, String(entry.index).padStart(4, '0') + '.json')
        await writeFile(path, JSON.stringify(entry), { mode: 0o600, flag: 'wx' })
        stderr.write('Verified receipt ' + entry.index + ' of ' + quote.calls + '\n')
      },
    })
    await target.writeFile(JSON.stringify(result, null, 2) + '\n')
    console.log('Complete. Keep the result and receipts private. Output: ' + dest)
    return result
  } finally {
    await target.close()
  }
}

function report(err) {
  if (err instanceof RequestError) console.error(err.message)
  else if (err instanceof IncognitoError) console.error('Incognito stopped:', err.code)
  else if (err.code === 'EEXIST')
    console.error('Choose a new output filename. Existing results are never replaced.')
  else if (err.code === 'ENOENT') console.error('Check the input file and output directory.')
  else console.error('Stopped. Check the connection, access and output directory.')
  console.error('If a run started, reconcile charges and saved receipts before any retry.')
  process.exitCode = 1
}

main(process.argv.slice(2)).catch(report)
