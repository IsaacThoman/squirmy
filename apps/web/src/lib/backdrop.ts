import type { ThemeAppearance } from './color-themes'

/**
 * How Now Playing's ambient backdrop is held toward the page so the theme's text reads over any
 * cover: drawn at `opacity` over the background, after darkening by `shade` (black laid over it).
 */
export const AMBIENT_HOLD: Record<ThemeAppearance, { opacity: number; shade: number }> = {
  light: { opacity: 0.5, shade: 0 },
  dark: { opacity: 0.7, shade: 0.4 },
}

/** The theme's background over the backdrop, as shares of it from the top down (`wash` in now-playing.css). */
export const AMBIENT_WASH = { top: 0.55, middle: 0.8 } as const

/** How much more colorful than the cover the backdrop is, as CSS `saturate()` counts. */
export const AMBIENT_SATURATION = 2

type Rgb = [number, number, number]

const hex = (value: string): Rgb => [1, 3, 5].map(at => Number.parseInt(value.slice(at, at + 2), 16)) as Rgb
const toHex = (rgb: Rgb) => `#${rgb.map(channel => Math.round(Math.max(0, Math.min(255, channel))).toString(16).padStart(2, '0')).join('')}`
const blend = (top: Rgb, bottom: Rgb, alpha: number): Rgb => top.map((channel, index) => channel * alpha + bottom[index]! * (1 - alpha)) as Rgb

/** One color made `amount` times as colorful, by the matrix CSS `saturate()` uses. */
function saturated([r, g, b]: Rgb, amount: number): Rgb {
  return [
    (0.213 + 0.787 * amount) * r + (0.715 - 0.715 * amount) * g + (0.072 - 0.072 * amount) * b,
    (0.213 - 0.213 * amount) * r + (0.715 + 0.285 * amount) * g + (0.072 - 0.072 * amount) * b,
    (0.213 - 0.213 * amount) * r + (0.715 - 0.715 * amount) * g + (0.072 + 0.928 * amount) * b,
  ]
}

/** Makes RGBA pixels `amount` times as colorful, in place: the backdrop is drawn colorful once, so no filter runs per frame. */
export function saturatePixels(rgba: Uint8ClampedArray | Uint8Array, amount = AMBIENT_SATURATION): void {
  for (let at = 0; at < rgba.length; at += 4) {
    const [r, g, b] = saturated([rgba[at]!, rgba[at + 1]!, rgba[at + 2]!], amount)
    rgba[at] = Math.max(0, Math.min(255, Math.round(r)))
    rgba[at + 1] = Math.max(0, Math.min(255, Math.round(g)))
    rgba[at + 2] = Math.max(0, Math.min(255, Math.round(b)))
  }
}

/**
 * The color behind Now Playing's text where a cover of `cover`'s color spreads under it, `wash`
 * of the way down the backdrop's wash: what the contrast tests check the theme's text against.
 */
export function ambientBehind(cover: string, background: string, appearance: ThemeAppearance, wash: number = AMBIENT_WASH.top): string {
  const { opacity, shade } = AMBIENT_HOLD[appearance]
  const page = hex(background)
  const art = blend([0, 0, 0], saturated(hex(cover), AMBIENT_SATURATION).map(channel => Math.max(0, Math.min(255, channel))) as Rgb, shade)
  return toHex(blend(page, blend(art, page, opacity), wash))
}

/**
 * The band of brightness an album page's backdrop is held in, as relative luminance (as on iOS,
 * `apps/mobile/src/backdrop.ts`): a dark backdrop is never brighter than `dark`, a light one never
 * dimmer than `light`. White text keeps 7:1 or more over every pixel of a dark backdrop, and
 * black text over a light one; `ARTWORK_TEXT`'s muted text keeps 4.5:1 (color-themes.test.ts).
 */
export const BACKDROP_BAND: Record<ThemeAppearance, number> = { dark: 0.085, light: 0.62 }

/**
 * Text over an album page's backdrop: white, or black in light appearance, at the opacities
 * Apple's pages use, rather than the theme's tinted grays, which would read as a second color
 * against the cover's. `hover` is a row or button's fill under the pointer, `border` a hairline.
 */
export const ARTWORK_TEXT: Record<ThemeAppearance, { text: string; muted: string; hover: string; border: string }> = {
  dark: { text: '#ffffff', muted: '#ffffffbf', hover: '#ffffff1f', border: '#ffffff24' },
  light: { text: '#000000', muted: '#000000a3', hover: '#00000012', border: '#0000001c' },
}

const toLinear = (channel: number) => {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const toEncoded = (linear: number) => {
  const c = Math.min(1, Math.max(0, linear))
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055))
}

/**
 * One pixel moved into the band (`BACKDROP_BAND`), keeping its hue: darkened by scaling its light
 * down, or lightened by scaling its distance from white, in which luminance is linear too.
 */
export function heldPixel([r, g, b]: Rgb, appearance: ThemeAppearance): Rgb {
  const linear = [r, g, b].map(toLinear) as Rgb
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
  const band = BACKDROP_BAND[appearance]
  if (appearance === 'dark') {
    if (luminance <= band) return [r, g, b]
    return linear.map(c => toEncoded(c * (band / luminance))) as Rgb
  }
  if (luminance >= band) return [r, g, b]
  const keep = (1 - band) / (1 - luminance)
  return linear.map(c => toEncoded(1 - (1 - c) * keep)) as Rgb
}

/** Makes RGBA pixels an album page's backdrop, in place: as colorful as Now Playing's (`saturatePixels`), then held in the band. */
export function backdropPixels(rgba: Uint8ClampedArray | Uint8Array, appearance: ThemeAppearance): void {
  saturatePixels(rgba)
  for (let at = 0; at < rgba.length; at += 4) {
    const [r, g, b] = heldPixel([rgba[at]!, rgba[at + 1]!, rgba[at + 2]!], appearance)
    rgba[at] = r
    rgba[at + 1] = g
    rgba[at + 2] = b
    // A cover with transparency still fills the header.
    rgba[at + 3] = 255
  }
}

/** A cover's color as its backdrop's: what shows before the backdrop is drawn, or for a cover with no picture to draw. */
export function backdropColor(cover: string, appearance: ThemeAppearance): string {
  const colorful = saturated(hex(cover), AMBIENT_SATURATION).map(channel => Math.round(Math.max(0, Math.min(255, channel)))) as Rgb
  return toHex(heldPixel(colorful, appearance))
}
