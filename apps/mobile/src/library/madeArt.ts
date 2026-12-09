import type { Artwork } from '@squirmy/contracts';
import { artTone } from '../backdrop';
import type { Collection } from './collections';
import { headingTitle } from './headingTitle';
import { mosaicCovers } from './mosaic';
import { mixTitle } from './mixTitle';

/**
 * A cover the iPhone and iPad make for a list nobody drew one for: its name in white on one
 * colour of its art (`artTone`), over a row of up to three of its covers. A mix's, Top Songs',
 * a Home section's, and a playlist's or history's with no covers of its own (on a deep neutral,
 * with no row). Never one album's printed cover standing for a mix, and never a gray tile with
 * a symbol: Apple's mixes wear their names too.
 */
export type MadeCover = { name: string; tone: string; covers: Artwork[] };

/** How many covers a made cover shows under its name. */
export const madeCoverCount = 3;

/**
 * The made cover for `item` on iOS, or null where the item has a picture of its own: an album,
 * an artist, Liked Songs' heart, a playlist with covers. `name` overrides the item's own title
 * (a page passes the title it shows).
 */
export function madeCover(item: Pick<Collection, 'kind' | 'title' | 'artwork' | 'artworks' | 'special' | 'made' | 'custom'>, name?: string): MadeCover | null {
  const covers = mosaicCovers(item.artworks ?? []);
  const made = item.made || item.kind === 'mix';
  const blank = (item.special === 'playlist' || item.special === 'recent') && covers.length === 0 && !item.artwork;
  if (!made && !blank) return null;
  const title = name ?? (item.kind === 'mix' && !item.custom ? headingTitle(mixTitle(item.title)) : item.title);
  return { name: title, tone: artTone(covers[0] ?? null), covers: covers.slice(0, madeCoverCount) };
}

/**
 * Where a made cover's parts sit in a square of `size` points: the name's font size, its
 * inset from the edges and from the top, and the row of covers' tiles and gaps. The native
 * lists (`MadeCoverView`, `BrowseCovers.swift`) draw it to the same proportions.
 */
export function madeCoverLayout(size: number) {
  const inset = size * 0.085;
  const gap = size * 0.03;
  return {
    inset,
    top: size * 0.08,
    font: size * 0.135,
    gap,
    tile: (size - inset * 2 - gap * (madeCoverCount - 1)) / madeCoverCount,
    tileRadius: Math.max(2, size * 0.025),
  };
}
