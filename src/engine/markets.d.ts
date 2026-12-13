import type { Spec } from './rules.js'
import type { ChallengeConfig, LabelledCase, RulesEntry } from './scoring.js'

export interface MarketField {
  name: string
  type: 'text' | 'number' | 'true/false'
  description: string
  sensitive?: boolean
}
export interface Market {
  id: string
  title: string
  short: string
  category: 'defi' | 'code' | 'support'
  sprite: string
  example: true
  summary: string
  decisionMeaning: string
  task: string
  fields: MarketField[]
  defaults: ChallengeConfig
  cases: LabelledCase[]
  specialists: { priceUsd: number; spec: Spec }[]
}
export const MARKETS: Market[]
export const CATEGORIES: { id: string; label: string }[]
export function getMarket(id: string): Market | null
export function cloneCases(market: Market): LabelledCase[]
export function starterEntries(market: Market): RulesEntry[]
