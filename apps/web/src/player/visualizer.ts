/**
 * The playing bars' motion: six capsules, low notes on the left and high on the right, each as
 * tall as its band of the music is loud. The phone's, the TV's and Android's bars move the same
 * way (`PlayingBarsMotion` in the audio engine module, Swift and Kotlin): keep the numbers here
 * and there in step.
 *
 * Each band's level is its power in decibels plus an offset, so a typical mix moves every bar.
 * A ceiling follows the loudest band, falling back slowly, and the bars span the 24 dB below it:
 * quiet songs and quiet passages still move, and a loud chorus stands taller than the verse.
 */

/** The bands' edges in Hz: six bands, one per bar. */
export const BAND_EDGES_HZ = [40, 120, 240, 530, 1800, 4700, 12_000] as const
/** Added to each band's level, so the kick, the voice and the cymbals all reach the top. */
export const BAND_OFFSET_DB = [-2, -3, 4, 5, 10, 7] as const
export const BAR_COUNT = 6
/** How far below the ceiling a bar is a dot. */
const RANGE_DB = 24
/** How fast the ceiling falls back after a loud moment. */
const CEILING_FALL_DB_PER_SECOND = 3
/** The ceiling never falls below this, so silence and near silence are dots. */
const CEILING_FLOOR_DB = -50
/** The bars follow the music with this time constant. */
const FOLLOW_SECONDS = 0.03
/** And settle to their resting heights with this one, when it pauses. */
const SETTLE_SECONDS = 0.12

/** The heights the bars stand still at while paused, and under reduced motion: uneven, as Apple's are. */
export const RESTING_LEVELS = [0.35, 0.1, 0.6, 0.45, 0.25, 0.15] as const

/**
 * Each band's power in dB from an analyser's spectrum (`getFloatFrequencyData`, dB per bin),
 * written to `out`. The analyser's bins are `sampleRate / (2 * bins.length)` Hz apart.
 */
export function bandLevels(bins: Float32Array, sampleRate: number, out: number[]): number[] {
  const binHz = sampleRate / (2 * bins.length)
  for (let band = 0; band < BAR_COUNT; band++) {
    const from = Math.max(1, Math.floor(BAND_EDGES_HZ[band]! / binHz))
    const to = Math.min(bins.length, Math.ceil(BAND_EDGES_HZ[band + 1]! / binHz))
    let power = 0
    for (let bin = from; bin < to; bin++) {
      const db = bins[bin]!
      if (Number.isFinite(db)) power += 10 ** (db / 10)
    }
    out[band] = 10 * Math.log10(power + 1e-12)
  }
  return out
}

/**
 * Something music-like for when the music plays elsewhere (another device, AirPlay to a speaker
 * whose sound is not ours to hear): a steady beat in the low bars and slow swells above it.
 */
export function syntheticLevels(seconds: number, out: number[]): number[] {
  const beat = seconds * 2 % 1
  const kick = Math.exp(-beat / 0.12)
  for (let bar = 0; bar < BAR_COUNT; bar++) {
    const wave = Math.sin(seconds * SWELL_A[bar]! + bar * 1.7) * 0.32 + Math.sin(seconds * SWELL_B[bar]! + bar * 2.9) * 0.2
    out[bar] = clamp(SYNTHETIC_CENTER[bar]! + wave + kick * SYNTHETIC_KICK[bar]!)
  }
  return out
}

const SWELL_A = [5.3, 7.1, 6.2, 8.9, 11.3, 9.7]
const SWELL_B = [13.1, 9.4, 15.7, 12.2, 17.9, 21.4]
const SYNTHETIC_CENTER = [0.35, 0.25, 0.45, 0.42, 0.35, 0.25]
const SYNTHETIC_KICK = [0.45, 0.4, 0.15, 0, 0.05, 0.12]

/** What drives the bars this frame. */
export type BarsInput =
  | { kind: 'audio'; levelsDb: readonly number[] }
  | { kind: 'synthetic'; seconds: number }
  | { kind: 'rest' }

/** Each bar's height from 0 (a dot) to 1, one frame at a time. */
export class PlayingBarsMotion {
  readonly levels: number[] = [...RESTING_LEVELS]
  private ceiling = CEILING_FLOOR_DB
  private readonly target: number[] = Array(BAR_COUNT).fill(0)

  /** Lets the peak envelope fall while frames were suspended, without advancing the bars. */
  decayEnvelope(seconds: number): void {
    this.ceiling = Math.max(CEILING_FLOOR_DB, this.ceiling - CEILING_FALL_DB_PER_SECOND * Math.max(seconds, 0))
  }

  /** Moves the bars on by `seconds`. Returns whether they are still moving. */
  step(input: BarsInput, seconds: number): boolean {
    const dt = Math.min(Math.max(seconds, 0), 0.1)
    if (input.kind === 'audio') {
      let loudest = -Infinity
      for (let bar = 0; bar < BAR_COUNT; bar++) loudest = Math.max(loudest, input.levelsDb[bar]! + BAND_OFFSET_DB[bar]!)
      this.decayEnvelope(dt)
      this.ceiling = Math.max(loudest, this.ceiling)
      for (let bar = 0; bar < BAR_COUNT; bar++) {
        this.target[bar] = clamp((input.levelsDb[bar]! + BAND_OFFSET_DB[bar]! - this.ceiling + RANGE_DB) / RANGE_DB)
      }
    } else if (input.kind === 'synthetic') {
      syntheticLevels(input.seconds, this.target)
    } else {
      for (let bar = 0; bar < BAR_COUNT; bar++) this.target[bar] = RESTING_LEVELS[bar]!
    }
    const follow = 1 - Math.exp(-dt / (input.kind === 'rest' ? SETTLE_SECONDS : FOLLOW_SECONDS))
    let moving = input.kind !== 'rest'
    for (let bar = 0; bar < BAR_COUNT; bar++) {
      const gap = this.target[bar]! - this.levels[bar]!
      if (Math.abs(gap) < 0.002) this.levels[bar] = this.target[bar]!
      else {
        this.levels[bar] = this.levels[bar]! + gap * follow
        moving = true
      }
    }
    return moving
  }
}

function clamp(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value
}
