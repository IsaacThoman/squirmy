import {
  ArtistReleasesQuery, ArtistSongsQuery, DetailQuery, GenreRecommendationsQuery, HomeQuery, Id, LibraryItemsQuery, LibraryQuery, PageQuery, TrackQuery, TrackSummariesRequest, TrackVersionsQuery,
  VersionPickRequest, VersionPickType,
  type Lyrics, type Ok, type TrackSummariesResponse, type TrackSummary, type TrackVersions,
} from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireUser } from '../../lib/auth.js'
import { notFound } from '../../lib/errors.js'
import { cachedRead, type CacheTag } from '../../lib/read-cache.js'
import { openArtistMix } from '../radio/index.js'
import { artistRecommendations } from './artist-picks.js'
import { genreRecommendations } from './genre-picks.js'
import { home } from './home.js'
import { listLibraryItems } from './library-items.js'
import { listLibraryAlbums, listLibraryArtists, listLibraryGenres, listLibraryTracks } from './library.js'
import { albumDetail, artistDetail, artistReleases, trackDetail, trackLyrics } from './pages.js'
import { resolveOne } from './redirects.js'
import { alignedTrackSummaries } from './summaries.js'
import { setVersionPick, trackVersions } from './versions.js'

const IdParams = z.object({ id: Id })
const PickParams = z.object({ type: VersionPickType, id: Id })

// What each cached read depends on (lib/read-cache.ts): an invalidation of any of these
// key roots drops it. Track and album summaries carry availability, artwork and likes.
const everything: CacheTag[] = ['home', 'library', 'library-items', 'album', 'artist', 'track', 'search', 'likes', 'playlists', 'playlists-list', 'history', 'wants', 'mixes', 'blocked-artists']
const lists: CacheTag[] = ['library', 'album', 'artist', 'track', 'search', 'likes']
// Recommended albums leave out the library's and blocked artists', and change with them; not with each play, as Home does.
const recommended: CacheTag[] = ['library', 'likes', 'blocked-artists']
// All also lists the playlists and moves on collection plays / pins (`library-items`).
const items: CacheTag[] = [...lists, 'library-items', 'playlists', 'playlists-list']
const albumPage: CacheTag[] = ['album', 'artist', 'track', 'library', 'search', 'likes', 'wants']
// Top tracks are ranked by plays.
const artistPage: CacheTag[] = ['artist', 'album', 'track', 'library', 'search', 'likes', 'history']
const artistSongsPage: CacheTag[] = ['home', 'mixes', 'artist', 'album', 'track', 'library', 'likes', 'history', 'blocked-artists']

/** Whether a detail page may be cached: not while it is still being filled in. */
const finished = (page: unknown) => !(page as { detailPending?: true }).detailPending

/** The URL without its `wait` parameter, which changes when the answer comes, not what it is. */
function withoutWait(url: string): string {
  const [path, query = ''] = url.split('?', 2) as [string, string?]
  const params = new URLSearchParams(query)
  params.delete('wait')
  const rest = params.toString()
  return rest ? `${path}?${rest}` : path
}

