import { rgbaToThumbHash } from 'thumbhash'
import { describe, expect, it } from 'vitest'
import { gradientPixels } from './backdrop.js'
import {
  artTone, artToneLimits, blankTone, coverTone, decodeThumbhash, headingTitle, likedCoverTone, linearToOklab, madeCoverLayout, mixCoverName, mixTitle,
  srgbToLinear,
} from './cover-art.js'

const linear = (hex: string) => [1, 3, 5].map(at => srgbToLinear(parseInt(hex.slice(at, at + 2), 16)))
const luminance = (hex: string) => {
  const [r, g, b] = linear(hex)
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}
const lch = (hex: string) => {
  const [, a, b] = linearToOklab(...(linear(hex) as [number, number, number]))
  return { chroma: Math.hypot(a, b), hue: (Math.atan2(b, a) * 180 / Math.PI + 360) % 360 }
}
const hueGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180)
const gradient = (colors: string[]) => Buffer.from(rgbaToThumbHash(16, 16, gradientPixels(colors, 16))).toString('base64')

describe('artTone', () => {
  it('takes a cover\'s hue, deep enough for white text', () => {
    const covers = [gradient(['#FF8FA3', '#FF8FA3', '#7FD6B5']), gradient(['#FFF200', '#FFF200']), gradient(['#3366FF', '#3366FF'])]
    for (const thumbhash of covers) expect(contrast('#ffffff', artTone({ color: '#808080', thumbhash }))).toBeGreaterThanOrEqual(4.5)
    expect(hueGap(lch(artTone({ color: null, thumbhash: gradient(['#3366FF', '#3366FF']) })).hue, lch('#3366FF').hue)).toBeLessThan(10)
  })

  it('holds a loud cover\'s colour back and leaves a gray one gray', () => {
    expect(lch(artTone({ color: '#FF0000', thumbhash: null })).chroma).toBeLessThan(artToneLimits.chroma + 0.002)
    expect(lch(artTone({ color: '#808080', thumbhash: null })).chroma).toBeLessThan(0.005)
  })

  it('is the blank tone without art, or with a hash that does not decode', () => {
    expect(artTone(null)).toBe(blankTone)
    expect(artTone({ color: null, thumbhash: null })).toBe(blankTone)
    expect(artTone({ color: null, thumbhash: '!!' })).toBe(blankTone)
  })

  // The watch's port (SquirmyKit `ArtTone`, `ArtToneTests.swift`) expects these same colours.
  it('makes the colours the other apps are checked against', () => {
    expect(['#3366ff', '#ff0000', '#ffd000', '#808080', '#2a9d8f'].map(color => artTone({ color }))).toEqual(['#2f4989', '#7e3127', '#5e4b02', '#4d4d4d', '#0d5951'])
    expect(artTone({ thumbhash: '7pgCDwpveHhPd4d2iIiHd4eI9/Zkb08G' })).toBe('#7d2e40')
  })
})

describe('decodeThumbhash', () => {
  it('reads standard and URL-safe base64, with or without padding', () => {
    const hash = gradient(['#3366FF', '#FF8FA3'])
    const decoded = decodeThumbhash(hash)
    expect(decoded?.w).toBeGreaterThan(0)
    expect(decodeThumbhash(hash.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'))).toEqual(decoded)
    expect(decodeThumbhash('')).toBeNull()
  })
})

describe('the fixed covers', () => {
  it('are one colour in every theme and white text reads on Liked Songs\'', () => {
    expect(likedCoverTone).toBe('#7862B4')
    expect(contrast('#ffffff', likedCoverTone)).toBeGreaterThanOrEqual(4.5)
    expect(contrast('#ffffff', blankTone)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('madeCoverLayout', () => {
  it('fits three tiles and two gaps between its insets', () => {
    const layout = madeCoverLayout(150)
    expect(layout.tile * 3 + layout.gap * 2 + layout.inset * 2).toBeCloseTo(150)
    expect(madeCoverLayout(40).tileRadius).toBe(2)
  })
})

describe('mixTitle', () => {
  it('titles a daily mix by its label, without its slot', () => {
    expect(mixTitle('Mix 3 · Indie Folk')).toBe('Indie Folk Mix')
    expect(mixTitle('Mix 12 · Hip Hop & Rock')).toBe('Hip Hop & Rock Mix')
  })

  it('leaves any other name as it is', () => {
    expect(mixTitle('Your library, daily')).toBe('Your library, daily')
    expect(mixTitle('Similar to Pale Fruit')).toBe('Similar to Pale Fruit')
    expect(mixTitle('Mix')).toBe('Mix')
  })
})

describe('headingTitle', () => {
  it('title-cases the server’s section titles', () => {
    expect(headingTitle('Made for you')).toBe('Made for You')
    expect(headingTitle('Your top artists')).toBe('Your Top Artists')
    expect(headingTitle('Most played')).toBe('Most Played')
    expect(headingTitle('New on this server')).toBe('New on This Server')
    expect(headingTitle('Recently added')).toBe('Recently Added')
  })

  it('keeps a name inside a title as it is written', () => {
    expect(headingTitle('Similar to Magdalena Bay')).toBe('Similar to Magdalena Bay')
    expect(headingTitle('Similar to bôa')).toBe('Similar to bôa')
    expect(headingTitle('Similar to The Orchard')).toBe('Similar to The Orchard')
    expect(headingTitle('Similar to new order')).toBe('Similar to new order')
  })

  it('keeps an empty title empty', () => {
    expect(headingTitle('')).toBe('')
  })
})

describe('mixCoverName', () => {
  it('titles a daily mix and keeps a custom mix\'s name', () => {
    expect(mixCoverName('Mix 1 · Indie Folk')).toBe('Indie Folk Mix')
    expect(mixCoverName('Mix 3 · Late', true)).toBe('Mix 3 · Late')
  })
})

describe('coverTone and srgbToLinear optimizations', () => {
  it('matches exact sRGB transfer curve for every integer byte 0–255', () => {
    for (let i = 0; i <= 255; i++) {
      const c = i / 255
      const expected = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      expect(srgbToLinear(i)).toBe(expected)
    }
  })

  it('writes exact OKLab lightness into lightnessOut while computing coverTone', () => {
    const rgba = gradientPixels(['#E03C54', '#3080F0', '#F0D040'], 16)
    const count = 16 * 16
    const lin = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      lin[i * 3] = srgbToLinear(rgba[i * 4]!)
      lin[i * 3 + 1] = srgbToLinear(rgba[i * 4 + 1]!)
      lin[i * 3 + 2] = srgbToLinear(rgba[i * 4 + 2]!)
    }
    const lightnessOut = new Float32Array(count)
    const toneA = coverTone(lin, 'dark')
    const toneB = coverTone(lin, 'dark', lightnessOut)
    expect(toneB).toEqual(toneA)
    for (let i = 0; i < count; i++) {
      const [L] = linearToOklab(lin[i * 3]!, lin[i * 3 + 1]!, lin[i * 3 + 2]!)
      expect(lightnessOut[i]).toBeCloseTo(L, 6)
    }
  })
})
