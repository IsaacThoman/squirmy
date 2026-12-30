import type { AlbumSummary, ArtistSummary, MixSummary, PlaylistSummary, SearchResultKind, SearchResults, SearchTopResult, TrackSummary } from '@squirmy/contracts'
import { albumPresentation, isPlayable, type Viewer } from './availability.js'

/** The result to lead with, carrying the item it names. */
export type SearchTop =
  | { type: 'artist'; artist: ArtistSummary }
  | { type: 'album'; album: AlbumSummary }
  | { type: 'track'; track: TrackSummary }

/** One row of the single list a search shows, every kind mixed. */
export type SearchItem =
  | { type: 'artist'; artist: ArtistSummary }
  | { type: 'album'; album: AlbumSummary }
  | { type: 'track'; track: TrackSummary; matchDetail?: string }
  | { type: 'playlist'; playlist: PlaylistSummary }
  | { type: 'mix'; mix: MixSummary }

/** One result set for a query: the ranked list, the top result, and each kind in display order. */
export type MergedSearch = {
  /** Every result, best first, all kinds mixed. */
  items: SearchItem[]
  top: SearchTop | null
  artists: ArtistSummary[]
  albums: AlbumSummary[]
  tracks: TrackSummary[]
  lyricItems: SearchItem[]
  creditItems: SearchItem[]
}

type Answer = Pick<SearchResults, 'artists' | 'albums' | 'tracks' | 'top' | 'ranked' | 'playlists' | 'mixes' | 'mixRank' | 'lyrics' | 'credits'>

export type MergeOptions = {
  /** What was typed: scores the playlists an answer lists by how well their names match. */
  query?: string
  /** The viewer's playlists, listed among the results when their name matches `query`. */
  playlists?: { query: string; items: readonly PlaylistSummary[] }
}

/** A stable key for a row, unique across kinds. */
export const searchItemKey = (item: SearchItem) => `${item.type}:${itemId(item)}`

export function itemId(item: SearchItem): string {
  switch (item.type) {
    case 'artist': return item.artist.id
    case 'album': return item.album.id
    case 'track': return item.track.id
    case 'playlist': return item.playlist.id
    case 'mix': return item.mix.id
  }
}

/** What the viewer cannot play still lists, lower: search covers all music, but what plays should come first. */
const unplayablePenalty = 0.7

/**
 * Merges the library and catalog groups from `/search` into one result set. Either may be null
 * while it loads.
 *
 * `items` is the list a client shows: every result ordered by the servers' `ranked`
 * scores, which are on one scale across both answers (an item named twice takes its
 * higher score), with what the viewer cannot play scored down, and the playlists among them.
 *
 * The per-kind lists keep the library's rows first in their order with the catalog's
 * appended after them, minus those already listed, and what the viewer cannot play last
 * among the appended. Identical entities under different ids (the same album twice) are
 * listed once, the first seen.
 *
 * The top result is the better-scored of the two hints, the library's on a tie. A hint that
 * names nothing in the lists is ignored.
 */
export function mergeSearch(
  library: Answer | null | undefined, catalog: Answer | null | undefined, viewer: Viewer | null | undefined, options: MergeOptions = {},
): MergedSearch {
  const albumPlays = (album: AlbumSummary) => albumPresentation(album, viewer) === 'normal'
  const trackPlays = (track: TrackSummary) => isPlayable(track, viewer)
  const merged: MergedSearch = {
    items: [],
    lyricItems: (library?.lyrics ?? []).map(({ track, snippet }) => ({ type: 'track', track, matchDetail: snippet })),
    creditItems: (library?.credits ?? []).map(({ track, matched }) => ({
      type: 'track', track,
      matchDetail: matched.map(({ artist, role }) => `${role === 'composer' ? 'Composer' : 'Producer'} · ${artist.name}`).join(' / '),
    })),
    top: null,
    artists: append(library?.artists, catalog?.artists, () => true, () => null),
    albums: append(library?.albums, catalog?.albums, albumPlays, albumIdentity),
    tracks: append(library?.tracks, catalog?.tracks, trackPlays, trackIdentity),
  }
  const fromLibrary = find(merged, library?.top)
  const fromCatalog = find(merged, catalog?.top)
  const catalogWins = fromCatalog && (!fromLibrary || catalog!.top!.score > library!.top!.score)
  merged.top = (catalogWins ? fromCatalog : fromLibrary) ?? null
  merged.items = rankItems(merged, [library?.ranked, catalog?.ranked], { albumPlays, trackPlays }, options, library?.playlists, library?.mixes, library?.mixRank)
  return merged
}

