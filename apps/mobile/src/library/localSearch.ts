import { searchKey, type SearchItem } from '@squirmy/client-core';
import type { AlbumSummary, ArtistSummary, PlaylistSummary, SearchResults, TrackSummary } from '@squirmy/contracts';

/**
 * Searching what is on the phone, for when the server can't be asked: the same name matching
 * as the server's library search (`apps/server/src/modules/search/rank.ts`), so results rank
 * as they do online. A whole name beats one that starts with the query, which beats a later
 * word, which beats a typo; an album or song found through its artist reads after names that
 * match themselves, and "radiohead karma" finds Karma Police by artist and title together.
 */

/** What is kept on the phone to search: downloads and the saved library. */
export type LocalLibrary = {
  tracks: readonly TrackSummary[];
  albums: readonly AlbumSummary[];
  artists: readonly ArtistSummary[];
  playlists: readonly PlaylistSummary[];
};

/** The server's relevance scale (rank.ts `relevance`). */
const relevance = {
  exact: 1,
  article: 0.97,
  compact: 0.95,
  wordPrefix: 0.8,
  pairPrefix: 0.75,
  prefix: 0.7,
  typo: 0.65,
  artistExact: 0.62,
  word: 0.6,
  artistPrefix: 0.5,
  artistPartial: 0.45,
} as const;

/** Queries shorter than this never match by a typo: too many names are one edit away. */
const minTypoLength = 5;
/**
 * Everything here is the viewer's own, which the server ranks at least this prominent
 * (rank.ts `ownedFloor`); a heart adds a little, as it does there.
 */
const ownedProminence = 0.55;
const likedBonus = 0.1;
/** What can't play now still lists, lower, as client-core's `mergeSearch` does. */
const unplayablePenalty = 0.7;
const kindOrder: Record<SearchItem['type'], number> = { artist: 0, album: 1, playlist: 2, mix: 3, track: 4 };

const withoutArticle = (key: string) => key.replace(/^(the|a|an) (?=.)/, '');
const compact = (key: string) => key.replaceAll(' ', '');

/** Whether `a` becomes `b` with one character inserted, deleted or replaced, or two neighbours swapped. */
export function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)) return true;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

/** Words that name an edition, not the music: "(Deluxe Edition)", "[2011 Remaster]", "(feat. …)" are left off a name too. */
const editionSuffix = /\s*[([](?:feat\.?|ft\.?|featuring)\s[^)\]]*[)\]]\s*$|\s*[([][^)\]]*\b(?:deluxe|expanded|remaster(?:ed)?|anniversary|bonus|special edition|explicit)\b[^)\]]*[)\]]\s*$/i;

/** A key a name is matched by, with the variants every query compares, worked out once. */
type Form = { key: string; bare: string; compactKey: string; length: number };

const form = (key: string): Form => ({ key, bare: withoutArticle(key), compactKey: compact(key), length: [...key].length });

/** The keys a name is matched by: as written, and without a trailing edition or guest credit. */
function forms(name: string, cache?: Map<string, Form[]>): Form[] {
  if (cache) {
    const held = cache.get(name);
    if (held) return held;
  }
  const key = searchKey(name);
  const base = name.replace(editionSuffix, '');
  let result: Form[];
  if (base === name) {
    result = key ? [form(key)] : [];
  } else {
    const baseKey = searchKey(base);
    if (!key) result = baseKey ? [form(baseKey)] : [];
    else if (!baseKey || baseKey === key) result = [form(key)];
    else result = [form(key), form(baseKey)];
  }
  cache?.set(name, result);
  return result;
}

/** The distinct forms of all of `names`. */
function allForms(names: readonly string[], cache?: Map<string, Form[]>): Form[] {
  if (names.length === 1) return forms(names[0]!, cache);
  const seen = new Map<string, Form>();
  for (const name of names) for (const each of forms(name, cache)) if (!seen.has(each.key)) seen.set(each.key, each);
  return [...seen.values()];
}

type SearchTerm = { key: string; bare: string; compactKey: string; length: number; keySpace: string; bareSpace: string; spaceKey: string };

