import {
  AddPlaylistItemsRequest, GenreRecommendationsQuery, Id, JamCreatePlaylistRequest, JamLibraryItemsQuery, JamLibrarySearchQuery, JamLikes, JamMix, JamPlaylist, LibraryPinKind,
  LibraryQuery, LikeEntityType, MovePlaylistItemRequest, PageQuery,
  type AlbumPage, type ArtistPage, type GenrePage, type GenreRecommendations, type JamHomeShelves, type JamLibraryItem, type JamLibraryItemPage, type JamMixDetail,
  type JamMixPage, type JamPlaylistAddResult, type JamPlaylistDetail, type JamPlaylistPage, type MixSummary, type Ok, type PlaylistSummary, type SearchResults, type TrackPage,
} from '@squirmy/contracts'
import { and, eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { playlists } from '../../database/schema.js'
import { decrypt, encrypt } from '../../lib/crypto.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { matchKey } from '../../lib/text.js'
import { artistSongIds } from '../catalog/artist-songs.js'
import { genreRecommendations } from '../catalog/genre-picks.js'
import { listLibraryItems } from '../catalog/library-items.js'
import { listLibraryAlbums, listLibraryArtists, listLibraryGenres, listLibraryTracks } from '../catalog/library.js'
import { trackSummaries } from '../catalog/summaries.js'
import { guestSimilarMix, storedMixDetails } from '../radio/index.js'
import { empty, oncePerTitle, summaries, tooShort } from '../search/catalog.js'
import { searchLibrary } from '../search/library.js'
import { pinLibraryItem, unpinLibraryItem } from '../userdata/library-pins.js'
import { likeEntity, listLikes, unlikeEntity } from '../userdata/likes.js'
import { appendPlaylistItems, createPlaylist, getPlaylist, listPlaylists, movePlaylistItem, removePlaylistItem } from '../userdata/playlists.js'
import { browse, editLibrary } from './jam-access.js'
import { libraryLikes } from './jam-catalog.js'
import type { Guest } from './jams.js'

const IdParams = z.object({ id: Id })
const LikeParams = IdParams.extend({ type: LikeEntityType })
const PinParams = IdParams.extend({ kind: LibraryPinKind })
const ItemParams = IdParams.extend({ itemId: Id })
const SimilarParams = IdParams.extend({ type: z.enum(['album', 'track', 'artist']) })

// Library cursors contain the sort keys of the last result. Keep play times and
// playlist owner names out of invitees' URLs, even in an encoded cursor.
function query<T extends PageQuery>(guest: Guest, input: T): T {
  if (!input.cursor) return input
  try {
    const cursor = decrypt('jam-library', input.cursor)
    const prefix = guest.room.key + '.'
    if (cursor.startsWith(prefix)) return { ...input, cursor: cursor.slice(prefix.length) }
  } catch {
    // Invalid and expired cursors get the same response.
  }
  throw badRequest('The cursor is not valid for this library.', 'invalid_cursor')
}

function next(guest: Guest, page: { nextCursor: string | null }) {
  return page.nextCursor ? encrypt('jam-library', guest.room.key + '.' + page.nextCursor) : null
}

function mix(item: MixSummary): JamMix {
  return JamMix.parse({ ...item, description: item.custom ? undefined : item.description })
}

function playlist(guest: Guest, item: PlaylistSummary): JamPlaylist {
  const editable = guest.record.session.jam?.allowLibraryEdits === true && item.ownerId === guest.record.userId
  return JamPlaylist.parse({ ...item, editable })
}

/** A host may be a collaborator on someone else's playlist. Only the host's
 * own playlists can be changed through this room. */
function editPlaylist<T extends Ok>(request: FastifyRequest, write: (hostId: string, id: string) => Promise<T>): Promise<T> {
  return editLibrary(request, async hostId => {
    const { id } = IdParams.parse(request.params)
    const [owned] = await db.select({ id: playlists.id }).from(playlists)
      .where(and(eq(playlists.ownerId, hostId), eq(playlists.id, id)))
    if (!owned) throw notFound('No such editable playlist.', 'playlist_not_found')
    return write(hostId, id)
  })
}

export async function jamLibrary(app: FastifyInstance) {
  app.post('/likes', request => browse(request, hostId => libraryLikes(hostId, JamLikes.parse(request.body))))

  // Home can draw every rail in one trip. Do not build the account's Home
  // response: it reads private plays, recommendations and the wantlist.
  app.get('/home', (request): Promise<JamHomeShelves> => browse(request, async (hostId, show, guest) => {
    const limit = 20
    const [lists, saved, recent] = await Promise.all([
      listPlaylists(hostId, { limit }, { ownOnly: true }),
      listLikes(hostId, 'mix', { limit }),
      listLibraryAlbums(null, { sort: 'recent', limit }),
    ])
    const cards = await show.cards(recent.items)
    return { playlists: lists.items.map(item => playlist(guest, item)), mixes: saved.items.map(mix), recent: recent.items.map(cards.album) }
  }))
  app.get('/collection/albums', (request): Promise<AlbumPage> => browse(request, async (_hostId, show, guest) => {
    const page = await listLibraryAlbums(null, query(guest, LibraryQuery.parse(request.query)))
    const cards = await show.cards(page.items)
    return { items: page.items.map(cards.album), nextCursor: next(guest, page) }
  }))

  for (const [path, scope] of [['/search', 'library'], ['/collection/search', 'server']] as const) {
    app.get(path, (request): Promise<SearchResults> => browse(request, async (hostId, show, guest) => {
      const { q } = JamLibrarySearchQuery.parse(request.query)
      const key = matchKey(q)
      if (!key || tooShort(q, key)) return empty
      const ids = await searchLibrary(hostId, key, 50, { scope, includeHistory: false })
      const found = await summaries(guest.id, ids, show.allowsExplicit)
      return show.results({ ...empty, ...found, albums: oncePerTitle(found.albums) })
    }))
  }
  app.get('/genres', (request): Promise<GenrePage> => browse(request, async (hostId, _show, guest) => {
    const page = await listLibraryGenres(hostId, query(guest, PageQuery.parse(request.query)))
    return { items: page.items, nextCursor: next(guest, page) }
  }))
  app.get('/genres/recommended', (request): Promise<GenreRecommendations> => browse(request, async (hostId, show) => {
    const { genre } = GenreRecommendationsQuery.parse(request.query)
    const { albums } = await genreRecommendations(hostId, genre, { personal: false })
    const cards = await show.cards(albums)
    return { albums: albums.map(cards.album) }
  }))
  app.get('/artists/:id/liked', (request): Promise<TrackPage> => browse(request, async (hostId, show, guest) => {
    const { id } = IdParams.parse(request.params)
    const { limit, cursor } = query(guest, PageQuery.parse(request.query))
    // A fixed lookup of shared hearts. Do not expose the account's Most Listened query.
    const ids = await artistSongIds(hostId, id, 'liked')
    const start = cursor ? ids.indexOf(cursor) + 1 : 0
    if (cursor && !start) throw badRequest('The cursor is not valid for this artist.', 'invalid_cursor')
    const page = ids.slice(start, start + limit)
    const items = await trackSummaries(hostId, page.map(id => ({ id })))
    const nextCursor = start + limit < ids.length ? page.at(-1)! : null
    return { items: items.map(await show.tracks(items)), nextCursor: next(guest, { nextCursor }) }
  }))
  app.get('/items', (request): Promise<JamLibraryItemPage> => browse(request, async (hostId, show, guest) => {
    const page = await listLibraryItems(hostId, query(guest, JamLibraryItemsQuery.parse(request.query)))
    const cards = await show.cards(
      page.items.flatMap(item => item.kind === 'album' ? [item.album] : []),
      page.items.flatMap(item => item.kind === 'artist' ? [item.artist] : []),
    )
    const items = page.items.map((item): JamLibraryItem => {
      const { kind, pinned } = item
      switch (kind) {
        case 'liked': return { kind, pinned }
        case 'album': return { kind, pinned, album: cards.album(item.album) }
        case 'artist': return { kind, pinned, artist: cards.artist(item.artist) }
        case 'playlist': return { kind, pinned, playlist: playlist(guest, item.playlist) }
        case 'mix': return { kind, pinned, mix: mix(item.mix) }
      }
    })
    return { items, nextCursor: next(guest, page) }
  }))

  app.get('/albums', (request): Promise<AlbumPage> => browse(request, async (hostId, show, guest) => {
    const page = await listLibraryAlbums(hostId, query(guest, LibraryQuery.parse(request.query)))
    const cards = await show.cards(page.items)
    return { items: page.items.map(cards.album), nextCursor: next(guest, page) }
  }))
  app.get('/artists', (request): Promise<ArtistPage> => browse(request, async (hostId, show, guest) => {
    const page = await listLibraryArtists(hostId, query(guest, PageQuery.parse(request.query)))
    const cards = await show.cards([], page.items)
    return { items: page.items.map(cards.artist), nextCursor: next(guest, page) }
  }))
  for (const path of ['/tracks', '/liked']) {
    app.get(path, (request): Promise<TrackPage> => browse(request, async (hostId, show, guest) => {
      const page = path === '/liked'
        ? await listLikes(hostId, 'track', query(guest, PageQuery.parse(request.query)))
        : await listLibraryTracks(hostId, query(guest, LibraryQuery.parse(request.query)))
      return { items: page.items.map(await show.tracks(page.items)), nextCursor: next(guest, page) }
    }))
  }

  app.get('/playlists', (request): Promise<JamPlaylistPage> => browse(request, async (hostId, _show, guest) => {
    const page = await listPlaylists(hostId, query(guest, PageQuery.parse(request.query)))
    return { items: page.items.map(item => playlist(guest, item)), nextCursor: next(guest, page) }
  }))
  app.get('/playlists/:id', (request): Promise<JamPlaylistDetail> => browse(request, async (hostId, show, guest) => {
    const detail = await getPlaylist(hostId, IdParams.parse(request.params).id)
    const present = await show.tracks(detail.items.map(item => item.track))
    return { ...playlist(guest, detail), items: detail.items.map(({ itemId, track }) => ({ itemId, track: present(track) })) }
  }))
  app.get('/mixes', (request): Promise<JamMixPage> => browse(request, async (hostId, _show, guest) => {
    const page = await listLikes(hostId, 'mix', query(guest, PageQuery.parse(request.query)))
    return { items: page.items.map(mix), nextCursor: next(guest, page) }
  }))
  app.get('/similar/:type/:id', (request): Promise<JamMixDetail> => browse(request, async (_hostId, show, guest) => {
    const { type, id } = SimilarParams.parse(request.params)
    // Rank anonymously, then apply the host's playback rules before choosing
    // the cover, artist line and duration. A guest never creates a saved mix.
    const detail = await guestSimilarMix(guest.id, type, id, async (songs, seed) => {
      const [allowed, { tracks }] = await Promise.all([show.allowsSeed(seed), show.results({ ...empty, tracks: songs })])
      if (!allowed || !tracks[0] || tracks[0].availability === 'none') {
        throw conflict('This music isn’t available to play.', 'nothing_playable')
      }
      return tracks.filter(track => track.availability !== 'none')
    })
    return { ...mix(detail), tracks: detail.tracks }
  }))
  app.get('/mixes/:id', (request): Promise<JamMixDetail> => browse(request, async (hostId, show) => {
    const [detail] = await storedMixDetails(hostId, [IdParams.parse(request.params).id])
    if (!detail) throw notFound('No such mix.', 'mix_not_found')
    return { ...mix(detail), tracks: detail.tracks.map(await show.tracks(detail.tracks)) }
  }))

  app.route({
    method: ['PUT', 'DELETE'], url: '/likes/:type/:id',
    handler: (request): Promise<Ok> => editLibrary(request, async hostId => {
      const { type, id } = LikeParams.parse(request.params)
      if (request.method === 'PUT') await likeEntity(hostId, type, id)
      else await unlikeEntity(hostId, type, id)
      return { ok: true }
    }),
  })
  app.route({
    method: ['PUT', 'DELETE'], url: '/pins/:kind/:id',
    handler: (request): Promise<Ok> => editLibrary(request, async hostId => {
      const { kind, id } = PinParams.parse(request.params)
      if (request.method === 'PUT') await pinLibraryItem(hostId, kind, id)
      else await unpinLibraryItem(hostId, kind, id)
      return { ok: true }
    }),
  })
  app.post('/playlists', (request): Promise<JamPlaylist> => editLibrary(request, async hostId => {
    const created = await createPlaylist(hostId, JamCreatePlaylistRequest.parse(request.body))
    return JamPlaylist.parse({ ...created, editable: true })
  }))
  app.post('/playlists/:id/items', request => editPlaylist<JamPlaylistAddResult>(request, async (hostId, id) => {
    const { tracks, skipDuplicates } = AddPlaylistItemsRequest.parse(request.body)
    const added = await appendPlaylistItems(hostId, id, tracks, { skipDuplicates })
    return { ok: true, skipped: added < tracks.length }
  }))
  app.post('/playlists/:id/items/move', request => editPlaylist(request, async (hostId, id) => {
    const { itemId, toIndex, anchor } = MovePlaylistItemRequest.parse(request.body)
    await movePlaylistItem(hostId, id, itemId, toIndex, anchor)
    return { ok: true }
  }))
  app.delete('/playlists/:id/items/:itemId', request => editPlaylist(request, async (hostId, id) => {
    await removePlaylistItem(hostId, id, ItemParams.parse(request.params).itemId)
    return { ok: true }
  }))
}
