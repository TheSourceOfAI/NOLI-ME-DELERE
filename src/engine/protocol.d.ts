import type { CaseInput } from './rules.js'

export interface RunnerRequest {
  version: 1
  provider: string
  model: string
  maxTokens: 256
  task: string
  fields: string[]
  cases: { id: string; input: CaseInput }[]
}
export interface RunnerResult {
  version: 1
  provider: string
  model: string
  requestHash: string
  results: { id: string; decision: boolean }[]
}
export const PROTOCOL_VERSION: 1
export const MAX_TOKENS: 256
export const RUNNER_COMMAND: string
export const MAX_TASK_CHARS: number
export function buildRequest(args: {
  provider: string
  model: string
  task: string
  fields: string[]
  allowedFields: string[]
  cases: { id: string; input: CaseInput }[]
}): RunnerRequest
export function serializeRequest(request: RunnerRequest): string
export function hashRequest(request: RunnerRequest): Promise<string>
export function validateRequest(request: unknown): { ok: boolean; errors: string[] }
export function verifyResult(
  request: RunnerRequest,
  result: unknown
): Promise<{ ok: boolean; errors: string[]; decisions: Record<string, boolean>; requestHash?: string }>
