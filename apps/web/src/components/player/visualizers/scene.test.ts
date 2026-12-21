import type { TrackSonic } from '@squirmy/contracts'
import { expect, it } from 'vitest'
import { setSong } from './scene'

const timing = { bpm: 120, beatOffsetMs: 90, introEndMs: 1000, outroStartMs: 4000, audibleStartMs: 0, audibleEndMs: null }
const palette = [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0]

it('uses the playing copy for the section across seeks', () => {
  const u = new Float32Array(32)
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
  const u = new Float32Array(32)
  const sonic: TrackSonic = {
    files: ['one', 'two'].map(fileId => ({ ...timing, fileId })), analyzed: true,
    bpm: null, bpmSource: null, key: null, camelot: '8A', keySource: null, energy: .25, danceability: null, moods: [],
  }
  setSong(u, { sonic, palette }, 100)
  expect(u[28]).toBe(1)
  expect(u[27]).toBe(.25)
})
