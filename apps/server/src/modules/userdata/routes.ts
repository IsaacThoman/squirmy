import { Readable } from 'node:stream'
import {
  AddPlaylistItemsRequest, CachePinEntityType, CreatePlaylistRequest, HistoryExportQuery, HistoryImportQuery, Id, LibraryPinKind, LikeEntityType, LikeQuery, MovePlaylistItemRequest, PageQuery, UpdatePlaylistRequest,
  PlaylistCollaboratorRole, PlaylistDedupeRequest, PlaylistItemIdsRequest, PlaylistExportFormat, PlaylistFolderRequest,
  EqualizerProfileInput, RatingEntityType, RatingRequest, UpdateUserSettings, WantEntityType,
  type AddPlaylistItemsResult, type AlbumSummary, type ArtistPage, type ArtistSummary, type CachePinsResponse, type HistoryPage, type MixSummary, type Ok, type Page, type PlaylistDetail, type PlaylistPage, type PlaylistSummary,
  type PlaylistCollaborator, type PlaylistDedupeResult, type PlaylistFolder, type PlaylistImportResult, type PlaylistPerson,
  type TrackSummary, type UnlikeResponse, type UserSettings, type WantPage,
} from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireUser } from '../../lib/auth.js'
import { notFound } from '../../lib/errors.js'
import { cachedRead, type CacheTag } from '../../lib/read-cache.js'
import { getServerSettings } from '../../lib/settings.js'
import { blockArtist, blockTrack, listBlockedArtists, unblockArtist, unblockTrack } from './blocked.js'
import { listCachePins, pinCacheEntity, unpinCacheEntity } from './cache-pins.js'
import { exportHistory } from './history-export.js'
import { listHistoryImports, uploadHistory } from './history-import.js'
import { listHistory } from './history.js'
import { pinLibraryItem, unpinLibraryItem } from './library-pins.js'
import { likeEntity, listLikes, setRating, unlikeEntity } from './likes.js'
import { exportPlaylist, importPlaylist, readPlaylistFile } from './playlist-files.js'
import {
  createPlaylistFolder, dedupePlaylist, deletePlaylistFolder, listPlaylistCollaborators,
  listPlaylistFolders, playlistPeople, setPlaylistCollaborator, setPlaylistCover,
  addPlaylistItems, createPlaylist, deletePlaylist, getPlaylist, listPlaylists, movePlaylistItem, removePlaylistItem, removePlaylistItems, restorePlaylistItems, updatePlaylist,
} from './playlists.js'
import { syncAudioFormats } from '../sessions/index.js'
import { editEqualizerProfile, getUserSettings, updateUserSettings } from './settings.js'
import { listWants, unwantEntity, wantEntity } from './wants.js'

const IdParams = z.object({ id: Id })
const LikeParams = z.object({ type: LikeEntityType, id: Id })
const LikeTypeParams = z.object({ type: LikeEntityType })
const RatingParams = z.object({ type: RatingEntityType, id: Id })
const WantParams = z.object({ type: WantEntityType, id: Id })
const CachePinParams = z.object({ type: CachePinEntityType, id: Id })
const PinParams = z.object({ kind: LibraryPinKind, id: Id })
const CollaboratorParams = z.object({ id: Id, userId: Id })
const ItemParams = z.object({ id: Id, itemId: Id })

async function requireWantlist() {
  if (!(await getServerSettings()).wantlistEnabled) throw notFound('The wantlist is switched off on this server', 'wantlist_disabled')
}

// What the cached userdata reads depend on (lib/read-cache.ts). Covers and durations come
// from the albums and recordings; items carry track summaries.
const playlistList: CacheTag[] = ['playlists', 'playlists-list', 'album', 'track']
const playlistPage: CacheTag[] = ['playlists', 'album', 'artist', 'track', 'library', 'search', 'likes']
const likeList: CacheTag[] = ['likes', 'library', 'album', 'artist', 'track', 'blocked-artists']
const mixLikeList: CacheTag[] = [...likeList, 'mixes', 'home', 'history']
const historyList: CacheTag[] = ['history', 'library', 'likes', 'album', 'artist', 'track', 'blocked-artists']

