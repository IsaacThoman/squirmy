import { contrastRatio, over } from './faded';
import type { M3Colors } from './material/scheme';
import type { Palette } from './theme';

/**
 * Curated app background presets (shared between iOS and Android) plus helpers to derive
 * readable surfaces and foregrounds from any custom `#RRGGBB` background colour.
 */
export const backgroundPresetIds = ['default', 'black', 'slate', 'midnight', 'plum', 'forest', 'warm'] as const;
export type BackgroundPresetId = (typeof backgroundPresetIds)[number];
export type BackgroundChoice = BackgroundPresetId | `#${string}`;

export type BackgroundPreset = {
  readonly id: Exclude<BackgroundPresetId, 'default'>;
  readonly label: string;
  readonly light: string;
  readonly dark: string;
};

export const backgroundPresets: readonly BackgroundPreset[] = [
  { id: 'black', label: 'Pure', light: '#FFFFFF', dark: '#000000' },
  { id: 'slate', label: 'Slate', light: '#F4F4F6', dark: '#16161A' },
  { id: 'midnight', label: 'Midnight', light: '#EFF4FB', dark: '#0D1526' },
  { id: 'plum', label: 'Plum', light: '#F6F2FC', dark: '#191126' },
  { id: 'forest', label: 'Forest', light: '#F0F7F2', dark: '#0E1A14' },
  { id: 'warm', label: 'Warm', light: '#FBF5EE', dark: '#1C1510' },
];

export const backgroundPresetLabels: Record<BackgroundPresetId, string> = {
  default: 'Default',
  black: 'Pure',
  slate: 'Slate',
  midnight: 'Midnight',
  plum: 'Plum',
  forest: 'Forest',
  warm: 'Warm',
};

const HEX_PATTERN = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Normalizes a 3-, 6- or 8-digit hex string to opaque `#RRGGBB`, or null if invalid. */
export function normalizeBackgroundHex(value: string): `#${string}` | null {
  const match = HEX_PATTERN.exec(value.trim());
  if (!match) return null;
  let digits = match[1]!.toUpperCase();
  if (digits.length === 3) digits = `${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`;
  else if (digits.length === 8) digits = digits.slice(0, 6);
  return `#${digits}`;
}

export function isBackgroundPresetId(value: unknown): value is BackgroundPresetId {
  return typeof value === 'string' && (backgroundPresetIds as readonly string[]).includes(value);
}

export function isCustomBackgroundHex(choice: BackgroundChoice): choice is `#${string}` {
  return choice.startsWith('#');
}

export function normalizeBackgroundChoice(value: unknown): BackgroundChoice {
  if (typeof value !== 'string') return 'default';
  const lowered = value.trim().toLowerCase();
  if (isBackgroundPresetId(lowered)) return lowered;
  return normalizeBackgroundHex(value) ?? 'default';
}