export async function catalogRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (request) => {
    requireUser(request)
  })

  app.get('/library/items', async (request, reply) => {
    const userId = requireUser(request).id
    const query = LibraryItemsQuery.parse(request.query)
    const rewarm = !query.cursor && query.sort === 'played' && !query.genre
    return cachedRead(request, reply, { userId, tags: items, rewarm }, () => listLibraryItems(userId, query))
  })
  app.get('/library/albums', async (request, reply) => {
    const userId = requireUser(request).id
    const query = LibraryQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: lists }, () => listLibraryAlbums(userId, query))
  })
  app.get('/library/artists', async (request, reply) => {
    const userId = requireUser(request).id
    const query = LibraryQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: lists }, () => listLibraryArtists(userId, query))
  })
  app.get('/library/tracks', async (request, reply) => {
    const userId = requireUser(request).id
    const query = LibraryQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: lists }, () => listLibraryTracks(userId, query))
  })
  app.get('/library/genres', async (request, reply) => {
    const userId = requireUser(request).id
    const query = PageQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: lists }, () => listLibraryGenres(userId, query))
  })
  app.get('/genres/recommended', async (request, reply) => {
    const userId = requireUser(request).id
    const { genre } = GenreRecommendationsQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: recommended }, () => genreRecommendations(userId, genre))
  })
  app.get('/artists/recommended', async (request, reply) => {
    const userId = requireUser(request).id
    return cachedRead(request, reply, { userId, tags: recommended }, () => artistRecommendations(userId))
  })

  // The server's music: the same lists over the collection alone, nobody's saves, with the
  // per-viewer fields (`inLibrary`) still the viewer's.
  app.get('/collection/albums', async (request, reply) => {
    const userId = requireUser(request).id
    const query = LibraryQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: lists }, () => listLibraryAlbums(null, query))
  })
  app.get('/collection/artists', async (request, reply) => {
    const userId = requireUser(request).id
    const query = LibraryQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: lists }, () => listLibraryArtists(null, query, userId))
  })
  app.get('/collection/tracks', async (request, reply) => {
    const userId = requireUser(request).id
    const query = LibraryQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: lists }, () => listLibraryTracks(null, query, userId))
  })

  app.get('/home', async (request, reply) => {
    const userId = requireUser(request).id
    const query = HomeQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: everything, rewarm: true }, () => home(userId, query))
  })

  // A page still being filled in is not cached, so a hit is always a finished page and a
  // `wait` (which does not change the answer, only when it comes) shares its entry.
  app.get('/artists/:id', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    const { wait } = DetailQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: artistPage, url: withoutWait(request.url), keep: finished },
      () => artistDetail(userId, id, { waitMs: wait }))
  })
  app.get('/artists/:id/songs', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    const { kind } = ArtistSongsQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: artistSongsPage }, () => openArtistMix(userId, id, kind))
  })
  app.get('/artists/:id/releases', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    const query = ArtistReleasesQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: lists }, () => artistReleases(id, query))
  })
  app.get('/albums/:id', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    const { wait } = DetailQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: albumPage, url: withoutWait(request.url), keep: finished },
      () => albumDetail(userId, id, { waitMs: wait }))
  })
  app.get('/tracks/:id', async (request): Promise<TrackSummary> =>
    trackDetail(requireUser(request).id, IdParams.parse(request.params).id, TrackQuery.parse(request.query).albumId))
  app.get('/tracks/:id/lyrics', async (request): Promise<Lyrics> =>
    trackLyrics(IdParams.parse(request.params).id, { waitMs: DetailQuery.parse(request.query).wait }))
  app.get('/tracks/:id/versions', async (request): Promise<TrackVersions> => {
    const { id } = IdParams.parse(request.params)
    const query = TrackVersionsQuery.parse(request.query)
    const [recordingId, albumId] = await Promise.all([
      resolveOne('recordings', id),
      query.albumId ? resolveOne('albums', query.albumId).then((album) => album ?? query.albumId) : undefined,
    ])
    if (!recordingId) throw notFound('No such track', 'track_not_found')
    return trackVersions(requireUser(request).id, recordingId, albumId)
  })

  // The version of an album or a song that plays by default (docs/architecture.md, "Editions and versions").
  app.put('/me/versions/:type/:id', async (request): Promise<Ok> => {
    const { type, id } = PickParams.parse(request.params)
    await setVersionPick(requireUser(request).id, type, id, VersionPickRequest.parse(request.body))
    return { ok: true }
  })
  app.delete('/me/versions/:type/:id', async (request): Promise<Ok> => {
    const { type, id } = PickParams.parse(request.params)
    await setVersionPick(requireUser(request).id, type, id, null)
    return { ok: true }
  })

  app.post('/tracks/summaries', async (request): Promise<TrackSummariesResponse> => {
    const body = TrackSummariesRequest.parse(request.body)
    const summaries = await alignedTrackSummaries(requireUser(request).id, body.tracks)
    const found = summaries.flatMap((summary, index) => (summary ? [{ summary, requestedId: body.tracks[index]!.id }] : []))
    return { tracks: found.map((one) => one.summary), requestedIds: found.map((one) => one.requestedId) }
  })
}
