import { isAccessibilitySize } from '../fontScale';
import { gutter, largeTextScale } from './gridLayout';

/*
 * How the iOS pages use a wide window (an iPad's, or any window of a regular width class). They
 * follow the width they have, never the device, so an iPad in a narrow Split View or Slide Over
 * window lays out as a phone does, and a phone keeps its own layout.
 */

/**
 * From this width a window is a wide one: Home's and the artist pages' rails fill it with whole
 * tiles, genres and an artist's top songs spread into columns, and the hero banners grow.
 */
export const twoColumnWidth = 700;
/**
 * Search's genres: two to a row on a phone, one at accessibility text sizes; in a wide window as
 * many as fit tiles of about 300 points, so they stay banners rather than stretch, spread so the
 * last row is as full as the others (six genres make two rows of three, not four and two).
 */
export function genreColumns(width: number, fontScale: number, count = 0): number {
  const large = fontScale >= largeTextScale;
  if (width < twoColumnWidth) return large ? 1 : 2;
  // At accessibility sizes keep the cards about as wide as a full phone row.
  const target = large ? 400 : 300;
  const fit = Math.max(2, Math.round((width - gutter * 2 + 12) / (target + 12)));
  if (count <= 0) return fit;
  return Math.max(2, Math.ceil(count / Math.ceil(count / fit)));
}

/** About how wide a cover rail's tiles are in a wide window: as many as fit across the pane, filling it. */
export const wideRailTile = 180;
const railGap = 12;

/**
 * A rail's tiles' side in a wide window (an iPad's): whole tiles across the pane, edge to edge, as
 * Apple Music's shelves are, as near `tile` as a whole number of them allows (an iPad mini's
 * portrait window fits four, not three large ones). Null in a narrower window, where the rails
 * keep a phone's tiles that end midway.
 */
export function wideRailSize(width: number, tile = wideRailTile): number | null {
  if (width < twoColumnWidth) return null;
  const room = width - gutter * 2;
  const columns = Math.max(3, Math.round((room + railGap) / (tile + railGap)));
  return Math.floor((room - railGap * (columns - 1)) / columns);
}

/**
 * The cover's side in a wide window's collection header (an album's, a playlist's, a mix's): about a
 * quarter of the window, 240 to 360 points, with the title block beside it, as Apple Music's iPad
 * album page has it. The page stays one scroll the whole window wide: the songs, the rails and
 * Similar Songs under the header reach both edges, so nothing is ever cut off in the middle of the
 * window. Null on a phone, in a narrow window and at accessibility text sizes, where the header is
 * the phone's.
 */
export function collectionCover(width: number, fontScale: number): number | null {
  if (width < twoColumnWidth || isAccessibilitySize(fontScale)) return null;
  return Math.round(Math.min(360, Math.max(240, width * 0.25)));
}

/** How much of the next column of Similar Songs shows past the last whole one, its gap included. */
export const similarPeek = 30;
/** About how wide a column of Similar Songs is in a wide window. */
const similarColumnTarget = 360;

/**
 * Similar Songs' columns of rows, which page sideways: on a phone one across the page with the
 * next peeking in; in a wide window as many of about 360 points as fit (two on an iPad mini held
 * upright, three on a 13-inch held sideways), the next peeking in past them. `room` is the width
 * between the list's insets; a list with no more columns than show at once leaves no peek.
 */
export function similarSongColumns(room: number, gap: number, total: number, wide: boolean): { width: number; shown: number } {
  const fit = wide ? Math.max(2, Math.floor((room + gap) / (similarColumnTarget + gap))) : 1;
  const peek = total > fit ? similarPeek : 0;
  return { width: Math.floor((room - peek - gap * (fit - 1)) / fit), shown: fit };
}

/** Columns of an artist's top songs: about 400 points each, at least three rows to a column, so five songs make 3 + 2. */
export function songColumns(width: number, count: number, fontScale: number): number {
  if (width < twoColumnWidth || isAccessibilitySize(fontScale) || count < 4) return 1;
  const fit = Math.max(1, Math.floor((width - gutter * 2) / 400));
  const rows = Math.max(3, Math.ceil(count / fit));
  return Math.min(fit, Math.ceil(count / rows));
}

/**
 * An artist's banner: on a phone a little taller than wide, so a portrait is framed from the
 * shoulders up. In a wide window a strip that keeps more of the picture's height (16:9 at most,
 * and no more than 62 % of the window), so a face isn't cut to the crown of its head.
 */
export function heroBannerHeight(width: number, height: number): number {
  const ideal = width < twoColumnWidth ? Math.min(width * 1.12, 480) : Math.max(480, width * 0.5625);
  return Math.round(Math.min(ideal, height * 0.62));
}

/**
 * Where a square picture sits in a banner `width` by `height`, as `contentPosition`'s top
 * percentage: in a wide window the visible band is centred 40 % down the picture, where a
 * portrait's face usually is, as far as the picture allows. A phone's banner, taller than wide,
 * shows the picture's whole height and keeps its 30 %.
 */
export function heroFocus(width: number, height: number): number {
  const band = height / width;
  if (width < twoColumnWidth || band >= 1) return 30;
  const focus = 0.4;
  return Math.round(100 * Math.min(1, Math.max(0, (focus - band / 2) / (1 - band))));
}
