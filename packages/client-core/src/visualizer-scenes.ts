// Store stable IDs in preferences. Only the renderer needs the shader's numeric selector.
export const VISUALIZER_SCENES = ([
  { id: 'liquid', name: 'Liquid' },
  { id: 'nightDrive', name: 'Night Drive' },
  { id: 'ferrofluid', name: 'Ferrofluid' },
  { id: 'interference', name: 'Interference' },
  { id: 'moltenGlass', name: 'Molten Glass' },
  { id: 'feedback', name: 'Feedback' },
  { id: 'silk', name: 'Silk' },
] as const).map((scene, index) => ({ ...scene, index }))

export type VisualizerSceneId = typeof VISUALIZER_SCENES[number]['id']

export function visualizerScene(value: unknown) {
  return VISUALIZER_SCENES.find(scene => scene.id === value) ?? VISUALIZER_SCENES[0]!
}
