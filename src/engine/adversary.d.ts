import type { CaseInput, Scalar, Spec } from './rules.js'
import type { ChallengeConfig, Entry, LabelledCase, RulesEntry } from './scoring.js'

export const ADVERSARY_VERSION: string
export const ADV_LIMITS: Readonly<{
  maxVariants: number
  maxPerField: number
  maxAutoText: number
  maxManualText: number
  maxManual: number
  maxSuggested: number
  maxDomain: number
  maxDiffTokens: number
  maxPromote: number
}>
export function decisionWords(marketId: string): { true: string; false: string }
export function admitTarget(
  entry: Entry | null | undefined,
  config: ChallengeConfig
): { ok: boolean; code: string; detail: string }

export type VariantKind =
  | 'prefix'
  | 'punctuation'
  | 'paraphrase'
  | 'negation'
  | 'boundary'
  | 'category'
  | 'flip'
  | 'manual'
  | 'suggested'
export interface Variant {
  id: string
  field: string
  kind: VariantKind
  label: string
  from: Scalar
  to: Scalar
  /** Words removed plus words added for text; 1 for any other value. */
  size: number
  /** Whether the rule set declares this field. */
  declared: boolean
}
export interface Finding extends Variant {
  decision: boolean
  ruleId: string | null
  fieldsRead: string[]
  flipped: boolean
}
export interface DiffPart {
  op: 'same' | 'removed' | 'added'
  text: string
}
export function diffWords(from: Scalar, to: Scalar): DiffPart[]
export function editSize(from: Scalar, to: Scalar): number
export function fieldDomains(inputs: CaseInput[], fields: string[]): Record<string, Scalar[]>
export function generateVariants(args: {
  input: CaseInput
  fields: string[]
  spec?: Spec
  domains?: Record<string, Scalar[]>
  limit?: number
}): {
  variants: Variant[]
  skipped: { field: string; reason: string }[]
  truncated: boolean
  total: number
}
export function manualVariant(args: {
  input: CaseInput
  field: string
  value: unknown
  fields: string[]
}): { ok: true; variant: Omit<Variant, 'id' | 'declared'> } | { ok: false; error: string }

/** `supplied` marks text read from a user-supplied suggestions file rather than typed here. */
export interface ManualEdit {
  field: string
  value: Scalar
  supplied?: true
}
export interface AdversaryRun {
  ok: true
  version: string
  original: { decision: boolean; ruleId: string | null; fieldsRead: string[]; projected: CaseInput }
  declared: string[]
  findings: Finding[]
  flips: number
  smallestFlipId: string | null
  truncated: boolean
  generated: number
  skipped: { field: string; reason: string }[]
  rejected: { field: string; error: string }[]
}
export function runAdversary(args: {
  entry: Entry | null | undefined
  config: ChallengeConfig
  input: CaseInput
  domains?: Record<string, Scalar[]>
  manual?: ManualEdit[]
  limit?: number
}): AdversaryRun | { ok: false; code: string; detail: string }

export interface Review {
  correct: boolean | null
  agent: boolean | null
  unclear: boolean
}
export type ReviewState = 'unreviewed' | 'needs_clarification' | 'handled' | 'incorrect'
export function reviewState(finding: Finding, review: Review | undefined): ReviewState
export interface Counterexample {
  key: string
  input: CaseInput
  label: boolean
  baseline: boolean
  note: string
}
export function confirmCounterexample(args: {
  entry: Entry | null | undefined
  config: ChallengeConfig
  input: CaseInput
  finding: Finding
  review: Review | undefined
  sourceId?: string
}): { ok: true; counterexample: Counterexample } | { ok: false; code: string; detail: string }

export interface Promotion {
  ok: boolean
  cases: LabelledCase[]
  added: string[]
  rejected: { index: number; reason: 'duplicate' | 'limit' | 'unreviewed' }[]
  error: string
}
export function promoteCounterexamples(args: {
  cases: LabelledCase[]
  counterexamples: Counterexample[]
}): Promotion
export function regressionSet(counterexamples: Counterexample[]): Promotion

export interface ChallengeTerms {
  marketKey: string
  allowedFields: string[]
  capUsd: number
  penalty: number
  decisionMeaning: string
  caseCount: number
}
export function challengeTerms(args: {
  marketId: string
  allowedFields: string[]
  maxPriceUsd: number
  regressionPenalty: number
  decisionMeaning: string
  caseCount: number
}): ChallengeTerms

export const EXIT_DEMO: Readonly<{
  marketId: string
  caseId: string
  priceUsd: number
  highlight: string
}>
export function exitDemo(): {
  marketId: string
  caseId: string
  input: CaseInput
  config: ChallengeConfig
  inputs: CaseInput[]
  entry: RulesEntry
}
