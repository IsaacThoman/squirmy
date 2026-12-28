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
