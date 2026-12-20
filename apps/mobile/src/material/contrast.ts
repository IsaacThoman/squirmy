const linear = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  linear[i] = c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of sRGB channels (0–255). */
export function rgbLuminance(r: number, g: number, b: number): number {
  return 0.2126 * linear[r]! + 0.7152 * linear[g]! + 0.0722 * linear[b]!;
}

/** WCAG relative luminance of an opaque `#RRGGBB` colour. */
export function hexLuminance(color: string): number {
  const value = parseInt(color.slice(1, 7), 16);
  return rgbLuminance((value >> 16) & 255, (value >> 8) & 255, value & 255);
}

/** WCAG contrast ratio between two relative luminances. */
export function contrastRatio(a: number, b: number): number {
  return a >= b ? (a + 0.05) / (b + 0.05) : (b + 0.05) / (a + 0.05);
}

/** WCAG relative luminance contrast between two opaque colours. */
export function contrast(a: string, b: string): number {
  return contrastRatio(hexLuminance(a), hexLuminance(b));
}
