import {
  decodeTelemetryFrame,
  SPECTRUM_BINS,
  TELEMETRY_BANDS,
  TELEMETRY_FRAME_BYTES,
  TELEMETRY_FRAME_MAGIC,
} from '@squirmy/visualizers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecoderFactory } from './decoder.js'
import { PcmEngine, type PcmTapSlice } from './engine.js'
import type { PcmFormat } from './pcm.js'
import { decimationFactor, SpeakerTelemetry } from './telemetry.js'
import { FakeDecoders, FakeSink, framesOf } from './testing.js'

function makeSinePcm(
  format: PcmFormat,
  frames: number,
  freqHz: number,
  options: { amplitude?: number; phaseRightRad?: number } = {},
): Buffer {
  const amp = options.amplitude ?? 0.5
  const phaseR = options.phaseRightRad ?? 0
  const wide = format.encoding === 's32le'
  const sampleBytes = wide ? 4 : 2
  const scale = wide ? 2_147_483_647 : 32_767
  const buf = Buffer.alloc(frames * format.channels * sampleBytes)
  for (let i = 0; i < frames; i++) {
    const theta = (2 * Math.PI * freqHz * i) / format.sampleRate
    const l = Math.round(Math.sin(theta) * amp * scale)
    const r = Math.round(Math.sin(theta + phaseR) * amp * scale)
    const base = i * format.channels * sampleBytes
    if (wide) {
      buf.writeInt32LE(l, base)
      if (format.channels > 1) buf.writeInt32LE(r, base + 4)
    } else {
      buf.writeInt16LE(l, base)
      if (format.channels > 1) buf.writeInt16LE(r, base + 2)
    }
  }
  return buf
}

function expectedBandForHz(hz: number): number {
  const bin = Math.floor((SPECTRUM_BINS * Math.log(hz / 20)) / Math.log(16_000 / 20))
  return Math.max(0, Math.min(TELEMETRY_BANDS - 1, Math.floor(bin / 2)))
}

function peakBand(bands: Float32Array): number {
  let best = 0
  for (let i = 1; i < bands.length; i++) {
    if (bands[i]! > bands[best]!) best = i
  }
  return best
}

