import { hydrate, type DehydratedState, type QueryClient } from '@tanstack/react-query';
import type { AlbumDetail } from '@squirmy/contracts';
import { isDetailKey } from './cacheBudget';

type DehydratedQuery = DehydratedState['queries'][number];

export type SaveLimits = {
  /** A query whose JSON is longer than this is not saved. */
  maxQueryLength: number;
};

/**
 * One artist with thousands of releases can be megabytes, and reading it back would hold the
 * page that opens it, so a query over 512 KB (characters of JSON, about bytes) is not saved
 * and is fetched again when opened.
 */
export const saveLimits: SaveLimits = { maxQueryLength: 512 * 1024 };

/** Stable list JSON (stamped by `encodeSaved`) and each detail page's JSON by query hash. */
export type SavedQueries = { lists: string[]; pages: { hash: string; json: string; updatedAt: number }[] };

/** Turns a query's data into JSON. `dataSerialiser` makes one that remembers what it did. */
export type DataSerialiser = (data: unknown) => string | undefined;

const plainJson: DataSerialiser = data => JSON.stringify(data);

/**
 * A serialiser that remembers the JSON of each data object (and of each page of a paged
 * list), so a save after one query changed stringifies that query's data alone. Query data
 * is never changed in place: new data is a new object, which is serialised afresh. A query
 * too large to save is measured once, not again at every save.
 */
export function dataSerialiser(): DataSerialiser {
  const known = new WeakMap<object, string | undefined>();
  const json = (value: unknown): string | undefined => {
    if (typeof value !== 'object' || value === null) return JSON.stringify(value);
    if (known.has(value)) return known.get(value);
    const { pages, pageParams } = value as { pages?: unknown; pageParams?: unknown };
    // A paged list: its pages stay the same objects while more are loaded, so each is remembered.
    const result = Array.isArray(pages) && Array.isArray(pageParams) && Object.keys(value).length === 2
      ? `{"pages":[${pages.map(page => json(page) ?? 'null').join(',')}],"pageParams":${JSON.stringify(pageParams)}}`
      : JSON.stringify(value);
    known.set(value, result);
    return result;
  };
  return json;
}

/** Stands for the data in the query's own JSON, until the data's JSON takes its place. */
const dataMark = '\u0000squirmy-data\u0000';
const dataMarkJson = JSON.stringify(dataMark);

/** One saved query: its key and state as JSON, with its data from `serialise`. */
function queryJson(query: Omit<DehydratedQuery, 'dehydratedAt'>, serialise: DataSerialiser): string | undefined {
  const { data, ...state } = query.state;
  if (data === undefined) return JSON.stringify(query);
  const dataJson = serialise(data);
  if (dataJson === undefined) return JSON.stringify(query);
  const json = JSON.stringify({ ...query, state: { data: dataMark, ...state } });
  // A function, so `$` in the data is not read as a replacement pattern.
  return json.replace(dataMarkJson, () => dataJson);
}

/**
 * Splits the queries to save into lists, which the first screen needs and are read before
 * it shows, and detail pages (album, artist, playlist, track), each saved under its own key and
 * read when its page opens. Each query is serialised on its own, so it can be measured, and read
 * back without one large `JSON.parse` holding the JS thread.
 */
export function serialiseQueries(state: DehydratedState, limits: SaveLimits = saveLimits, serialise: DataSerialiser = plainJson): SavedQueries {
  const lists: string[] = [];
  const pages: SavedQueries['pages'] = [];
  for (const query of state.queries) {
    if (isDetailKey(query.queryKey)) {
      const json = queryJson(query, serialise);
      if (json !== undefined && json.length <= limits.maxQueryLength) pages.push({ hash: query.queryHash, json, updatedAt: query.state.dataUpdatedAt });
    } else {
      const { dehydratedAt, ...stable } = query;
      const json = queryJson(stable, serialise);
      // Count the timestamp field that will be added when it is written.
      const overhead = dehydrationField(dehydratedAt).length;
      if (json !== undefined && json.length + overhead <= limits.maxQueryLength) lists.push(json);
    }
  }
  return { lists, pages };
}

