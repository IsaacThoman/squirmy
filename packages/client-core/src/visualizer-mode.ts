export const VISUALIZER_MODES = [
  { id: 'liquid', name: 'Liquid' },
  { id: 'milkdrop', name: 'MilkDrop' },
] as const

export type VisualizerModeId = typeof VISUALIZER_MODES[number]['id']

export function visualizerMode(value: unknown): typeof VISUALIZER_MODES[number] {
  return VISUALIZER_MODES.find(mode => mode.id === value) ?? VISUALIZER_MODES[0]
}
