import type { CaseInput } from './rules.js'
import type { ChallengeConfig, Entry } from './scoring.js'

export const SUGGEST_FIELDS: readonly string[]
export const SUGGEST_PROVIDERS: readonly string[]
export const SUGGEST_LIMITS: Readonly<{
  maxText: number
  maxVariants: number
  maxFileChars: number
}>
export const SUGGEST_MODEL_RE: RegExp
export function safeText(value: unknown): boolean
export interface Seed {
  version: 1
  field: string
  text: string
}
export function buildSeed(args: {
  entry: Entry | null | undefined
  config: ChallengeConfig
  input: CaseInput
  field: string
}): { ok: true; seed: Seed; json: string } | { ok: false; error: string }
export function seedFields(args: {
  entry: Entry | null | undefined
  config: ChallengeConfig
  input: CaseInput
}): string[]
export function seedDigest(seed: Seed): Promise<string>
export function readSuggestions(
  text: unknown,
  bind: { seedHash: string; original: string }
): { ok: true; provider: string; model: string; variants: string[] } | { ok: false; error: string }
