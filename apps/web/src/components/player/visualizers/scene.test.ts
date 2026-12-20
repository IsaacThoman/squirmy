import type { TrackSonic } from '@squirmy/contracts'
import { expect, it } from 'vitest'
import { AudioFrame } from '@/player/visualizer-audio'
import { AudioTexture, setSong } from './scene'

const timing = { bpm: 120, beatOffsetMs: 90, introEndMs: 1000, outroStartMs: 4000, audibleStartMs: 0, audibleEndMs: null }
const palette = [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0]

it('uses the playing copy for the beat phase and section across seeks', () => {
  const u = new Float32Array(44)
  const song = { timing, palette, remote: true }
  setSong(u, song, 1340)
  expect(u[11]).toBe(1)
  expect(u[32]).toBe(.5)
  expect(u[33]).toBe(2.5)
  expect(u[36]).toBe(1)
  setSong(u, song, 4000)
  expect(u[36]).toBe(2)
  setSong(u, song, 590)
  expect(u[36]).toBe(0)
  expect(u[32]).toBe(0)
})

it('does not take an offset from another edition when the playing copy is unknown', () => {
  const u = new Float32Array(44)
  const sonic: TrackSonic = {
    files: ['one', 'two'].map(fileId => ({ ...timing, fileId })), analyzed: true,
    bpm: null, bpmSource: null, key: null, camelot: '8A', keySource: null, energy: .25, danceability: null, moods: [],
  }
  setSong(u, { sonic, palette, remote: false }, 1340)
  expect(u[33]).toBe(-1)
  expect(u[34]).toBe(.25)
  expect(u[37]).toBe(8)
})

it('packs the scope with separate traces and places a mono signal on the vertical axis', () => {
  const audio = new AudioFrame()
  const texture = new AudioTexture()
  audio.left.fill(.25)
  audio.right.fill(.25)
  audio.leftRms = audio.rightRms = .25
  texture.update(2, audio, .01)
  const { pixels } = texture
  expect(pixels.slice(1024, 1026)).toEqual(new Uint8Array([179, 179]))
  expect(pixels[(181 * 256 + 128) * 4]).toBe(255)
})

it('advances real spectral history at 15 Hz, with falling peak caps and a reset after leaving Ridge', () => {
  const audio = new AudioFrame()
  const texture = new AudioTexture()
  const remote = new Float32Array(32)
  remote[0] = 1
  audio.remote({ bands: remote })
  texture.update(3, audio, .01)
  expect(texture.pixels[2050]).toBe(255)
  expect(texture.pixels[2054]).toBe(255)
  audio.remote(null)
  texture.update(3, audio, .01)
  expect(texture.pixels[0]).toBe(0)
  expect(texture.pixels[1]).toBeGreaterThan(240)
  expect(texture.pixels[2050]).toBe(255)
  texture.update(3, audio, .06)
  expect(texture.pixels[2050]).toBe(0)
  expect(texture.pixels[3074]).toBe(255)
  texture.update(2, audio, .02)
  texture.update(3, audio, .02)
  expect(texture.pixels[3074]).toBe(0)
})
