import { argbFromHex, Hct, hexFromArgb } from '@material/material-color-utilities';
import { contrast } from './contrast';
import type { M3Colors } from './scheme';

/**
 * The bottom chrome's surfaces over a page with a ground of its own (a collection page's
 * backdrop, `PageMesh.bottom`): the navigation bar is the ground itself, so the page runs into
 * it without a seam, and the mini-player's capsule is the ground a step up in tone (lighter in
 * dark, deeper in light) and a little more colourful, as `surfaceContainerHigh` sits over
 * `surfaceContainer`. Both keep the chrome's text (`onSurface`, `onSurfaceVariant`) at 4.5:1 and
 * its `primary` (the play button, the progress, a liked heart) at 3:1: the capsule moves back
 * towards the ground until they do.
 */
export function chromeSurfaces(ground: string, colors: Pick<M3Colors, 'onSurface' | 'onSurfaceVariant' | 'primary'>, dark: boolean): Pick<M3Colors, 'surfaceContainer' | 'surfaceContainerHigh'> {
  const base = Hct.fromInt(argbFromHex(ground.slice(0, 7)));
  const readable = (color: string) => contrast(colors.onSurface, color) >= 4.5 && contrast(colors.onSurfaceVariant, color) >= 4.5 && contrast(colors.primary, color) >= 3;
  const chroma = Math.min(base.chroma * 1.15 + 2, dark ? 48 : 18);
  let card = ground.slice(0, 7).toUpperCase();
  for (let lift = chromeLift[dark ? 'dark' : 'light']; lift > 0; lift -= 1) {
    const candidate = hexFromArgb(Hct.from(base.hue, chroma, base.tone + (dark ? lift : -lift)).toInt()).toUpperCase();
    if (readable(candidate)) {
      card = candidate;
      break;
    }
  }
  return { surfaceContainer: ground.slice(0, 7).toUpperCase(), surfaceContainerHigh: card };
}

/** How many tones the capsule sits off the ground: Material's step from `surfaceContainer` to `surfaceContainerHigh` and a little more, so it floats. */
export const chromeLift = { light: 5, dark: 7 } as const;
