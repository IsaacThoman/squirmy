import { createContext } from 'react';
import { argbFromHex, hexFromArgb, Hct } from '@material/material-color-utilities';
import type { Artwork } from '@squirmy/contracts';
import { thumbHashToRGBA } from 'thumbhash';
import { contrast, type M3Colors } from '../material/scheme';

/**
 * Android Now Playing's backdrop: a full-height gradient in the cover's own colours, top to
 * bottom as they sit on the cover (its top, middle and bottom thirds, from its ThumbHash), the
 * way iOS's mesh carries the artwork down the page. Each colour keeps the cover's hue and
 * most of its colourfulness, at a tone the page's text and controls stay readable on in the
 * scheme's light or dark: text at 4.5:1 and the controls' `primary` at 3:1, as Material asks.
 * One gradient, drawn once: a vertical one, so the colour at a height is the same across the
 * page and a pinned heading can take it (`backdropColorAt`).
 */
export type Backdrop = { colors: [string, string, string, string]; locations: [number, number, number, number] };

const locations: Backdrop['locations'] = [0, 0.38, 0.72, 1];
/** Tones by stop: the light scheme's pale and the dark scheme's deep, deepening (or paling) down the page. */
const tones = { light: [84, 86, 89, 93], dark: [32, 26, 20, 15] } as const;
/** How colourful a stop may be: enough to read as the cover, short of neon. */
const maxChroma = { light: 48, dark: 48 } as const;
/** Covers are averaged by band, which greys them a little: their colour is lifted back by this much. */
const lift = 1.4;
/** The bottom stop takes this little of the cover's chroma: the transport sits on it, near-neutral. */
const bottomChroma = 0.55;

const made = new Map<string, Backdrop>();

export function coverBackdrop(artwork: Pick<Artwork, 'thumbhash'> | null | undefined, colors: M3Colors, dark: boolean): Backdrop {
  const key = `${artwork?.thumbhash ?? ''}|${colors.primaryContainer}|${colors.onSurface}|${dark ? 'd' : 'l'}`;
  const cached = made.get(key);
  if (cached) return cached;
  const sources = (artwork?.thumbhash ? bands(artwork.thumbhash) : null)
    ?? [colors.primaryContainer, colors.tertiaryContainer, colors.secondaryContainer, colors.surfaceContainer].map(argbFromHex);
  const mode = dark ? 'dark' : 'light';
  const picked = sources.map((argb, index) => {
    const hct = Hct.fromInt(argb);
    const chroma = Math.min(hct.chroma * lift, maxChroma[mode]) * (index === sources.length - 1 ? bottomChroma : 1);
    return readable(hct.hue, chroma, tones[mode][index]!, colors, dark);
  }) as Backdrop['colors'];
  const backdrop = { colors: picked, locations };
  if (made.size >= 64) made.delete(made.keys().next().value!);
  made.set(key, backdrop);
  return backdrop;
}

/** The backdrop's colour `fraction` of the way down the page, as the gradient draws it there. */
export function backdropColorAt({ colors, locations: at }: Backdrop, fraction: number): string {
  const y = Math.min(1, Math.max(0, fraction));
  let index = 0;
  while (index < at.length - 2 && y > at[index + 1]!) index++;
  const span = at[index + 1]! - at[index]!;
  const t = span > 0 ? (y - at[index]!) / span : 0;
  const a = parseInt(colors[index]!.slice(1, 7), 16);
  const b = parseInt(colors[index + 1]!.slice(1, 7), 16);
  const value = [16, 8, 0].reduce((sum, shift) => {
    const from = (a >> shift) & 255;
    const to = (b >> shift) & 255;
    return sum | (Math.round(from + (to - from) * t) << shift);
  }, 0);
  return `#${value.toString(16).padStart(6, '0').toUpperCase()}`;
}

/** The colour at `tone`, moved away from the text's tone until the page's text and controls read on it. */
function readable(hue: number, chroma: number, tone: number, colors: M3Colors, dark: boolean): string {
  for (let step = 0; step <= 12; step++) {
    const at = dark ? tone - step * 2 : Math.min(100, tone + step);
    const color = hexFromArgb(Hct.from(hue, chroma, at).toInt()).toUpperCase();
    if (contrast(colors.onSurfaceVariant, color) >= 4.5 && contrast(colors.onSurface, color) >= 4.5 && contrast(colors.primary, color) >= 3) return color;
  }
  return colors.surfaceContainer;
}

/** The average colour of the cover's top, upper-middle, lower-middle and bottom bands, from its ThumbHash. */
function bands(thumbhash: string): number[] | null {
  try {
    const binary = atob(thumbhash);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    const { w, h, rgba } = thumbHashToRGBA(bytes);
    const edges = [0, 0.3, 0.55, 0.8, 1].map(share => Math.round(share * h));
    const averages: number[] = [];
    for (let band = 0; band < 4; band++) {
      let r = 0, g = 0, b = 0, count = 0;
      for (let y = edges[band]!; y < Math.max(edges[band + 1]!, edges[band]! + 1) && y < h; y++) {
        for (let x = 0; x < w; x++) {
          const at = (y * w + x) * 4;
          r += rgba[at]!; g += rgba[at + 1]!; b += rgba[at + 2]!; count++;
        }
      }
      if (!count) return null;
      averages.push((0xFF << 24 | Math.round(r / count) << 16 | Math.round(g / count) << 8 | Math.round(b / count)) >>> 0);
    }
    return averages;
  } catch {
    return null;
  }
}

/** The backdrop Now Playing draws, for what sits on it and must match it (the queue's pinned heading). */
export const BackdropContext = createContext<Backdrop | null>(null);
