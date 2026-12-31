import { gutter, largeTextScale, wrapGridScale } from './gridLayout';

/** Between the tiles of a grid's row (`BrowseMetrics.tileGap`). */
const tileGap = 12;
/** At most this many: the server's Jump back in has eight. */
const recentLimit = 8;
/** About how wide a recently played tile is on a wide window (an iPad's), which fits more of them to a row. */
const recentTileWidth = 120;
/** The smallest a tile gets so that one row holds every one of them rather than leave some out. */
const recentTileMin = 100;

/**
 * Home's first section, what to pick up again (the server's Jump back in), as small tiles at a
 * glance: three to a row on a phone, as Apple Music's pins are, two from the largest standard text
 * size (`wrapGridScale`), where a title takes two lines,
 * more on a wide window; two rows of them, or one where a row holds more than half of them, so
 * no row is left with a tile or two. One row is never wider than the tiles in it: a landscape
 * iPad's fits all eight, a little larger, rather than leave two columns empty at its end, and a
 * row one short of them takes the last one too while the tiles stay a fair size.
 */
export function recentGrid(width: number, fontScale: number): { columns: number; size: number; gap: number; limit: number } {
  const room = width - gutter * 2;
  const large = wrapGridScale(fontScale) >= largeTextScale;
  // At larger sizes allow room for two lines, even when a fold adds more columns.
  const target = large ? 180 : recentTileWidth;
  const fit = Math.max(large ? 2 : 3, Math.floor((room + tileGap) / (target + tileGap)));
  const rows = fit * 2 <= recentLimit ? 2 : 1;
  const sized = (count: number) => Math.floor((room - tileGap * (count - 1)) / count);
  const columns = rows === 1 && !large && sized(recentLimit) >= recentTileMin ? recentLimit : Math.min(fit, recentLimit);
  const size = sized(columns);
  // As in gridLayout, put the remainder between whole-point tiles so the last one ends on the gutter.
  const gap = (room - columns * size) / (columns - 1);
  return { columns, size, gap, limit: Math.min(recentLimit, columns * rows) };
}
