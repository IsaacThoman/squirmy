import { searchItemKey, type SearchItem } from '@squirmy/client-core';
import { chunk } from '../../library/rows';

/** Results across, as the system's music app lays them out under its keyboard. */
export const resultColumns = 3;
/** Genre tiles across. */
export const genreColumns = 4;

/** A row of Search's list: a heading, a row of result cards, or a row of genre tiles. */
export type SearchRow =
  | { kind: 'heading'; key: string; title: string; clear?: boolean }
  | { kind: 'results'; key: string; items: readonly SearchItem[] }
  | { kind: 'genres'; key: string; names: readonly string[]; start: number };

const headingTitles: Readonly<Record<string, string>> = {
  'Top results': 'Top Results',
  'Recently viewed': 'Recently Viewed',
  'Browse by genre': 'Browse by Genre',
};

/** Ensures standard Search section headings use Apple's Title Case. */
export function searchHeadingTitle(title: string): string {
  return headingTitles[title] ?? title;
}

/**
 * What Search lists under its field. For a search: its results as cards, a row at a time, under
 * the heading of the filter. Before one: the results viewed lately, with Clear, then genres to
 * browse in 4-column rows.
 */
export function searchRows({ active, title, items, recents, genres, genreCols = genreColumns }: {
  active: boolean;
  /** The heading over the results. */
  title: string;
  items: readonly SearchItem[];
  recents: readonly SearchItem[];
  genres: readonly string[];
  /** Genre tiles per row (defaults to 4). */
  genreCols?: number;
}): SearchRow[] {
  const cols = Math.max(1, genreCols);
  const cards = (list: readonly SearchItem[], prefix: string) => chunk(list, resultColumns)
    .map((row): SearchRow => ({ kind: 'results', key: `${prefix}:${searchItemKey(row[0]!)}`, items: row }));
  if (active) return items.length ? [{ kind: 'heading', key: 'h:results', title: searchHeadingTitle(title) }, ...cards(items, 'r')] : [];
  return [
    ...(recents.length ? [{ kind: 'heading' as const, key: 'h:recent', title: 'Recently Viewed', clear: true }, ...cards(recents, 'v')] : []),
    ...(genres.length ? [
      { kind: 'heading' as const, key: 'h:genres', title: 'Browse by Genre' },
      ...chunk(genres, cols).map((names, index): SearchRow => ({ kind: 'genres', key: `g:${names[0]}`, names, start: index * cols })),
    ] : []),
  ];
}
