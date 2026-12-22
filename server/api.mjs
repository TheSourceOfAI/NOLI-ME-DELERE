import { exchange } from './exchange.mjs'
import { readFile } from 'node:fs/promises'
const endpoint = 'https://api.orbio.so/api/v1/incognito/models'
export async function listModels(transport = fetch) {
  const response = await transport(endpoint, {
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
    cache: 'no-store',
  })
  if (!response.ok) throw Error('Private catalogue unavailable')
  const { data } = await response.json()
  return data
    .filter(
      (m) =>
        ['phala', 'near', 'orbio-private'].includes(m.provider) &&
        typeof m.id === 'string' &&
        /^[\w./:-]{1,160}$/.test(m.id) &&
        m.maxOutput >= 256 &&
        [m.pricing?.prompt, m.pricing?.completion].every(
          (v) => v != null && String(v).trim() !== '' && Number.isFinite(+v) && +v >= 0
        )
    )
    .map((m) => ({
      provider: m.provider,
      id: m.id,
      input: +m.pricing.prompt,
      output: +m.pricing.completion,
      context: Number(m.context),
      maxOutput: Number(m.maxOutput),
      uncensored: !!m.uncensored,
    }))
}
export async function marketAPI(req, res, next) {
  // Existing downloaded manuals still link to these two archives.
  if (req.url === '/SOURCE-Companion.zip' || req.url === '/SOURCE-Runner.zip')
    req.url = req.url.replace('SOURCE-', 'NOLI-')
  if (req.url === '/api/settlement')
    return (await import('./settlement-api.mjs')).settlementAPI(req, res)
  if (req.url.startsWith('/rest/') || req.url.startsWith('/auth/')) return exchange(req, res)
  if (!['/api/models', '/NOLI-Runner.zip', '/NOLI-Companion.zip'].includes(req.url)) return next()
  if (req.method !== 'GET') {
    res.writeHead(405).end()
    return
  }
  try {
    if (req.url === '/NOLI-Companion.zip') {
      const file =
        process.env.SOURCE_DEV === '1'
          ? await (await import('./package-runner.mjs')).companionBundle()
          : await readFile(new URL('../dist/NOLI-Companion.zip', import.meta.url))
      res
        .writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="NOLI-Companion.zip"',
        })
        .end(file)
      return
    }
    if (req.url === '/NOLI-Runner.zip') {
      const file =
        process.env.SOURCE_DEV === '1'
          ? await (await import('./package-runner.mjs')).runnerBundle()
          : await readFile(new URL('../dist/NOLI-Runner.zip', import.meta.url))
      res
        .writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="NOLI-Runner.zip"',
        })
        .end(file)
      return
    }
    const models = await listModels()
    if (!models.length) throw Error('No private routes')
    res
      .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60' })
      .end(JSON.stringify(models))
  } catch {
    res
      .writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ error: 'Temporarily unavailable' }))
  }
}
