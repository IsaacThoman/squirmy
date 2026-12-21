import type { Artwork } from '@squirmy/contracts'
import { decodeThumbhash, linearToOklab, linearToSrgb, oklabToLinear, srgbToLinear } from './cover-art.js'

/** Four vivid sRGB accents (0–1) for the visualizers, derived from the current cover. */
export function visualizerPalette(artwork?: Pick<Artwork, 'thumbhash' | 'color'> | null): number[] {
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
  return picked.flatMap((angle, i) => {
    const hue = angle * Math.PI / 180
    const light = [0.67, 0.53, 0.79, 0.72][i]!
    return oklabToLinear(light, 0.19 * Math.cos(hue), 0.19 * Math.sin(hue)).map(channel => linearToSrgb(channel) / 255)
  })
}