type Header = { buster: string; timestamp: number };

const dehydrationField = (timestamp: number) => `"dehydratedAt":${timestamp},`;

/**
 * A header line, then one query per line. `JSON.stringify` escapes line breaks inside
 * strings, so a line break only ever ends a query.
 */
export function encodeSaved(header: Header, queries: readonly string[]): string {
  const field = dehydrationField(header.timestamp);
  return [JSON.stringify(header), ...queries.map(query => `{${field}${query.slice(1)}`)].join('\n');
}

/**
 * The queries saved for `buster` no longer ago than `maxAgeMs`, still serialised. Undefined
 * when the saved value belongs to another account, is too old or cannot be read, so it can
 * be removed.
 */
export function decodeSaved(saved: string, buster: string, now: number, maxAgeMs: number): string[] | undefined {
  const lines = saved.split('\n');
  try {
    const header = JSON.parse(lines[0]!) as Partial<Header>;
    if (header.buster !== buster || typeof header.timestamp !== 'number' || now - header.timestamp > maxAgeMs) return undefined;
  } catch {
    return undefined;
  }
  return lines.slice(1).filter(line => line.length > 0);
}

function isMixDiscoverKey(queryKey: readonly unknown[]): boolean {
  return queryKey.length === 3 && queryKey[0] === 'home' && queryKey[1] === 'mixes' && queryKey[2] === 'discover';
}

function isValidMixDiscoverData(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const sections = (data as { sections?: unknown }).sections;
  if (!Array.isArray(sections)) return false;
  return sections.every(section =>
    Boolean(section && typeof section === 'object'
      && typeof (section as { category?: unknown }).category === 'string'
      && typeof (section as { title?: unknown }).title === 'string'
      && Array.isArray((section as { items?: unknown }).items)
      && (section as { items: unknown[] }).items.every(item =>
        Boolean(item && typeof item === 'object'
          && typeof (item as { id?: unknown }).id === 'string'
          && typeof (item as { name?: unknown }).name === 'string'))));
}

/**
 * Adds one saved query to `queryClient`. Data loaded meanwhile is newer and is kept, which
 * `hydrate` sees to; a line that cannot be read is skipped.
 */
export function hydrateSaved(queryClient: QueryClient, line: string): void {
  try {
    const parsed = JSON.parse(line) as DehydratedQuery;
    // Drop persisted `mixDiscover` entries previously corrupted with a Home `jump-back-in` section
    // so Library → Mixes refetches clean data instead of crashing on malformed items.
    if (Array.isArray(parsed.queryKey) && isMixDiscoverKey(parsed.queryKey) && !isValidMixDiscoverData(parsed.state?.data)) {
      return;
    }
    hydrate(queryClient, { queries: [parsed], mutations: [] });
  } catch {
    // A damaged line: that page loads as if it was never saved.
  }
}

/**
 * A library album's page as the library store made it (`current`), with what only the saved
 * answer (`line`) has: the album's other versions and More by, which the store does not keep.
 * The songs and the rest stay the store's, which the sync keeps current, as a saved copy may
 * be older. Undefined when the saved line adds nothing: not an album page, or unreadable.
 */
export function withSavedParts(queryKey: readonly unknown[], current: unknown, line: string): unknown {
  if (queryKey[0] !== 'album' || queryKey.length !== 2 || typeof current !== 'object' || current === null) return undefined;
  try {
    const saved = (JSON.parse(line) as DehydratedQuery).state.data as Partial<Pick<AlbumDetail, 'versions' | 'moreBy'>> | undefined;
    if (!saved || !Array.isArray(saved.versions)) return undefined;
    return { ...current, versions: saved.versions, moreBy: saved.moreBy ?? null };
  } catch {
    return undefined;
  }
}
