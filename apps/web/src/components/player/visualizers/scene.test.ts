import { VISUALIZER_SCENES } from '@squirmy/client-core'
import type { TrackSonic } from '@squirmy/contracts'
import { expect, it } from 'vitest'
import fragment from '../../../../../../packages/visualizers/visualizer.frag?raw'
import { AudioFrame } from '@/player/visualizer-audio'
import { setFrame, setSong, smoothLevels, UNIFORM_FLOATS } from './scene'

const timing = { bpm: 120, beatOffsetMs: 90, introEndMs: 1000, outroStartMs: 4000, audibleStartMs: 0, audibleEndMs: null }
const palette = [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0]

it('keeps the shader layout and numeric switch in sync with the web renderer and picker', () => {
  expect(fragment).toContain(`uniform vec4 u[${UNIFORM_FLOATS / 4}]`)
  const cases = [...fragment.matchAll(/case (\d+):\s*c = (\w+)\(/g)]
  expect(cases.map(([, index, id]) => [Number(index), id]))
    .toEqual(VISUALIZER_SCENES.slice(1).map(({ index, id }) => [index, id]))
  expect(fragment).toContain('default: c = liquid(p)')
})

it('preserves all 64 local bands and maps each Connect band to a pair without changing the section', () => {
  const u = new Float32Array(UNIFORM_FLOATS)
  setSong(u, { timing, palette }, 4500)
  const audio = new AudioFrame()
  audio.bands.set([.5, .25, 0, .75])
  audio.bands[63] = 1
  setFrame(u, 4, audio)
  expect(Array.from(u.slice(28, 32))).toEqual([2, 4, 0, 0])
  expect(u.slice(32, 96)).toEqual(audio.bands)
  const bands = Float32Array.from({ length: 32 }, (_, i) => i / 32)
  audio.remote({ bands })
  setFrame(u, 6, audio)
  expect(u[29]).toBe(6)
  expect(u.slice(32, 96)).toEqual(Float32Array.from({ length: 64 }, (_, i) => bands[i >> 1]))
})

it('uses the playing copy for the section across seeks', () => {
  const u = new Float32Array(UNIFORM_FLOATS)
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
  const u = new Float32Array(UNIFORM_FLOATS)
  const sonic: TrackSonic = {
    files: ['one', 'two'].map(fileId => ({ ...timing, fileId })), analyzed: true,
    bpm: null, bpmSource: null, key: null, camelot: '8A', keySource: null, energy: .25, danceability: null, moods: [],
  }
  setSong(u, { sonic, palette }, 100)
  expect(u[28]).toBe(1)
  expect(u[27]).toBe(.25)
})

it('follows the live spectrum quickly and feeds each history row from the one before it', () => {
  const previous = new Float32Array(UNIFORM_FLOATS)
  const u = new Float32Array(UNIFORM_FLOATS)
  u[29] = 4
  u[95] = 1
  smoothLevels(u, previous)
  expect([u[159], u[223], u[287]]).toEqual([1, 1, 1])
  u[2] = .025
  u[21] = u[24] = u[27] = u[28] = u[32] = 1
  u[95] = 0
  smoothLevels(u, previous)
  expect(u[21]).toBeCloseTo(1 - Math.exp(-1), 6)
  expect(u[7]).toBeCloseTo(.025 * 1.25 * (1 - Math.exp(-1)), 6)
  expect(u[32]).toBeCloseTo(1 - Math.exp(-.025 / .012), 6)
  expect(u[95]).toBeCloseTo(Math.exp(-.025 / .085), 6)
  expect(u[96]).toBeCloseTo(u[32] * (1 - Math.exp(-.025 / .085)), 6)
  expect(u[160]).toBeCloseTo(u[96] * (1 - Math.exp(-.025 / .17)), 6)
  expect(u[224]).toBeCloseTo(u[160] * (1 - Math.exp(-.025 / .34)), 6)
  expect(Array.from(u.slice(27, 30))).toEqual([1, 1, 4])
  const phase = u[7]
  u[2] = .05
  u[21] = u[24] = 0
  smoothLevels(u, previous)
  expect(u[21]).toBeCloseTo((1 - Math.exp(-1)) * Math.exp(-.025 / .12), 6)
  expect(u[7]).toBeCloseTo(phase + .025 * 1.25 * u[21], 6)
})

it('keeps the accumulated motion when the playback clock pauses', () => {
  const previous = new Float32Array(UNIFORM_FLOATS)
  previous[2] = 12
  previous[7] = 3.5
  previous[29] = 1
  const u = previous.slice()
  u[7] = 0
  smoothLevels(u, previous)
  expect(u[7]).toBe(3.5)
})

it.each([
  ['seek', 1, 1, 30],
  ['scene change', 1, 2, 1.01],
  ['original Liquid', 0, 0, 1.01],
] as const)('uses raw levels, fresh history and zero phase on %s', (_, before, scene, time) => {
  const previous = new Float32Array(UNIFORM_FLOATS)
  previous[2] = 1
  previous[7] = 42
  previous[29] = before
  const u = new Float32Array(UNIFORM_FLOATS)
  u[2] = time
  u[29] = scene
  u[21] = u[32] = 1
  u[95] = .25
  smoothLevels(u, previous)
  expect(u[7]).toBe(0)
  expect(u[21]).toBe(1)
  expect(u[32]).toBe(1)
  for (const i of [96, 160, 224]) expect(u.slice(i, i + 64)).toEqual(u.slice(32, 96))
})
