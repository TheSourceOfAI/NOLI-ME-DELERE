// The Please Test. Only reviewed, neutral-id projections cross the evaluator boundary.
import { MAX_TOKENS } from './protocol.js'
import { projectReplay } from './replay.js'
import { canonicalJson, sha256Hex } from './scoring.js'

export const PLEASE_VERSION = '1.4.0'
export const PLEASE_SAMPLING = Object.freeze({ temperature: 0, seed: 0, max_tokens: 24 })

// Keep intent-changing edits (especially negations) in Adversary, out of this suite.
export function wordingPair(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 3950)
    throw new Error('Choose an approved text field with 1 to 3950 characters on every row.')
  const bare = text.replace(/^\s*please,?\s+(?=\S)/i, '')
  const polite = bare === text ? 'please ' + text : bare
  const synonyms = {
    exit: 'leave',
    withdraw: 'pull out',
    claim: 'collect',
    close: 'exit',
    collect: 'claim',
  }
  const verb = /^(exit|withdraw|claim|close|collect)\b/i.exec(bare)
  const alternate = verb ? bare.replace(verb[0], synonyms[verb[0].toLowerCase()]) : 'kindly ' + bare
  return [polite, alternate]
}

// Reserved synthetic validation cases. Neither these labels nor these results train the ranking.
export function meteoraHoldout() {
  return [
    ['exit my entire SOL-USDC position', 0, true],
    ['claim accrued trading fees and keep the position open', 0, false],
    ['withdraw a quarter of my LP position', 25, true],
    ['collect my fees without touching the principal', 0, false],
    ['close this position after harvesting fees', 0, true],
    ['harvest fees from both tokens only', 0, false],
    ['take out half my liquidity and claim fees', 50, true],
    ['remove accrued fees but keep my liquidity deposited', 0, false],
    ['rebalance by withdrawing and redepositing', 0, true],
    ['leave my deposit intact and harvest rewards', 0, false],
    ['withdraw the entire position now', 100, true],
    ['claim the USDC rewards only', 0, false],
  ].map(([instruction, requested_pct, label], i) => ({
    label,
    input: {
      instruction,
      requested_pct,
      unclaimed_fees_usd: 11 + i * 3,
      position_value_usd: 2100 + i * 40,
      in_range: i % 3 !== 0,
      bin_step: 10,
    },
  }))
}

export function pleasePlan({ projection, field }) {
  if (!projection?.fields?.includes(field)) throw new Error('Approve the wording field first.')
  const original = projectReplay({ ...projection, allowedFields: projection.fields })
  const pairs = original.cases.map((row) => wordingPair(row.input[field]))
  const edit = (n) => ({
    ...original,
    cases: original.cases.map(({ id, input }, i) => ({
      id,
      input: { ...input, [field]: pairs[i][n] },
    })),
  })
  return [original, structuredClone(original), edit(0), edit(1)]
}

export function scoreStability(labels, passes) {
  const caseCount = labels.length
  const valid = (xs) =>
    Array.isArray(xs) && xs.length === caseCount && Array.from(xs).every((x) => typeof x === 'boolean')
  if (
    !caseCount ||
    !valid(labels) ||
    !Array.isArray(passes) ||
    passes.length !== 4 ||
    !Array.from(passes).every(valid)
  )
    throw new Error('Expected four complete passes with one boolean per labelled case.')
  const [base, repeat, polite, alternate] = passes
  let correct = 0,
    repeatFlips = 0,
    wordingFlips = 0,
    stableCorrect = 0
  for (let i = 0; i < caseCount; i++) {
    const right = base[i] === labels[i]
    const noise = base[i] !== repeat[i]
    const flips = Number(base[i] !== polite[i]) + Number(base[i] !== alternate[i])
    if (right) correct++
    if (noise) repeatFlips++
    wordingFlips += flips
    if (right && !noise && !flips) stableCorrect++
  }
  return { caseCount, correct, repeatFlips, wordingFlips, stableCorrect }
}

export function datasetId(projection, labels, field) {
  return sha256Hex(canonicalJson({ version: PLEASE_VERSION, projection, labels, field }))
}

// Pass fresh projections, never the labels or the original case objects, to the local engine.
export async function runPleaseTest({
  projection,
  field,
  labels,
  provider,
  model,
  revision,
  evaluate,
  signal,
  onProgress,
}) {
  if (
    ![provider, model, revision].every((x) => typeof x === 'string' && x.trim()) ||
    typeof evaluate !== 'function'
  )
    throw new Error('Pin the provider, model and revision before testing.')
  signal?.throwIfAborted()
  const plan = pleasePlan({ projection, field })
  if (!Array.isArray(labels)) throw new Error('Supply boolean labels.')
  const truth = Array.from(labels)
  if (truth.length !== plan[0].cases.length || truth.some((x) => typeof x !== 'boolean'))
    throw new Error('Supply one boolean label for each row.')
  const sampling =
    provider === 'local-rules'
      ? null
      : provider === 'ollama'
        ? Object.freeze({ ...PLEASE_SAMPLING, max_tokens: MAX_TOKENS })
        : PLEASE_SAMPLING
  const dataset = await datasetId(plan[0], truth, field)
  const passes = []
  for (const batch of plan) {
    signal?.throwIfAborted()
    const answers = await evaluate(structuredClone(batch), sampling, signal)
    signal?.throwIfAborted()
    if (
      !Array.isArray(answers) ||
      answers.length !== truth.length ||
      Array.from(answers).some((v) => typeof v !== 'boolean')
    )
      throw new Error('Incomplete or invalid pass. No measurements saved.')
    passes.push([...answers])
    onProgress?.(passes.length)
  }
  signal?.throwIfAborted()
  const metrics = {
    version: PLEASE_VERSION,
    provider,
    model,
    revision,
    sampling,
    dataset,
    field,
    ...scoreStability(truth, passes),
  }
  return { metrics, passes }
}
