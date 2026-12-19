import type { Desk } from '../models'
import { readRoutes, type Model } from './Orbio'

export { download as downloadText, message as errorText } from '../models'
export { fileStamp } from './review'
export type ReplayState = Desk & { casesEpoch: number }
export const signed = (n: number) => (n > 0 ? '+' + n : String(n))

export function readFileText(file: File, maxBytes = 4_000_000) {
  if (file.size > maxBytes) return Promise.reject(new Error('This file exceeds the size limit.'))
  return file.text()
}

export type OrbioModel = Pick<Model, 'provider' | 'id'>
export const PRIVATE_PROVIDERS = ['phala', 'near', 'orbio-private'] as const

// Only on an explicit catalogue request. No input data, referrer, or credentials.
export async function fetchBrowserCatalogue(): Promise<OrbioModel[]> {
  const response = await fetch('https://api.orbio.so/api/v1/incognito/models', {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(18000),
  })
  if (!response.ok) throw new Error('Orbio catalogue unavailable')
  const models = readRoutes(await response.json())
  if (!models.length) throw new Error('Orbio returned no eligible private models')
  return models
}
