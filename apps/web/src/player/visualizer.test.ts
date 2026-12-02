import { describe, expect, it } from 'vitest'
import { bandLevels, BAR_COUNT, PlayingBarsMotion, RESTING_LEVELS, syntheticLevels } from './visualizer'

const silence = Array<number>(BAR_COUNT).fill(-140)
const run = (motion: PlayingBarsMotion, levelsDb: number[], seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) motion.step({ kind: 'audio', levelsDb }, 1 / 60)
  return motion.levels.map(level => Math.round(level * 100) / 100)
}

describe('bandLevels', () => {
  it('sums each band’s bins as power', () => {
    const bins = new Float32Array(1024).fill(-Infinity)
    // 48 kHz: 23.4 Hz a bin. Two bins at -20 dB in the 120-240 Hz band are -17 dB together.
    bins[6] = -20
    bins[7] = -20
    const levels = bandLevels(bins, 48_000, [])
    expect(levels[1]).toBeCloseTo(-16.99, 1)
    expect(levels[0]).toBeLessThan(-100)
    expect(levels[2]).toBeLessThan(-100)
  })
})

describe('PlayingBarsMotion', () => {
  it('shows silence as dots', () => {
    expect(run(new PlayingBarsMotion(), silence, 1)).toEqual(Array(BAR_COUNT).fill(0))
  })

  it('spans the 24 dB below the loudest band, whatever the volume', () => {
    // Offset, the first band is at -12 dB and the second at -21: 15 dB above the floor of 24.
    const loud = [-10, -18, -140, -140, -140, -140]
    expect(run(new PlayingBarsMotion(), loud, 1).slice(0, 3)).toEqual([1, 0.63, 0])
    const quiet = loud.map(db => db - 30)
    expect(run(new PlayingBarsMotion(), quiet, 1).slice(0, 3)).toEqual([1, 0.63, 0])
  })

  it('keeps a loud chorus taller than the quiet verse after it, for a while', () => {
    const motion = new PlayingBarsMotion()
    run(motion, [-10, -140, -140, -140, -140, -140], 1)
    expect(run(motion, [-22, -140, -140, -140, -140, -140], 1)[0]).toBeCloseTo(0.63, 1)
    expect(run(motion, [-22, -140, -140, -140, -140, -140], 5)[0]).toBe(1)
  })

  it('settles to its resting heights and then stops', () => {
    const motion = new PlayingBarsMotion()
    run(motion, [-10, -10, -10, -10, -10, -10], 0.5)
    let moving = true
    for (let frame = 0; frame < 120 && moving; frame++) moving = motion.step({ kind: 'rest' }, 1 / 60)
    expect(moving).toBe(false)
    expect(motion.levels).toEqual([...RESTING_LEVELS])
  })

  it('makes up a beat between dot and full height', () => {
    const levels = syntheticLevels(12.3, [])
    expect(levels).toHaveLength(BAR_COUNT)
    for (const level of levels) expect(level).toBeGreaterThanOrEqual(0)
    for (const level of levels) expect(level).toBeLessThanOrEqual(1)
  })
})
