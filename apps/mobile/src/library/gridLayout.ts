/*
 * How a grid of collections fits its window, and the view chosen for the Library. A phone's grid
 * has a set number of columns for each of its two sizes. A wide window (an iPad) has as many as
 * fit tiles of about the chosen size, so a larger screen shows more of them rather than larger
 * ones.
 */

/** A page's side margins. */
export const gutter = 22;
/** Between the tiles of a grid row. */
const gridGap = 12;
/** From this text scale (the accessibility sizes) grids and tiles make room for the text. */
export const largeTextScale = 1.6;
/** From this one (the third accessibility size) a phone's grid has one column: in two, a one-word credit no longer fits. */
const largestTextScale = 2.5;
/** From this width, an iPad's or a large window of one, a grid follows the width and the chosen size. */
const wideGridWidth = 650;

export const gridSizes = ['large', 'medium', 'small'] as const;
export type GridSize = typeof gridSizes[number];
/** A phone's: its grid has no room for tiles smaller than medium ones. */
const narrowGridSizes: readonly GridSize[] = ['large', 'medium'];

/** The sizes a window of this width offers. */
export const gridSizesFor = (width: number): readonly GridSize[] => width >= wideGridWidth ? gridSizes : narrowGridSizes;

/** About how wide a wide window's tiles are at each size. */
const wideTileWidth: Record<GridSize, number> = { large: 240, medium: 180, small: 135 };
/** A wide window has at least this many columns, whatever the size. */
const minWideColumns = 3;
/** At accessibility text sizes a wide window's tiles are this much wider, so titles keep more of their words. */
const largeTextWiden = 4 / 3;

/** The largest of the standard text sizes (xxxLarge), from which iOS lays a grid out as at the accessibility sizes. */
const wrapTextScale = 1.35;

/**
 * iOS: the text scale a grid is laid out for. From the largest standard size its tiles are as
 * wide as at the accessibility sizes, so titles wrap onto their extra lines rather than lose
 * their ends.
 */
export function wrapGridScale(fontScale: number): number {
  return fontScale >= wrapTextScale ? Math.max(fontScale, largeTextScale) : fontScale;
}

function gridColumns(width: number, fontScale: number, size: GridSize, edge: number): number {
  if (width >= wideGridWidth) {
    const about = wideTileWidth[size] * (fontScale >= largeTextScale ? largeTextWiden : 1);
    return Math.max(minWideColumns, Math.round((width - edge * 2 + gridGap) / (about + gridGap)));
  }
  // At accessibility text sizes a phone shows two, wider, so a title keeps more than its first
  // few letters, and at the largest sizes one.
  if (fontScale >= largestTextScale) return 1;
  return size === 'large' || fontScale >= largeTextScale ? 2 : 3;
}

/**
 * A grid's columns, and the width of tiles that fill the window between its gutters (`edge`:
 * the page's, or Material's 16 dp on Android). A phone shows small as medium. Tiles are whole
 * points wide; what that leaves over goes into the gaps (`gap`, at least 12), so the last column
 * ends on the gutter, under the end of the bar's buttons, rather than a few points short of it.
 */
export function gridLayout(width: number, fontScale: number, size: GridSize, edge = gutter): { columns: number; tileSize: number; gap: number } {
  const columns = gridColumns(width, fontScale, size, edge);
  const room = width - edge * 2;
  const tileSize = Math.floor((room - (columns - 1) * gridGap) / columns);
  return { columns, tileSize, gap: columns > 1 ? (room - columns * tileSize) / (columns - 1) : gridGap };
}

/** How the Library shows its collections. `size` is kept while it is a list, for the grid it goes back to. */
export type LibraryView = { list: boolean; size: GridSize };
/** An entry of the view menu: the grid at one of its sizes, or the list. */
export type LibraryViewOption = GridSize | 'list';

export const libraryViewLabels: Record<LibraryViewOption, string> = { large: 'Large', medium: 'Medium', small: 'Small', list: 'List' };
/** iOS's names for the views: Apple names a grid by its tiles' size. */
export const libraryViewTitles: Record<LibraryViewOption, string> = { large: 'Large Grid', medium: 'Grid', small: 'Small Grid', list: 'List' };
/** The views' SF Symbols, as the view menu shows them beside their names. */
export const libraryViewIcons: Record<LibraryViewOption, string> = { large: 'square.grid.2x2', medium: 'square.grid.3x3', small: 'square.grid.4x3.fill', list: 'list.bullet' };

/**
 * The menu's entry for `view` in a window of this width. A size the window doesn't offer (small,
 * chosen on an iPad whose window is now narrow) reads as medium, which is how it is drawn, and
 * stays kept for a wider window.
 */
export function libraryViewOption(view: LibraryView, width: number): LibraryViewOption {
  if (view.list) return 'list';
  return gridSizesFor(width).includes(view.size) ? view.size : 'medium';
}

export function chooseLibraryView(view: LibraryView, option: LibraryViewOption): LibraryView {
  return option === 'list' ? { ...view, list: true } : { list: false, size: option };
}

/** The view kept on the device, or what it opens as: a grid of medium tiles. */
export function savedLibraryView(saved: unknown): LibraryView {
  const { list, size } = (saved ?? {}) as Partial<Record<keyof LibraryView, unknown>>;
  return { list: list === true, size: gridSizes.find(known => known === size) ?? 'medium' };
}
