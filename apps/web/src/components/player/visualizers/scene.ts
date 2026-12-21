import type { VisualizerMotion, VisualizerMotionInput } from '@squirmy/client-core'
import type { PlaybackTiming, TrackSonic } from '@squirmy/contracts'

const spectrum = 32
const bands = 64
const historySeconds = [.085, .17, .34]
export const UNIFORM_FLOATS = spectrum + (1 + historySeconds.length) * bands
export type SceneInput = VisualizerMotionInput & { bands: Float32Array }

export interface Song {
  palette: number[]
  timing?: PlaybackTiming | null
  sonic?: TrackSonic
}

export function setSong(u: Float32Array, song: Song, position: number) {
  const { sonic, palette } = song
  const timing = song.timing ?? (sonic?.files.length === 1 ? sonic.files[0] : null)
  for (let i = 0; i < 12; i++) u[4 + i + Math.floor(i / 3)] = palette[i]
  u[27] = sonic?.energy ?? .5
  u[28] = position < (timing?.introEndMs ?? 0) ? 0 : timing?.outroStartMs && position >= timing.outroStartMs ? 2 : 1
}

export function setFrame(u: Float32Array, scene: number, input: SceneInput, motion: VisualizerMotion) {
  // Liquid uses the shared motion envelopes. Other scenes smooth their own levels below.
  const data = scene === 0 ? motion : input
  u[11] = motion.width
  u[15] = motion.beatPulse
  u[19] = motion.flowPhase
  u[20] = data.sub
  u[21] = data.bass
  u[22] = data.mid
  u[23] = data.high
  u[24] = data.onset
  u[25] = data.centroid
  u[26] = data.vocal
  u[29] = scene
  // The timeline has 32 bands. Local and legacy live frames already have 64.
  if (input.bands.length === bands) u.set(input.bands, spectrum)
  else for (let i = 0; i < bands; i++) u[spectrum + i] = input.bands[i >> 1]
}

function envelope(u: Float32Array, previous: Float32Array, start: number, end: number, dt: number, rise: number, fall: number) {
  const attack = Math.exp(-dt / rise)
  const release = Math.exp(-dt / fall)
  for (let i = start; i < end; i++) {
    u[i] += (previous[i] - u[i]) * (u[i] > previous[i] ? attack : release)
  }
}

// Match the native renderers. A fast attack keeps the beat, while a longer
// release hides the gaps between remote frames. Seeks start a new envelope.
export function smoothLevels(u: Float32Array, previous: Float32Array) {
  const dt = u[2] - previous[2]
  if (u[29] > 0 && u[29] === previous[29] && dt > 0 && dt <= .25) {
    envelope(u, previous, 20, 27, dt, .025, .12)
    envelope(u, previous, spectrum, spectrum + bands, dt, .012, .085)
    // Integrating bass and onsets changes speed without jumping to a new phase on each hit.
    u[7] = previous[7] + dt * (.75 * u[21] + .5 * u[24])
    // Each row trails the one before it, giving the shader three progressively older spectra.
    for (let row = 0; row < historySeconds.length; row++) {
      const keep = Math.exp(-dt / historySeconds[row])
      const start = spectrum + (row + 1) * bands
      for (let i = start; i < start + bands; i++) {
        const target = u[i - bands]
        u[i] = target + (previous[i] - target) * keep
      }
    }
  } else {
    // A repeated clock sample must not snap the scene back to its starting angle.
    u[7] = dt === 0 && u[29] > 0 && u[29] === previous[29] ? previous[7] : 0
    for (let i = spectrum + bands; i < u.length; i += bands) u.copyWithin(i, spectrum, spectrum + bands)
  }
  previous.set(u)
}
