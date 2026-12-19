import { thumbHashToRGBA } from 'thumbhash'
import type { BackdropAppearance } from './backdrop.js'

/**
 * The covers the apps draw for lists nobody drew one for, the same picture on every platform:
 * Liked Songs' white heart on one flat purple (`likedCoverTone`), and a "made" cover for a mix,
 * Top Songs, a Home section or a list with no covers of its own: its name in white at the top
 * left on one colour of its art (`artTone`), over a row of up to three of its covers
 * (`madeCoverLayout`). Never one album's printed cover standing for a mix, and never a gray tile
 * with a symbol. Fixed pictures: the same in light and dark appearance and in every theme.
 *
 * The iPhone's native lists (`BrowseCovers.swift`) and the watch (`SquirmyKit`'s `ArtTone`)
 * draw the same to the same numbers.
 */

/** Liked Songs' cover: its heart in white on this one flat tone of the app's purple. */
export const likedCoverTone = '#7862B4'

/** How large Liked Songs' heart is, as a share of its cover's side (never under `likedHeartMin` points). */
export const likedHeartScale = 0.28
export const likedHeartMin = 18

/** A made cover's field with no art to take a colour from: a deep neutral. */
export const blankTone = '#2E2C33'

/**
 * A made cover's field and a genre card's name band: the lightness and the most chroma of the
 * one colour they take from the art. Deep enough that white text on it keeps 4.5:1, coloured
 * enough to read as the art's.
 */
export const artToneLimits = { lightness: 0.42, chroma: 0.11, warmChroma: 0.085 } as const

/** How many covers a made cover shows under its name. */
export const madeCoverCount = 3

/**
 * Where a made cover's parts sit in a square of `size` points: the name's font size, its inset
 * from the edges and from the top, and the row of covers' tiles and gaps. The name's lines are
 * `lineHeight` times its font, at most `lines` of them, and stop short of the row.
 */
export function madeCoverLayout(size: number) {
  const inset = size * 0.085
  const gap = size * 0.03
  return {
    inset,
    top: size * 0.08,
    font: size * 0.135,
    lineHeight: 1.08,
    lines: 3,
    gap,
    tile: (size - inset * 2 - gap * (madeCoverCount - 1)) / madeCoverCount,
    tileRadius: Math.max(2, size * 0.025),
  }
}

/**
 * The covers of a playlist's mosaic or a made cover's row, each picture once. Different albums
 * can share one cover (copies of an album, reissues), and the same picture four times says nothing.
 */
export function mosaicCovers<T extends { id: string }>(artworks: readonly T[]): T[] {
  const seen = new Set<string>()
  const covers: T[] = []
  for (const artwork of artworks) {
    if (seen.has(artwork.id)) continue
    seen.add(artwork.id)
    covers.push(artwork)
  }
  return covers
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/**
 * A daily mix's name as a title, as Apple Music names its mixes ("Chill Mix"): the server's
 * "Mix 3 · Indie Folk" (its slot and label) is the "Indie Folk Mix". The slot only orders the
 * mixes, and the label already tells them apart. Any other name (a custom mix's, "Similar to …")
 * is the user's or already a title, and stays.
 */
export function mixTitle(name: string): string {
  const match = /^Mix \d+ · (.+)$/.exec(name)
  return match ? `${match[1]} Mix` : name
}

/** Words Apple's title case leaves lowercase unless they start the title. */
const minorWords = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'nor', 'for', 'on', 'at', 'to', 'by', 'of', 'in', 'up', 'as', 'from', 'with'])

/**
 * The words of the server's own section titles and the app's own labels ("Made for you", "Your
 * top artists", "Similar to …", "Recently played"). Only these are capitalised: a name inside a
 * title ("Similar to bôa") is the artist's and stays as written.
 */
const headingWords = new Set([
  'made', 'you', 'your', 'top', 'artists', 'artist', 'rediscover', 'most', 'played', 'jump', 'back', 'playlists', 'mixes', 'mix',
  'new', 'releases', 'this', 'server', 'wantlist', 'because', 'listened', 'recently', 'added', 'songs', 'albums', 'more', 'like',
  'similar', 'appears', 'singles', 'title', 'year', 'saved', 'pinned', 'result', 'results', 'viewed', 'everything', 'words',
])

const similarPrefix = 'Similar to '

/**
 * `title` (sentence case, as the server writes it) in Apple's title case: each of its own words
 * capitalised but the short ones within it. A title with a word it doesn't know past the first
 * keeps that word as it is, so a name stays the artist's.
 */
export function headingTitle(title: string): string {
  // "Similar to <artist>": everything after it is the artist's name, even a word of ours ("you").
  if (title.startsWith(similarPrefix) && title.length > similarPrefix.length) return title
  return title.split(' ').map((word, index) => {
    if (!headingWords.has(word) && !minorWords.has(word)) return word
    if (index > 0 && minorWords.has(word)) return word
    return word[0]!.toUpperCase() + word.slice(1)
  }).join(' ')
}

