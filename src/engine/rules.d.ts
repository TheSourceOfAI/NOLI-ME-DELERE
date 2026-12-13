export type Scalar = string | number | boolean
export type CaseInput = Record<string, Scalar>
export type Op =
  'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'contains' | 'startsWith' | 'endsWith' | 'exists'
export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { field: string; op: Op; value?: Scalar | Scalar[] }
export interface Rule {
  id: string
  when: Condition
  decide: boolean
  note?: string
}
export interface Spec {
  specVersion: 1
  id: string
  name: string
  version: string
  description?: string
  requires: string[]
  default: boolean
  rules: Rule[]
}
export interface SpecError {
  path: string
  code: string
  message: string
}
export const ENGINE_VERSION: string
export const SPEC_VERSION: 1
export const LIMITS: Readonly<Record<string, number>>
export const OPS: readonly Op[]
export const FIELD_RE: RegExp
export function validateSpec(spec: unknown): { ok: boolean; errors: SpecError[] }
export function evaluateSpec(
  spec: Spec,
  input: CaseInput
): { decision: boolean; ruleId: string | null; fieldsRead: string[] }
export function describeSpec(spec: Spec): { id: string; text: string; note: string }[]
export function blankSpec(fields: string[]): Spec
