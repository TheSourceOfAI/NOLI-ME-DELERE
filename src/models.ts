import { createContext, useContext } from 'react'
import { MARKETS, cloneCases, starterEntries, type Market } from './engine/markets.js'
import {
  validateCases,
  type LabelledCase,
  type Entry,
  type ChallengeConfig,
  type Report,
} from './engine/scoring.js'
import { validateSpec, type Spec } from './engine/rules.js'
import { type RecordKind } from './vault/vault.js'
import type { Challenge } from './lib/cloud'
export interface Desk {
  market: Market
  cases: LabelledCase[]
  entries: Entry[]
  config: ChallengeConfig
  task: string
  example: boolean
  report?: Report
  challenge?: Challenge
}
export function fresh(m = MARKETS[0]): Desk {
  return {
    market: m,
    cases: cloneCases(m),
    entries: starterEntries(m),
    config: structuredClone(m.defaults),
    example: true,
    task: m.task,
  }
}
export function fromChallenge(c: Challenge, cases: LabelledCase[], bids: Entry[]): Desk {
  const m = MARKETS.find((m) => m.id === c.market_key) ?? MARKETS[0]
  return {
    market: { ...m, title: c.title, decisionMeaning: c.decision_meaning, id: c.market_key },
    task: c.brief,
    example: false,
    cases,
    entries: bids,
    challenge: c,
    config: {
      allowedFields: c.allowed_fields,
      maxPriceUsd: c.cap_usd,
      regressionPenalty: c.regression_penalty,
    },
  }
}
export const money = (n: number | null) =>
  n === null ? 'Unpriced' : '$' + (Number.isInteger(n) ? n.toFixed(0) : n.toFixed(2))
export const pretty = (data: unknown) => JSON.stringify(data, null, 2)
export function download(name: string, value: unknown) {
  const url = URL.createObjectURL(
    new Blob([typeof value === 'string' ? value : pretty(value)], { type: 'application/json' })
  )
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
export function checkedCases(input: unknown): LabelledCase[] {
  const check = validateCases(input)
  if (!check.ok) throw Error(check.errors[0].path + ' · ' + check.errors[0].message)
  const rows = input as LabelledCase[]
  if (!rows.length) throw Error('Provide at least one labelled case.')
  if (rows.some((c) => c.id in Object.prototype))
    throw Error('Choose distinct case IDs without reserved object names.')
  return rows
}
export function checkedSpec(input: unknown): Spec {
  const check = validateSpec(input)
  if (!check.ok) throw Error(check.errors[0].path + ' · ' + check.errors[0].message)
  return input as Spec
}
export const message = (err: unknown) =>
  err instanceof Error
    ? err.message
    : err && typeof err === 'object' && 'message' in err
      ? String(err.message)
      : 'Unable to complete this action.'
export interface Shared {
  desk: Desk
  setDesk: (desk: Desk) => void
  go: (path: string) => void
  account: string | null
  signIn: () => void
  notify: (text: string) => void
  save: (kind: RecordKind, title: string, payload: unknown) => Promise<void>
}
export const Workspace = createContext<Shared>(null!)
export const useDesk = () => useContext(Workspace)
