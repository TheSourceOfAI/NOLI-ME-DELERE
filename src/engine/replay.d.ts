import type { RunnerRequest } from './protocol.js'
import type { Span } from './redact.js'
import type { CaseInput } from './rules.js'
import type { ChallengeConfig, Entry, LabelledCase, Outcome } from './scoring.js'

export interface Projection {
  task: string
  fields: string[]
  cases: { id: string; input: CaseInput }[]
}
export interface ReplayMeta {
  elapsedMs: number | null
  promptTokens: number | null
  completionTokens: number | null
  costUsd: number | null
}
export interface ReplayRun {
  id: string
  provider: string
  model: string
  label: string
  masked: boolean
  task: 'main' | 'alt'
  inputKey: string
  decisions: boolean[]
  elapsedMs: number | null
  costUsd: number | null
  trust: string
}
export interface RunScore {
  caseCount: number
  corrected: number
  newErrors: number
  stillRight: number
  stillWrong: number
  correct: number
  accuracy: number
  baselineCorrect: number
  baselineAccuracy: number
  net: number
  outcomes: Outcome[]
}
export interface ReplayPairs {
  consistency: {
    label: string
    masked: boolean
    task: 'main' | 'alt'
    runs: number
    same: number
    total: number
    rate: number
  }[]
  sensitivity: {
    label: string
    masked: boolean
    flips: number
    total: number
    netMain: number
    netAlt: number
  }[]
  masking: {
    label: string
    task: 'main' | 'alt'
    flips: number
    total: number
    correctedDelta: number
    newErrorsDelta: number
    netDelta: number
    accuracyDelta: number
  }[]
}
export const REPLAY_LIMITS: Readonly<{
  maxCases: number
  maxResultChars: number
  maxAnswerChars: number
  maxElapsedMs: number
  maxTokens: number
  maxCostUsd: number
}>
export const REPLAY_PROVIDERS: Readonly<{
  rules: 'local-rules'
  webllm: 'webllm'
  ollama: 'ollama'
  tinfoil: 'tinfoil'
}>
export const TINFOIL_MODEL: 'gpt-oss-120b'
export const OLLAMA_URL: string
export const OLLAMA_COMMAND: string
export const TINFOIL_COMMAND: string
export const DECISION_SCHEMA: Readonly<Record<string, unknown>>
export function neutralId(index: number): string
export function ollamaModelProblem(model: string): string
export function projectReplay(args: {
  cases: { input: CaseInput }[]
  fields: string[]
  allowedFields: string[]
  task: string
}): Projection
export function textItems(projection: Projection, taskRef?: string): { ref: string; text: string }[]
export function maskProjection(
  projection: Projection,
  spansByRef: Record<string, Span[]>,
  taskRef?: string
): Projection
export function inputKey(projection: Projection): string
export function replayRequest(args: {
  provider: string
  model: string
  projection: Projection
}): RunnerRequest
export function decisionMessages(
  task: string,
  input: CaseInput
): { role: 'system' | 'user'; content: string }[]
export function readDecisionText(text: unknown): { ok: true; decision: boolean } | { ok: false }
export function readReplayResult(
  request: RunnerRequest,
  parsed: unknown
): Promise<{
  ok: boolean
  errors: string[]
  decisions: Record<string, boolean>
  meta: ReplayMeta | null
  requestHash?: string
}>
export function parseResultText(
  text: string
): { ok: true; value: unknown } | { ok: false; error: string }
export function decisionsInOrder(
  request: RunnerRequest,
  decisions: Record<string, boolean>
): boolean[] | null
export function runRules(args: {
  entry: Entry
  config: ChallengeConfig
  projection: Projection
}): boolean[]
export function scoreRun(args: {
  cases: Pick<LabelledCase, 'label' | 'baseline'>[]
  decisions: boolean[]
  penalty: number
}): RunScore
export function usdPerCorrection(costUsd: number | null | undefined, corrected: number): number | null
export function agreement(
  a: boolean[],
  b: boolean[]
): { total: number; same: number; rate: number; flips: number[] }
export function disagreements(
  runs: Pick<ReplayRun, 'decisions'>[]
): { index: number; id: string; decisions: boolean[] }[]
export function comparePairs(runs: ReplayRun[], score: (run: ReplayRun) => RunScore): ReplayPairs
export function aggregateReport(args: {
  createdAt: string
  cases: Pick<LabelledCase, 'label' | 'baseline'>[]
  penalty: number
  fieldCount: number
  runs: ReplayRun[]
}): Record<string, unknown>