function rankItems(
  merged: MergedSearch,
  rankings: (Answer['ranked'] | undefined)[],
  plays: { albumPlays: (album: AlbumSummary) => boolean; trackPlays: (track: TrackSummary) => boolean },
  options: MergeOptions,
  playlists: PlaylistSummary[] | undefined,
  mixes: MixSummary[] | undefined,
  mixRank: Answer['mixRank'],
): SearchItem[] {
  const byKey = new Map<string, SearchItem>()
  for (const artist of merged.artists) byKey.set(`artist:${artist.id}`, { type: 'artist', artist })
  for (const album of merged.albums) byKey.set(`album:${album.id}`, { type: 'album', album })
  for (const track of merged.tracks) byKey.set(`track:${track.id}`, { type: 'track', track })

  const scores = new Map<string, number>()
  for (const ranked of rankings) {
    for (const entry of ranked ?? []) {
      const key = `${entry.type}:${entry.id}`
      if (byKey.has(key)) scores.set(key, Math.max(entry.score, scores.get(key) ?? 0))
    }
  }
  const scored = [...scores].map(([key, score]) => {
    const item = byKey.get(key)!
    const playable = item.type === 'album' ? plays.albumPlays(item.album) : item.type === 'track' ? plays.trackPlays(item.track) : true
    return { item, score: playable ? score : score * unplayablePenalty }
  })
  for (const playlist of playlists ?? options.playlists?.items ?? []) {
    const score = playlistScore(options.query ?? options.playlists?.query ?? '', playlist.name)
    if (score > 0 || playlists) scored.push({ item: { type: 'playlist', playlist }, score: score || 0.4 })
  }
  const mixScores = new Map((mixRank ?? []).map(entry => [entry.id, entry.score]))
  const seenMixes = new Set<string>()
  for (const mix of mixes ?? []) {
    if (seenMixes.has(mix.id)) continue
    seenMixes.add(mix.id)
    const explicit = mixScores.get(mix.id)
    const fallback = playlistScore(options.query ?? options.playlists?.query ?? '', mix.name)
    scored.push({ item: { type: 'mix', mix }, score: explicit ?? (fallback || 0.4) })
  }
  // A stable sort keeps each answer's own order between equal scores.
  scored.sort((a, b) => b.score - a.score)
  return scored.map(({ item }) => item)
}

const withoutArticle = (key: string) => key.replace(/^(the|a|an) (?=.)/, '')

/** Queries shorter than this never match by a typo: too many names are one edit away. */
export const minTypoLength = 5

/**
 * Whether `a` becomes `b` with at most one inserted, deleted or replaced character, or two
 * neighbours swapped ("swfit" for "swift").
 */
export function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)) return true
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i)
}

/** How well a name matches, on the server's relevance scale (rank.ts) without its prominence. */
function textMatch(query: string, name: string): number {
  const q = searchKey(query)
  const key = searchKey(name)
  if (!q || !key) return 0
  const bare = withoutArticle
  if (key === q) return 1
  if (bare(key) === bare(q) || key.replaceAll(' ', '') === q.replaceAll(' ', '')) return 0.97
  if (key.startsWith(`${q} `)) return 0.8
  if (key.startsWith(q) || bare(key).startsWith(bare(q))) return 0.7
  return ` ${key}`.includes(` ${q}`) ? 0.6 : 0
}

/**
 * Text for matching as the server's `matchKey` does: case, diacritics and punctuation
 * ignored, "&" read as "and".
 */
export function searchKey(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ')
}

/**
 * A playlist's place among the server's results: its name's match on the server's scale
 * (rank.ts), at the prominence of something in the viewer's library. Zero when the name
 * does not match: the whole name, its start, or the start of a later word.
 */
export function playlistScore(query: string, name: string): number {
  return textMatch(query, name) * (0.5 + 0.5 * 0.55)
}

/** The same album listed twice under different ids: one title, credit, type and year. */
function albumIdentity(album: AlbumSummary): string {
  return [searchKey(album.title), searchKey(album.artistCredit), album.type, album.year ?? ''].join('|')
}

