import { hasSearchFacets, type SearchQuery, type AlbumSummary, type SearchKind, type SearchResults } from '@squirmy/contracts'
import { matchKey } from '../../lib/text.js'
import { explicitAllowed, withoutExplicit } from '../catalog/explicit.js'
import { albumSummaries, artistSummaries, trackSummaries } from '../catalog/summaries.js'
import { warmArtist } from '../enrichment/detail.js'
import { interactiveLookup } from './interactive.js'
import { searchLibrary } from './library.js'
import { labelFreeKey } from './keys.js'
import { materialize, type StubIds } from './materialize.js'
import { withoutNamesakes } from './namesakes.js'
import { allKinds, searchCatalog } from './providers.js'
import { topOf, type Ranked } from './rank.js'
import { rankFound, withLiked, type Found } from './top.js'
import { warmAlbums } from './warm.js'

/**
 * Queries whose `matchKey` is shorter than this many characters answer nothing. A query of
 * symbols alone (the band "!!!"), whose `matchKey` is empty, still goes to the provider.
 */
const minQueryLength = 2
export const tooShort = (q: string, key: string) => (key === '' ? q.trim() === '' : [...key].length < minQueryLength)

/** Explicit songs are left out for a user who has explicit content off (`catalog/explicit.ts`). */
export async function summaries(userId: string, ids: StubIds, allowsExplicit: boolean): Promise<Found> {
  const [artists, albums, tracks] = await Promise.all([
    artistSummaries(ids.artists, userId),
    albumSummaries(ids.albums),
    trackSummaries(userId, ids.tracks.map((id) => ({ id }))),
  ])
  return withLiked(userId, { artists, albums, tracks: withoutExplicit(tracks, allowsExplicit) })
}

/**
 * The same artist, album or song can reach an answer twice under one id (a provider that
 * lists an album twice, the library and a merge pointing at one row). Lists keep their first.
 */
export function distinct(found: Found): Found {
  const once = <T extends { id: string }>(items: T[]) => items.filter((item, index) => items.findIndex((other) => other.id === item.id) === index)
  return { artists: once(found.artists), albums: once(found.albums), tracks: once(found.tracks) }
}

/**
 * One card per album name and artist. Deezer lists one edition several times (the explicit
 * and the clean "SOS Deluxe: LANA", another pressing), each a row of its own, and search
 * showed the same card three times. The first, which ranks highest, stands for the others;
 * so does a copy the library answer already shows. Different editions keep their names
 * ("SOS" and "SOS Deluxe: LANA") and so stay apart.
 */
export function oncePerTitle(albums: AlbumSummary[], shown: readonly AlbumSummary[] = []): AlbumSummary[] {
  const key = (album: AlbumSummary) => `${matchKey(album.artistCredit)}|${labelFreeKey(album.title)}`
  const seen = new Set(shown.map(key))
  return albums.filter((album) => {
    if (seen.has(key(album))) return false
    seen.add(key(album))
    return true
  })
}

export const empty: SearchResults = { artists: [], albums: [], tracks: [], provider: null, top: null, ranked: [] }
export const ranked = (list: Ranked[]) => list.map(({ type, id, score }) => ({ type, id, score }))

const emptyPage = { result: empty, more: [] as SearchKind[], status: 'ready' } as const

/** Counts before deduplication and availability filtering determine which provider lists can continue. */
export async function catalogPage(
  userId: string,
  query: SearchQuery,
  options: {
    shown?: Promise<StubIds>
    types?: SearchKind[]
    interactive?: boolean
    waitMs?: number
    signal?: AbortSignal
    allowsExplicit?: boolean | Promise<boolean>
    librarySummaries?: Promise<Found>
  } = {},
) {
  const { q, limit, type, offset, scope, show: _show, wait: _wait, ...facets } = query
  const key = matchKey(q)
  if (tooShort(q, key)) return emptyPage
  if (type === 'playlist' || type === 'mix' || type === 'lyrics' || type === 'credits' || hasSearchFacets(facets)) return emptyPage
  const types: readonly SearchKind[] = options.types ?? (type ? [type] : allKinds)
  // The library answer for the same query runs alongside the provider call, so the
  // catalog answer can leave out what the library answer already shows: on this page or
  // an earlier one. Results are matched to owned rows on purpose (materialize.ts), so
  // without this the user's own albums would come back a second time as "not in your library".
  const [answer, library, allowsExplicit] = await Promise.all([
    options.interactive
      ? interactiveLookup(q, limit, { offset, types }, { waitMs: options.waitMs, signal: options.signal })
      : searchCatalog(q, limit, undefined, { offset, types }).then((lookup) => ({ status: 'ready', lookup } as const)),
    options.shown ?? (key ? searchLibrary(userId, key, limit + offset, { types, scope }) : { artists: [], albums: [], tracks: [] }),
    options.allowsExplicit ?? explicitAllowed(userId),
  ])
  if (answer.status === 'failed') throw answer.error
  if (answer.status === 'pending') return { ...emptyPage, status: answer.status }
  const { provider, results } = answer.lookup
  if (!provider) return emptyPage
  const stored = await materialize(provider.idSource, results)
  const without = (found: string[], shown: string[]) => found.filter((id) => !shown.includes(id))
  const own = distinct(await summaries(userId, {
    // One artist per name: Deezer's duplicate pages of one artist are two rows until enrichment merges them.
    artists: await withoutNamesakes(without(stored.artists, library.artists), library.artists),
    albums: without(stored.albums, library.albums),
    tracks: without(stored.tracks, library.tracks),
  }, allowsExplicit))
  // The library answer's page is ranked here too, with what the provider knows about it
  // (fans, plays), so the client can place its rows among these on one scale.
  const page = { artists: library.artists.slice(offset, offset + limit), albums: library.albums.slice(offset, offset + limit), tracks: library.tracks.slice(offset, offset + limit) }
  const libraryPage = await (options.librarySummaries ?? summaries(userId, page, allowsExplicit))
  own.albums = oncePerTitle(own.albums, libraryPage.albums)
  const list = await rankFound(q, {
    artists: [...own.artists, ...libraryPage.artists],
    albums: [...own.albums, ...libraryPage.albums],
    tracks: [...own.tracks, ...libraryPage.tracks],
  }, { userId, popularity: stored.popularity, owned: [...page.artists, ...page.albums, ...page.tracks] })
  const ownIds = new Set([...own.artists, ...own.albums, ...own.tracks].map((item) => item.id))
  // `top` names an item of this answer's own lists: a client looks it up there.
  const result: SearchResults = { ...own, provider: provider.name, top: topOf(list.filter((item) => ownIds.has(item.id))), ranked: ranked(list) }
  // A catalog result's page fetches its detail when opened, which can take seconds, and a
  // stub album is gray until its track list arrives. Start on what the user is likely to
  // open: the top result, then the first albums without a track list (warm.ts).
  if (offset === 0) {
    if (result.top?.type === 'artist') warmArtist(result.top.id)
    warmAlbums([
      ...(result.top?.type === 'album' ? [result.top.id] : []),
      ...result.albums.filter((album) => album.trackCount === 0).map((album) => album.id),
    ])
  }
  const more = types.filter((kind) => results[kind === 'artist' ? 'artists' : kind === 'album' ? 'albums' : 'tracks'].length >= limit)
  return { result, more, status: 'ready' } as const
}
