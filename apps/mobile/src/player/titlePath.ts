import { displayFontScale, secondaryFontScale } from '../fontScale';
import { floatingMiniPlayer, type as typography } from '../material/tokens';

/** Keep both mini-player lines above the progress bar without reducing the font size. */
export function miniTextLayout(fontScale: number) {
  const bottom = fontScale > 1 ? floatingMiniPlayer.progress + floatingMiniPlayer.progressInset.bottom : 0;
  // SwipeTitles leaves 1 dp between the lines. Both type roles normally use the same leading.
  const available = floatingMiniPlayer.height - bottom - 1;
  // Android scales lineHeight in sp even past maxFontSizeMultiplier. Keep the
  // two baselines inside the bubble while leaving the glyph sizes alone.
  const lineHeight = Math.min(typography.titleSmall.lineHeight, Math.floor(available / 2) / fontScale);
  return { lineHeight, bottom };
}

/**
 * The Android player's full artwork page. Reserve the same height from one
 * track to the next, so a swipe doesn't resize the cover. At larger type let
 * the cover give up space for a second line of both title and artist. On a
 * short screen the transport and at least a 96 dp cover still have to fit.
 */
export function artworkTextLayout(fontScale: number, room: number, smallScreen: boolean) {
  const titleScale = Math.min(fontScale, displayFontScale);
  const creditScale = Math.min(fontScale, secondaryFontScale);
  const title = Math.ceil(typography.headlineMediumEmphasized.lineHeight * titleScale);
  const artist = Math.ceil(typography.bodyLarge.lineHeight * creditScale);
  const twoLines = (title + artist) * 2 + 4;
  if (fontScale > 1 && room >= twoLines + 96) return { height: twoLines, lines: 2 };
  return { height: Math.ceil((smallScreen ? 56 : 64) * titleScale), lines: 1 };
}

/** A point on the panel, in points from its top left corner. */
export type Point = { x: number; y: number };
/** The flying cover: its top left corner and its size. */
export type CoverBox = Point & { size: number };

/**
 * Where the flying title's top left corner is, `progress` (0 to 1) of the way from `beside` the
 * cover (at its side, as in the mini-player) to `under` it (as on the page), on Android's Now
 * Playing open and close. The text runs right and down from that corner, so it is clear of the
 * cover while the corner is right of the cover's right edge or below its bottom edge. The path
 * goes down the cover's side, round its bottom right corner on a quarter ellipse (the gaps it
 * keeps beside and under the cover are its radii) and along under it, never over it: the cover
 * never passes over the title, opening, closing or dragged. Both ends move with the cover, so
 * this is worked out each frame from where the cover is drawn in it.
 *
 * Where `under` is not left of the cover's right edge (going to the lyrics or the queue, whose
 * title sits beside a small cover), there is no corner to go round and the corner moves straight.
 */
export function titleAroundCover(cover: CoverBox, beside: Point, under: Point, progress: number): Point {
  'worklet';
  const t = Math.min(1, Math.max(0, progress));
  const right = cover.x + cover.size;
  const bottom = cover.y + cover.size;
  // The gaps the title keeps from the cover: as wide as it starts, as deep as it lands.
  const gapX = beside.x - right;
  const gapY = under.y - bottom;
  if (under.x >= right || gapX < 0 || gapY < 0 || beside.y >= bottom) {
    return { x: beside.x + (under.x - beside.x) * t, y: beside.y + (under.y - beside.y) * t };
  }
  // Down the side to the corner's level, round the corner, then along under it to its place.
  const down = Math.max(0, bottom - beside.y);
  const arc = (Math.PI / 4) * (gapX + gapY);
  const along = Math.max(0, right - under.x);
  const total = down + arc + along;
  if (total <= 0) return under;
  let at = t * total;
  if (at <= down) return { x: beside.x, y: beside.y + at };
  at -= down;
  if (at <= arc) {
    const angle = (at / arc) * (Math.PI / 2);
    return { x: right + gapX * Math.cos(angle), y: bottom + gapY * Math.sin(angle) };
  }
  at -= arc;
  return { x: right - at, y: under.y };
}
