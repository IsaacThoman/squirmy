import type { PlaybackTiming, TrackSonic } from '@squirmy/contracts'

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
