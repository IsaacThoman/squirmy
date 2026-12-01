import { hasSearchFacets, LibrarySearchQuery, SearchQuery, type SearchResults } from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { requireUser } from '../../lib/auth.js'
import { matchKey } from '../../lib/text.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { catalogPage, distinct, empty, oncePerTitle, ranked, summaries, tooShort } from './catalog.js'
import { searchLibrary } from './library.js'
import { lyricSongs, searchLyrics } from './lyrics.js'
import { searchCredits, searchPlaylists } from './scopes.js'
import { rankFound } from './top.js'
import { topOf } from './rank.js'

export { oncePerTitle } from './catalog.js'

export async function searchRoutes(app: FastifyInstance) {
  app.get('/search/library', async (request): Promise<SearchResults> => {
    const user = requireUser(request)
    const { q, limit, type, offset, genre, scope, ...facets } = LibrarySearchQuery.parse(request.query)
    const key = matchKey(q)
    // Library keys are `matchKey`s too, so a query of symbols alone can find nothing there.
    if (key === '' || (type !== 'playlist' && tooShort(q, key))) return empty
    const extraOnly = type === 'playlist' || type === 'lyrics' || type === 'credits'
    const universal = !type && scope === 'server' && !genre
    // Global search (everything, or songs) lists songs whose lyrics hold the query strongly
    // enough among the others, on its first page; weaker lyric matches stay in the Lyrics filter.
    const withLyricSongs = offset === 0 && scope === 'server' && !genre && (!type || type === 'track')
    const lyricOptions = { limit, offset, scope: scope ?? 'library', facets } as const
    const [ids, playlists, foundLyrics, foundCredits, lyricStrength, allowsExplicit] = await Promise.all([
      extraOnly ? { artists: [], albums: [], tracks: [] } : searchLibrary(user.id, key, limit, { offset, types: type && [type], genre, scope, facets }),
      (type === 'playlist' || universal) && !hasSearchFacets(facets) ? searchPlaylists(user.id, key, limit, offset) : undefined,
      type === 'lyrics' ? searchLyrics(user.id, q, lyricOptions) : undefined,
      type === 'credits' || universal ? searchCredits(user.id, key, limit, offset, scope ?? 'library', facets) : undefined,
      withLyricSongs ? lyricSongs(user.id, q, lyricOptions) : new Map<string, number>(),
      explicitAllowed(user.id),
    ])
    // Songs found by their lyrics or credits are songs too.
    const lyrics = foundLyrics?.filter((hit) => allowsExplicit || hit.track.explicit !== true)
    const credits = foundCredits?.filter((hit) => allowsExplicit || hit.track.explicit !== true)
    const tracks = [...new Set<string>([...ids.tracks, ...lyricStrength.keys()])]
    const unique = distinct(await summaries(user.id, { ...ids, tracks }, allowsExplicit))
    const found = { ...unique, albums: oncePerTitle(unique.albums) }
    // Results matched from the local catalog (songs found by their lyrics too) get the library search's prominence boost.
    const list = await rankFound(q, found, { userId: user.id, owned: [...ids.artists, ...ids.albums, ...tracks], lyrics: lyricStrength })
    return {
      ...found,
      ...(playlists || type === 'playlist' || universal ? { playlists: playlists ?? [] } : {}),
      ...(lyrics ? { lyrics } : {}),
      ...(credits ? { credits } : {}),
      provider: null, top: topOf(list), ranked: ranked(list),
    }
  })

  app.get('/search/catalog', async (request): Promise<SearchResults> => {
    const user = requireUser(request)
    return (await catalogPage(user.id, SearchQuery.parse(request.query))).result
  })
}