/** The name a mix's made cover wears: a daily mix's as a title ("Indie Folk Mix"), a custom mix's as the user wrote it. */
export function mixCoverName(name: string, custom = false): string {
  return custom ? name : headingTitle(mixTitle(name))
}

// ---------------------------------------------------------------------------
// Colour (OKLab)
// ---------------------------------------------------------------------------

/** Precomputed sRGB byte (0–255) to linear light table, avoiding `Math.pow` per pixel. */
export const srgbLinearLut = new Float64Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  srgbLinearLut[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** One sRGB channel (0–255) as linear light. */
export const srgbToLinear = (value: number) => {
  if (value >= 0 && value <= 255 && (value | 0) === value) return srgbLinearLut[value]!
  const c = value / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** Linear light as an sRGB channel (0–255), clamped. */
export const linearToSrgb = (linear: number) => {
  const c = Math.min(1, Math.max(0, linear))
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055))
}

/** `#rrggbb` of linear sRGB. */
export const linearHex = (linear: readonly number[]) => `#${linear.map(channel => linearToSrgb(channel).toString(16).padStart(2, '0')).join('')}`

/** OKLab (L, a, b) of linear sRGB. */
export function linearToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

/** Linear sRGB of OKLab (L, a, b), unclamped. */
export function oklabToLinear(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

/** Relative luminance of linear sRGB. */
export const relativeLuminance = ([r, g, b]: readonly number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!

/**
 * Hues (OKLCH degrees) that turn brown or olive when held dark: oranges, ambers, yellows and
 * limes. A dark colour made from a cover prefers another of its hues and keeps these near gray.
 */
export const isWarmHue = (hue: number) => hue >= 42 && hue <= 128
const hueBins = 36

/** One cover's tone: the hue a colour made from it takes, how much of it, and how light the cover is on average. */
export type CoverTone = { hue: number; chroma: number; lightness: number }

/**
 * The hue a colour takes from a cover's pixels (linear sRGB, RGB order): the hue most of the
 * cover's colour is, weighted by how coloured each pixel is, so a small vivid spot doesn't
 * outweigh a large field. Its chroma is the cover's average, so a mostly gray cover makes a
 * mostly gray colour. Never a blend of two hues, which is what made a pink and green cover brown.
 * `dark` weighs warm hues down (`isWarmHue`).
 */
export function coverTone(linear: Float32Array, appearance: BackdropAppearance, lightnessOut?: Float32Array): CoverTone {
  const count = linear.length / 3
  const hues = new Float32Array(count)
  const chromas = new Float32Array(count)
  const weights = new Float64Array(hueBins)
  let chromaSum = 0
  let lightnessSum = 0
  const binWidth = 360 / hueBins
  const radToDeg = 180 / Math.PI
  for (let index = 0; index < count; index++) {
    const base = index * 3
    const r = linear[base]!
    const g = linear[base + 1]!
    const b = linear[base + 2]!
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
    const okA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
    const okB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    if (lightnessOut) lightnessOut[index] = L
    const chroma = Math.hypot(okA, okB)
    const hue = (Math.atan2(okB, okA) * radToDeg + 360) % 360
    hues[index] = hue
    chromas[index] = chroma
    chromaSum += chroma
    lightnessSum += L
    if (chroma >= 0.02) weights[Math.floor(hue / binWidth) % hueBins]! += chroma
  }
  let best = -1
  let bestWeight = 0
  for (let bin = 0; bin < hueBins; bin++) {
    // A bin with its neighbours, so a hue split across two bins still counts whole.
    let weight = weights[(bin + hueBins - 1) % hueBins]! * 0.5 + weights[bin]! + weights[(bin + 1) % hueBins]! * 0.5
    if (appearance === 'dark' && isWarmHue((bin + 0.5) * binWidth)) weight *= 0.5
    if (weight > bestWeight) {
      best = bin
      bestWeight = weight
    }
  }
  if (best < 0) return { hue: 0, chroma: 0, lightness: lightnessSum / count }
  // The cover's own hue within the winning bins (their pixels' mean, weighted by chroma), not the bin's middle.
  const centre = (best + 0.5) * binWidth
  const maxOff = binWidth * 1.5
  const degToRad = Math.PI / 180
  let x = 0
  let y = 0
  for (let index = 0; index < count; index++) {
    const chroma = chromas[index]!
    if (chroma < 0.02) continue
    const hue = hues[index]!
    const off = Math.abs(((hue - centre + 540) % 360) - 180)
    if (off > maxOff) continue
    const rad = hue * degToRad
    x += chroma * Math.cos(rad)
    y += chroma * Math.sin(rad)
  }
  return { hue: (Math.atan2(y, x) * radToDeg + 360) % 360, chroma: chromaSum / count, lightness: lightnessSum / count }
}

const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const base64Lookup = new Int8Array(128).fill(-1)
for (let i = 0; i < base64Alphabet.length; i++) base64Lookup[base64Alphabet.charCodeAt(i)] = i
base64Lookup['-'.charCodeAt(0)] = 62
base64Lookup['_'.charCodeAt(0)] = 63

/** The bytes of standard or URL-safe base64, padding optional; null for anything else. */
function base64Bytes(base64: string): Uint8Array | null {
  let end = base64.length
  while (end > 0 && base64.charCodeAt(end - 1) === 61) end--
  const bytes = new Uint8Array((end * 3) >> 2)
  let bits = 0
  let value = 0
  let at = 0
  for (let i = 0; i < end; i++) {
    const code = base64.charCodeAt(i)
    const digit = code < 128 ? base64Lookup[code]! : -1
    if (digit < 0) return null
    value = (value << 6) | digit
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes[at++] = (value >> bits) & 0xFF
    }
  }
  return bytes
}

/** A cover's ThumbHash (base64) decoded to RGBA pixels; null for a hash that does not decode. */
export function decodeThumbhash(thumbhash: string): { w: number; h: number; rgba: Uint8Array } | null {
  try {
    const bytes = base64Bytes(thumbhash)
    // The header alone is five bytes; anything shorter decodes to an empty image.
    if (!bytes || bytes.length < 5) return null
    return thumbHashToRGBA(bytes)
  } catch {
    return null
  }
}

/** A cover's colour as `#rrggbb`, or null when it has none. */
export function coverHex(color: string | null | undefined): string | null {
  return /^#?[0-9a-f]{6}/i.test(color ?? '') ? color!.replace(/^#?/, '#').slice(0, 7).toLowerCase() : null
}

/** The most relative luminance white text keeps 4.5:1 on. */
const whiteTextLuminance = 1.05 / 4.5 - 0.05

const tones = new Map<string, string>()

/**
 * The one colour (`#rrggbb`) a made cover or a genre card's name band takes from `artwork`: the
 * hue most of the cover's colour is (`coverTone`), at `artToneLimits`. `blankTone` without art.
 * Same in light and dark appearance.
 */
export function artTone(artwork: { color?: string | null; thumbhash?: string | null } | null | undefined): string {
  if (!artwork) return blankTone
  const color = coverHex(artwork.color)
  if (!color && !artwork.thumbhash) return blankTone
  const key = artwork.thumbhash ?? color!
  const cached = tones.get(key)
  if (cached) return cached
  const decoded = artwork.thumbhash ? decodeThumbhash(artwork.thumbhash) : null
  const source = decoded ?? (color ? { w: 1, h: 1, rgba: new Uint8Array([...[1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16)), 255]) } : null)
  if (!source) return blankTone
  const pixels = source.w * source.h
  const linear = new Float32Array(pixels * 3)
  for (let index = 0; index < pixels; index++) {
    const src = index * 4
    const dst = index * 3
    linear[dst] = srgbLinearLut[source.rgba[src]!]!
    linear[dst + 1] = srgbLinearLut[source.rgba[src + 1]!]!
    linear[dst + 2] = srgbLinearLut[source.rgba[src + 2]!]!
  }
  // Light's weighting: a cover's warm hue is its colour here, held deep but not near black.
  const tone = coverTone(linear, 'light')
  const radians = tone.hue * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  let chroma = Math.min(isWarmHue(tone.hue) ? artToneLimits.warmChroma : artToneLimits.chroma, tone.chroma * 1.4)
  let rgb = oklabToLinear(artToneLimits.lightness, chroma * cos, chroma * sin)
  for (let step = 0; step < 12 && (rgb[0] < -0.0005 || rgb[0] > 1.0005 || rgb[1] < -0.0005 || rgb[1] > 1.0005 || rgb[2] < -0.0005 || rgb[2] > 1.0005); step++) {
    chroma *= 0.8
    rgb = oklabToLinear(artToneLimits.lightness, chroma * cos, chroma * sin)
  }
  let r = rgb[0] < 0 ? 0 : rgb[0] > 1 ? 1 : rgb[0]
  let g = rgb[1] < 0 ? 0 : rgb[1] > 1 ? 1 : rgb[1]
  let b = rgb[2] < 0 ? 0 : rgb[2] > 1 ? 1 : rgb[2]
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  if (luminance > whiteTextLuminance) {
    const scale = whiteTextLuminance / luminance
    r *= scale
    g *= scale
    b *= scale
  }
  const made = linearHex([r, g, b])
  tones.set(key, made)
  if (tones.size > 256) tones.delete(tones.keys().next().value!)
  return made
}