/** The same song listed twice under different ids: one title, credit and album, about one length. */
function trackIdentity(track: TrackSummary): string {
  // Lengths are rounded to five seconds, so a few hundred milliseconds between two copies do not split them.
  return [searchKey(track.title), searchKey(track.artistCredit), searchKey(track.album?.title ?? ''), Math.round(track.durationMs / 5000)].join('|')
}

function append<T extends { id: string }>(
  first: readonly T[] | undefined, rest: readonly T[] | undefined, playable: (item: T) => boolean, identity: (item: T) => string | null,
): T[] {
  const seen = new Set<string>()
  const keep = (item: T) => {
    const same = identity(item)
    if (seen.has(item.id) || (same !== null && seen.has(same))) return false
    seen.add(item.id)
    if (same !== null) seen.add(same)
    return true
  }
  const head = (first ?? []).filter(keep)
  const tail = (rest ?? []).filter(keep)
  return [...head, ...tail.filter(playable), ...tail.filter(item => !playable(item))]
}

function find(merged: MergedSearch, hint: SearchTopResult | null | undefined): SearchTop | null {
  if (!hint) return null
  if (hint.type === 'artist') {
    const artist = merged.artists.find(item => item.id === hint.id)
    return artist ? { type: 'artist', artist } : null
  }
  if (hint.type === 'album') {
    const album = merged.albums.find(item => item.id === hint.id)
    return album ? { type: 'album', album } : null
  }
  const track = merged.tracks.find(item => item.id === hint.id)
  return track ? { type: 'track', track } : null
}

/** The kinds a client's filter offers, in its order. `all` is the mixed list. */
export const searchFilters = ['all', 'track', 'album', 'artist', 'playlist', 'mix', 'lyrics', 'credits'] as const
export type SearchFilter = (typeof searchFilters)[number]

/** The server's kind for a filter that pages through one, else null. */
export const filterKind = (filter: SearchFilter): SearchResultKind | null => (filter === 'all' ? null : filter)

/** The response list corresponding to a server filter, used to check page length and progress. */
export function searchPageItems(answer: SearchResults | null, kind: SearchResultKind): readonly { id: string }[] {
  if (!answer) return []
  switch (kind) {
    case 'artist': return answer.artists
    case 'album': return answer.albums
    case 'track': return answer.tracks
    case 'playlist': return answer.playlists ?? []
    case 'mix': return answer.mixes ?? []
    case 'lyrics': return answer.lyrics?.map(({ track }) => track) ?? []
    case 'credits': return answer.credits?.map(({ track }) => track) ?? []
  }
}

/** The rows of a search of one kind (`SearchQuery.type`): lyrics and credits have their own lists. */
export function searchItemsOfKind(merged: MergedSearch, kind: SearchResultKind): SearchItem[] {
  if (kind === 'lyrics') return merged.lyricItems
  if (kind === 'credits') return merged.creditItems
  return merged.items
}

/**
 * Maximum fast initial results shown while a broader search (server or catalog) is still in
 * flight. Keeps top library matches immediate without pushing broader catalog hits off-screen
 * once those rows are locked in place.
 */
export const FAST_SEARCH_LIMIT = 5

/**
 * Whether a row may be shown, and so locked in place, before the catalog has answered. Its
 * name must be what is typed or start with it, or it is by an artist of exactly that name.
 * An artist one typo away counts too ("radiohed"), as the server ranks it above a song so named.
 * Anything weaker (a later word, words in common) waits for the catalog, which may hold the
 * name itself: "queen" must not lock The Queen Is Dead above Queen, nor "the bends" Abbey Road
 * above The Bends.
 *
 * A leading "the" may be left out of an artist's name ("beat" for The Beatles). It may be left
 * out of a title only once a second word is typed ("dark side"), as a single word is more often
 * an artist.
 */
export function namedAsTyped(query: string, item: SearchItem): boolean {
  const q = searchKey(query)
  if (!q) return false
  const starts = (name: string, articleOptional: boolean) => {
    const key = searchKey(name)
    if (textMatch(query, name) >= 0.97 || key.startsWith(q)) return true
    return articleOptional && withoutArticle(key).startsWith(withoutArticle(q))
  }
  const severalWords = q.includes(' ')
  switch (item.type) {
    case 'artist': return starts(item.artist.name, true) || (q.length >= minTypoLength && oneEditApart(q, searchKey(item.artist.name)))
    case 'playlist': return starts(item.playlist.name, severalWords)
    case 'mix': return starts(item.mix.name, severalWords)
    case 'album': return starts(item.album.title, severalWords) || credited(query, item.album.title, item.album)
    case 'track': return starts(item.track.title, severalWords) || credited(query, item.track.title, item.track)
  }
}

