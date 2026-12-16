import {
  AddPlaylistItemsRequest, Id, JamCreatePlaylistRequest, JamLikes, JamMix, JamPlaylist, LibraryItemsQuery, LibraryPinKind,
  LibraryQuery, LikeEntityType, MovePlaylistItemRequest, PageQuery,
  type AlbumPage, type ArtistPage, type JamLibraryItem, type JamLibraryItemPage, type JamMixDetail,
  type JamMixPage, type JamPlaylistDetail, type JamPlaylistPage, type Ok, type PlaylistSummary, type TrackPage,
} from '@squirmy/contracts'
import { and, eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { playlists } from '../../database/schema.js'
import { decrypt, encrypt } from '../../lib/crypto.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { listLibraryItems } from '../catalog/library-items.js'
import { listLibraryAlbums, listLibraryArtists, listLibraryTracks } from '../catalog/library.js'
import { storedMixDetails } from '../radio/index.js'
import { pinLibraryItem, unpinLibraryItem } from '../userdata/library-pins.js'
import { likeEntity, listLikes, unlikeEntity } from '../userdata/likes.js'
import { addPlaylistItems, createPlaylist, getPlaylist, listPlaylists, movePlaylistItem, removePlaylistItem } from '../userdata/playlists.js'
import { browse, editLibrary } from './jam-access.js'
import { libraryLikes } from './jam-catalog.js'
import type { Guest } from './jams.js'

const IdParams = z.object({ id: Id })
const LikeParams = IdParams.extend({ type: LikeEntityType })
const PinParams = IdParams.extend({ kind: LibraryPinKind })
const ItemParams = IdParams.extend({ itemId: Id })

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

function playlist(guest: Guest, item: PlaylistSummary): JamPlaylist {
  const editable = guest.record.session.jam?.allowLibraryEdits === true && item.ownerId === guest.record.userId
  return JamPlaylist.parse({ ...item, editable })
}

/** A host may be a collaborator on someone else's playlist. Only the host's
 * own playlists can be changed through this room. */
function editPlaylist(request: FastifyRequest, write: (hostId: string, id: string) => Promise<unknown>): Promise<Ok> {
  return editLibrary(request, async hostId => {
    const { id } = IdParams.parse(request.params)
    const [owned] = await db.select({ id: playlists.id }).from(playlists)
      .where(and(eq(playlists.ownerId, hostId), eq(playlists.id, id)))
    if (!owned) throw notFound('No such editable playlist.', 'playlist_not_found')
    await write(hostId, id)
    return { ok: true }
  })
}

export async function jamLibrary(app: FastifyInstance) {
  app.post('/likes', request => browse(request, hostId => libraryLikes(hostId, JamLikes.parse(request.body))))

  app.get('/items', (request): Promise<JamLibraryItemPage> => browse(request, async (hostId, show, guest) => {
    const page = await listLibraryItems(hostId, query(guest, LibraryItemsQuery.parse(request.query)))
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
        case 'mix': return { kind, pinned, mix: JamMix.parse(item.mix) }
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
    return { items: page.items.map(item => JamMix.parse(item)), nextCursor: next(guest, page) }
  }))
  app.get('/mixes/:id', (request): Promise<JamMixDetail> => browse(request, async (hostId, show) => {
    const [detail] = await storedMixDetails(hostId, [IdParams.parse(request.params).id])
    if (!detail) throw notFound('No such mix.', 'mix_not_found')
    return { ...JamMix.parse(detail), tracks: detail.tracks.map(await show.tracks(detail.tracks)) }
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
  app.post('/playlists/:id/items', request => editPlaylist(request, (hostId, id) => {
    const { tracks, skipDuplicates } = AddPlaylistItemsRequest.parse(request.body)
    return addPlaylistItems(hostId, id, tracks, { skipDuplicates })
  }))
  app.post('/playlists/:id/items/move', request => editPlaylist(request, (hostId, id) => {
    const { itemId, toIndex, anchor } = MovePlaylistItemRequest.parse(request.body)
    return movePlaylistItem(hostId, id, itemId, toIndex, anchor)
  }))
  app.delete('/playlists/:id/items/:itemId', request => editPlaylist(request, (hostId, id) =>
    removePlaylistItem(hostId, id, ItemParams.parse(request.params).itemId)))
}
