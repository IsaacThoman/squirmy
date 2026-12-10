import { artTone, madeCoverCount, mixCoverName } from '@squirmy/client-core';
import type { Artwork } from '@squirmy/contracts';
import type { Collection } from './collections';
import { mosaicCovers } from './mosaic';

/**
 * A cover the apps make for a list nobody drew one for (client-core's `cover-art`): its name in
 * white on one colour of its art (`artTone`), over a row of up to three of its covers. A mix's,
 * Top Songs', a Home section's, and a playlist's or history's with no covers of its own (on a
 * deep neutral, with no row). Never one album's printed cover standing for a mix, and never a
 * gray tile with a symbol: Apple's mixes wear their names too. The same on iOS, Android, the TV,
 * the web and the watch.
 */
export type MadeCover = { name: string; tone: string; covers: Artwork[] };

/**
 * The made cover for `item`, or null where the item has a picture of its own: an album,
 * an artist, Liked Songs' heart, a playlist with covers. `name` overrides the item's own title
 * (a page passes the title it shows).
 */
export function madeCover(item: Pick<Collection, 'kind' | 'title' | 'artwork' | 'artworks' | 'special' | 'made' | 'custom'>, name?: string): MadeCover | null {
  const covers = mosaicCovers(item.artworks ?? []);
  const made = item.made || item.kind === 'mix';
  const blank = (item.special === 'playlist' || item.special === 'recent') && covers.length === 0 && !item.artwork;
  if (!made && !blank) return null;
  const title = name ?? (item.kind === 'mix' ? mixCoverName(item.title, item.custom) : item.title);
  return { name: title, tone: artTone(covers[0] ?? null), covers: covers.slice(0, madeCoverCount) };
}
