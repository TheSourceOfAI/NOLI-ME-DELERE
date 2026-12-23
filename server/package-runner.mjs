import { zipSync } from 'fflate'
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
export async function runnerBundle() {
  const entries = {}
  for (const f of [
    'source.mjs',
    'protocol.mjs',
    'link.mjs',
    'package.json',
    'package-lock.json',
    'README.md',
    'tests/link.test.mjs',
    'tests/protocol.test.mjs',
  ])
    entries['runner/' + f] = new Uint8Array(await readFile(new URL('../runner/' + f, import.meta.url)))
  return zipSync(entries, { level: 7, mtime: new Date('2024-01-01T00:00:00Z') })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await writeFile(new URL('../dist/NOLI-Runner.zip', import.meta.url), await runnerBundle())

export async function companionBundle() {
  const entries = {}
  const add = async (path) => {
    entries['NOLI/' + path] = new Uint8Array(await readFile(new URL('../' + path, import.meta.url)))
  }
  for (const path of [
    'sdk/index.mjs',
    'sdk/router.mjs',
    'public/noli-replay.mjs',
    'src/engine/redact.js',
    'src/engine/replay.js',
    'src/engine/routing.js',
    'src/engine/stability.js',
    'sdk/exchange.mjs',
    'sdk/README.md',
    'src/engine/markets.js',
    'src/engine/protocol.js',
    'src/engine/rules.js',
    'src/engine/scoring.js',
    'connect/README.md',
    'connect/.env.example',
    'connect/package.json',
    'connect/package-lock.json',
    'connect/worker.Dockerfile',
    'connect/tests/connect.test.mjs',
    'connect/tests/payment.test.mjs',
    'connect/tests/proof.test.mjs',
    ...[
      'attest',
      'bridge',
      'cli',
      'common',
      'imports',
      'mcp',
      'orbio',
      'probe',
      'payments',
      'seller',
      'solana',
      'start',
      'worker',
    ].map((x) => 'connect/' + x + '.mjs'),
    'runner/client.mjs',
    'runner/README.md',
    'runner/package.json',
    'runner/package-lock.json',
    'runner/source.mjs',
    'runner/protocol.mjs',
    'runner/link.mjs',
    'runner/tests/link.test.mjs',
    'runner/tests/protocol.test.mjs',
  ])
    await add(path)
  const { name, type, version, engines } = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8')
  )
  entries['NOLI/package.json'] = new TextEncoder().encode(
    JSON.stringify(
      {
        name,
        private: true,
        type,
        version,
        engines,
        scripts: {
          connect: 'node connect/start.mjs',
          mcp: 'node connect/mcp.mjs',
          test: 'node --test runner/tests/*.test.mjs connect/tests/*.test.mjs',
        },
      },
      null,
      2
    ) + '\n'
  )
  entries['NOLI/README.md'] = new TextEncoder().encode(
    '# NOLI Connect\n\n[Start here](connect/README.md) for pairing, provider settings and verification.\n\n[SDK and MCP](sdk/README.md) · [File runner](runner/README.md)\n'
  )
  entries['NOLI/.gitignore'] = new TextEncoder().encode(
    'node_modules/\n.env*\n!.env.example\n*.local\nprivate/\n*.receipts/\n*.key\n*.pem\n'
  )
  entries['NOLI/.dockerignore'] = new TextEncoder().encode(
    '**/node_modules\n**/.env*\n**/*.local\n**/private\n**/.git\n**/*.receipts\n'
  )
  return zipSync(entries, { level: 7, mtime: new Date('2024-01-01T00:00:00Z') })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await writeFile(new URL('../dist/NOLI-Companion.zip', import.meta.url), await companionBundle())
