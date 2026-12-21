// Store stable IDs in preferences. Only the renderer needs the shader's numeric selector.
export const VISUALIZER_SCENES = ([
  { id: 'liquid', name: 'Liquid' },
  { id: 'singularity', name: 'Singularity' },
  { id: 'bloom', name: 'Bloom' },
  { id: 'nightDrive', name: 'Night Drive' },
  { id: 'equalizer', name: 'Equalizer' },
  { id: 'aurora', name: 'Aurora' },
  { id: 'helix', name: 'Helix' },
  { id: 'opal', name: 'Opal' },
  { id: 'cathedral', name: 'Cathedral' },
  { id: 'hyperdrive', name: 'Hyperdrive' },
  { id: 'tides', name: 'Tides' },
  { id: 'chrome', name: 'Chrome' },
  { id: 'lanterns', name: 'Lanterns' },
  { id: 'monolith', name: 'Monolith' },
  { id: 'phosphor', name: 'Phosphor' },
  { id: 'supernova', name: 'Supernova' },
] as const).map((scene, index) => ({ ...scene, index }))

export type VisualizerSceneId = typeof VISUALIZER_SCENES[number]['id']

export function visualizerScene(value: unknown) {
  return VISUALIZER_SCENES.find(scene => scene.id === value) ?? VISUALIZER_SCENES[0]!
}
