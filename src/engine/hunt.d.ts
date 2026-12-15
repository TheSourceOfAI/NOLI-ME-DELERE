import type { ChallengeConfig, Entry, LabelledCase } from './scoring.js'
import type { ChallengeTerms } from './adversary.js'

export const HUNT_KEY: 'adversary-hunt'
export const HUNT_MEANING: string
export interface HuntSet {
  /** Private detector cases: declared fields only, baseline false, label true for a miss. */
  cases: LabelledCase[]
  fields: string[]
  /** Controls the target handles correctly. */
  good: number
  /** Confirmed misses. */
  bad: number
  minPenalty: number
}
/** Throws an Error with a fixed sentence when the set cannot be built. */
export function huntSet(args: {
  target: Entry | null | undefined
  config: ChallengeConfig
  controls: LabelledCase[]
  confirmed: LabelledCase[]
}): HuntSet
export interface HuntTerms extends ChallengeTerms {
  hunt: { title: string; brief: string; minPenalty: number; misses: number; controls: number }
}
export function huntTerms(args: {
  fields: string[]
  misses: number
  controls: number
  minPenalty: number
  maxPriceUsd: number
  regressionPenalty: number
}): HuntTerms
