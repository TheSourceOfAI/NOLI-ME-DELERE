import { config, publicError } from './common.mjs'
import { bridge } from './bridge.mjs'
import { createInterface } from 'node:readline/promises'
import { stdin, stderr } from 'node:process'
const authorize = async (q, req) => {
  if (!stdin.isTTY) return false
  const tty = createInterface({ input: stdin, output: stderr })
  try {
    console.log(
      JSON.stringify({ ...q, provider: req.provider, model: req.model, fields: req.fields }, null, 2)
    )
    const answer = await tty.question(
      'Review the digest and estimated USD cost. Provider charges may vary. Type RUN for this batch only. ',
      { signal: AbortSignal.timeout(90000) }
    )
    return answer === 'RUN'
  } finally {
    tty.close()
  }
}
try {
  const origin = process.argv[2] || 'http://127.0.0.1:4173'
  const link = await bridge({ env: config(), origin, authorize })
  console.log(
    'SOURCE Connect · ' +
      link.origin +
      '\nOnly pair with a page you trust to read your enabled sources.\nPaste into Connect → Pair: ' +
      link.code +
      '\nExpires ' +
      link.expiresAt +
      '. Control-C disconnects this device.'
  )
  process.once('SIGINT', link.close)
  process.once('SIGTERM', link.close)
  await link.closed
} catch (e) {
  console.error(
    e.code === 'EADDRINUSE' ? 'Port 4767 is busy. Stop the previous Connect process.' : publicError(e)
  )
  process.exitCode = 1
}
