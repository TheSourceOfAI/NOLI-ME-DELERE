import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }
const cwd = await mkdtemp(join(tmpdir(), 'noli-consumer-'))
try {
  await writeFile(join(cwd, 'package.json'), '{"type":"module","private":true}')
  execFileSync(
    'npm',
    [
      'install',
      '--no-audit',
      '--no-fund',
      '--ignore-scripts',
      resolve('dist/noli-sdk-' + pkg.version + '.tgz'),
    ],
    { cwd, stdio: 'inherit' }
  )
  await writeFile(
    join(cwd, 'smoke.mjs'),
    `
import assert from 'node:assert/strict'
import {createNoli, rulesRoute, rankRoutes} from '@noli/sdk'
import {MARKETS,starterEntries} from '@noli/sdk/markets'
import {meteoraHoldout} from '@noli/sdk/stability'
const m=MARKETS[0]
const noli=createNoli()
const candidate=rulesRoute({entry:starterEntries(m)[0],config:m.defaults})
assert.equal(rankRoutes([candidate])[0].reason,null)
const response=await noli.routeInference({job:{task:m.task,cases:m.cases,fields:m.defaults.allowedFields,allowedFields:m.defaults.allowedFields},routes:[candidate]})
assert.equal(Object.keys(response.decisions).length,13)
const job={task:m.task,cases:m.cases,fields:m.defaults.allowedFields,allowedFields:m.defaults.allowedFields}
const {route,report}=await noli.benchmarkRules({job,entry:starterEntries(m)[0],config:m.defaults})
assert.equal(report.passes.length,4)
assert.equal(meteoraHoldout().length,12)
const stable=await noli.routeInference({job,routes:[route],policy:{priority:'stability'}})
assert.equal(stable.id,route.id)
console.log('Clean consumer verified 13 decisions and stability routing')
`
  )
  execFileSync(process.execPath, ['smoke.mjs'], { cwd, stdio: 'inherit' })
} finally {
  await rm(cwd, { recursive: true, force: true })
}
