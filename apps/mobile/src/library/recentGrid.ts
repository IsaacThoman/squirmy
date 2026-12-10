import { gutter, largeTextScale, wrapGridScale } from './gridLayout';

/** Between the tiles of a grid's row (`BrowseMetrics.tileGap`). */
const tileGap = 12;
/** At most this many: the server's Jump back in has eight. */
const recentLimit = 8;
/** About how wide a recently played tile is on a wide window (an iPad's), which fits more of them to a row. */
const recentTileWidth = 120;

/**
 * Home's first section, what to pick up again (the server's Jump back in), as small tiles at a
 * glance: three to a row on a phone, as Apple Music's pins are, two from the largest standard text
 * size (`wrapGridScale`), where a title takes two lines,
 * more on a wide window; two rows of them, or one where a row holds more than half of them, so
 * no row is left with a tile or two.
 */
export function recentGrid(width: number, fontScale: number): { columns: number; size: number; limit: number } {
  const room = width - gutter * 2;
  const columns = wrapGridScale(fontScale) >= largeTextScale ? 2 : Math.max(3, Math.floor((room + tileGap) / (recentTileWidth + tileGap)));
  const rows = columns * 2 <= recentLimit ? 2 : 1;
  return { columns, size: Math.floor((room - tileGap * (columns - 1)) / columns), limit: Math.min(recentLimit, columns * rows) };
}
