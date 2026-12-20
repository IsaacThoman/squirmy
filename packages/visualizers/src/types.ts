export const SPECTRUM_BINS = 64
export const WAVEFORM_SAMPLES = 128
export const HISTORY_ROWS = 64
export const TELEMETRY_BANDS = 32
export const TELEMETRY_FRAME_BYTES = 48
export const TELEMETRY_FRAME_MAGIC = 0x51
export const UNIFORM_FLOAT_COUNT = 48

export type VisualizerModeId =
  | 'liquid-aura'
  | 'feedback-warp'
  | 'studio-scope'
  | 'sonic-ridge'
  | 'harmonic-cymatics'
  | 'cover-stage'

export interface VisualizerModeInfo {
  readonly id: VisualizerModeId
  readonly name: string
  readonly shortName: string
  readonly description: string
  readonly usesFeedback: boolean
  readonly usesHistory: boolean
  readonly usesCover: boolean
  readonly usesStereo: boolean
  readonly ambientCapable: boolean
}

export type RgbColor = readonly [number, number, number]

export interface VisualizerPalette {
  /** Deep ground / dark base color (RGB 0..1). */
  readonly ground: RgbColor
  /** Primary dominant cover color (RGB 0..1). */
  readonly primary: RgbColor
  /** Secondary vibrant cover color (RGB 0..1). */
  readonly secondary: RgbColor
  /** Bright accent / highlight color (RGB 0..1). */
  readonly accent: RgbColor
}

export interface VisualizerBeatInput {
  readonly bpm?: number | null
  readonly beatOffsetMs?: number | null
  readonly energy?: number | null
  readonly danceability?: number | null
  readonly introEndMs?: number | null
  readonly outroStartMs?: number | null
  readonly camelot?: string | null
  readonly key?: string | null
}

export interface VisualizerBeatState {
  readonly bpm: number
  readonly beatLocked: boolean
  /** 0..1 within current beat. */
  readonly beatPhase: number
  /** 0..1 sharp exponential envelope peaking on each beat. */
  readonly beatPulse: number
  /** 0..1 within a 4-beat bar. */
  readonly barPhase: number
  /** Monotonic 4-bar phrase index (for symmetry/camera shifts). */
  readonly phraseIndex: number
  /** 0 = intro, 1 = body, 2 = outro. */
  readonly sectionState: number
  /** 0..1 track-level energy. */
  readonly trackEnergy: number
  /** 0..1 track-level danceability. */
  readonly danceability: number
  /** 0..23 Camelot/key index (0..11 minor 1A..12A, 12..23 major 1B..12B). */
  readonly keyIndex: number
}

export interface VisualizerFrame {
  /** 64 log-spaced spectrum bins (20 Hz..16 kHz), normalized 0..1. */
  readonly spectrum: Float32Array
  /** 64 peak-hold caps with gravity decay, normalized 0..1. */
  readonly peaks: Float32Array
  /** 64 smoothed low-latency envelope bins, normalized 0..1. */
  readonly smoothSpectrum: Float32Array
  /** Previous frame spectrum for temporal blending. */
  readonly prevSpectrum: Float32Array
  /** 128 left-channel waveform samples in [-1, 1]. */
  readonly waveformL: Float32Array
  /** 128 right-channel waveform samples in [-1, 1]. */
  readonly waveformR: Float32Array
  subBass: number
  bass: number
  mid: number
  vocal: number
  high: number
  energy: number
  onset: number
  centroid: number
  stereoWidth: number
  rmsL: number
  rmsR: number
}

export interface TelemetryFrame {
  readonly serverTimeMs: number
  readonly playing: boolean
  readonly stereoValid: boolean
  readonly beatLocked: boolean
  readonly bass: number
  readonly mid: number
  readonly high: number
  readonly onset: number
  readonly rmsL: number
  readonly rmsR: number
  /** 32 quantized log-spaced spectrum bands (0..1). */
  readonly bands: Float32Array
}

export function createVisualizerFrame(): VisualizerFrame {
  return {
    spectrum: new Float32Array(SPECTRUM_BINS),
    peaks: new Float32Array(SPECTRUM_BINS),
    smoothSpectrum: new Float32Array(SPECTRUM_BINS),
    prevSpectrum: new Float32Array(SPECTRUM_BINS),
    waveformL: new Float32Array(WAVEFORM_SAMPLES),
    waveformR: new Float32Array(WAVEFORM_SAMPLES),
    subBass: 0,
    bass: 0,
    mid: 0,
    vocal: 0,
    high: 0,
    energy: 0,
    onset: 0,
    centroid: 0.35,
    stereoWidth: 0.25,
    rmsL: 0,
    rmsR: 0,
  }
}
