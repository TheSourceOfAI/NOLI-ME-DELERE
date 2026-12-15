import { getMarket, type Market } from '../engine/markets.js'
import { HUNT_KEY, HUNT_MEANING, type HuntTerms } from '../engine/hunt.js'
import type { ChallengeTerms } from '../engine/adversary.js'
import type { ChallengeConfig, LabelledCase } from '../engine/scoring.js'
import { checkedCases } from '../models'

export type ReviewDraft = ChallengeTerms | HuntTerms
export const fileStamp = () => new Date().toISOString().slice(0, 19).replaceAll(':', '-')

/** Both the ordinary case array and the vault's {cases} envelope are importable. */
export function parseCases(text: string) {
  const value = JSON.parse(text)
  return checkedCases(Array.isArray(value) ? value : value?.cases)
}

/** Private hunts are opened from the buyer's file, never listed as a starter market. */
export function replayMarket(
  id: string,
  cases: LabelledCase[],
  config?: ChallengeConfig
): Market | null {
  if (id !== HUNT_KEY) return getMarket(id)
  const names = Array.from(new Set(cases.flatMap((c) => Object.keys(c.input))))
  const misses = cases.filter((c) => c.label).length
  const controls = cases.length - misses
  if (!controls || !misses || !names.length || cases.some((c) => c.baseline))
    throw Error('A failure hunt needs confirmed misses, controls and a pass baseline.')
  const min = Math.max(2, Math.floor(misses / controls) + 1)
  return {
    id,
    title: 'Failure hunt',
    short: 'Which inputs does the audited rule get wrong?',
    task: HUNT_MEANING,
    decisionMeaning: HUNT_MEANING,
    summary: 'Flag a miss with true. Each false alarm costs the regression penalty.',
    category: 'code',
    sprite: 'flag',
    example: true,
    fields: names.map((name) => ({ name, type: 'text', description: 'Detector input' })),
    defaults: config ?? { allowedFields: names, maxPriceUsd: 1, regressionPenalty: min },
    cases,
    specialists: [],
  }
}