function rgbOf(hex: string): [number, number, number] {
  const solid = hex.length >= 7 ? hex : '#000000';
  return [
    parseInt(solid.slice(1, 3), 16),
    parseInt(solid.slice(3, 5), 16),
    parseInt(solid.slice(5, 7), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const byte = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0').toUpperCase();
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function mixHex(from: string, to: string, amount: number): string {
  const [r1, g1, b1] = rgbOf(from);
  const [r2, g2, b2] = rgbOf(to);
  return toHex(r1 + (r2 - r1) * amount, g1 + (g2 - g1) * amount, b1 + (b2 - b1) * amount);
}

export { contrastRatio };

/** True when white text has at least as much contrast on `hex` as black text. */
export function isDarkColor(hex: string): boolean {
  return contrastRatio('#FFFFFF', hex) >= contrastRatio('#000000', hex);
}

/** Moves `from` toward `toward` just far enough to reach `ratio`:1 against every surface in `against`. */
function ensureContrast(from: string, toward: string, against: readonly string[], ratio: number): string {
  const passes = (color: string) => against.every(surface => contrastRatio(color, surface) >= ratio);
  if (passes(from)) return from;
  if (!passes(toward)) return toward;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 20; step++) {
    const mid = (low + high) / 2;
    if (passes(mixHex(from, toward, mid))) high = mid;
    else low = mid;
  }
  return mixHex(from, toward, high);
}

/**
 * Lift cards toward the foreground on near-black/white pages. Around mid-grey even pure
 * white or black barely reads, so lift the entire ramp away from the foreground instead.
 */
function surfaceRamp(bg: string, dark: boolean, maxLift: number) {
  const ink = dark ? '#FFFFFF' : '#000000';
  const opposite = dark ? '#000000' : '#FFFFFF';
  const toward = contrastRatio(ink, mixHex(bg, ink, maxLift)) >= 4.55 ? ink : opposite;
  return (amount: number) => mixHex(bg, toward, amount);
}

/** Unavailable songs still have readable credits and actionable buttons. */
export function fadedColors(title: string, credit: string, text: string, surfaces: string[], high = false) {
  const adjust = (token: string) => {
    const ratio = high ? 4.5 : 3.05;
    if (token.length === 9) {
      const alpha = parseInt(token.slice(7), 16) / 255;
      if (surfaces.every(bg => contrastRatio(over(token, alpha, bg), bg) >= ratio)) return token;
    }
    return ensureContrast(token.slice(0, 7), text, surfaces, ratio);
  };
  return { fadedTitle: adjust(title), fadedCredit: adjust(credit) };
}

/** Resolves `choice` to an opaque `#RRGGBB` colour for `appearance`, using `fallback` for `'default'`. */
export function resolveBackgroundHex(choice: BackgroundChoice, appearance: 'light' | 'dark', fallback: string): string {
  if (choice === 'default') return fallback;
  const preset = backgroundPresets.find(item => item.id === choice);
  if (preset) return preset[appearance];
  return choice;
}

/**
 * Derives an iOS palette anchored on `bg`, preserving Increase Contrast, Reduce Transparency and
 * the chosen accent colour while keeping every text and control token legible.
 */
export function deriveIosPalette(
  bg: string,
  darkBase: Palette,
  lightBase: Palette,
  high: boolean,
  opaque: boolean,
): Palette {
  const dark = isDarkColor(bg);
  const source = dark ? darkBase : lightBase;
  const target = dark ? '#FFFFFF' : '#000000';
  const lift = surfaceRamp(bg, dark, dark ? 0.15 : 0.08);
  const surface = lift(dark ? 0.11 : 0.055);
  const sheet = lift(dark ? 0.08 : 0.03);
  const draggedRow = lift(dark ? 0.15 : 0.08);
  const floatingBase = lift(dark ? 0.12 : 0.03);
  const floating = opaque ? floatingBase : `${floatingBase}${dark ? 'D9' : 'E6'}`;
  // The current song's translucent highlight must leave enough contrast for its label.
  const alpha = parseInt(source.selection.slice(7), 16) / 255;
  const selection = contrastRatio(target, over(source.selection, alpha, bg)) >= 4.55
    ? source.selection
    : (dark ? '#000000' : '#FFFFFF') + source.selection.slice(7);
  const surfaces = [bg, surface, sheet, draggedRow, floatingBase, over(selection, alpha, bg)];
  const text = surfaces.every(color => contrastRatio(source.text, color) >= 7) ? source.text : target;
  const textTarget = high ? 7 : 4.55;
  const muted = ensureContrast(source.muted, text, surfaces, textTarget);
  const quiet = ensureContrast(source.quiet, text, surfaces, textTarget);
  const sliderTrack = ensureContrast(source.sliderTrack, text, surfaces, 3.05);
  const accent = ensureContrast(source.accent, text, surfaces, textTarget);
  const nowPlaying = ensureContrast(source.nowPlaying, text, surfaces, textTarget);
  const danger = ensureContrast(source.danger, text, surfaces, 4.55);
  const onAccent = contrastRatio('#FFFFFF', accent) >= 3 ? '#FFFFFF' : '#000000';

  return {
    ...source,
    ...fadedColors(source.fadedTitle, source.fadedCredit, text, surfaces, high),
    background: bg,
    surface,
    sheet,
    draggedRow,
    floating,
    text,
    muted,
    quiet,
    sliderTrack,
    accent,
    liked: accent,
    prominent: dark ? source.prominent : accent,
    onAccent,
    nowPlaying,
    danger,
    selection,
  };
}

/**
 * Re-anchors an Android Material 3 scheme's surface ramp on `choice`, keeping the user's
 * Material You (or brand) accent roles while ensuring text and primary controls remain readable.
 */
export function applyBackgroundToM3(
  baseLight: M3Colors,
  baseDark: M3Colors,
  appearance: 'light' | 'dark',
  choice: BackgroundChoice,
): M3Colors {
  if (choice === 'default') return appearance === 'dark' ? baseDark : baseLight;
  const fallback = appearance === 'dark' ? baseDark.surface : baseLight.surface;
  const bg = resolveBackgroundHex(choice, appearance, fallback);
  const dark = isDarkColor(bg);
  const base = dark ? baseDark : baseLight;
  const lift = surfaceRamp(bg, dark, dark ? 0.17 : 0.10);
  const surfaceContainerLowest = dark ? mixHex(bg, '#000000', 0.25) : mixHex(bg, '#FFFFFF', 0.6);
  const surfaceContainerLow = lift(dark ? 0.045 : 0.025);
  const surfaceContainer = lift(dark ? 0.075 : 0.045);
  const surfaceContainerHigh = lift(dark ? 0.115 : 0.07);
  const surfaceContainerHighest = lift(dark ? 0.155 : 0.10);
  const surfaceDim = dark ? bg : lift(0.08);
  const surfaceBright = dark ? lift(0.17) : bg;

  const surfaces = [bg, surfaceContainerLow, surfaceContainer, surfaceContainerHigh, surfaceContainerHighest, surfaceDim, surfaceBright];
  const onSurface = surfaces.every(surface => contrastRatio(base.onSurface, surface) >= 7)
    ? base.onSurface
    : dark ? '#FFFFFF' : '#000000';
  const onSurfaceVariant = ensureContrast(base.onSurfaceVariant, onSurface, surfaces, 4.55);
  const primary = ensureContrast(base.primary, onSurface, surfaces, 4.55);
  const error = ensureContrast(base.error, onSurface, surfaces, 4.55);
  const foreground = (original: string, fill: string) => contrastRatio(original, fill) >= 4.5
    ? original : isDarkColor(fill) ? '#FFFFFF' : '#000000';
  const outline = ensureContrast(mixHex(bg, onSurface, 0.35), onSurface, surfaces, 3.05);
  const outlineVariant = mixHex(bg, onSurface, dark ? 0.18 : 0.16);

  return {
    ...base,
    background: bg,
    onBackground: onSurface,
    surface: bg,
    onSurface,
    surfaceVariant: surfaceContainerHighest,
    onSurfaceVariant,
    surfaceDim,
    surfaceBright,
    surfaceContainerLowest,
    surfaceContainerLow,
    surfaceContainer,
    surfaceContainerHigh,
    surfaceContainerHighest,
    primary,
    onPrimary: foreground(base.onPrimary, primary),
    error,
    onError: foreground(base.onError, error),
    outline,
    outlineVariant,
  };
}

/** Converts HSV (`h` 0–360, `s` 0–1, `v` 0–1) to uppercase `#RRGGBB`. */
export function hsvToHex(h: number, s: number, v: number): `#${string}` {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.min(1, Math.max(0, s));
  const val = Math.min(1, Math.max(0, v));
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  let r = 0, g = 0, b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return toHex((r + m) * 255, (g + m) * 255, (b + m) * 255) as `#${string}`;
}

/** Converts `#RRGGBB` to HSV (`h` 0–360, `s` 0–1, `v` 0–1). */
export function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const [r, g, b] = rgbOf(hex).map(c => c / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}
