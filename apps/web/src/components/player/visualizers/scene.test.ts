import { VISUALIZER_SCENES } from '@squirmy/client-core'
import type { TrackSonic } from '@squirmy/contracts'
import { expect, it } from 'vitest'
import fragment from '../../../../../../packages/visualizers/visualizer.frag?raw'
import { AudioFrame } from '@/player/visualizer-audio'
import { setFrame, setSong, smoothLevels } from './scene'

const timing = { bpm: 120, beatOffsetMs: 90, introEndMs: 1000, outroStartMs: 4000, audibleStartMs: 0, audibleEndMs: null }
const palette = [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0]

it('keeps the numeric shader switch in sync with the scene picker', () => {
  const cases = [...fragment.matchAll(/case (\d+):\s*c = (\w+)\(/g)]
  expect(cases.map(([, index, id]) => [Number(index), id]))
    .toEqual(VISUALIZER_SCENES.slice(1).map(({ index, id }) => [index, id]))
  expect(fragment).toContain('default: c = liquid(p)')
})

it('sends the scene and 32 peak levels from local or Connect audio without changing the section', () => {
  const u = new Float32Array(64)
  setSong(u, { timing, palette }, 4500)
  const audio = new AudioFrame()
  audio.bands.set([.5, .25, 0, .75])
  audio.bands[63] = 1
  setFrame(u, 4, audio)
  expect(Array.from(u.slice(28, 34))).toEqual([2, 4, 0, 0, .5, .75])
  expect(u[63]).toBe(1)
  const bands = Float32Array.from({ length: 32 }, (_, i) => i / 32)
  audio.remote({ bands })
  setFrame(u, 15, audio)
  expect(u[29]).toBe(15)
  expect(u.slice(32)).toEqual(bands)
})

it('uses the playing copy for the section across seeks', () => {
  const u = new Float32Array(64)
  const song = { timing, palette }
  setSong(u, song, 1340)
  expect(Array.from(u.slice(4, 12))).toEqual([1, 0, 0, 0, 0, 1, 0, 0])
  expect(u[28]).toBe(1)
  setSong(u, song, 4000)
  expect(u[28]).toBe(2)
  setSong(u, song, 590)
  expect(u[28]).toBe(0)
})

it('does not take a section from another edition when the playing copy is unknown', () => {
  const u = new Float32Array(64)
  const sonic: TrackSonic = {
    files: ['one', 'two'].map(fileId => ({ ...timing, fileId })), analyzed: true,
    bpm: null, bpmSource: null, key: null, camelot: '8A', keySource: null, energy: .25, danceability: null, moods: [],
  }
  setSong(u, { sonic, palette }, 100)
  expect(u[28]).toBe(1)
  expect(u[27]).toBe(.25)
})

it('smooths only live levels, recovering immediately on seek and scene changes', () => {
  const previous = new Float32Array(64)
  const u = new Float32Array(64)
  u[29] = 4
  u[63] = 1
  smoothLevels(u, previous)
  u[2] = .025
  u[20] = u[27] = u[28] = 1
  u[63] = 0
  smoothLevels(u, previous)
  expect(u[20]).toBeCloseTo(1 - Math.exp(-1))
  expect(u[63]).toBeCloseTo(Math.exp(-.025 / .12))
  expect(Array.from(u.slice(27, 30))).toEqual([1, 1, 4])
  u[2] = 30
  u[20] = 0
  smoothLevels(u, previous)
  expect(u[20]).toBe(0)
  u[2] = 30.016
  u[29] = 1
  u[20] = 1
  smoothLevels(u, previous)
  expect(u[20]).toBe(1)
})
