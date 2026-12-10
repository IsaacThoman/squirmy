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
 * From this width a collection page (an album's, a playlist's, a mix's) puts its cover and title in
 * a column of their own beside the songs. Narrower, as an iPad mini's portrait window, the songs
 * beside a column of cover had too little room for their titles, and the page reads better as a
 * phone's: the cover with the title beside it, the songs across the window under them.
 */
export const collectionColumnsWidth = 800;
/** The widest a list of rows gets in a wide window, from its leading edge: past it, a title and its heart drift apart. */
export const songColumnMaxWidth = 760;
/**
 * The widest a collection page's song column gets beside its header column. It takes the rest of
 * the window up to this, so a landscape window has no empty band at its trailing edge; past it,
 * as in a large Stage Manager window, the two columns stay together in the middle.
 */
export const collectionListMaxWidth = 920;

/**
 * The trailing inset that stops a list's rows `leading` points in from the edge at
 * `songColumnMaxWidth` in a wide window, so a title stays near its heart and ⋯ (Home's songs,
 * the Library's rows and Search's results); `trailing` in a phone's window, where they fit.
 */
export function readableTrailing(width: number, leading: number, trailing: number): number {
  return Math.max(trailing, Math.round(width - leading - songColumnMaxWidth));
}

/**
 * Search's genres: two to a row on a phone, one at accessibility text sizes; in a wide window as
 * many as fit tiles of about 300 points, so they stay banners rather than stretch, spread so the
 * last row is as full as the others (six genres make two rows of three, not four and two).
 */
export function genreColumns(width: number, fontScale: number, count = 0): number {
  if (fontScale >= largeTextScale) return 1;
  if (width < twoColumnWidth) return 2;
  const fit = Math.max(2, Math.floor((width - gutter * 2 + 12) / 312));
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

export type CollectionColumns = {
  /** The header column's width, gutters included. */
  side: number;
  /** The cover's side, across that column between its gutters. */
  cover: number;
  /** The song list's width beside it: what is left, up to `collectionListMaxWidth`. */
  list: number;
  /** Room on either side of the two columns, where the window is wider than both together. */
  margin: number;
};

/**
 * Apple Music's album page in a regular width: the cover and the title block in a column on the
 * leading side, the songs beside it to the window's trailing edge. Null on a phone, in a narrow
 * window (an iPad mini's portrait one among them) and at accessibility text sizes, where the page
 * stays one column.
 */
export function collectionColumns(width: number, fontScale: number): CollectionColumns | null {
  if (width < collectionColumnsWidth || isAccessibilitySize(fontScale)) return null;
  const side = Math.round(Math.min(480, Math.max(300, width * 0.38)));
  const list = Math.min(collectionListMaxWidth, width - side);
  return { side, cover: side - gutter * 2, list, margin: Math.floor((width - side - list) / 2) };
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
  if (width < twoColumnWidth) return Math.round(Math.min(width * 1.12, 480));
  return Math.round(Math.max(480, Math.min(width * 0.5625, height * 0.62)));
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
