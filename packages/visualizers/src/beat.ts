import type { VisualizerBeatInput, VisualizerBeatState } from './types.js'

const PITCH_CLASSES: Readonly<Record<string, number>> = {
  c: 0,
  'b#': 0,
  'c#': 1,
  db: 1,
  d: 2,
  'd#': 3,
  eb: 3,
  e: 4,
  fb: 4,
  f: 5,
  'e#': 5,
  'f#': 6,
  gb: 6,
  g: 7,
  'g#': 8,
  ab: 8,
  a: 9,
  'a#': 10,
  bb: 10,
  b: 11,
  cb: 11,
}

// Circle-of-fifths Camelot positions (0..11) for minor keys (A) and major keys (B).
// 1A = G#m (8), 2A = Ebm (3), 3A = Bbm (10), 4A = Fm (5), 5A = Cm (0), 6A = Gm (7),
// 7A = Dm (2), 8A = Am (9), 9A = Em (4), 10A = Bm (11), 11A = F#m (6), 12A = C#m (1)
const MINOR_PC_TO_WHEEL = [4, 11, 6, 1, 8, 3, 10, 5, 0, 7, 2, 9] as const
// 1B = B (11), 2B = F# (6), 3B = Db (1), 4B = Ab (8), 5B = Eb (3), 6B = Bb (10),
// 7B = F (5), 8B = C (0), 9B = G (7), 10B = D (2), 11B = A (9), 12B = E (4)
const MAJOR_PC_TO_WHEEL = [7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5, 0] as const

/**
 * Parses Camelot notation ("8A", "11B") or musical key ("A minor", "F# major") into 0..23:
 * 0..11 for 1A..12A (minor), 12..23 for 1B..12B (major). Defaults to 7 (8A / A minor).
 */
export function parseKeyIndex(camelot?: string | null, key?: string | null): number {
  if (camelot) {
    const m = /^\s*(1[0-2]|[1-9])\s*([abAB])\s*$/.exec(camelot)
    if (m) {
      const num = Number(m[1]) - 1
      const isMajor = m[2]!.toUpperCase() === 'B'
      return num + (isMajor ? 12 : 0)
    }
  }
  if (key) {
    const cleaned = key.trim().toLowerCase().replace(/♯/g, '#').replace(/♭/g, 'b')
    const m = /^([a-g][#b]?)\s*(m|min|minor|maj|major)?$/.exec(cleaned)
    if (m) {
      const pc = PITCH_CLASSES[m[1]!]
      if (pc !== undefined) {
        const suffix = m[2] ?? 'major'
        const isMinor = suffix === 'm' || suffix.startsWith('min')
        return isMinor ? MINOR_PC_TO_WHEEL[pc]! : 12 + MAJOR_PC_TO_WHEEL[pc]!
      }
    }
  }
  return 7
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

/**
 * Computes exact beat phase, 4-beat bar phase, 4-bar phrase index, and song section state
 * from the playback position and TrackSonic / PlaybackTiming metadata.
 */
export function computeBeatState(positionMs: number, input?: VisualizerBeatInput | null): VisualizerBeatState {
  const rawBpm = input?.bpm
  const hasRealBpm = typeof rawBpm === 'number' && Number.isFinite(rawBpm) && rawBpm >= 40 && rawBpm <= 240
  const bpm = hasRealBpm ? rawBpm : 120
  const beatMs = 60_000 / bpm
  const offset = typeof input?.beatOffsetMs === 'number' && Number.isFinite(input.beatOffsetMs) ? input.beatOffsetMs : 0
  const beatsElapsed = Math.max(0, (positionMs - offset) / beatMs)
  const beatPhase = beatsElapsed - Math.floor(beatsElapsed)
  // Sharp kick-like exponential pulse peaking at 1.0 on downbeats and decaying cleanly.
  const beatPulse = Math.exp(-beatPhase * 6.5)
  const barBeats = beatsElapsed / 4
  const barPhase = barBeats - Math.floor(barBeats)
  const phraseIndex = Math.floor(beatsElapsed / 16)

  let sectionState = 1
  if (typeof input?.introEndMs === 'number' && input.introEndMs > 0 && positionMs < input.introEndMs) {
    sectionState = 0
  } else if (typeof input?.outroStartMs === 'number' && input.outroStartMs > 0 && positionMs >= input.outroStartMs) {
    sectionState = 2
  }

  return {
    bpm,
    beatLocked: hasRealBpm && input?.beatOffsetMs != null,
    beatPhase,
    beatPulse,
    barPhase,
    phraseIndex,
    sectionState,
    trackEnergy: clamp01(typeof input?.energy === 'number' && Number.isFinite(input.energy) ? input.energy : 0.55),
    danceability: clamp01(
      typeof input?.danceability === 'number' && Number.isFinite(input.danceability) ? input.danceability : 0.5,
    ),
    keyIndex: parseKeyIndex(input?.camelot, input?.key),
  }
}
