import { isAccessibilitySize } from '../fontScale';
import { gutter } from './gridLayout';

/*
 * How the iOS pages use a wide window (an iPad's, or any window of a regular width class). They
 * follow the width they have, never the device, so an iPad in a narrow Split View or Slide Over
 * window lays out as a phone does, and a phone keeps its own layout.
 */

/** From this width a collection page puts its cover and title in a column of their own, beside the songs. */
export const twoColumnWidth = 700;
/** The widest a collection page's song list gets beside its header column: past it, a title and its heart drift apart. */
export const songColumnMaxWidth = 760;

export type CollectionColumns = {
  /** The header column's width, gutters included. */
  side: number;
  /** The cover's side, across that column between its gutters. */
  cover: number;
  /** The song list's width beside it: what is left, up to `songColumnMaxWidth`. */
  list: number;
};

/**
 * Apple Music's album page in a regular width: the cover and the title block in a column on the
 * leading side, the songs beside it, so a song's heart and ⋯ stay near its title. Null on a phone,
 * in a narrow window and at accessibility text sizes, where the page stays one column.
 */
export function collectionColumns(width: number, fontScale: number): CollectionColumns | null {
  if (width < twoColumnWidth || isAccessibilitySize(fontScale)) return null;
  const side = Math.round(Math.min(480, Math.max(300, width * 0.38)));
  return { side, cover: side - gutter * 2, list: Math.min(songColumnMaxWidth, width - side) };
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
