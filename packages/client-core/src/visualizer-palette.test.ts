import { rgbaToThumbHash } from 'thumbhash'
import { expect, it } from 'vitest'
import { visualizerArtwork } from './visualizer-palette.js'

it('keeps the cover in texture space and makes four distinct accents even for a solid red cover', () => {
  const pixels = Uint8Array.from({ length: 4 * 12 * 10 }, (_, i) => [255, 0, 0, 255][i % 4]!)
  const thumbhash = Buffer.from(rgbaToThumbHash(12, 10, pixels)).toString('base64')
  const { cover, palette } = visualizerArtwork({ thumbhash, color: null })
  expect(cover).toHaveLength(32 * 32 * 4)
  expect(cover.every((n, i) => i % 4 === 0 || i % 4 === 3 ? n > 225 : n < 30)).toBe(true)
  expect(palette[0]).toBeGreaterThan(0.9)
  expect(palette[1]).toBeLessThan(0.5)
  expect(new Set([0, 3, 6, 9].map(i => palette.slice(i, i + 3).join(','))).size).toBe(4)
})

it('always has a usable palette and texture for missing, invalid and flat artwork', () => {
  for (const color of [null, '#000000', '#ffffff', '#808080', '#ffe100', '#0000ff', 'invalid']) {
    const { palette, cover } = visualizerArtwork({ thumbhash: '!!!', color })
    expect(palette).toHaveLength(12)
    expect(palette.every(n => n >= 0 && n <= 1)).toBe(true)
    expect(cover).toHaveLength(32 * 32 * 4)
    expect(cover.every(n => Number.isInteger(n) && n >= 0 && n <= 255)).toBe(true)
    expect(cover.slice(0, 3)).not.toEqual(cover.slice(-4, -1))
  }
})
