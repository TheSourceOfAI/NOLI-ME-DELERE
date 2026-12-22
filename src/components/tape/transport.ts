// Tape transport for the cassette figure. Everything on screen (reel angles, the
// tape wound on each hub, the counter and the clock) derives from one number:
// the fraction of the tape that has passed to the take-up reel.

export type TapeMode = 'stop' | 'play' | 'rew' | 'ff'

/** Model units. A C60 side: 30 minutes at constant tape speed. */
export const TAPE = {
  hub: 5.5,
  full: 18,
  /** take-up turns for a whole side; also the last counter reading */
  turns: 780,
  seconds: 1800,
  /** fast winding runs this many times faster than play */
  wind: 14,
  /** where the figure starts: part-way into the side, like the drawing */
  start: 0.2,
} as const

const SPAN = TAPE.full * TAPE.full - TAPE.hub * TAPE.hub
const THICKNESS = (TAPE.full - TAPE.hub) / TAPE.turns
const TAU = Math.PI * 2

export type TapeFrame = {
  /** tape radius on the supply (left) and take-up (right) hubs */
  supplyRadius: number
  takeupRadius: number
  /** reel angles in radians, counter-clockwise seen from the label side */
  supplyAngle: number
  takeupAngle: number
  /** whole turns of the take-up reel, 000 to 780 */
  counter: number
  /** seconds of the side already played */
  seconds: number
}

export function clampTape(p: number): number {
  return Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0
}

export function tapeFrame(position: number): TapeFrame {
  const p = clampTape(position)
  const takeupRadius = Math.sqrt(TAPE.hub * TAPE.hub + p * SPAN)
  const supplyRadius = Math.sqrt(TAPE.hub * TAPE.hub + (1 - p) * SPAN)
  const takeupTurns = (takeupRadius - TAPE.hub) / THICKNESS
  const supplyTurns = (TAPE.full - supplyRadius) / THICKNESS
  return {
    supplyRadius,
    takeupRadius,
    supplyAngle: supplyTurns * TAU,
    takeupAngle: takeupTurns * TAU,
    counter: Math.min(TAPE.turns, Math.floor(takeupTurns + 1e-9)),
    seconds: p * TAPE.seconds,
  }
}

/** Move the tape for `dt` seconds. Winding stops by itself at either end. */
export function advanceTape(
  position: number,
  mode: TapeMode,
  dt: number
): { position: number; mode: TapeMode } {
  const p = clampTape(position)
  if (mode === 'stop' || !(dt > 0)) return { position: p, mode }
  const rate = mode === 'play' ? 1 : mode === 'ff' ? TAPE.wind : -TAPE.wind
  const next = clampTape(p + (rate * dt) / TAPE.seconds)
  const ended = (rate > 0 && next >= 1) || (rate < 0 && next <= 0)
  return { position: next, mode: ended ? 'stop' : mode }
}

export function counterText(frame: TapeFrame): string {
  return String(frame.counter).padStart(3, '0')
}

export function clockText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`
}
