import type { Projection } from './replay.js'
import type { CaseInput } from './rules.js'
export const PLEASE_VERSION: string
export const PLEASE_SAMPLING: Readonly<{ temperature: 0; seed: 0; max_tokens: number }>
export function wordingPair(text: string): [string, string]
export function meteoraHoldout(): { label: boolean; input: CaseInput }[]
export function pleasePlan(args: { projection: Projection; field: string }): Projection[]
export function datasetId(projection: Projection, labels: boolean[], field: string): Promise<string>
export interface Counts {
  caseCount: number
  correct: number
  repeatFlips: number
  wordingFlips: number
  stableCorrect: number
}
export interface StabilityMetrics extends Counts {
  version: string
  provider: string
  model: string
  revision: string
  sampling: typeof PLEASE_SAMPLING | null
  dataset: string
  field: string
}
export interface StabilityResult {
  metrics: StabilityMetrics
  passes: boolean[][]
}
export function scoreStability(labels: boolean[], passes: boolean[][]): Counts
export function runPleaseTest(args: {
  projection: Projection
  field: string
  labels: boolean[]
  provider: string
  model: string
  revision: string
  signal?: AbortSignal
  evaluate: (
    projection: Projection,
    sampling: typeof PLEASE_SAMPLING | null,
    signal?: AbortSignal
  ) => Promise<boolean[]> | boolean[]
  onProgress?: (pass: number) => void
}): Promise<StabilityResult>
