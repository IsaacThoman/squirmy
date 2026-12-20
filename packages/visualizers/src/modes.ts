import type { VisualizerModeId, VisualizerModeInfo } from './types.js'

export const DEFAULT_VISUALIZER_MODE: VisualizerModeId = 'liquid-aura'

export const VISUALIZER_MODES: readonly VisualizerModeInfo[] = [
  {
    id: 'liquid-aura',
    name: 'Liquid Aura',
    shortName: 'Aura',
    description: 'Domain-warped fluid silk painted in the album cover palette.',
    usesFeedback: false,
    usesHistory: false,
    usesCover: false,
    usesStereo: false,
    ambientCapable: true,
  },
  {
    id: 'feedback-warp',
    name: 'Feedback Warp',
    shortName: 'Warp',
    description: 'Ping-pong advection trails with curl swirl and phrase-locked symmetry shifts.',
    usesFeedback: true,
    usesHistory: false,
    usesCover: false,
    usesStereo: true,
    ambientCapable: false,
  },
  {
    id: 'studio-scope',
    name: 'Studio Scope',
    shortName: 'Scope',
    description: 'Phosphor CRT stereo vectorscope, dual oscilloscope, and 1/3-octave RTA.',
    usesFeedback: true,
    usesHistory: false,
    usesCover: false,
    usesStereo: true,
    ambientCapable: false,
  },
  {
    id: 'sonic-ridge',
    name: 'Sonic Ridge',
    shortName: 'Ridge',
    description: 'Scrolling 3D spectrogram terrain receding toward a beat-locked horizon.',
    usesFeedback: false,
    usesHistory: true,
    usesCover: false,
    usesStereo: false,
    ambientCapable: false,
  },
  {
    id: 'harmonic-cymatics',
    name: 'Harmonic Cymatics',
    shortName: 'Cymatics',
    description: 'Chladni standing-wave mandalas tuned to the song key and live spectrum.',
    usesFeedback: false,
    usesHistory: false,
    usesCover: false,
    usesStereo: false,
    ambientCapable: false,
  },
  {
    id: 'cover-stage',
    name: 'Cover Stage',
    shortName: 'Stage',
    description: 'Volumetric god-rays sampled from the cover art with vocal-reactive bokeh.',
    usesFeedback: false,
    usesHistory: false,
    usesCover: true,
    usesStereo: false,
    ambientCapable: true,
  },
] as const

const BY_ID = new Map<VisualizerModeId, VisualizerModeInfo>(VISUALIZER_MODES.map((m) => [m.id, m]))

export function isVisualizerMode(value: unknown): value is VisualizerModeId {
  return typeof value === 'string' && BY_ID.has(value as VisualizerModeId)
}

export function getVisualizerMode(id: VisualizerModeId): VisualizerModeInfo {
  return BY_ID.get(id) ?? VISUALIZER_MODES[0]!
}

export function nextVisualizerMode(current: VisualizerModeId): VisualizerModeId {
  const index = VISUALIZER_MODES.findIndex((m) => m.id === current)
  const next = VISUALIZER_MODES[(index + 1 + VISUALIZER_MODES.length) % VISUALIZER_MODES.length]
  return next ? next.id : DEFAULT_VISUALIZER_MODE
}

export function prevVisualizerMode(current: VisualizerModeId): VisualizerModeId {
  const index = VISUALIZER_MODES.findIndex((m) => m.id === current)
  const prev = VISUALIZER_MODES[(index - 1 + VISUALIZER_MODES.length) % VISUALIZER_MODES.length]
  return prev ? prev.id : DEFAULT_VISUALIZER_MODE
}