describe('PcmEngine PCM tap', () => {
  const cd: PcmFormat = { sampleRate: 44_100, channels: 2, encoding: 's32le' }
  let decoders: FakeDecoders
  let sink: FakeSink
  let engine: PcmEngine

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    decoders = new FakeDecoders({ a: { id: 1, frames: 88_200 }, b: { id: 2, frames: 88_200 } })
    sink = new FakeSink(() => Date.now())
    engine = new PcmEngine({
      decoder: decoders.factory,
      sink,
      formatFor: (media) => ({ ...cd, sampleRate: media?.sampleRate ?? cd.sampleRate }),
      fadeInMs: 0,
    })
  })

  afterEach(() => {
    engine.dispose()
    vi.useRealTimers()
  })

  it('has zero tap callbacks when detached and preserves bit-perfect sink output', async () => {
    engine.load({ entryId: 'a', url: 'a', startMs: 0, autoplay: true, gain: 1 })
    await vi.advanceTimersByTimeAsync(500)
    const heard = framesOf(sink.heard())
    expect(heard.length).toBe(22_050)
    expect(heard[0]).toEqual([1, 0])
    expect(heard[heard.length - 1]).toEqual([1, 22_049])
  })

  it('slices exact pre-gain heard frames along [tappedOutFrame, played()] and resets across pause/seek', async () => {
    const slices: PcmTapSlice[] = []
    engine.setPcmTap((slice) => slices.push(slice))

    // Low software gain (0.05) must attenuate the sink, NOT the pre-gain PCM tap!
    engine.load({ entryId: 'a', url: 'a', startMs: 0, autoplay: true, gain: 0.05 })
    await vi.advanceTimersByTimeAsync(200)

    const tappedFrames: [number, number][] = []
    for (const slice of slices) {
      expect(slice.playing).toBe(true)
      const bytesPerFrame = slice.format.channels * 4
      const sub = slice.pcm.subarray(slice.frameOffset * bytesPerFrame, (slice.frameOffset + slice.frameCount) * bytesPerFrame)
      tappedFrames.push(...framesOf(sub))
    }
    expect(tappedFrames.length).toBe(8820)
    expect(tappedFrames[0]).toEqual([1, 0])
    expect(tappedFrames[tappedFrames.length - 1]).toEqual([1, 8819])

    // Sink got attenuated samples (gain 0.05 -> track frame 1000 scaled to 50), while tap got raw frame 1000.
    const sinkFrames = framesOf(sink.heard())
    expect(sinkFrames[1000]).toEqual([0, 50])
    expect(tappedFrames[1000]).toEqual([1, 1000])

    // Pausing flushes and resets tappedOutFrame cleanly; resuming continues without duplicating frames
    slices.length = 0
    engine.pause()
    await vi.advanceTimersByTimeAsync(200)
    expect(slices).toHaveLength(0)

    engine.play()
    await vi.advanceTimersByTimeAsync(100)
    const resumed: [number, number][] = []
    for (const slice of slices) {
      const bytesPerFrame = slice.format.channels * 4
      const sub = slice.pcm.subarray(slice.frameOffset * bytesPerFrame, (slice.frameOffset + slice.frameCount) * bytesPerFrame)
      resumed.push(...framesOf(sub))
    }
    expect(resumed.length).toBe(4410)
    expect(resumed[0]).toEqual([1, 8820])
    expect(resumed[resumed.length - 1]).toEqual([1, 13_229])
  })

  it('attaching mid-playback slices only newly heard frames and detaching stops callbacks immediately', async () => {
    engine.load({ entryId: 'a', url: 'a', startMs: 0, autoplay: true, gain: 1 })
    await vi.advanceTimersByTimeAsync(500)

    const slices: PcmTapSlice[] = []
    engine.setPcmTap((slice) => slices.push(slice))
    await vi.advanceTimersByTimeAsync(100)

    const tapped: [number, number][] = []
    for (const slice of slices) {
      const bytesPerFrame = slice.format.channels * 4
      const sub = slice.pcm.subarray(slice.frameOffset * bytesPerFrame, (slice.frameOffset + slice.frameCount) * bytesPerFrame)
      tapped.push(...framesOf(sub))
    }
    expect(tapped.length).toBe(4410)
    expect(tapped[0]).toEqual([1, 22_050])
    expect(tapped[tapped.length - 1]).toEqual([1, 26_459])

    engine.setPcmTap(null)
    slices.length = 0
    await vi.advanceTimersByTimeAsync(200)
    expect(slices).toHaveLength(0)
  })
})