/** By an artist of exactly the name typed, or the artist and the title typed together, in either order. */
function credited(query: string, title: string, { artistCredit, artists }: Pick<AlbumSummary, 'artistCredit' | 'artists'>): boolean {
  const q = withoutArticle(searchKey(query))
  return [artistCredit, ...artists.map(artist => artist.name)].some(name => {
    if (textMatch(query, name) >= 0.97) return true
    const artist = withoutArticle(searchKey(name))
    const song = withoutArticle(searchKey(title))
    if (!artist || !song) return false
    return ([[artist, song], [song, artist]] as const).some(([first, second]) => q.length > first.length + 1 && `${first} ${second}`.startsWith(q))
  })
}

/**
 * Keeps rows already on screen for a query where they were. A later answer for the same
 * query (broader catalog results arriving, or a refresh after a play or availability change)
 * may rank them differently; rows moving under the pointer or finger read as a glitch. Rows
 * the earlier answer did not have go after them, in their new order.
 *
 * While `pending` is true (fast local/library hits shown ahead of broader results), caps the
 * initial batch at `limit` (or `previous.length` if more were already shown) so broad results
 * appear cleanly underneath without scrolling past dozens of partial library hits. With `query`,
 * a pending batch holds only rows that are `namedAsTyped`; the others wait for the catalog.
 */
export function progressiveOrder(
  items: readonly SearchItem[],
  previous: readonly string[] | null,
  options: { pending: boolean; limit?: number; query?: string },
): { items: SearchItem[]; order: string[] } {
  if (!options.pending) return keepOrder(items, previous)
  const { query } = options
  const shownBefore = new Set(previous)
  const ready = query === undefined ? items : items.filter(item => shownBefore.has(searchItemKey(item)) || namedAsTyped(query, item))
  const kept = keepOrder(ready, previous)
  const cap = Math.max(options.limit ?? FAST_SEARCH_LIMIT, previous?.length ?? 0)
  const shown = kept.items.slice(0, cap)
  return { items: shown, order: shown.map(searchItemKey) }
}

/**
 * Keeps rows already on screen for a query where they were. A later answer for the same
 * query (a refresh after a play, or after music becomes playable) may rank them differently;
 * rows moving under the pointer or finger read as a glitch. Rows the earlier answer did not
 * have go after them, in their new order. Returns the items and the order to pass next time.
 */
export function keepOrder(items: readonly SearchItem[], previous: readonly string[] | null): { items: SearchItem[]; order: string[] } {
  if (!previous?.length) return { items: [...items], order: items.map(searchItemKey) }
  const place = new Map(previous.map((key, index) => [key, index]))
  const known = items.filter(item => place.has(searchItemKey(item))).sort((a, b) => place.get(searchItemKey(a))! - place.get(searchItemKey(b))!)
  const kept = [...known, ...items.filter(item => !place.has(searchItemKey(item)))]
  return { items: kept, order: kept.map(searchItemKey) }
}

/**
 * Whether results for `previous` may stand in, faded, while those for `next` load: one is
 * the other typed on or deleted back ("tame" and "tame impala"), never an unrelated search.
 */
export function continuesQuery(next: string, previous: string): boolean {
  const a = searchKey(next)
  const b = searchKey(previous)
  return a.length > 0 && b.length > 0 && (a.startsWith(b) || b.startsWith(a))
}

/** The server answers nothing for a query of one letter or digit; a symbol-only one ("!!!") is still asked. */
export function tooShortToSearch(query: string): boolean {
  const key = searchKey(query)
  return key.length > 0 && [...key].length < 2
}

/** Check a pending catalog page only while the user is still viewing that search. */
export const searchPollMs = 500

/** Delay before a follow-up `wait` request attaches to a pending catalog lookup (or retries an older server). */
export const searchPendingRetryMs = 150

/** How long a follow-up request asks the server to hold on a pending catalog lookup. */
export const SEARCH_WAIT_MS = 10_000
