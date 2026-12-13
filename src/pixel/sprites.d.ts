export const LOGO_ROWS: string[]
export const SPRITES: Record<string, string[]>
export function rowsToPath(rows: string[]): string
export function spriteSize(rows: string[]): { width: number; height: number }
export function spriteToSvg(rows: string[], pad?: number): string
