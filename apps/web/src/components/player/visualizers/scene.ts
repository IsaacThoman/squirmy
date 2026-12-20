import type { PlaybackTiming, TrackSonic } from '@squirmy/contracts'
import type { AudioFrame } from '@/player/visualizer-audio'

export interface Song {
  palette: number[]
  timing?: PlaybackTiming | null
  sonic?: TrackSonic
  remote: boolean
}

export function setSong(u: Float32Array, song: Song, position: number) {
  const { sonic, palette } = song
  const timing = song.timing ?? (sonic?.files.length === 1 ? sonic.files[0] : null)
  const bpm = timing?.bpm ?? sonic?.bpm
  const beats = bpm ? (position - (timing?.beatOffsetMs ?? 0)) * bpm / 60_000 : -1
  for (let i = 0; i < 12; i++) u[8 + i + Math.floor(i / 3)] = palette[i]
  u[11] = Number(song.remote)
  u[32] = beats - Math.floor(beats)
  u[33] = beats
  u[34] = sonic?.energy ?? .5
  u[35] = sonic?.danceability ?? .5
  u[36] = position < (timing?.introEndMs ?? 0) ? 0 : timing?.outroStartMs && position >= timing.outroStartMs ? 2 : 1
  u[37] = Number.parseInt(sonic?.camelot ?? '', 10) || -1
}

function byte(x: number) {
  return Math.round(Math.min(1, Math.max(0, x)) * 255)
}

/** RGBA8 texture layout shared with VisualizerTexture in the native audio module. */
export class AudioTexture {
  readonly pixels = new Uint8Array(256 * 258 * 4)
  private readonly peaks = new Float32Array(64)
  private age = 0
  private mode = -1

  update(mode: number, audio: AudioFrame, dt: number) {
    const pixels = this.pixels
    if (mode !== this.mode) {
      this.mode = mode
      pixels.fill(0)
      this.age = 1 / 15
    }
    for (let i = 0; i < 64; i++) {
      this.peaks[i] = Math.max(audio.bands[i], this.peaks[i] - dt * .56)
      for (let x = 16 * i; x < 16 * i + 16; x += 4) {
        pixels[x] = byte(audio.bands[i])
        pixels[x + 1] = byte(this.peaks[i])
      }
    }
    if (mode === 2) this.scope(audio)
    if (mode === 3) {
      this.age += dt
      if (this.age >= 1 / 15) {
        this.age %= 1 / 15
        pixels.copyWithin(3072, 2048, 65 * 1024)
        for (let i = 0; i < 64; i++) pixels[2050 + i * 4] = byte(audio.bands[i])
      }
    }
  }

  private scope(audio: AudioFrame) {
    const pixels = this.pixels
    pixels.fill(0, 2048)
    const gain = Math.min(64, .4 / Math.max(.005, audio.leftRms, audio.rightRms))
    let x = 0, y = 0
    for (let i = 0; i < 256; i++) {
      const l = audio.left[i] * gain, r = audio.right[i] * gain
      pixels[1024 + i * 4] = byte(.5 + l * .5)
      pixels[1025 + i * 4] = byte(.5 + r * .5)
      const nextX = byte(.5 + (l - r) * .25)
      const nextY = byte(.5 + (l + r) * .25)
      // Join adjacent samples once, instead of searching 255 segments per fragment.
      if (i) {
        const dx = nextX - x, dy = nextY - y
        const steps = Math.max(1, Math.abs(dx), Math.abs(dy))
        for (let s = 0; s <= steps; s++) {
          const col = Math.round(x + s * dx / steps), row = 2 + Math.round(y + s * dy / steps)
          pixels[row * 1024 + col * 4] = 255
        }
      }
      x = nextX
      y = nextY
    }
  }
}
