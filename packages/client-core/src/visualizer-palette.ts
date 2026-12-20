import type { Artwork } from '@squirmy/contracts'
import { decodeThumbhash, linearToOklab, linearToSrgb, oklabToLinear, srgbToLinear } from './cover-art.js'

/** Indices are the mode numbers in the shared shader. */
export const visualizerModes = ['Liquid Aura', 'Feedback Warp', 'Studio Scope', 'Sonic Ridge', 'Harmonic Cymatics', 'Cover Stage'] as const

/** Four vivid sRGB accents (0–1) and a 32 px square texture (RGBA bytes) for the light around the cover. */
export function visualizerArtwork(artwork?: Pick<Artwork, 'thumbhash' | 'color'> | null): { palette: number[]; cover: number[] } {
  const pixels = artwork?.thumbhash && decodeThumbhash(artwork.thumbhash)
  const image = pixels && pixels.w > 0 && pixels.h > 0 ? pixels : null
  // Count ink, not just pixels. A little coloured type should win against a near-black field.
  const hues = Array.from({ length: 36 }, (_, i) => ({ angle: i * 10, weight: 0 }))
  function add(r: number, g: number, b: number) {
    const [, a, axisB] = linearToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b))
    const chroma = Math.hypot(a, axisB)
    if (chroma < 0.025) return
    const angle = Math.atan2(axisB, a) * 180 / Math.PI
    hues[(Math.round(angle / 10) + 36) % 36]!.weight += chroma * chroma
  }
  if (image) {
    const { rgba } = image
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3]! > 128) add(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!)
    }
  } else if (artwork?.color && /^#[\da-f]{6}$/i.test(artwork.color)) {
    const rgb = parseInt(artwork.color.slice(1), 16)
    add(rgb >> 16, (rgb >> 8) & 255, rgb & 255)
  }
  hues.sort((a, b) => b.weight - a.weight)
  const picked: number[] = []
  function pick(angle: number) {
    if (picked.length < 4 && picked.every(other => Math.abs(((angle - other + 540) % 360) - 180) >= 35)) picked.push(angle)
  }
  for (const hue of hues) {
    if (hue.weight > 0 && hue.weight >= hues[0]!.weight * 0.03) pick(hue.angle)
  }
  // Flat and monochrome art gets adjacent hues, with Squirmy's violet for a missing seed.
  const seed = picked[0] ?? 300
  for (const delta of [0, -45, 45, -105, 105, 180]) pick((seed + delta + 360) % 360)
  const palette = picked.flatMap((angle, i) => {
    const hue = angle * Math.PI / 180
    const light = [0.67, 0.53, 0.79, 0.72][i]!
    return oklabToLinear(light, 0.19 * Math.cos(hue), 0.19 * Math.sin(hue)).map(channel => linearToSrgb(channel) / 255)
  })

  const cover: number[] = []
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      if (image) {
        const at = (Math.floor(y * image.h / 32) * image.w + Math.floor(x * image.w / 32)) * 4
        cover.push(image.rgba[at]!, image.rgba[at + 1]!, image.rgba[at + 2]!, image.rgba[at + 3]!)
      } else {
        const t = (x + y) / 62
        for (let i = 0; i < 3; i++) cover.push(Math.round(255 * (palette[i]! * (1 - t) + palette[3 + i]! * t)))
        cover.push(255)
      }
    }
  }
  return { palette, cover }
}