function searchTerm(query: string): SearchTerm {
  const key = searchKey(query);
  const bare = withoutArticle(key);
  return { key, bare, compactKey: compact(key), length: [...key].length, keySpace: `${key} `, bareSpace: `${bare} `, spaceKey: ` ${key}` };
}

function nameRelevance({ key: query, bare: bareQuery, compactKey, length, keySpace, bareSpace, spaceKey }: SearchTerm, { key: form, bare, compactKey: compactForm }: Form): number {
  if (form === query) return relevance.exact;
  if (bare === bareQuery) return relevance.article;
  if (compactForm === compactKey) return relevance.compact;
  if (form.startsWith(keySpace) || bare.startsWith(bareSpace)) return relevance.wordPrefix;
  if (form.startsWith(query) || bare.startsWith(bareQuery)) return relevance.prefix;
  if (form.includes(spaceKey)) return relevance.word;
  if (length >= minTypoLength && (oneEditApart(form, query) || oneEditApart(bare, bareQuery))) return relevance.typo;
  return 0;
}

function artistRelevance({ key: query, bare: bareQuery, keySpace, bareSpace }: SearchTerm, { key: form, bare }: Form): number {
  if (form === query) return relevance.artistExact;
  if (bare === bareQuery) return relevance.artistExact;
  if (form.startsWith(keySpace) || bare.startsWith(bareSpace)) return relevance.artistPrefix;
  if (form.startsWith(query) || bare.startsWith(bareQuery)) return relevance.artistPartial;
  return 0;
}

/** Whether `first + ' ' + second` matches `term` without allocating joined strings when it doesn't. */
function onePairRelevance({ key: query, bare, length }: SearchTerm, first: Form, second: Form): number {
  const a = first.key;
  const b = second.key;
  const aLen = a.length;
  const bLen = b.length;
  const pairLen = aLen + 1 + bLen;
  if (query.length === pairLen && query.charCodeAt(aLen) === 32 && query.startsWith(a) && query.endsWith(b)) {
    return relevance.exact;
  }
  let best = 0;
  // withoutArticle(a + ' ' + b): if `a` is an article, stripping it leaves `b`; otherwise `first.bare + ' ' + b`.
  if ((a === 'the' || a === 'a' || a === 'an') ? bare === b
    : bare.length === first.bare.length + 1 + bLen && bare.charCodeAt(first.bare.length) === 32 && bare.startsWith(first.bare) && bare.endsWith(b)) {
    best = relevance.article;
  }
  // Only a query that goes past the first part is about the pair, not the artist or title alone.
  if (best < relevance.pairPrefix && length > first.length + 1 && query.length <= pairLen
    && query.charCodeAt(aLen) === 32 && query.startsWith(a) && b.startsWith(query.slice(aLen + 1))) {
    best = relevance.pairPrefix;
  }
  return best;
}

/** "artist title" and "title artist", for a query that names both. */
function pairRelevance(term: SearchTerm, title: Form, artist: Form): number {
  const first = onePairRelevance(term, artist, title);
  if (first === relevance.exact) return relevance.exact;
  const second = onePairRelevance(term, title, artist);
  return second > first ? second : first;
}

/** How well a name, and for an album or song its artists, match `query`: 0 when nothing does. */
export function localMatch(query: string, name: string, artists: readonly string[] | null): number {
  const term = searchTerm(query);
  return term.key ? match(term, forms(name), artists && allForms(artists)) : 0;
}

function match(term: SearchTerm, titles: readonly Form[], artists: readonly Form[] | null): number {
  let best = 0;
  for (const title of titles) best = Math.max(best, nameRelevance(term, title));
  if (artists) {
    for (const artist of artists) {
      best = Math.max(best, artistRelevance(term, artist));
      for (const title of titles) best = Math.max(best, pairRelevance(term, title, artist));
    }
  }
  return best;
}

function creditNames({ artistCredit, artists }: { artistCredit: string; artists: readonly { name: string }[] }): string[] {
  const names = [artistCredit];
  for (const { name } of artists) if (name !== artistCredit) names.push(name);
  return names;
}