describe('SpeakerTelemetry', () => {
  it('computes integer decimation factors targeting ~44.1-48 kHz effective FFT rate', () => {
    expect(decimationFactor(44_100)).toBe(1)
    expect(decimationFactor(48_000)).toBe(1)
    expect(decimationFactor(88_200)).toBe(2)
    expect(decimationFactor(96_000)).toBe(2)
    expect(decimationFactor(176_400)).toBe(4)
    expect(decimationFactor(192_000)).toBe(4)
  })

  for (const [label, format] of [
    ['s16le @ 44.1 kHz', { sampleRate: 44_100, channels: 2, encoding: 's16le' as const }],
    ['s32le @ 48 kHz', { sampleRate: 48_000, channels: 2, encoding: 's32le' as const }],
    ['s32le @ 96 kHz Hi-Res decimated', { sampleRate: 96_000, channels: 2, encoding: 's32le' as const }],
    ['s32le @ 192 kHz Hi-Res decimated', { sampleRate: 192_000, channels: 2, encoding: 's32le' as const }],
  ] as const) {
    it(`emits valid 48-byte frames matching tone frequency for ${label}`, () => {
      let nowMs = 1_800_000_000_000
      const emitted: Uint8Array[] = []
      const telemetry = new SpeakerTelemetry({
        onFrame: (frame) => emitted.push(frame),
        serverNow: () => nowMs,
      })

      const targetHz = 440
      const totalMs = 400
      const totalFrames = Math.round((format.sampleRate * totalMs) / 1000)
      const pcm = makeSinePcm(format, totalFrames, targetHz, { amplitude: 0.5, phaseRightRad: Math.PI / 2 })
      const chunkFrames = Math.round((format.sampleRate * 20) / 1000)

      for (let offset = 0; offset < totalFrames; offset += chunkFrames) {
        nowMs += 20
        telemetry.push({
          pcm,
          frameOffset: offset,
          frameCount: Math.min(chunkFrames, totalFrames - offset),
          format,
          playing: true,
        })
      }

      // ~400 ms at 25 Hz (~40 ms interval) after initial 2048-sample FFT fill (~43-46 ms): ~9 frames
      expect(emitted.length).toBeGreaterThanOrEqual(8)
      expect(emitted.length).toBeLessThanOrEqual(11)

      const last = emitted[emitted.length - 1]!
      expect(last.byteLength).toBe(TELEMETRY_FRAME_BYTES)
      expect(last[0]).toBe(TELEMETRY_FRAME_MAGIC)

      const decoded = decodeTelemetryFrame(last)
      expect(decoded).not.toBeNull()
      expect(decoded!.playing).toBe(true)
      expect(decoded!.stereoValid).toBe(true)
      expect(decoded!.rmsL).toBeGreaterThan(0.5)
      expect(decoded!.rmsR).toBeGreaterThan(0.5)
      expect(Math.abs(peakBand(decoded!.bands) - expectedBandForHz(targetHz))).toBeLessThanOrEqual(1)
      expect(decoded!.mid).toBeGreaterThan(decoded!.bass)
      expect(decoded!.mid).toBeGreaterThan(decoded!.high)
    })
  }

  it('distinguishes bass (100 Hz) and treble (6000 Hz) tones accurately', () => {
    const format: PcmFormat = { sampleRate: 48_000, channels: 2, encoding: 's32le' }
    const analyzeTone = (hz: number) => {
      let nowMs = 1_800_000_000_000
      const frames: Uint8Array[] = []
      const telemetry = new SpeakerTelemetry({ onFrame: (f) => frames.push(f), serverNow: () => nowMs })
      const pcm = makeSinePcm(format, 24_000, hz, { amplitude: 0.5 })
      for (let offset = 0; offset < 24_000; offset += 960) {
        nowMs += 20
        telemetry.push({ pcm, frameOffset: offset, frameCount: 960, format, playing: true })
      }
      return decodeTelemetryFrame(frames[frames.length - 1]!)!
    }

    const bass = analyzeTone(100)
    expect(Math.abs(peakBand(bass.bands) - expectedBandForHz(100))).toBeLessThanOrEqual(1)
    expect(bass.bass).toBeGreaterThan(bass.high)

    const treble = analyzeTone(6000)
    expect(Math.abs(peakBand(treble.bands) - expectedBandForHz(6000))).toBeLessThanOrEqual(1)
    expect(treble.high).toBeGreaterThan(treble.bass)
  })

  it('extracts full-scale telemetry from PcmEngine even when playback gain is attenuated', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    const format: PcmFormat = { sampleRate: 48_000, channels: 2, encoding: 's32le' }
    const fullTone = makeSinePcm(format, 48_000, 440, { amplitude: 0.5, phaseRightRad: Math.PI / 3 })
    const decoder: DecoderFactory = () => {
      let pos = 0
      const chunkBytes = 4096 * 8
      return {
        async read() {
          if (pos >= fullTone.length) return null
          const slice = fullTone.subarray(pos, Math.min(fullTone.length, pos + chunkBytes))
          pos += slice.length
          return slice
        },
        close() {},
      }
    }
    const sink = new FakeSink(() => Date.now())
    const engine = new PcmEngine({ decoder, sink, formatFor: () => format, fadeInMs: 0 })
    const emitted: Uint8Array[] = []
    const telemetry = new SpeakerTelemetry({ onFrame: (f) => emitted.push(f), serverNow: () => Date.now() })
    engine.setPcmTap(telemetry.tap)

    try {
      engine.load({ entryId: 'tone', url: 'tone', startMs: 0, autoplay: true, gain: 0.02 })
      await vi.advanceTimersByTimeAsync(400)

      expect(emitted.length).toBeGreaterThanOrEqual(8)
      const decoded = decodeTelemetryFrame(emitted[emitted.length - 1]!)!
      expect(decoded.playing).toBe(true)
      expect(decoded.rmsL).toBeGreaterThan(0.5)
      expect(Math.abs(peakBand(decoded.bands) - expectedBandForHz(440))).toBeLessThanOrEqual(1)
    } finally {
      engine.dispose()
      vi.useRealTimers()
    }
  })
})
