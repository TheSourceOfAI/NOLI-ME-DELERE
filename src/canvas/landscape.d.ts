export const W: number
export const H: number
export const FPS: number
export function createScene(): {
  render(frame: number, pointer?: number, still?: boolean): Uint8Array
  width: number
  height: number
}
export function mountLandscape(
  canvas: HTMLCanvasElement,
  options?: { reducedMotion?: boolean }
): { setPaused(paused: boolean): void; setPointer(value: number): void; destroy(): void }
