import { srgbLinearLut } from './cover-art.js'

/**
 * The colours behind a page drawn over a cover (an album page, Now Playing), made from the
 * cover: its colours twice as saturated and blurred past recognition, as Apple Music's pages
 * are. A cover's ThumbHash is already that blur, so a backdrop is the ThumbHash decoded and
 * passed through `backdropPixels`, which keeps it in a band of brightness where the artwork
 * palette (`artworkText`) reads. The iOS, Apple TV and web apps draw it the same way.
 */
export type BackdropAppearance = 'dark' | 'light'

/** How much more saturated than the cover. */
export const backdropSaturation = 2

/**
 * The brightest a dark backdrop gets, and the dimmest a light one, as relative luminance.
 * White text keeps 8:1 or more over every pixel of a dark backdrop, and `artworkText`'s
 * secondary text 4.5:1 (`backdrop.test.ts`). The light band holds the same for black text.
 */
export const backdropBand: Readonly<Record<BackdropAppearance, number>> = { dark: 0.035, light: 0.62 }

/**
 * How much of its luminance a pixel of a dark backdrop keeps before the band holds it, so the
 * whole backdrop is dimmer, its darker parts too, and not only its brightest flattened to the
 * band's edge: about as dim as Apple Music's pages over the same cover.
 */
export const backdropDim = 0.4

/**
 * The brightest a vibrant dark backdrop gets (`BackdropOptions.vibrant`): the band before
 * `backdropDim`, where a dark pixel keeps its doubled saturation as it is and only the brightest
 * are held. White text still keeps 7:1 or more over it (`backdrop.test.ts`).
 */
export const vibrantBackdropBand = 0.085

/**
 * How a backdrop is drawn. `vibrant`: a dark backdrop as bright as the band allows, its darker
 * parts left as they are rather than dimmed (`vibrantBackdropBand`). A light one is the same either way.
 */
export type BackdropOptions = { vibrant?: boolean }

// Indexed by sqrt(linear) so the steep dark-end sRGB curve keeps sub-0.0002-byte interpolation accuracy.
const LINEAR_TO_SRGB_STEPS = 1024
const linearToSrgbLut = new Float32Array(LINEAR_TO_SRGB_STEPS + 1)
for (let i = 0; i <= LINEAR_TO_SRGB_STEPS; i++) {
  const u = i / LINEAR_TO_SRGB_STEPS
  const c = u * u
  linearToSrgbLut[i] = 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)
}

const toLinear = (value: number) => {
  if (value <= 0) return 0
  if (value >= 255) return 1
  const i = value | 0
  const base = srgbLinearLut[i]!
  const frac = value - i
  return frac === 0 ? base : base + (srgbLinearLut[i + 1]! - base) * frac
}

const toByte = (linear: number) => {
  if (linear <= 0) return 0
  if (linear >= 1) return 255
  if (linear <= 0.0031308) return Math.round(linear * 3294.6)
  const pos = Math.sqrt(linear) * LINEAR_TO_SRGB_STEPS
  const i = pos | 0
  if (i >= LINEAR_TO_SRGB_STEPS) return 255
  const base = linearToSrgbLut[i]!
  return Math.round(base + (linearToSrgbLut[i + 1]! - base) * (pos - i))
}

/**
 * One pixel of the backdrop from one of the cover: saturated as SwiftUI's `saturation` and CSS's
 * `saturate()` do (away from its luma, in the encoded values), then darkened (or lightened)
 * toward the band, keeping its hue. A dark one is dimmed by `backdropDim` first, unless it is vibrant.
 */
export function backdropPixel(r: number, g: number, b: number, appearance: BackdropAppearance, options: BackdropOptions = {}): [number, number, number] {
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
  let sr = luma + backdropSaturation * (r - luma)
  if (sr < 0) sr = 0; else if (sr > 255) sr = 255
  let sg = luma + backdropSaturation * (g - luma)
  if (sg < 0) sg = 0; else if (sg > 255) sg = 255
  let sb = luma + backdropSaturation * (b - luma)
  if (sb < 0) sb = 0; else if (sb > 255) sb = 255
  const lr = toLinear(sr)
  const lg = toLinear(sg)
  const lb = toLinear(sb)
  const luminance = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
  if (appearance === 'dark') {
    if (options.vibrant) {
      if (luminance <= vibrantBackdropBand) return [Math.round(sr), Math.round(sg), Math.round(sb)]
      const scale = vibrantBackdropBand / luminance
      return [toByte(lr * scale), toByte(lg * scale), toByte(lb * scale)]
    }
    const band = backdropBand.dark
    const scale = luminance * backdropDim <= band ? backdropDim : band / luminance
    return [toByte(lr * scale), toByte(lg * scale), toByte(lb * scale)]
  }
  const band = backdropBand.light
  if (luminance >= band) return [Math.round(sr), Math.round(sg), Math.round(sb)]
  // Toward white: scaling the distance from white keeps the hue, and luminance is linear in it.
  const keep = (1 - band) / (1 - luminance)
  return [toByte(1 - (1 - lr) * keep), toByte(1 - (1 - lg) * keep), toByte(1 - (1 - lb) * keep)]
}

