import type { CaseInput, Spec } from './rules.js'

export interface LabelledCase {
  id: string
  input: CaseInput
  /** The correct decision. Never shown to an entry. */
  label: boolean
  /** What the original agent decided. Never shown to an entry. */
  baseline: boolean
  note?: string
}
export interface ChallengeConfig {
  allowedFields: string[]
  maxPriceUsd: number
  regressionPenalty: number
}
export type EntrySource = 'starter' | 'custom' | 'bid' | 'user-supplied'
export interface RulesEntry {
  id: string
  label?: string
  source?: EntrySource
  kind?: 'rules'
  priceUsd: number | null
  spec: Spec
}
export interface DecisionsEntry {
  id: string
  label?: string
  source?: EntrySource
  kind: 'decisions'
  priceUsd: number | null
  fields: string[]
  decisions: Record<string, boolean>
}
export type Entry = RulesEntry | DecisionsEntry
export type Outcome = 'fix' | 'regression' | 'still_right' | 'still_wrong'
export interface Exclusion {
  code: string
  detail: string
}
export interface CaseEvidence {
  caseId: string
  decision: boolean
  baseline: boolean
  outcome: Outcome
  ruleId: string | null
  fieldsRead: string[]
}
export interface ScoredEntry {
  id: string
  label: string
  source: EntrySource
  kind: 'rules' | 'decisions'
  version: string | null
  priceUsd: number | null
  fieldsDeclared: string[]
  unmetFields: string[]
  exclusions: Exclusion[]
  status: 'scored' | 'excluded'
  fixes: number
  regressions: number
  stillRight: number
  stillWrong: number
  score: number
  perCase: CaseEvidence[]
}
export type Verdict = 'winner' | 'no_improvement' | 'no_eligible_entries' | 'no_cases'
export interface ChallengeResult {
  engineVersion: string
  config: ChallengeConfig
  caseCount: number
  baseline: { correct: number; errors: number }
  entries: ScoredEntry[]
  ranking: string[]
  tieBreaks: { ahead: string; behind: string; score: number; decidedBy: string }[]
  tieBreakOrder: string[]
  verdict: Verdict
  winnerId: string | null
}
export interface Report {
  reportVersion: 1
  engineVersion: string
  createdAt: string
  origin: string
  inputsDigest: string
  resultDigest: string
  market: { id: string; title: string; decisionMeaning: string }
  config: ChallengeConfig
  cases: LabelledCase[]
  entries: Entry[]
  result: ChallengeResult
  notice: string
}
export const REPORT_VERSION: 1
export const MAX_CASES: number
export function projectInput(input: CaseInput, fields: string[]): CaseInput
export function validateCases(cases: unknown): {
  ok: boolean
  errors: { path: string; message: string }[]
}
export function normalizeConfig(config: Partial<ChallengeConfig>): ChallengeConfig
export function precheckEntry(
  entry: Entry,
  config: ChallengeConfig
): { eligible: boolean; exclusions: Exclusion[]; unmetFields: string[]; fieldsDeclared: string[] }
export function evaluateChallenge(args: {
  cases: LabelledCase[]
  entries: Entry[]
  config: ChallengeConfig
}): ChallengeResult
export function canonicalJson(value: unknown): string
export function sha256Hex(text: string): Promise<string>
export function buildReport(args: {
  market: Report['market']
  cases: LabelledCase[]
  entries: Entry[]
  config: ChallengeConfig
  createdAt: string
  origin?: string
}): Promise<Report>
export function reproduceReport(
  report: unknown
): Promise<{ ok: boolean; problems: string[]; result?: ChallengeResult }>