export async function userdataRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (request) => {
    requireUser(request)
  })

  app.put('/me/likes/:type/:id', async (request): Promise<Ok> => {
    const { type, id } = LikeParams.parse(request.params)
    await likeEntity(requireUser(request).id, type, id, LikeQuery.parse(request.query))
    return { ok: true }
  })
  app.delete('/me/likes/:type/:id', async (request): Promise<UnlikeResponse> => {
    const { type, id } = LikeParams.parse(request.params)
    const savedAt = await unlikeEntity(requireUser(request).id, type, id)
    return { ok: true, savedAt: savedAt?.toISOString() ?? null }
  })
  app.get('/me/likes/:type', async (request, reply) => {
    const userId = requireUser(request).id
    const type = LikeTypeParams.parse(request.params).type
    const query = PageQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: type === 'mix' ? mixLikeList : likeList },
      (): Promise<Page<TrackSummary | AlbumSummary | ArtistSummary | MixSummary>> => listLikes(userId, type, query))
  })

  app.put('/me/ratings/:type/:id', async (request): Promise<Ok> => {
    const { type, id } = RatingParams.parse(request.params)
    await setRating(requireUser(request).id, type, id, RatingRequest.parse(request.body).rating)
    return { ok: true }
  })

  app.put('/me/pins/:kind/:id', async (request): Promise<Ok> => {
    const { kind, id } = PinParams.parse(request.params)
    await pinLibraryItem(requireUser(request).id, kind, id)
    return { ok: true }
  })
  app.delete('/me/pins/:kind/:id', async (request): Promise<Ok> => {
    const { kind, id } = PinParams.parse(request.params)
    await unpinLibraryItem(requireUser(request).id, kind, id)
    return { ok: true }
  })

  app.get('/playlists', async (request, reply) => {
    const userId = requireUser(request).id
    const query = PageQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: playlistList }, (): Promise<PlaylistPage> => listPlaylists(userId, query))
  })
  app.post('/playlists', async (request, reply): Promise<PlaylistSummary> => {
    const playlist = await createPlaylist(requireUser(request).id, CreatePlaylistRequest.parse(request.body))
    reply.code(201)
    return playlist
  })
  app.get('/playlists/:id', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    return cachedRead(request, reply, { userId, tags: playlistPage }, (): Promise<PlaylistDetail> => getPlaylist(userId, id))
  })
  app.patch('/playlists/:id', async (request): Promise<PlaylistSummary> =>
    updatePlaylist(requireUser(request).id, IdParams.parse(request.params).id, UpdatePlaylistRequest.parse(request.body)))
  app.delete('/playlists/:id', async (request): Promise<Ok> => {
    await deletePlaylist(requireUser(request).id, IdParams.parse(request.params).id)
    return { ok: true }
  })
  app.post('/playlists/:id/items', async (request): Promise<AddPlaylistItemsResult> => {
    const body = AddPlaylistItemsRequest.parse(request.body)
    return addPlaylistItems(requireUser(request).id, IdParams.parse(request.params).id, body.tracks, { skipDuplicates: body.skipDuplicates })
  })
  app.post('/playlists/:id/items/move', async (request): Promise<PlaylistDetail> => {
    const body = MovePlaylistItemRequest.parse(request.body)
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    await movePlaylistItem(userId, id, body)
    return getPlaylist(userId, id)
  })
  app.post('/playlists/:id/items/remove', async (request): Promise<PlaylistDetail> =>
    removePlaylistItems(requireUser(request).id, IdParams.parse(request.params).id, PlaylistItemIdsRequest.parse(request.body).itemIds))
  app.post('/playlists/:id/items/restore', async (request): Promise<PlaylistDetail> =>
    restorePlaylistItems(requireUser(request).id, IdParams.parse(request.params).id, PlaylistItemIdsRequest.parse(request.body).itemIds))
  app.delete('/playlists/:id/items/:itemId', async (request): Promise<PlaylistDetail> => {
    const { id, itemId } = ItemParams.parse(request.params)
    return removePlaylistItem(requireUser(request).id, id, itemId)
  })

  app.get('/playlists/folders', async (request): Promise<PlaylistFolder[]> => listPlaylistFolders(requireUser(request).id))
  app.post('/playlists/folders', async (request, reply): Promise<PlaylistFolder> => {
    const folder = await createPlaylistFolder(requireUser(request).id, PlaylistFolderRequest.parse(request.body).name)
    reply.code(201)
    return folder
  })
  app.delete('/playlists/folders/:id', async (request): Promise<Ok> => {
    await deletePlaylistFolder(requireUser(request).id, IdParams.parse(request.params).id)
    return { ok: true }
  })

  app.get('/playlists/:id/collaborators', async (request): Promise<PlaylistCollaborator[]> =>
    listPlaylistCollaborators(requireUser(request).id, IdParams.parse(request.params).id))
  app.get('/playlists/:id/people', async (request): Promise<PlaylistPerson[]> => {
    const { q } = z.object({ q: z.string().trim().max(120).default('') }).parse(request.query)
    return playlistPeople(requireUser(request).id, IdParams.parse(request.params).id, q)
  })
  app.put('/playlists/:id/collaborators/:userId', async (request): Promise<Ok> => {
    const { id, userId } = CollaboratorParams.parse(request.params)
    const { role } = z.object({ role: PlaylistCollaboratorRole }).parse(request.body)
    await setPlaylistCollaborator(requireUser(request).id, id, userId, role)
    return { ok: true }
  })
  app.delete('/playlists/:id/collaborators/:userId', async (request): Promise<Ok> => {
    const { id, userId } = CollaboratorParams.parse(request.params)
    await setPlaylistCollaborator(requireUser(request).id, id, userId, null)
    return { ok: true }
  })

  app.post('/playlists/:id/cover', async (request): Promise<PlaylistSummary> => {
    const { id } = IdParams.parse(request.params)
    const { bytes } = await readPlaylistFile(request, 32 * 1024 * 1024)
    return setPlaylistCover(requireUser(request).id, id, bytes)
  })
  app.delete('/playlists/:id/cover', async (request): Promise<PlaylistSummary> =>
    setPlaylistCover(requireUser(request).id, IdParams.parse(request.params).id, null))

  app.post('/playlists/import', async (request, reply): Promise<PlaylistImportResult> => {
    const { name, bytes } = await readPlaylistFile(request, 4 * 1024 * 1024)
    const result = await importPlaylist(requireUser(request).id, name, bytes)
    reply.code(201)
    return result
  })
  app.get('/playlists/:id/export', async (request, reply) => {
    const { id } = IdParams.parse(request.params)
    const { format } = z.object({ format: PlaylistExportFormat }).parse(request.query)
    const body = await exportPlaylist(requireUser(request).id, id, format)
    const mime = { json: 'application/json', m3u8: 'application/vnd.apple.mpegurl', xspf: 'application/xspf+xml' }
    return reply.type(`${mime[format]}; charset=utf-8`)
      .header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', `attachment; filename="playlist-${id}.${format}"`)
      .send(body)
  })
  app.post('/playlists/:id/items/dedupe', async (request): Promise<PlaylistDedupeResult> => {
    const { editions } = PlaylistDedupeRequest.parse(request.body)
    return dedupePlaylist(requireUser(request).id, IdParams.parse(request.params).id, editions ?? false)
  })

  app.get('/me/history', async (request, reply) => {
    const userId = requireUser(request).id
    const query = PageQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: historyList }, (): Promise<HistoryPage> => listHistory(userId, query))
  })

  app.get('/me/history/export', async (request, reply) => {
    const { format } = HistoryExportQuery.parse(request.query)
    return reply
      .type(format === 'json' ? 'application/json' : 'text/csv; charset=utf-8')
      .header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', `attachment; filename="squirmy-history.${format}"`)
      .send(Readable.from(exportHistory(requireUser(request).id, format)))
  })
  app.get('/me/history/imports', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    return listHistoryImports(requireUser(request).id)
  })
  app.post('/me/history/imports', async (request, reply) => {
    const { source } = HistoryImportQuery.parse(request.query)
    const job = await uploadHistory(requireUser(request).id, source, request)
    return reply.code(202).send(job)
  })

  // With the wantlist switched off it reads as empty and refuses changes, leaving the stored
  // wants as they were so switching it back on brings them back.
  app.get('/me/wants', async (request): Promise<WantPage> => {
    const query = PageQuery.parse(request.query)
    if (!(await getServerSettings()).wantlistEnabled) return { items: [], nextCursor: null }
    return listWants(requireUser(request).id, query)
  })
  app.put('/me/wants/:type/:id', async (request): Promise<Ok> => {
    const { type, id } = WantParams.parse(request.params)
    await requireWantlist()
    await wantEntity(requireUser(request).id, type, id)
    return { ok: true }
  })
  app.delete('/me/wants/:type/:id', async (request): Promise<Ok> => {
    const { type, id } = WantParams.parse(request.params)
    await requireWantlist()
    await unwantEntity(requireUser(request).id, type, id)
    return { ok: true }
  })

  app.get('/me/cache-pins', async (request): Promise<CachePinsResponse> =>
    listCachePins(requireUser(request).id))
  app.put('/me/cache-pins/:type/:id', async (request): Promise<Ok> => {
    const { type, id } = CachePinParams.parse(request.params)
    await pinCacheEntity(requireUser(request).id, type, id)
    return { ok: true }
  })
  app.delete('/me/cache-pins/:type/:id', async (request): Promise<Ok> => {
    const { type, id } = CachePinParams.parse(request.params)
    await unpinCacheEntity(requireUser(request).id, type, id)
    return { ok: true }
  })

  app.get('/me/blocked-artists', async (request): Promise<ArtistPage> =>
    listBlockedArtists(requireUser(request).id, PageQuery.parse(request.query)))
  app.put('/me/blocked-artists/:id', async (request): Promise<Ok> => {
    await blockArtist(requireUser(request).id, IdParams.parse(request.params).id)
    return { ok: true }
  })
  app.delete('/me/blocked-artists/:id', async (request): Promise<Ok> => {
    await unblockArtist(requireUser(request).id, IdParams.parse(request.params).id)
    return { ok: true }
  })
  app.put('/me/blocked-tracks/:id', async (request): Promise<Ok> => {
    await blockTrack(requireUser(request).id, IdParams.parse(request.params).id)
    return { ok: true }
  })
  app.delete('/me/blocked-tracks/:id', async (request): Promise<Ok> => {
    await unblockTrack(requireUser(request).id, IdParams.parse(request.params).id)
    return { ok: true }
  })

  app.get('/me/settings', async (request): Promise<UserSettings> => getUserSettings(requireUser(request).id))
  app.patch('/me/settings', async (request): Promise<UserSettings> => {
    const userId = requireUser(request).id
    const patch = UpdateUserSettings.parse(request.body)
    const updated = await updateUserSettings(userId, patch)
    if (patch.audioFormats !== undefined || patch.dolbyAtmos !== undefined) {
      await syncAudioFormats(userId)
    }
    return updated
  })

  app.post('/me/equalizer-profiles', async (request): Promise<UserSettings> =>
    editEqualizerProfile(requireUser(request).id, { kind: 'create', input: EqualizerProfileInput.parse(request.body) }))
  app.put('/me/equalizer-profiles/:id', async (request): Promise<UserSettings> =>
    editEqualizerProfile(requireUser(request).id, {
      kind: 'update', id: IdParams.parse(request.params).id, input: EqualizerProfileInput.parse(request.body),
    }))
  app.delete('/me/equalizer-profiles/:id', async (request): Promise<UserSettings> =>
    editEqualizerProfile(requireUser(request).id, { kind: 'delete', id: IdParams.parse(request.params).id }))
}
