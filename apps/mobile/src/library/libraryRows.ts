import { chunk, sameRow, type SongRowItem } from './rows';
import type { Collection } from './shared';

/** A section of the Library's collections, under its title when it has one. */
export type LibraryGroup = { id: string; title?: string; items: readonly Collection[] };

/** A row of the Library's list: a song, a row of tiles, a list row, or a section heading. */
export type LibraryRow =
  | { kind: 'song'; key: string; song: SongRowItem }
  | { kind: 'tiles'; key: string; items: readonly Collection[] }
  | { kind: 'row'; key: string; item: Collection }
  | { kind: 'heading'; key: string; title: string };

export type LibraryRowsInput = {
  mode: 'grid' | 'list';
  items: readonly Collection[];
  groups?: readonly LibraryGroup[];
  songs: readonly SongRowItem[];
  columns: number;
  showSongHeading?: boolean;
};

/** Previous input and rows kept for incremental pagination appends in `nextLibraryRows`. */
export type LibraryRowsState = {
  input: LibraryRowsInput;
  rows: readonly LibraryRow[];
};

/**
 * Show collections in the selected layout, with matching songs under their own heading.
 *
 * A row of tiles is keyed by where it is in the grid, not by what it holds: filtering, sorting
 * or changing what the Library shows moves tiles between rows, and a row keyed by its first
 * tile would be thrown away and drawn again from nothing each time. Kept by place, the rows
 * on screen stay and show their new tiles (`CollectionGridRow` keys its tiles by column too).
 */
export function libraryRows({ mode, items, groups, songs, columns, showSongHeading = true }: LibraryRowsInput): LibraryRow[] {
  const songRows = songs.map((song): LibraryRow => ({ kind: 'song', key: song.key, song }));
  const collections = (list: readonly Collection[], prefix = '') => mode === 'grid'
    ? chunk(list, columns).map((row, index): LibraryRow => ({ kind: 'tiles', key: `tiles:${prefix}${index}`, items: row }))
    : list.map((item): LibraryRow => ({ kind: 'row', key: item.key, item }));
  // Each section starts a fresh row, even when the previous grid ended with space left.
  const grouped = groups?.flatMap(({ id, title, items: section }): LibraryRow[] => [
    ...title && section.length ? [{ kind: 'heading' as const, key: `heading:${id}`, title }] : [],
    ...collections(section, `${id}:`),
  ]);
  return [
    ...(grouped ?? collections(items)),
    ...(showSongHeading && songRows.length ? [{ kind: 'heading' as const, key: 'heading:songs', title: 'Songs' }] : []),
    ...songRows,
  ];
}

function prefixEquals<T>(next: readonly T[], prev: readonly T[]): boolean {
  if (next.length < prev.length) return false;
  for (let i = 0; i < prev.length; i++) if (next[i] !== prev[i]) return false;
  return true;
}

/**
 * Computes the next `LibraryRow[]` with O(page) incremental append fast paths for paginating
 * songs or ungrouped collections, falling back to `reuseRows(previous.rows, libraryRows(input))`
 * on sorts, filters, layout switches, or grouped changes.
 */
export function nextLibraryRows(previous: LibraryRowsState | null, input: LibraryRowsInput): LibraryRowsState {
  const showSongHeading = input.showSongHeading ?? true;
  if (previous) {
    const prev = previous.input;
    const prevShowHeading = prev.showSongHeading ?? true;
    const sameLayout = prev.mode === input.mode && prev.columns === input.columns && prevShowHeading === showSongHeading;
    if (sameLayout && prev.items === input.items && prev.groups === input.groups) {
      if (prev.songs === input.songs) return previous;
      if (prev.songs.length > 0 && input.songs.length > prev.songs.length && prefixEquals(input.songs, prev.songs)) {
        const added = new Array<LibraryRow>(input.songs.length - prev.songs.length);
        for (let i = prev.songs.length; i < input.songs.length; i++) {
          const song = input.songs[i]!;
          added[i - prev.songs.length] = { kind: 'song', key: song.key, song };
        }
        return { input, rows: previous.rows.concat(added) };
      }
    }
    if (
      sameLayout
      && !prev.groups && !input.groups
      && prev.songs.length === 0 && input.songs.length === 0
      && prev.items.length > 0 && input.items.length > prev.items.length
      && prefixEquals(input.items, prev.items)
    ) {
      if (input.mode === 'list') {
        const added = new Array<LibraryRow>(input.items.length - prev.items.length);
        for (let i = prev.items.length; i < input.items.length; i++) {
          const item = input.items[i]!;
          added[i - prev.items.length] = { kind: 'row', key: item.key, item };
        }
        return { input, rows: previous.rows.concat(added) };
      }
      // Grid mode: reuse every complete row before the previous tail, rebuilding at most the partial last row.
      const fullRows = Math.floor(prev.items.length / input.columns);
      const keep = fullRows === previous.rows.length ? previous.rows : previous.rows.slice(0, fullRows);
      const tail: LibraryRow[] = [];
      for (let start = fullRows * input.columns, rowIndex = fullRows; start < input.items.length; start += input.columns, rowIndex++) {
        tail.push({ kind: 'tiles', key: `tiles:${rowIndex}`, items: input.items.slice(start, start + input.columns) });
      }
      return { input, rows: keep.concat(tail) };
    }
  }
  const built = libraryRows(input);
  const rows = previous ? reuseRows(previous.rows, built) : built;
  return { input, rows };
}

