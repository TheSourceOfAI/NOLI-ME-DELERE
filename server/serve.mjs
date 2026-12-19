import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { marketAPI } from './api.mjs'
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
}
const port = Number(process.env.PORT || 4173)
export const server = createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:* https://api.orbio.so https://huggingface.co https://*.hf.co https://*.huggingface.co https://raw.githubusercontent.com; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
  )
  marketAPI(req, res, async () => {
    if (!['HEAD', 'GET'].includes(req.method)) return res.writeHead(405).end()
    const path = req.url.split('?')[0]
    const asset = path === '/' ? '/index.html' : path
    if (asset === '/noli-replay.mjs' || asset === '/noli-redact.py') {
      res.setHeader('Content-Disposition', 'attachment; filename="' + asset.slice(1) + '"')
    }
    if (
      !/^\/(?:assets\/[A-Za-z0-9_.-]+|noli-replay\.mjs|noli-redact\.py|favicon\.svg|index\.html)$/.test(
        asset
      )
    )
      return res.writeHead(404).end()
    try {
      const data = await readFile(new URL('../dist' + asset, import.meta.url))
      res
        .writeHead(200, {
          'Content-Type': mime[extname(asset)] || 'application/octet-stream',
          'Cache-Control': asset.startsWith('/assets/')
            ? 'public,max-age=31536000,immutable'
            : 'no-store',
        })
        .end(data)
    } catch {
      res.writeHead(404).end()
    }
  })
}).listen(port, process.env.HOST || '127.0.0.1', () =>
  console.log('NOLI ready at http://127.0.0.1:' + port)
)
