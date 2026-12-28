import type { BackdropAppearance } from './backdrop.js'
import { linearHex, srgbToLinear } from './srgb.js'

export const artworkBackgrounds = [
  { value: 'blurred', label: 'Blurred' },
  { value: 'solid', label: 'Solid' },
  { value: 'off', label: 'Off' },
] as const
export type ArtworkBackground = (typeof artworkBackgrounds)[number]['value']
export type BackgroundColors = Partial<Record<BackdropAppearance, string>>

export const backgroundSwatches = [
  { name: 'Neutral', dark: '#000000', light: '#ffffff' },
  { name: 'Midnight', dark: '#101b33', light: '#e8f2ff' },
  { name: 'Plum', dark: '#271833', light: '#f6edff' },
  { name: 'Pine', dark: '#0c241e', light: '#e5f7ef' },
  { name: 'Clay', dark: '#311a17', light: '#fff0e9' },
]

export function readBackgrounds(value?: BackgroundColors): BackgroundColors | undefined {
  const result: BackgroundColors = {}
  for (const mode of ['light', 'dark'] as const) {
    const color = value?.[mode]
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) result[mode] = color.toLowerCase()
  }
  return result.dark || result.light ? result : undefined
}

/** Keep the picker's original value. Only the painted color moves toward black or white
 * when needed to keep secondary text and the app's controls readable in this mode. */
export function backgroundFill(hex: string, mode: BackdropAppearance): string {
  const rgb = [1, 3, 5].map(at => srgbToLinear(parseInt(hex.slice(at, at + 2), 16)))
  const luminance = 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!
  if (mode === 'dark' && luminance > 0.018) return linearHex(rgb.map(c => c * 0.018 / luminance))
  if (mode === 'light' && luminance < 0.84) return linearHex(rgb.map(c => 1 - (1 - c) * 0.16 / (1 - luminance)))
  return hex
}
