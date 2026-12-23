import type { StabilityMetrics } from './stability.js'
export type RoutePriority = 'accuracy' | 'latency' | 'value' | 'stability'
export type RoutePrivacy = 'device' | 'private'
export type RouteReason =
  | 'Unsupported provider'
  | 'Off-device'
  | 'Unavailable'
  | 'Attestation required'
  | 'No hard price limit'
  | 'Over budget'
  | 'Test required'
  | 'No stable correct cases'
/** One scored run of one model on the comparable cases. */
export interface RouteSample {
  correct: number
  caseCount: number
  corrected: number
  /** Whole-run time. Missing or null means not timed. */
  elapsedMs?: number | null
  /** Whole-run cost. Missing or null means unknown, never free. */
  costUsd?: number | null
}
export interface RouteStats {
  /** Share of cases answered correctly, 0 to 1. */
  accuracy: number | null
  /** Milliseconds per case, over the timed runs only. */
  latency: number | null
  /** USD per correction; null when any cost is unknown or nothing was corrected. */
  value: number | null
  observations: number
}
export interface RouteCandidate {
  id: string
  provider: string
  model: string
  available?: boolean
  attested?: boolean
  /** Enforced whole-job maximum in USD. Leave out when nothing enforces one. */
  capUsd?: number
  revision?: string
  history?: RouteSample[]
  stability?: StabilityMetrics
}
export interface RoutePolicy {
  priority?: RoutePriority
  maxUsd?: number
  privacy?: RoutePrivacy
  requireAttestation?: boolean
}
export interface RankedRoute extends RouteStats {
  stability: number | null
  id: string
  provider: string
  model: string
  capUsd: number | undefined
  device: boolean
  /** Why the route is excluded, or null when it is eligible. */
  reason: RouteReason | null
}
export function routeStats(samples?: RouteSample[]): RouteStats
export function rankRoutes(routes: RouteCandidate[], policy?: RoutePolicy): RankedRoute[]
