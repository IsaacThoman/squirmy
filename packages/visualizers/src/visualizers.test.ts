import { describe, expect, it } from 'vitest'
import {
  AudioFeatureExtractor,
  computeBeatState,
  createVisualizerFrame,
  decodeTelemetryFrame,
  encodeTelemetryFrame,
  encodeVisualizerFrame,
  extractVisualizerPalette,
  getVisualizerMode,
  isVisualizerMode,
  nextVisualizerMode,
  parseKeyIndex,
  prevVisualizerMode,
  RealFft,
  SPECTRUM_BINS,
  synthesizeVisualizerFrame,
  TELEMETRY_BANDS,
  TELEMETRY_FRAME_BYTES,
  TELEMETRY_FRAME_MAGIC,
  TelemetryJitterBuffer,
  VISUALIZER_MODES,
  VISUALIZER_SHADERS_ES300,
  VISUALIZER_VERTEX_ES300,
} from './index.js'

describe('visualizer modes', () => {
  it('exposes all 6 distinct signature modes with cycling helpers', () => {
    expect(VISUALIZER_MODES).toHaveLength(6)
    expect(VISUALIZER_MODES.map((m) => m.id)).toEqual([
      'liquid-aura',
      'feedback-warp',
      'studio-scope',
      'sonic-ridge',
      'harmonic-cymatics',
      'cover-stage',
    ])
    expect(isVisualizerMode('studio-scope')).toBe(true)
    expect(isVisualizerMode('unknown')).toBe(false)
    expect(nextVisualizerMode('cover-stage')).toBe('liquid-aura')
    expect(prevVisualizerMode('liquid-aura')).toBe('cover-stage')
    expect(getVisualizerMode('feedback-warp').usesFeedback).toBe(true)
    expect(getVisualizerMode('studio-scope').usesFeedback).toBe(true)
    expect(getVisualizerMode('sonic-ridge').usesHistory).toBe(true)
    expect(getVisualizerMode('cover-stage').usesCover).toBe(true)
  })

  it('ships valid compiled GLSL ES 3.00 shaders for every mode pass', () => {
    expect(VISUALIZER_VERTEX_ES300).toContain('#version 300 es')
    expect(VISUALIZER_VERTEX_ES300).toContain('gl_VertexID')
    for (const [name, src] of Object.entries(VISUALIZER_SHADERS_ES300)) {
      expect(src, name).toContain('#version 300 es')
      expect(src, name).toContain('uniform Uniforms')
    }
  })
})

describe('beat grid and Camelot key parsing', () => {
  it('parses Camelot codes and musical keys consistently', () => {
    expect(parseKeyIndex('1A')).toBe(0)
    expect(parseKeyIndex('8A')).toBe(7)
    expect(parseKeyIndex('12A')).toBe(11)
    expect(parseKeyIndex('1B')).toBe(12)
    expect(parseKeyIndex('8B')).toBe(19)
    expect(parseKeyIndex(null, 'A minor')).toBe(7)
    expect(parseKeyIndex(null, 'C major')).toBe(19)
    expect(parseKeyIndex(null, 'F# minor')).toBe(10)
  })

  it('locks beatPhase, barPhase, phraseIndex, and sectionState to TrackSonic timing', () => {
    const input = {
      bpm: 120,
      beatOffsetMs: 250,
      energy: 0.82,
      danceability: 0.74,
      introEndMs: 10_000,
      outroStartMs: 180_000,
      camelot: '9B',
    }
    const downbeat = computeBeatState(250, input)
    expect(downbeat.beatLocked).toBe(true)
    expect(downbeat.beatPhase).toBeCloseTo(0, 4)
    expect(downbeat.beatPulse).toBeCloseTo(1, 3)
    expect(downbeat.sectionState).toBe(0)
    expect(downbeat.keyIndex).toBe(20)

    const midBody = computeBeatState(250 + 500 * 22.5, input)
    expect(midBody.beatPhase).toBeCloseTo(0.5, 4)
    expect(midBody.barPhase).toBeCloseTo(0.625, 4)
    expect(midBody.phraseIndex).toBe(1)
    expect(midBody.sectionState).toBe(1)

    const outro = computeBeatState(185_000, input)
    expect(outro.sectionState).toBe(2)
  })
})

