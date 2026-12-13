import { readFile, writeFile } from 'node:fs/promises'
import { config, publicError, check } from './common.mjs'
import { publishCheck, importRows } from './imports.mjs'
import { watch, pools, pool } from './solana.mjs'
import { attest, verifyProof } from './attest.mjs'
import { reproduceReport } from '../src/engine/scoring.js'
import { paymentQuote } from './payments.mjs'
import { createInterface } from 'node:readline/promises'
const env = config(),
  [op, a, b, c] = process.argv.slice(2)
const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
const show = (o) => console.log(JSON.stringify(o, null, 2))
const confirm = async (question) => {
  check(process.stdin.isTTY, 'Interactive confirmation required.')
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    check((await terminal.question(question + ' Type YES to continue. ')) === 'YES', 'Cancelled.')
  } finally {
    terminal.close()
  }
}
try {
  switch (op) {
    case 'pools':
      show(a ? await pool(a) : await pools())
      break
    case 'watch': {
      const close = watch(
        a,
        env,
        (row) => console.log(JSON.stringify(row)),
        (err) => {
          if (err) {
            console.error(publicError(err))
            process.exitCode = 1
          }
        }
      )
      process.once('SIGINT', close)
      process.once('SIGTERM', close)
      break
    }
    case 'import':
      show(await importRows(await json(a), env))
      break
    case 'price':
      show(await paymentQuote(env))
      break
    case 'verify':
      show(await verifyProof(await json(a), env))
      break
    case 'attest': {
      const job = await json(a)
      check(b && job.cases && job.entries, 'Usage: attest job.json receipt.json')
      await confirm(
        'Release projected inputs, answers, baseline and owned rules to the pinned Phala evaluator?'
      )
      await writeFile(b, JSON.stringify(await attest(job, env)), { mode: 0o600, flag: 'wx' })
      break
    }
    case 'check': {
      const report = await json(a)
      const replay = await reproduceReport(report)
      check(
        replay.ok && report.market.id === 'code-regression-review',
        'Choose a replayable code review report.'
      )
      const result = replay.result
      const best = result.entries.find((x) => x.id === result.winnerId)
      check(best, 'No winning review to post.')
      const summary = { cases: result.caseCount, fixes: best.fixes, regressions: best.regressions }
      show({ repo: b, commit: c, summary })
      await confirm('Publish only these totals as a neutral GitHub check?')
      show(await publishCheck({ repo: b, sha: c, summary }, env))
      break
    }
    default:
      console.log(
        'SOURCE | node connect/cli.mjs pools [address] | watch WALLET | import params.json | price | attest job.json receipt.json | verify receipt.json | check report.json owner/repo SHA'
      )
  }
} catch (e) {
  console.error(publicError(e))
  process.exitCode = 1
}
