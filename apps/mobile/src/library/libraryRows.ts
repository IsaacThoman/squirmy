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

/**
 * Show collections in the selected layout, with matching songs under their own heading.
 *
 * A row of tiles is keyed by where it is in the grid, not by what it holds: filtering, sorting
 * or changing what the Library shows moves tiles between rows, and a row keyed by its first
 * tile would be thrown away and drawn again from nothing each time. Kept by place, the rows
 * on screen stay and show their new tiles (`CollectionGridRow` keys its tiles by column too).
 */
export function libraryRows({ mode, items, groups, songs, columns, showSongHeading = true }: {
  mode: 'grid' | 'list'; items: readonly Collection[]; groups?: readonly LibraryGroup[];
  songs: readonly SongRowItem[]; columns: number; showSongHeading?: boolean;
}): LibraryRow[] {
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
  const byKey = new Map(previous.map(row => [row.key, row]));
  return rows.map(row => {
    const earlier = byKey.get(row.key);
    return earlier && sameLibraryRow(earlier, row) ? earlier : row;
  });
}