export type LocalSearchOptions = {
  /** What can't play now (offline: what isn't on the phone) ranks lower. */
  plays: (item: SearchItem) => boolean;
  /** The most of each kind listed. */
  limit?: number;
};

/** An item to search, with the forms of its name and its artists' names worked out. */
type Entry = { item: SearchItem; key: string; titles: readonly Form[]; artists: readonly Form[] | null; liked: boolean | undefined };

/**
 * `library` made ready to search (`searchLocalIndex`): every name's forms worked out once,
 * so each query only compares them. In the order `localSearch` considers items, copies included.
 */
export type LocalIndex = readonly Entry[];

export function localIndex(library: LocalLibrary): LocalIndex {
  // Many songs and albums share the same artist names: cache each name's normalized forms once per build.
  const formCache = new Map<string, Form[]>();
  return [
    ...library.artists.map((artist): Entry => ({ item: { type: 'artist', artist }, key: `artist:${artist.id}`, titles: forms(artist.name, formCache), artists: null, liked: artist.liked })),
    ...library.albums.map((album): Entry => ({ item: { type: 'album', album }, key: `album:${album.id}`, titles: forms(album.title, formCache), artists: allForms(creditNames(album), formCache), liked: album.liked })),
    ...library.playlists.map((playlist): Entry => ({ item: { type: 'playlist', playlist }, key: `playlist:${playlist.id}`, titles: forms(playlist.name, formCache), artists: null, liked: false })),
    ...library.tracks.map((track): Entry => ({ item: { type: 'track', track }, key: `track:${track.id}`, titles: forms(track.title, formCache), artists: allForms(creditNames(track), formCache), liked: track.liked })),
  ];
}

/**
 * Everything in `library` that matches `query`, best first, every kind mixed as the server
 * ranks them: `match × (0.5 + 0.5 × prominence)`, with what can't play now scored down. Each
 * item is listed once, by id, the first copy found.
 */
export function localSearch(query: string, library: LocalLibrary, options: LocalSearchOptions): SearchItem[] {
  return searchLocalIndex(query, localIndex(library), options);
}

/** `localSearch` over a library already made ready (`localIndex`), as typing searches it again for each key. */
export function searchLocalIndex(query: string, index: LocalIndex, { plays, limit = 50 }: LocalSearchOptions): SearchItem[] {
  const term = searchTerm(query);
  if (!term.key) return [];
  const scored: { item: SearchItem; score: number; order: number }[] = [];
  const seen = new Set<string>();
  const counts: Record<SearchItem['type'], number> = { artist: 0, album: 0, playlist: 0, mix: 0, track: 0 };
  let order = 0;
  for (const { item, key, titles, artists, liked } of index) {
    // Only the first copy of an item that matches counts; once one has, later copies need no comparing.
    if (seen.has(key)) continue;
    const found = match(term, titles, artists);
    if (found <= 0) continue;
    seen.add(key);
    const prominence = ownedProminence + (liked ? likedBonus : 0);
    const score = found * (0.5 + 0.5 * prominence) * (plays(item) ? 1 : unplayablePenalty);
    scored.push({ item, score, order: order++ });
  }
  scored.sort((a, b) => b.score - a.score || kindOrder[a.item.type] - kindOrder[b.item.type] || a.order - b.order);
  return scored.flatMap(({ item }) => {
    if (counts[item.type] >= limit) return [];
    counts[item.type] += 1;
    return [item];
  });
}

/** Ranked items as one answer of the server's library search, each kind in its order, for the Library's sections. */
export function localResults(items: readonly SearchItem[]): SearchResults {
  return {
    artists: items.flatMap(item => (item.type === 'artist' ? [item.artist] : [])),
    albums: items.flatMap(item => (item.type === 'album' ? [item.album] : [])),
    tracks: items.flatMap(item => (item.type === 'track' ? [item.track] : [])),
    provider: null,
    top: null,
    ranked: [],
  };
}