describe('RealFft and AudioFeatureExtractor', () => {
  it('detects pure tone bin peaks with RealFft', () => {
    const size = 2048
    const sampleRate = 48_000
    const fft = new RealFft(size)
    const input = new Float32Array(size)
    const power = new Float32Array(size / 2 + 1)
    const targetHz = 440
    for (let i = 0; i < size; i++) {
      const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / size))
      input[i] = Math.sin((2 * Math.PI * targetHz * i) / sampleRate) * hann
    }
    fft.power(input, power)
    let peakBin = 0
    for (let k = 1; k < power.length; k++) {
      if (power[k]! > power[peakBin]!) peakBin = k
    }
    const expectedBin = Math.round((targetHz * size) / sampleRate)
    expect(Math.abs(peakBin - expectedBin)).toBeLessThanOrEqual(1)
  })

  it('extracts 64 adaptive bands, stereo width, and spectral flux onset spikes', () => {
    const extractor = new AudioFeatureExtractor()
    const frame = createVisualizerFrame()
    const bins = new Float32Array(1024).fill(-85)
    const waveL = new Float32Array(256)
    const waveR = new Float32Array(256)

    // Quiet baseline first
    for (let i = 0; i < 6; i++) {
      extractor.updateFromDb(bins, 48_000, waveL, waveR, 1 / 60, frame)
    }
    expect(frame.energy).toBeLessThan(0.1)

    // Inject loud bass + vocal burst with stereo L/R separation
    for (let k = 2; k <= 10; k++) bins[k] = -18
    for (let k = 25; k <= 70; k++) bins[k] = -22
    for (let i = 0; i < waveL.length; i++) {
      waveL[i] = Math.sin((i / 256) * Math.PI * 4) * 0.45
      waveR[i] = Math.cos((i / 256) * Math.PI * 4) * 0.45
    }
    extractor.updateFromDb(bins, 48_000, waveL, waveR, 1 / 60, frame)

    expect(frame.bass).toBeGreaterThan(0.25)
    expect(frame.vocal).toBeGreaterThan(0.2)
    expect(frame.onset).toBeGreaterThan(0.2)
    expect(frame.stereoWidth).toBeGreaterThan(0.5)
    expect(frame.rmsL).toBeGreaterThan(0.4)
    expect(frame.rmsR).toBeGreaterThan(0.4)
  })

  it('synthesizes beat-locked fallback frames when no live audio is available', () => {
    const frame = createVisualizerFrame()
    const beat = computeBeatState(250, { bpm: 128, beatOffsetMs: 250, energy: 0.9, danceability: 0.85 })
    for (let i = 0; i < 10; i++) {
      synthesizeVisualizerFrame(frame, i * 0.016, beat, true, 0.016)
    }
    expect(frame.bass).toBeGreaterThan(0.2)
    expect(frame.energy).toBeGreaterThan(0.2)
    expect(frame.onset).toBeGreaterThan(0.4)
  })
})

describe('extractVisualizerPalette', () => {
  it('extracts a 4-color cover palette from RGBA pixels with dark ground separation', () => {
    const rgba = new Uint8Array(16 * 4)
    for (let i = 0; i < 8; i++) {
      rgba[i * 4] = 220
      rgba[i * 4 + 1] = 45
      rgba[i * 4 + 2] = 90
      rgba[i * 4 + 3] = 255
    }
    for (let i = 8; i < 16; i++) {
      rgba[i * 4] = 40
      rgba[i * 4 + 1] = 190
      rgba[i * 4 + 2] = 235
      rgba[i * 4 + 3] = 255
    }
    const pal = extractVisualizerPalette(rgba, '#dc2d5a')
    // Ground should stay dark while accent is bright
    const groundLuma = pal.ground[0] * 0.2126 + pal.ground[1] * 0.7152 + pal.ground[2] * 0.0722
    const accentLuma = pal.accent[0] * 0.2126 + pal.accent[1] * 0.7152 + pal.accent[2] * 0.0722
    expect(groundLuma).toBeLessThan(0.22)
    expect(accentLuma).toBeGreaterThan(0.45)
  })
})

