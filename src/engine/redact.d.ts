export interface Span {
  start: number
  end: number
  label: string
}
export interface ScanItem {
  ref: string
  text: string
}
export interface ScanFile {
  version: 1
  kind: 'noli-redact-scan'
  items: ScanItem[]
}
export const REDACT_LIMITS: Readonly<{
  maxItems: number
  maxSpansPerItem: number
  maxFileChars: number
}>
export const OPF_LABELS: readonly string[]
export const QUICK_LABELS: readonly string[]
export const SCAN_KIND: 'noli-redact-scan'
export const SPANS_KIND: 'noli-redact-spans'
export const OPF_ENGINE: 'openai-privacy-filter'
export function quickScan(text: string): Span[]
export function mergeSpans(spans: Span[]): Span[]
export function maskText(text: string, spans: Span[] | undefined): string
export function buildScan(items: ScanItem[]): { scan: ScanFile; json: string }
export function scanDigest(json: string): Promise<string>
export function readSpans(
  text: string,
  expect: { scanHash: string; items: ScanItem[] }
): { ok: true; spans: Record<string, Span[]>; count: number } | { ok: false; error: string }
