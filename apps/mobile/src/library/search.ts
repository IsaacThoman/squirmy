import { mergeSearch, searchItemKey, type SearchFilter, type SearchItem, type Viewer } from '@squirmy/client-core';
import type { PlaylistSummary, SearchResults } from '@squirmy/contracts';

/** The filters above the results, as the segmented control names them. */
export const searchFilterLabels: Record<SearchFilter, string> = { all: 'All', track: 'Songs', album: 'Albums', artist: 'Artists', playlist: 'Playlists', lyrics: 'Lyrics', credits: 'Credits' };
/** What the search field asks for under each filter. */
export const searchPlaceholders: Record<SearchFilter, string> = {
  all: 'Songs, albums, artists, playlists', track: 'Song titles', album: 'Album titles', artist: 'Artist names',
  playlist: 'Playlist names', lyrics: 'Words from the lyrics', credits: 'Songwriters, producers, players',
};

/**
 * How long the library's answer waits for the catalog's before it shows alone. The two
 * are ranked together, so a later catalog answer moves rows; most arrive within this,
 * and the last results stay on screen meanwhile.
 */
export const catalogWaitMs = 700;

/**
 * One ranked list for a search, from the library and catalog answers (either may still be
 * loading): client-core's `mergeSearch`, every kind mixed best first (songs whose lyrics
 * match strongly among them, ranked by the server), with the viewer's playlists whose name
 * matches, then songs found by their credits.
 */
export function searchItems(
  library: SearchResults | undefined, catalog: SearchResults | undefined, viewer: Viewer | null | undefined,
  query: string, playlists: readonly PlaylistSummary[] = [],
): SearchItem[] {
  const { items, creditItems } = mergeSearch(library, catalog, viewer, { query, playlists: { query, items: playlists } });
  const seen = new Set(items.map(searchItemKey));
  return [...items, ...creditItems.filter(item => {
    const key = searchItemKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  })];
}

/**
 * What to show for the query typed: `full` once both the library and the catalog have
 * answered (either may have failed), `partial` once the library's answer has waited
 * `catalogWaitMs` for the catalog's, else `wait`, which keeps the last results on screen.
 * The catalog's answer alone is never shown, though it often comes first: the library's
 * (the server's own music, ranked among it) would replace the whole list a moment later.
 */
export function searchStage({ library, catalog, catalogFailed, waited }: {
  library: boolean; catalog: boolean; catalogFailed: boolean; waited: boolean;
}): 'wait' | 'partial' | 'full' {
  if (library && (catalog || catalogFailed)) return 'full';
  return library && waited ? 'partial' : 'wait';
}

type NoticeInput = {
  items: readonly unknown[] | null; stale: boolean; pending: boolean; failed: boolean; catalogFailed: boolean;
  moreFailed?: boolean; retryMore?: () => void;
};

/**
 * What the results say above their rows, as on web: offline with nothing on the phone that
 * matches (offline results otherwise show as they are); neither search answered; still
 * waiting; the catalog failed with nothing else found (`catalogEmpty`: not "No results", which
 * would say there is nothing to find); nothing found; or the catalog failed beside rows from
 * the server (`catalogNote`, not over an earlier search's rows). Null for just the rows.
 */
export function searchNotice(list: NoticeInput, offline: boolean):
  'offline' | 'failed' | 'searching' | 'catalogEmpty' | 'noResults' | 'catalogNote' | null {
  if (offline) return list.items?.length ? null : 'offline';
  if (list.failed) return 'failed';
  if (list.items === null) return 'searching';
  const empty = !list.items.length && !list.pending && !list.stale;
  if (empty) return list.catalogFailed ? 'catalogEmpty' : 'noResults';
  return list.catalogFailed && !list.stale ? 'catalogNote' : null;
}

/** A notice's words: what to show in place of the results, and whether Try again can help. */
export type SearchNoticeText = { icon: string; title: string; description: string; retry: boolean };

/**
 * What each `searchNotice` says, on the phone and the TV. Offline the phone searches what it
 * keeps (`device` is the phone's name for itself); the TV keeps nothing to search, so it says
 * Search needs the server. Null for the notices that are not a message: `searching` (a
 * spinner) and `catalogNote` (a line over the rows, `catalogNoteText`).
 */
export function searchNoticeText(notice: ReturnType<typeof searchNotice>, { term, filter, device }: {
  term: string; filter: SearchFilter; device: 'iPhone' | 'phone' | 'Apple TV';
}): SearchNoticeText | null {
  switch (notice) {
    case 'offline': return device === 'Apple TV'
      ? { icon: 'wifi.slash', title: 'You’re offline', description: 'Search needs your server.', retry: false }
      : { icon: 'wifi.slash', title: `Nothing on this ${device} matches`, description: `While you’re offline, Search finds your downloads and the library saved on this ${device}.`, retry: false };
    case 'failed': return { icon: 'wifi.exclamationmark', title: 'Search isn’t available', description: 'Check your connection to the server.', retry: true };
    case 'catalogEmpty': return { icon: 'wifi.exclamationmark', title: 'Couldn’t search the catalog', description: `Nothing on your server matches “${term}”.`, retry: true };
    case 'noResults': return { icon: 'magnifyingglass', title: 'No results', description: filter === 'all' ? 'Try a different song, album, or artist.' : 'Search everything, or try another spelling.', retry: false };
    default: return null;
  }
}

/** The line over the rows when the catalog failed beside them. */
export const catalogNoteText = 'Couldn’t search the catalog. Only music on your server is listed.';
/** The line that ends the results when the next page failed. */
export const moreFailedText = 'More results didn’t load.';

/** What ends the results: the next page's failure with Try again, a spinner while more load, or nothing. */
export function searchEnd(list: NoticeInput): 'moreFailed' | 'loading' | null {
  if (list.moreFailed && !list.stale && !list.pending && list.retryMore) return 'moreFailed';
  return list.pending && list.items?.length ? 'loading' : null;
}

/** What `reuseUnchanged` keeps between answers: each item shown by its key, and its contents. */
export type ShownItems = ReadonlyMap<string, { item: SearchItem; json: string }>;

/**
 * `items`, with each one that says exactly what the last answer's item of the same key said
 * replaced by that earlier object. Every answer is new objects, even for a result that did not
 * change; reusing the earlier ones lets a row that stays on screen skip redrawing. Returns the
 * items and what to pass as `previous` next time.
 */
export function reuseUnchanged(previous: ShownItems, items: readonly SearchItem[]): { items: SearchItem[]; shown: ShownItems } {
  const shown = new Map<string, { item: SearchItem; json: string }>();
  const reused = items.map(item => {
    const key = searchItemKey(item);
    const json = JSON.stringify(item);
    const earlier = previous.get(key);
    const kept = earlier?.json === json ? earlier.item : item;
    shown.set(key, { item: kept, json });
    return kept;
  });
  return { items: reused, shown };
}
