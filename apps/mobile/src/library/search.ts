import { mergeSearch, searchItemKey, type SearchFilter, type SearchItem, type Viewer } from '@squirmy/client-core';
import type { PlaylistSummary, SearchResults } from '@squirmy/contracts';
import type { DeviceNoun } from '../thisDevice';

/** The filters above the results, as the segmented control names them. */
export const searchFilterLabels: Record<SearchFilter, string> = { all: 'All', track: 'Songs', album: 'Albums', artist: 'Artists', playlist: 'Playlists', mix: 'Mixes', lyrics: 'Lyrics', credits: 'Credits' };
/** What the search field asks for under each filter. */
export const searchPlaceholders: Record<SearchFilter, string> = {
  all: 'Songs, albums, artists, playlists, mixes', track: 'Song titles', album: 'Album titles', artist: 'Artist names',
  playlist: 'Playlist names', mix: 'Mixes, genres, moods', lyrics: 'Words from the lyrics', credits: 'Songwriters, producers, players',
};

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

/** The local index holds names. Lyrics and credits are searched inside songs by the server. */
export function needsSearchServer(filter: SearchFilter) {
  return filter === 'lyrics' || filter === 'credits';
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
export function searchNotice(list: NoticeInput, offline: boolean, filter: SearchFilter = 'all'):
  'offline' | 'offlineScope' | 'failed' | 'searching' | 'catalogEmpty' | 'noResults' | 'catalogNote' | null {
  if (offline && needsSearchServer(filter)) return 'offlineScope';
  if (offline && list.pending) return 'searching';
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
  term: string; filter: SearchFilter; device: DeviceNoun;
}): SearchNoticeText | null {
  switch (notice) {
    case 'offlineScope': return {
      icon: 'wifi.slash', title: 'You’re offline',
      description: `Searching ${searchFilterLabels[filter].toLowerCase()} needs your server. You can still search by name on this ${device}.`,
      retry: false,
    };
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

/**
 * iOS: a search typed from the landing page keeps that page (`firstWait`) until its first results
 * are in, or until a moment has passed (`waited`, `firstWait` held for the spinner's delay); then
 * the results' spinner shows at once, as that moment is already over, so the page never blanks
 * between the two. Later searches keep their results meanwhile.
 */
export function firstSearch({ ios, active, answered, failed, waited }: {
  ios: boolean; active: boolean; answered: boolean; failed: boolean; waited: boolean;
}): { firstWait: boolean; listActive: boolean; spinnerAtOnce: boolean } {
  const firstWait = ios && active && !answered && !failed;
  return { firstWait, listActive: active && (!firstWait || waited), spinnerAtOnce: firstWait && waited };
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
