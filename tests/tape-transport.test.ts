import { describe, expect, it } from 'vitest'
import { advanceTape, clockText, counterText, TAPE, tapeFrame } from '../src/components/tape/transport'

describe('tape transport', () => {
  it('starts and ends a side on the hub radius and the full radius', () => {
    const start = tapeFrame(0)
    const end = tapeFrame(1)
    expect(start.takeupRadius).toBeCloseTo(TAPE.hub)
    expect(start.supplyRadius).toBeCloseTo(TAPE.full)
    expect(end.takeupRadius).toBeCloseTo(TAPE.full)
    expect(end.supplyRadius).toBeCloseTo(TAPE.hub)
    expect(counterText(start)).toBe('000')
    expect(counterText(end)).toBe('780')
    expect(clockText(end.seconds)).toBe('30:00')
  })

  it('keeps the amount of tape constant and turns both reels the same way at different speeds', () => {
    const total = TAPE.full ** 2 + TAPE.hub ** 2
    for (const p of [0.05, 0.2, 0.5, 0.9]) {
      const a = tapeFrame(p)
      const b = tapeFrame(p + 1 / TAPE.seconds) // one second of play
      expect(a.supplyRadius ** 2 + a.takeupRadius ** 2).toBeCloseTo(total)
      const supplySpeed = b.supplyAngle - a.supplyAngle
      const takeupSpeed = b.takeupAngle - a.takeupAngle
      expect(supplySpeed).toBeGreaterThan(0)
      expect(takeupSpeed).toBeGreaterThan(0)
      // the same length of tape leaves one reel and reaches the other: speed is inverse to radius
      expect(supplySpeed * a.supplyRadius).toBeCloseTo(takeupSpeed * a.takeupRadius, 1)
    }
    const early = tapeFrame(TAPE.start)
    expect(early.takeupRadius).toBeLessThan(early.supplyRadius)
  })

  it('plays in real time, winds faster, and stops by itself at either end', () => {
    expect(advanceTape(0.5, 'stop', 10)).toEqual({ position: 0.5, mode: 'stop' })
    expect(advanceTape(0, 'play', 18).position).toBeCloseTo(0.01)
    expect(advanceTape(0.5, 'ff', 1).position).toBeCloseTo(0.5 + TAPE.wind / TAPE.seconds)
    expect(advanceTape(0.5, 'rew', 1).position).toBeCloseTo(0.5 - TAPE.wind / TAPE.seconds)
    expect(advanceTape(0.999, 'ff', 60)).toEqual({ position: 1, mode: 'stop' })
    expect(advanceTape(0.001, 'rew', 60)).toEqual({ position: 0, mode: 'stop' })
    expect(advanceTape(Number.NaN, 'play', 1).position).toBeGreaterThanOrEqual(0)
  })

  it('counts whole take-up turns', () => {
    let last = -1
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const n = tapeFrame(p).counter
      expect(n).toBeGreaterThanOrEqual(last)
      last = n
    }
    expect(clockText(tapeFrame(TAPE.start).seconds)).toBe('06:00')
  })
})