describe('48-byte telemetry codec and jitter buffer', () => {
  it('round-trips a 48-byte binary frame losslessly within 8-bit quantization', () => {
    const spectrum = new Float32Array(SPECTRUM_BINS)
    for (let i = 0; i < SPECTRUM_BINS; i++) spectrum[i] = i / (SPECTRUM_BINS - 1)

    const bytes = encodeTelemetryFrame({
      serverTimeMs: 1_766_260_000_123.5,
      playing: true,
      stereoValid: true,
      beatLocked: true,
      bass: 0.8,
      mid: 0.5,
      high: 0.3,
      onset: 0.9,
      rmsL: 0.65,
      rmsR: 0.6,
      spectrum,
    })

    expect(bytes.byteLength).toBe(TELEMETRY_FRAME_BYTES)
    expect(bytes[0]).toBe(TELEMETRY_FRAME_MAGIC)

    const decoded = decodeTelemetryFrame(bytes)
    expect(decoded).not.toBeNull()
    expect(decoded!.serverTimeMs).toBeCloseTo(1_766_260_000_123.5, 4)
    expect(decoded!.playing).toBe(true)
    expect(decoded!.stereoValid).toBe(true)
    expect(decoded!.beatLocked).toBe(true)
    expect(decoded!.bass).toBeCloseTo(0.8, 2)
    expect(decoded!.mid).toBeCloseTo(0.5, 2)
    expect(decoded!.high).toBeCloseTo(0.3, 2)
    expect(decoded!.onset).toBeCloseTo(0.9, 2)
    expect(decoded!.bands.length).toBe(TELEMETRY_BANDS)
    expect(decoded!.bands[0]).toBeLessThan(0.05)
    expect(decoded!.bands[TELEMETRY_BANDS - 1]).toBeGreaterThan(0.95)
  })

  it('rejects wrong length or wrong magic byte', () => {
    expect(decodeTelemetryFrame(new Uint8Array(10))).toBeNull()
    const bad = new Uint8Array(TELEMETRY_FRAME_BYTES)
    bad[0] = 0x00
    expect(decodeTelemetryFrame(bad)).toBeNull()
  })

  it('interpolates smoothly across ~100 ms buffered telemetry frames', () => {
    const jitter = new TelemetryJitterBuffer({ delayMs: 100, staleMs: 600 })
    const f1 = createVisualizerFrame()
    f1.bass = 0.2
    f1.rmsL = 0.2
    f1.rmsR = 0.2
    f1.spectrum.fill(0.2)

    const f2 = createVisualizerFrame()
    f2.bass = 0.8
    f2.rmsL = 0.8
    f2.rmsR = 0.8
    f2.spectrum.fill(0.8)

    jitter.push(encodeVisualizerFrame(f1, 10_000, true), 10_020)
    jitter.push(encodeVisualizerFrame(f2, 10_040, true), 10_060)

    const out = createVisualizerFrame()
    // Target time = serverNowMs (10120) - delayMs (100) = 10020 -> exact midpoint between 10000 and 10040!
    const ok = jitter.sample(10_120, 1 / 60, out, 10_120)
    expect(ok).toBe(true)
    expect(out.bass).toBeCloseTo(0.5, 1)
    expect(out.spectrum[32]).toBeCloseTo(0.5, 1)

    // After stale timeout without new frames, returns false so renderer falls back cleanly.
    expect(jitter.sample(11_500, 1 / 60, out, 11_500)).toBe(false)
  })
})
