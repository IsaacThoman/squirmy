import type { RgbColor, VisualizerPalette } from './types.js'

const DEFAULT_PALETTE: VisualizerPalette = {
  ground: [0.05, 0.06, 0.11],
  primary: [0.22, 0.34, 0.68],
  secondary: [0.68, 0.28, 0.62],
  accent: [0.42, 0.88, 0.94],
}

export function defaultVisualizerPalette(): VisualizerPalette {
  return DEFAULT_PALETTE
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

export function hexToRgb01(hex?: string | null): RgbColor | null {
  if (!hex) return null
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ]
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) * 0.5
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return [h / 6, s, l]
}

function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hue = ((h % 1) + 1) % 1
  if (s === 0) return [l, l, l]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t: number): number => {
    let x = t
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  return [clamp01(f(hue + 1 / 3)), clamp01(f(hue)), clamp01(f(hue - 1 / 3))]
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b)
  return d > 0.5 ? 1 - d : d
}

interface CandidateColor {
  h: number
  s: number
  l: number
  score: number
}

/**
 * Extracts a 4-color cover-themed visualizer palette (ground, primary, secondary, accent)
 * directly from decoded ThumbHash RGBA pixels (or a fallback cover hex color).
 * Ensures dark ground separation, vibrant midtones, and a distinct luminous accent.
 */
export function extractVisualizerPalette(
  rgba?: Uint8Array | Uint8ClampedArray | null,
  fallbackHex?: string | null,
): VisualizerPalette {
  const buckets = new Map<number, { r: number; g: number; b: number; w: number }>()

  if (rgba && rgba.length >= 4) {
    for (let i = 0; i + 3 < rgba.length; i += 4) {
      const a = rgba[i + 3]! / 255
      if (a < 0.25) continue
      const r = rgba[i]! / 255
      const g = rgba[i + 1]! / 255
      const b = rgba[i + 2]! / 255
      const [h, s, l] = rgbToHsl(r, g, b)
      // Quantize into 24 hue bins × 3 lightness bands for fast deterministic clustering.
      const hBin = Math.min(23, Math.floor(h * 24))
      const lBin = l < 0.3 ? 0 : l < 0.7 ? 1 : 2
      const key = hBin * 3 + lBin
      const weight = a * (0.35 + s * 1.65)
      const prev = buckets.get(key)
      if (prev) {
        prev.r += r * weight
        prev.g += g * weight
        prev.b += b * weight
        prev.w += weight
      } else {
        buckets.set(key, { r: r * weight, g: g * weight, b: b * weight, w: weight })
      }
    }
  }

  const candidates: CandidateColor[] = []
  for (const b of buckets.values()) {
    const r = b.r / b.w
    const g = b.g / b.w
    const bl = b.b / b.w
    const [h, s, l] = rgbToHsl(r, g, bl)
    // Favor saturated midtones while keeping weight proportional to area.
    const midBias = 1 - Math.abs(l - 0.52) * 1.15
    const score = b.w * (0.25 + s * 1.9) * Math.max(0.2, midBias)
    candidates.push({ h, s, l, score })
  }
  candidates.sort((a, b) => b.score - a.score)

  const seedRgb = hexToRgb01(fallbackHex)
  if (candidates.length === 0) {
    if (!seedRgb) return DEFAULT_PALETTE
    const [h, s] = rgbToHsl(seedRgb[0], seedRgb[1], seedRgb[2])
    const sat = Math.max(s, 0.42)
    return {
      ground: hslToRgb(h, Math.min(sat * 0.75, 0.55), 0.1),
      primary: hslToRgb(h, clamp01(sat * 1.05), 0.42),
      secondary: hslToRgb(h + 0.11, clamp01(sat * 1.1), 0.54),
      accent: hslToRgb(h - 0.08, Math.max(sat, 0.65), 0.72),
    }
  }

  const best = candidates[0]!
  // Pick a hue-diverse secondary color (at least ~32° away if available).
  let second = candidates.find((c) => hueDistance(c.h, best.h) >= 0.09 && c.s >= 0.16)
  if (!second) {
    second = {
      h: (best.h + 0.14) % 1,
      s: Math.max(best.s, 0.48),
      l: clamp01(best.l + 0.08),
      score: 0,
    }
  }

  // Pick a bright accent distinct from both primary and secondary.
  let third = candidates.find(
    (c) => hueDistance(c.h, best.h) >= 0.07 && hueDistance(c.h, second.h) >= 0.07 && c.s >= 0.18,
  )
  if (!third) {
    third = {
      h: (second.h + 0.16) % 1,
      s: Math.max(best.s, second.s, 0.62),
      l: 0.72,
      score: 0,
    }
  }

  const baseSat = Math.max(best.s, 0.22)
  const ground = hslToRgb(best.h, clamp01(baseSat * 0.75), 0.09)
  const primary = hslToRgb(best.h, clamp01(Math.max(best.s * 1.15, 0.34)), clamp01(Math.min(Math.max(best.l, 0.32), 0.52)))
  const secondary = hslToRgb(
    second.h,
    clamp01(Math.max(second.s * 1.2, 0.44)),
    clamp01(Math.min(Math.max(second.l, 0.44), 0.62)),
  )
  const accent = hslToRgb(
    third.h,
    clamp01(Math.max(third.s * 1.2, 0.58)),
    clamp01(Math.min(Math.max(third.l, 0.64), 0.8)),
  )

  return { ground, primary, secondary, accent }
}

/** Converts palette into 16 floats (4 × RGBA) suitable for GPU uniform buffers. */
export function paletteToFloatArray(palette: VisualizerPalette, out: Float32Array, offset = 0): void {
  out[offset] = palette.ground[0]
  out[offset + 1] = palette.ground[1]
  out[offset + 2] = palette.ground[2]
  out[offset + 3] = 1
  out[offset + 4] = palette.primary[0]
  out[offset + 5] = palette.primary[1]
  out[offset + 6] = palette.primary[2]
  out[offset + 7] = 1
  out[offset + 8] = palette.secondary[0]
  out[offset + 9] = palette.secondary[1]
  out[offset + 10] = palette.secondary[2]
  out[offset + 11] = 1
  out[offset + 12] = palette.accent[0]
  out[offset + 13] = palette.accent[1]
  out[offset + 14] = palette.accent[2]
  out[offset + 15] = 1
}
