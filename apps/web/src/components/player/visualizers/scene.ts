import type { PlaybackTiming, TrackSonic } from '@squirmy/contracts'
import type { AudioFrame } from '@/player/visualizer-audio'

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

export function setFrame(u: Float32Array, scene: number, data: AudioFrame) {
  u[20] = data.sub
  u[21] = data.bass
  u[22] = data.mid
  u[23] = data.high
  u[24] = data.onset
  u[25] = data.centroid
  u[26] = data.vocal
  u[29] = scene
  // Remote frames already have 32 bands, duplicated in pairs by AudioFrame.remote.
  for (let i = 0; i < 32; i++) u[32 + i] = Math.max(data.bands[i * 2], data.bands[i * 2 + 1])
}

// Match the native renderers. A fast attack keeps the beat, while a longer
// release hides the gaps between remote frames. Seeks start a new envelope.
export function smoothLevels(u: Float32Array, previous: Float32Array) {
  const dt = u[2] - previous[2]
  if (u[29] > 0 && u[29] === previous[29] && dt > 0 && dt <= .25) {
    const attack = Math.exp(-dt / .025)
    const release = Math.exp(-dt / .12)
    for (let i = 20; i < u.length; i++) {
      if (i >= 27 && i < 32) continue
      u[i] += (previous[i] - u[i]) * (u[i] > previous[i] ? attack : release)
    }
  }
  previous.set(u)
}