/** Whether two rows show the same thing. */
function sameLibraryRow(a: LibraryRow, b: LibraryRow): boolean {
  if (a === b) return true;
  if (a.key !== b.key || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'song': return sameRow(a.song, (b as typeof a).song);
    case 'row': return a.item === (b as typeof a).item;
    case 'heading': return a.title === (b as typeof a).title;
    case 'tiles': {
      const other = (b as typeof a).items;
      return a.items.length === other.length && a.items.every((item, index) => item === other[index]);
    }
  }
}

/**
 * `rows`, with each row that shows what the row of the same key in `previous` showed replaced
 * by that earlier object, so the list redraws only the rows that changed (a page loading more
 * leaves the rows above it alone).
 */
export function reuseRows(previous: readonly LibraryRow[], rows: readonly LibraryRow[]): LibraryRow[] {
  if (!previous.length) return [...rows];
  // Fast path: when rows only appended at the end (or stayed identical in place), skip building a Map.
  if (rows.length >= previous.length) {
    let prefixAllSame = true;
    for (let i = 0; i < previous.length; i++) {
      if (!sameLibraryRow(previous[i]!, rows[i]!)) { prefixAllSame = false; break; }
    }
    if (prefixAllSame) {
      if (rows.length === previous.length) return previous as LibraryRow[];
      return previous.concat(rows.slice(previous.length));
    }
  }
  const byKey = new Map<string, LibraryRow>();
  for (let i = 0; i < previous.length; i++) {
    const row = previous[i]!;
    byKey.set(row.key, row);
  }
  const out = new Array<LibraryRow>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const earlier = byKey.get(row.key);
    out[i] = earlier && sameLibraryRow(earlier, row) ? earlier : row;
  }
  return out;
}

export type CollectionsByKeyState = {
  groups: readonly LibraryGroup[];
  counts: number[];
  map: Map<string, Collection>;
};

/**
 * Maintains the key -> Collection lookup map across renders. Skips unchanged group lists in O(1),
 * updates single-group in-place replacements and pagination appends incrementally, and rebuilds
 * cleanly whenever keys change or multi-group sections update so stale previews are never retained.
 */
export function updateCollectionsByKey(prev: CollectionsByKeyState, groups: readonly LibraryGroup[]): Map<string, Collection> {
  const map = prev.map;
  if (
    prev.groups.length === groups.length
    && groups.every((group, index) => group.id === prev.groups[index]!.id && group.items === prev.groups[index]!.items)
  ) {
    return map;
  }
  if (groups.length === 1 && prev.groups.length === 1 && groups[0]!.id === prev.groups[0]!.id) {
    const list = groups[0]!.items;
    const prevList = prev.groups[0]!.items;
    const prevCount = prev.counts[0]!;
    if (list.length >= prevCount) {
      let keysMatch = true;
      for (let i = 0; i < prevCount; i++) {
        if (list[i]!.key !== prevList[i]!.key) {
          keysMatch = false;
          break;
        }
      }
      if (keysMatch) {
        for (let i = 0; i < prevCount; i++) {
          const item = list[i]!;
          if (item !== prevList[i]) map.set(item.key, item);
        }
        for (let i = prevCount; i < list.length; i++) {
          const item = list[i]!;
          map.set(item.key, item);
        }
        prev.groups = groups;
        prev.counts = [list.length];
        return map;
      }
    }
  }
  map.clear();
  for (const group of groups) {
    for (let i = 0; i < group.items.length; i++) {
      const item = group.items[i]!;
      map.set(item.key, item);
    }
  }
  prev.groups = groups;
  prev.counts = groups.map(group => group.items.length);
  return map;
}
