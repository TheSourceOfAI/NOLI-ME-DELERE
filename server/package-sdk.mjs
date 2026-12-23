// Copy only runtime modules. Do not package a working tree, credentials, test data or receipts.
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, copyFile, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
const temp = await mkdtemp(join(tmpdir(), 'noli-pack-'))
const read = async (path) => JSON.parse(await readFile(resolve(root, path), 'utf8'))
const { version } = await read('package.json')
const deps = {
  ...(await read('connect/package-lock.json')).packages,
  ...(await read('runner/package-lock.json')).packages,
}
const required = [
  '@noble/post-quantum',
  '@phala/dcap-qvl',
  '@orbiodotso/incognito',
  '@x402/core',
  '@x402/fetch',
  '@x402/svm',
  '@solana/kit',
  'ws',
  'bs58',
]
const dependencies = Object.fromEntries(
  required.map((name) => [name, deps['node_modules/' + name].version])
)
const manifest = {
  name: '@noli/sdk',
  version,
  type: 'module',
  license: 'MIT',
  engines: { node: '>=24.22.1' },
  description: 'Private inference routing, Replay and specialist evaluation for NOLI',
  exports: {
    '.': './sdk/index.mjs',
    './markets': './src/engine/markets.js',
    './stability': { types: './src/engine/stability.d.ts', default: './src/engine/stability.js' },
    './routing': { types: './src/engine/routing.d.ts', default: './src/engine/routing.js' },
  },
  dependencies,
}
try {
  const files = [
    'LICENSE',
    'sdk/index.mjs',
    'sdk/router.mjs',
    'src/engine/routing.d.ts',
    ...['stability', 'replay', 'protocol', 'rules', 'redact', 'scoring'].map(
      (n) => 'src/engine/' + n + '.d.ts'
    ),
    'src/engine/stability.js',
    'sdk/exchange.mjs',
    'public/noli-replay.mjs',
    'runner/protocol.mjs',
    'runner/client.mjs',
    ...['attest', 'common', 'imports', 'orbio', 'payments', 'solana'].map(
      (n) => 'connect/' + n + '.mjs'
    ),
    ...['markets', 'protocol', 'redact', 'replay', 'routing', 'rules', 'scoring'].map(
      (n) => 'src/engine/' + n + '.js'
    ),
  ]
  for (const f of files) {
    await mkdir(dirname(join(temp, f)), { recursive: true })
    await copyFile(resolve(root, f), join(temp, f))
  }
  await copyFile(join(root, 'sdk/README.md'), join(temp, 'README.md'))
  await writeFile(join(temp, 'package.json'), JSON.stringify(manifest, null, 2))
  const dest = resolve(root, 'dist')
  await mkdir(dest, { recursive: true })
  execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', dest], {
    cwd: temp,
    stdio: 'inherit',
  })
} finally {
  await rm(temp, { recursive: true, force: true })
}
