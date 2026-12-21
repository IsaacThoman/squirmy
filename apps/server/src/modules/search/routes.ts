import { hasSearchFacets, isCatalogSearchKind, SearchQuery, type SearchResponse, type SearchResults } from '@squirmy/contracts'
import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { requireUser } from '../../lib/auth.js'
import { matchKey } from '../../lib/text.js'
import { explicitAllowed, withoutExplicit } from '../catalog/explicit.js'
import { trackSummaries } from '../catalog/summaries.js'
import { catalogPage, distinct, empty, oncePerTitle, ranked, summaries, tooShort } from './catalog.js'
import type { StubIds } from './materialize.js'
import { searchLibrary } from './library.js'
import { lyricSongs, searchLyrics } from './lyrics.js'
import { searchCredits, searchPlaylists } from './scopes.js'
import { rankFound, type Found } from './top.js'
import { topOf } from './rank.js'

export { oncePerTitle } from './catalog.js'

const noIds: StubIds = { artists: [], albums: [], tracks: [] }

async function libraryPage(
  userId: string,
  query: SearchQuery,
  key: string,
  matches: Promise<StubIds>,
  allowsExplicitPromise: Promise<boolean>,
  baseSummaries?: Promise<Found>,
  guestExplicit?: boolean,
): Promise<SearchResults> {
  const { q, limit, type, offset, genre, scope, catalog: _catalog, wait: _wait, ...facets } = query
  const universal = !type && scope === 'server' && !genre
  // Global search (everything, or songs) lists songs whose lyrics hold the query strongly
  // enough among the others, on its first page; weaker lyric matches stay in the Lyrics filter.
  const withLyricSongs = offset === 0 && scope === 'server' && !genre && (!type || type === 'track')
  const lyricOptions = { limit, offset, scope: scope ?? 'library', facets } as const
  const [ids, playlists, foundLyrics, foundCredits, lyricStrength, allowsExplicit] = await Promise.all([
    matches,
    guestExplicit === undefined && (type === 'playlist' || universal) && !hasSearchFacets(facets) ? searchPlaylists(userId, key, limit, offset) : undefined,
    type === 'lyrics' ? searchLyrics(userId, q, lyricOptions) : undefined,
    type === 'credits' || universal ? searchCredits(userId, key, limit, offset, scope ?? 'library', facets) : undefined,
    withLyricSongs ? lyricSongs(userId, q, lyricOptions) : new Map<string, number>(),
    allowsExplicitPromise,
  ])
  // Songs found by their lyrics or credits are songs too.
  const lyrics = foundLyrics?.filter((hit) => allowsExplicit || hit.track.explicit !== true)
  const credits = foundCredits?.filter((hit) => allowsExplicit || hit.track.explicit !== true)
  const knownTrackIds = new Set(ids.tracks)
  const extraLyricTrackIds = [...lyricStrength.keys()].filter((id) => !knownTrackIds.has(id))
  const tracks = extraLyricTrackIds.length > 0 ? [...ids.tracks, ...extraLyricTrackIds] : ids.tracks
  const [base, extraTracks] = await Promise.all([
    baseSummaries ?? summaries(userId, ids, allowsExplicit),
    extraLyricTrackIds.length > 0
      ? trackSummaries(userId, extraLyricTrackIds.map((id) => ({ id }))).then((rows) => withoutExplicit(rows, allowsExplicit))
      : [],
  ])
  const unique = distinct(extraTracks.length > 0 ? { ...base, tracks: [...base.tracks, ...extraTracks] } : base)
  const found = { ...unique, albums: oncePerTitle(unique.albums) }
  // Results matched from the local catalog (songs found by their lyrics too) get the library search's prominence boost.
  const list = await rankFound(q, found, { userId, owned: [...ids.artists, ...ids.albums, ...tracks], lyrics: lyricStrength })
  return {
    ...found,
    ...(playlists || type === 'playlist' || universal ? { playlists: playlists ?? [] } : {}),
    ...(lyrics ? { lyrics } : {}),
    ...(credits ? { credits } : {}),
    provider: null, top: topOf(list), ranked: ranked(list),
  }
}

/**
 * A remote searches as its temporary participant id so neither candidates nor ranking
 * see anyone's private likes or play history. Only explicit filtering comes from the host.
 */
export async function searchMusic(userId: string, query: SearchQuery, log: FastifyBaseLogger, guestExplicit?: boolean, signal?: AbortSignal): Promise<SearchResponse> {
  const { q, limit, type, offset, genre, scope, catalog, wait, ...facets } = query
  const key = matchKey(q)
  const libraryOnlyKind = type !== undefined && !isCatalogSearchKind(type)
  const withCatalog = catalog !== false && !genre && !libraryOnlyKind && !hasSearchFacets(facets) && !tooShort(q, key)
  const withLibrary = key !== '' && (type === 'playlist' || !tooShort(q, key))
  const allowsExplicit = guestExplicit !== undefined
    ? Promise.resolve(guestExplicit)
    : (withLibrary || withCatalog ? explicitAllowed(userId) : Promise.resolve(true))
  // Read the library window once. The catalog must also exclude matches from earlier pages.
  const ids = withLibrary && !libraryOnlyKind
    ? searchLibrary(userId, key, withCatalog ? offset + limit : limit, {
      offset: withCatalog ? 0 : offset, types: type && isCatalogSearchKind(type) ? [type] : undefined, genre, scope, facets,
    })
    : Promise.resolve(noIds)
  const matches = withCatalog && offset > 0 ? ids.then(({ artists, albums, tracks }) => ({
    artists: artists.slice(offset), albums: albums.slice(offset), tracks: tracks.slice(offset),
  })) : ids
  const sharedLibrarySummaries = withLibrary && !libraryOnlyKind
    ? Promise.all([matches, allowsExplicit]).then(([page, allowed]) => summaries(userId, page, allowed))
    : undefined
  sharedLibrarySummaries?.catch(() => {})
  const [library, remote] = await Promise.all([
    withLibrary ? libraryPage(userId, query, key, matches, allowsExplicit, sharedLibrarySummaries, guestExplicit) : empty,
    withCatalog ? catalogPage(userId, query, {
      shown: ids,
      interactive: true,
      waitMs: wait,
      signal,
      allowsExplicit,
      librarySummaries: sharedLibrarySummaries,
    }).catch((err: unknown) => {
      log.warn({ err }, 'Catalog search failed')
      return { result: empty, status: 'failed' as const }
    }) : { result: empty, status: 'ready' as const },
  ])
  return { library, catalog: remote.result.provider ? remote.result : null, catalogStatus: remote.status }
}

export async function searchRoutes(app: FastifyInstance) {
  app.get('/search', async (request, reply) => {
    const controller = new AbortController()
    const onClose = () => {
      if (!reply.raw.writableEnded) controller.abort()
    }
    request.raw.once('close', onClose)
    try {
      return await searchMusic(requireUser(request).id, SearchQuery.parse(request.query), request.log, undefined, controller.signal)
    } finally {
      request.raw.off('close', onClose)
    }
  })
}
