import { describe, expect, it } from 'vitest'
import { artworkText, backdropBand, backdropColor, backdropDim, backdropPixel, backdropPixels, formatPillAlpha, gradientPixels, vibrantBackdropBand, type BackdropAppearance } from './backdrop.js'

const channels = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16))
const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map(c => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}
const toHex = (rgb: ArrayLike<number>) => `#${Array.from(rgb).map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`
/** A `#RRGGBBAA` colour as it shows over `under`. */
const shown = (color: string, under: string) => {
  if (color.length !== 9) return color
  const alpha = parseInt(color.slice(7), 16) / 255
  const top = channels(color)
  return toHex(channels(under).map((c, index) => top[index]! * alpha + c * (1 - alpha)))
}

// Covers' colours at their extremes: white, black, pure primaries, and the pale and muddy middles between.
const samples: [number, number, number][] = []
for (const r of [0, 64, 128, 200, 255]) for (const g of [0, 64, 128, 200, 255]) for (const b of [0, 64, 128, 200, 255]) samples.push([r, g, b])

// Every way a backdrop is drawn: each appearance, dimmed and vibrant.
const modes = (['dark', 'light'] as const).flatMap(appearance => [false, true].map(vibrant => [appearance, vibrant] as const))

describe('backdropPixel', () => {
  it.each(modes)('keeps %s text readable over every colour (vibrant: %s)', (appearance, vibrant) => {
    const palette = artworkText[appearance]
    for (const sample of samples) {
      const under = toHex(backdropPixel(...sample, appearance, { vibrant }))
      expect(contrast(shown(palette.text, under), under), under).toBeGreaterThanOrEqual(7)
      expect(contrast(shown(palette.muted, under), under), under).toBeGreaterThanOrEqual(4.5)
      // Quieter text and a gray song's credit are large or secondary, as in the plain palettes: 3:1.
      expect(contrast(shown(palette.quiet, under), under), under).toBeGreaterThanOrEqual(3)
      expect(contrast(shown(palette.fadedCredit, under), under), under).toBeGreaterThanOrEqual(3)
      // The format pill's label over its fill.
      const fill = shown(palette.formatPill, under)
      expect(contrast(shown(palette.formatPillLabel, fill), fill), under).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each<BackdropAppearance>(['dark', 'light'])('gives the %s format pill the text at its alphas', appearance => {
    const { text, formatPill, formatPillLabel } = artworkText[appearance]
    expect(formatPill).toBe(`${text}${formatPillAlpha.fill}`)
    expect(formatPillLabel).toBe(`${text}${formatPillAlpha.label}`)
  })

  it.each<BackdropAppearance>(['dark', 'light'])('holds %s colours in their band', appearance => {
    for (const sample of samples) {
      const held = luminance(toHex(backdropPixel(...sample, appearance)))
      // Held colours are whole bytes, so they land within a rounding of the edge.
      if (appearance === 'dark') expect(held).toBeLessThanOrEqual(backdropBand.dark + 0.005)
      else expect(held).toBeGreaterThanOrEqual(backdropBand.light - 0.005)
    }
  })

  it('doubles the saturation of a colour already in the band', () => {
    // A dark, muted red: its channels move twice as far from its luma, then dim together.
    const [r, g, b] = backdropPixel(60, 30, 30, 'dark')
    expect(r / g).toBeGreaterThan(3)
    expect(g).toBe(b)
  })

  it('dims a dark colour already under the band, not only the brightest', () => {
    // A dark gray: saturation leaves it alone, so only the dimming moves it.
    const held = luminance(toHex(backdropPixel(50, 50, 50, 'dark')))
    expect(held).toBeCloseTo(luminance('#323232') * backdropDim, 3)
    expect(held).toBeLessThan(backdropBand.dark)
  })

  it('holds vibrant dark colours under the band before the dimming', () => {
    for (const sample of samples) {
      const held = luminance(toHex(backdropPixel(...sample, 'dark', { vibrant: true })))
      expect(held).toBeLessThanOrEqual(vibrantBackdropBand + 0.005)
      // Never dimmer than the default draws the same colour.
      expect(held).toBeGreaterThanOrEqual(luminance(toHex(backdropPixel(...sample, 'dark'))) - 0.0005)
    }
  })

  it('leaves a vibrant dark colour under the band as saturated, undimmed', () => {
    // The dark, muted red at twice the saturation, and nothing more.
    expect(backdropPixel(60, 30, 30, 'dark', { vibrant: true })).toEqual([84, 24, 24])
    const gray = backdropPixel(50, 50, 50, 'dark', { vibrant: true })
    expect(gray).toEqual([50, 50, 50])
  })

  it('draws a light backdrop the same whether vibrant or not', () => {
    for (const sample of samples) expect(backdropPixel(...sample, 'light', { vibrant: true })).toEqual(backdropPixel(...sample, 'light'))
  })

  it('keeps the hue while darkening a bright colour', () => {
    const [r, g, b] = backdropPixel(240, 200, 80, 'dark')
    expect(r).toBeGreaterThan(g)
    expect(g).toBeGreaterThan(b)
  })

  it('leaves gray gray', () => {
    const [r, g, b] = backdropPixel(128, 128, 128, 'light')
    expect(r).toBe(g)
    expect(g).toBe(b)
  })
})

describe('backdropPixels', () => {
  it('holds every pixel and makes it opaque', () => {
    const rgba = new Uint8Array([255, 255, 255, 0, 10, 200, 40, 128])
    backdropPixels(rgba, 'dark')
    expect([...rgba.slice(0, 3)]).toEqual(backdropPixel(255, 255, 255, 'dark'))
    expect([...rgba.slice(4, 7)]).toEqual(backdropPixel(10, 200, 40, 'dark'))
    expect([rgba[3], rgba[7]]).toEqual([255, 255])
  })

  it('passes vibrant on to each pixel', () => {
    const rgba = new Uint8Array([10, 200, 40, 255])
    backdropPixels(rgba, 'dark', { vibrant: true })
    expect([...rgba.slice(0, 3)]).toEqual(backdropPixel(10, 200, 40, 'dark', { vibrant: true }))
  })
})

describe('backdropColor', () => {
  it('takes a cover colour into the band', () => {
    expect(backdropColor('#FFFFFF', 'dark')).toMatch(/^#([0-9a-f]{2})\1\1$/)
    expect(contrast('#FFFFFF', backdropColor('#F2E3A0', 'dark'))).toBeGreaterThanOrEqual(7)
    expect(contrast('#000000', backdropColor('#101828', 'light'))).toBeGreaterThanOrEqual(7)
  })

  it('draws a vibrant dark colour brighter than the default', () => {
    const dimmed = backdropColor('#7A3B8F', 'dark')
    const vibrant = backdropColor('#7A3B8F', 'dark', { vibrant: true })
    expect(luminance(vibrant)).toBeGreaterThan(luminance(dimmed))
    expect(contrast('#FFFFFF', vibrant)).toBeGreaterThanOrEqual(7)
  })
})

describe('gradientPixels', () => {
  it('runs from the first colour at the top left to the last at the bottom right', () => {
    const rgba = gradientPixels(['#C6B4FA', '#7862B4', '#30274A'], 16)
    expect(rgba).toHaveLength(16 * 16 * 4)
    expect(toHex(rgba.slice(0, 3))).toBe('#c6b4fa')
    expect(toHex(rgba.slice(-4, -1))).toBe('#30274a')
  })
})

describe('backdropPixels equivalence', () => {
  it('matches backdropPixel byte-for-byte across appearances and vibrant mode', () => {
    const source = gradientPixels(['#FF2244', '#22DD88', '#3366FF', '#F5E6AA', '#101218'], 16)
    for (const [appearance, options] of [['dark', {}], ['dark', { vibrant: true }], ['light', {}]] as const) {
      const bulk = new Uint8Array(source)
      backdropPixels(bulk, appearance, options)
      for (let at = 0; at < source.length; at += 4) {
        const [r, g, b] = backdropPixel(source[at]!, source[at + 1]!, source[at + 2]!, appearance, options)
        expect([bulk[at], bulk[at + 1], bulk[at + 2], bulk[at + 3]]).toEqual([r, g, b, 255])
      }
    }
  })
})
