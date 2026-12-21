import { expect, it } from 'vitest'
import { VISUALIZER_SCENES, visualizerScene } from './visualizer-scenes.js'

it('restores each scene by its stable ID and falls back to Liquid for unknown preferences', () => {
  for (const scene of VISUALIZER_SCENES) expect(visualizerScene(scene.id)).toBe(scene)
  for (const value of [null, undefined, 'retired', 2]) {
    expect(visualizerScene(value)).toMatchObject({ id: 'liquid', index: 0 })
  }
})