/** Makes RGBA pixels (a decoded ThumbHash, a cover drawn small) a backdrop, in place. */
export function backdropPixels(rgba: Uint8Array | Uint8ClampedArray, appearance: BackdropAppearance, options: BackdropOptions = {}): void {
  const isDark = appearance === 'dark'
  const vibrant = isDark && Boolean(options.vibrant)
  const band = isDark ? backdropBand.dark : backdropBand.light
  for (let at = 0; at < rgba.length; at += 4) {
    const r = rgba[at]!
    const g = rgba[at + 1]!
    const b = rgba[at + 2]!
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    let sr = luma + backdropSaturation * (r - luma)
    if (sr < 0) sr = 0; else if (sr > 255) sr = 255
    let sg = luma + backdropSaturation * (g - luma)
    if (sg < 0) sg = 0; else if (sg > 255) sg = 255
    let sb = luma + backdropSaturation * (b - luma)
    if (sb < 0) sb = 0; else if (sb > 255) sb = 255
    const lr = toLinear(sr)
    const lg = toLinear(sg)
    const lb = toLinear(sb)
    const luminance = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
    if (isDark) {
      if (vibrant) {
        if (luminance <= vibrantBackdropBand) {
          rgba[at] = Math.round(sr)
          rgba[at + 1] = Math.round(sg)
          rgba[at + 2] = Math.round(sb)
        } else {
          const scale = vibrantBackdropBand / luminance
          rgba[at] = toByte(lr * scale)
          rgba[at + 1] = toByte(lg * scale)
          rgba[at + 2] = toByte(lb * scale)
        }
      } else {
        const scale = luminance * backdropDim <= band ? backdropDim : band / luminance
        rgba[at] = toByte(lr * scale)
        rgba[at + 1] = toByte(lg * scale)
        rgba[at + 2] = toByte(lb * scale)
      }
    } else if (luminance >= band) {
      rgba[at] = Math.round(sr)
      rgba[at + 1] = Math.round(sg)
      rgba[at + 2] = Math.round(sb)
    } else {
      const keep = (1 - band) / (1 - luminance)
      rgba[at] = toByte(1 - (1 - lr) * keep)
      rgba[at + 1] = toByte(1 - (1 - lg) * keep)
      rgba[at + 2] = toByte(1 - (1 - lb) * keep)
    }
    // A cover with transparency still fills the page.
    rgba[at + 3] = 255
  }
}

/** `#RRGGBB` through `backdropPixel`: the backdrop's flat colour, for a cover with no picture to draw or before it draws. */
export function backdropColor(hex: string, appearance: BackdropAppearance, options: BackdropOptions = {}): string {
  const match = /^#?([0-9a-f]{6})/i.exec(hex)
  const value = match ? parseInt(match[1]!, 16) : 0x3f4854
  const pixel = backdropPixel(value >> 16 & 255, value >> 8 & 255, value & 255, appearance, options)
  return `#${pixel.map(c => c.toString(16).padStart(2, '0')).join('')}`
}

/**
 * A `size`-pixel square of a diagonal gradient through `colors` (`#RRGGBB`), as RGBA: what a
 * list with no cover of its own (Liked Songs, history) draws its backdrop from, its tile's colours.
 */
export function gradientPixels(colors: readonly string[], size = 16): Uint8Array {
  const stops = colors.map(hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)))
  const rgba = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * (size - 1)) * (stops.length - 1)
      const from = stops[Math.min(stops.length - 2, Math.floor(t))]!
      const to = stops[Math.min(stops.length - 1, Math.floor(t) + 1)]!
      const mix = t - Math.min(stops.length - 2, Math.floor(t))
      const at = (y * size + x) * 4
      for (let channel = 0; channel < 3; channel++) rgba[at + channel] = Math.round(from[channel]! + (to[channel]! - from[channel]!) * mix)
      rgba[at + 3] = 255
    }
  }
  return rgba
}

/**
 * The colours that change over a backdrop. Text there is white, or black in light appearance,
 * at the opacities Apple's pages use, rather than an app's tinted grays, which would read as a
 * second colour against the cover's. The backdrop is kept dark (or light) enough that each keeps
 * its contrast over it (`backdrop.test.ts`).
 */
export const artworkText = {
  dark: {
    text: '#FFFFFF',
    muted: '#FFFFFFBF',
    quiet: '#FFFFFF94',
    stroke: '#FFFFFF24',
    sliderTrack: '#FFFFFF5C',
    overlay: '#FFFFFF14',
    chip: '#FFFFFF29',
    selection: '#FFFFFF1F',
    surface: '#FFFFFF24',
    fadedTitle: '#FFFFFF99',
    fadedCredit: '#FFFFFF8F',
    nowPlaying: '#FFFFFF',
    // Links, the slider's fill and toggles that are on: white, as Apple's are over a cover, not the app's accent.
    accent: '#FFFFFF',
    onAccent: '#000000',
    // The format pill ("FLAC", "AAC 256kbps"): the text at `formatPillAlpha`.
    formatPill: '#FFFFFF1F',
    formatPillLabel: '#FFFFFFD9',
  },
  light: {
    text: '#000000',
    muted: '#000000A3',
    quiet: '#00000085',
    stroke: '#0000001C',
    sliderTrack: '#00000047',
    overlay: '#0000000D',
    chip: '#0000001A',
    selection: '#00000012',
    surface: '#FFFFFF66',
    fadedTitle: '#00000080',
    fadedCredit: '#0000007A',
    nowPlaying: '#000000',
    accent: '#000000',
    onAccent: '#FFFFFF',
    formatPill: '#0000001F',
    formatPillLabel: '#000000D9',
  },
} as const satisfies Record<BackdropAppearance, Record<string, string>>

/**
 * The format pill's fill and label, as hex alpha over the text colour (`artworkText`'s
 * `formatPill` and `formatPillLabel`; a page off the backdrop puts its own text under them). The
 * label is 85%, not the muted 75%, which on the lightest dark backdrop drops under 4.5:1 over
 * the fill (`backdrop.test.ts`).
 */
export const formatPillAlpha = { fill: '1F', label: 'D9' } as const
