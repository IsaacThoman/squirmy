import {
  AlbumDetail, CustomMixConfig, LIKED_SONGS_ID, LibraryItemsSort, MixDetail, PlaylistDetail, SYNC_ROWS_LIMIT, SYNC_TRACKS_LIMIT, SyncChanges, SyncRows, SyncSnapshotPage,
  SyncTracks, TrackPage, queryKeys, syncLibraryParts, syncTrackKey, type LibraryItem,
} from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db, getDb } from '../../database/client.js'
import { albums, blockedArtists, blockedTracks, likes, lyrics, mediaFiles, mixes, playlistItems, playlists, ratings, recordingCredits, recordings, users } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createUser } from '../../test/factories.js'
import { listLibraryItems } from '../catalog/library-items.js'
import { saveMixes } from '../radio/index.js'
import { pinLibraryItem } from '../userdata/library-pins.js'
import { likeEntity, setRating, unlikeEntity } from '../userdata/likes.js'
import { addPlaylistItems, createPlaylist, createPlaylistFolder, deletePlaylist, deletePlaylistFolder, movePlaylistItem, removePlaylistItem, setPlaylistCollaborator, setPlaylistCover, updatePlaylist } from '../userdata/playlists.js'
import { currentSeq, pruneSyncLog, recordSync } from './log.js'
import { syncPlaylists } from './rows.js'

function itemId(item: LibraryItem) {
  switch (item.kind) {
    case 'liked': return LIKED_SONGS_ID
    case 'album': return item.album.id
    case 'artist': return item.artist.id
    case 'playlist': return item.playlist.id
    case 'mix': return item.mix.id
  }
}

describe('library sync', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => { app = await buildApp() })
  afterAll(async () => { await app.close() })

  async function getSnapshot(headers: Record<string, string>, cursor?: string) {
    return body(await app.inject({ url: '/api/v1/sync/snapshot', headers, query: cursor ? { cursor } : undefined }), SyncSnapshotPage)
  }

  async function walkSnapshot(headers: Record<string, string>) {
    const pages: SyncSnapshotPage[] = []
    let cursor: string | undefined
    do {
      const page = await getSnapshot(headers, cursor)
      pages.push(page)
      cursor = page.nextCursor ?? undefined
    } while (cursor && pages.length < 40)
    expect(cursor).toBeUndefined()
    return pages
  }

  async function getChanges(headers: Record<string, string>, since: string, library?: string) {
    return body(await app.inject({ url: '/api/v1/sync/changes', headers, query: { since, ...library && { library } } }), SyncChanges)
  }

  it('bounds playlist lookahead and resumes after an oversized first playlist', async () => {
    const user = await signIn({ settings: { libraryIncludesServerMusic: false } })
    const album = await createAlbum()
    const ids = Array.from({ length: 60 }, () => newId()).sort()
    const firstId = ids[0]!
    await db.insert(playlists).values(ids.map((id) => ({ id, ownerId: user.id, name: 'Playlist' })))
    await db.execute(sql`
      insert into playlist_items (id, playlist_id, position, recording_id, album_id)
      select gen_random_uuid(), ${firstId}, n, ${album.tracks[0]!.recordingId}, ${album.albumId}
      from generate_series(0, 2000) as n`)

    const start = await getSnapshot(user.headers)
    const execute = vi.spyOn(getDb(), 'execute')
    try {
      const first = await getSnapshot(user.headers, start.nextCursor!)
      expect(first.playlists.map(({ id }) => id)).toEqual([firstId])
      expect(first.playlists[0]!.items).toHaveLength(2001)
      expect(first.nextCursor).toBeTruthy()

      const dialect = new PgDialect()
      const lookahead = execute.mock.calls.flatMap(([query]) => typeof query === 'string' ? [] : [dialect.sqlToQuery(query.getSQL())])
        .filter((query) => query.sql.includes('as "itemCount"'))
      expect(lookahead).toHaveLength(1)
      expect(lookahead[0]!.params.at(-1)).toBeLessThanOrEqual(50)

      const second = await getSnapshot(user.headers, first.nextCursor!)
      expect(second.playlists.map(({ id }) => id)).toEqual(ids.slice(1))
      expect(second.nextCursor).toBeNull()
    } finally {
      execute.mockRestore()
    }
  })

  it('pages the library and matches the album, playlist, Likes and All reads', async () => {
    const user = await signIn()
    const friend = await createUser()
    const artist = await createArtist({ name: 'The Trees' })
    const own = await createAlbum({ artist, title: 'A Record', tracks: [{ title: 'First' }, { title: 'Second', disc: 2 }] })
    const second = await createAlbum({ title: 'Brighter', year: 2001 })
    const hidden = await createPlaylist(friend.id, { name: 'Hidden' })
    const shared = await createPlaylist(friend.id, { name: 'Shared', isPublic: true }, [{ trackId: own.tracks[0]!.recordingId, albumId: own.albumId }])
    const playlist = await createPlaylist(user.id, { name: 'Local' }, [{ trackId: own.tracks[1]!.recordingId, albumId: own.albumId }])
    await likeEntity(user.id, 'album', own.albumId)
    await likeEntity(user.id, 'album', second.albumId, { savedAt: '2025-01-01T00:00:00Z' })
    await likeEntity(user.id, 'artist', artist.id)
    await likeEntity(user.id, 'track', own.tracks[0]!.recordingId)
    await likeEntity(user.id, 'track', second.tracks[0]!.recordingId, { savedAt: '2025-01-01T00:00:00Z' })
    await pinLibraryItem(user.id, 'playlist', playlist.id)
    await pinLibraryItem(user.id, 'album', second.albumId)

    const [first, albumPage, playlistPage, likePage] = await walkSnapshot(user.headers)
    const library = first!.library!
    expect(library.pins).toEqual([second.albumId, playlist.id])
    expect(first!.artists).toEqual(expect.arrayContaining([expect.objectContaining({ id: artist.id, liked: true })]))
    for (const page of [albumPage!, playlistPage!, likePage!]) {
      expect(page.seq).toBe(first!.seq)
      expect(page.library).toBeNull()
      expect(new Set(page.tracks.map(syncTrackKey)).size).toBe(page.tracks.length)
    }
    for (const sort of LibraryItemsSort.options) {
      const order: string[] = []
      const playedAt: Record<string, string> = {}
      let cursor: string | undefined
      do {
        const listed = await listLibraryItems(user.id, { sort, limit: 2, cursor })
        for (const item of listed.items) {
          const id = itemId(item)
          order.push(id)
          if (item.playedAt) playedAt[id] = item.playedAt
        }
        cursor = listed.nextCursor ?? undefined
      } while (cursor)
      expect([...library.pins, ...library.order[sort]], sort).toEqual(order)
      expect(library.playedAt, sort).toEqual(playedAt)
    }

    expect(albumPage!.albums.map(({ id }) => id)).toEqual([own.albumId, second.albumId])
    const { versions: _versions, moreBy: _moreBy, detailPending: _detailPending, ...album } = body(await app.inject({
      url: `/api/v1/albums/${own.albumId}`, headers: user.headers,
    }), AlbumDetail)
    const syncAlbum = albumPage!.albums.find(({ id }) => id === own.albumId)!
    expect(syncAlbum).toEqual({
      ...album,
      discs: album.discs.map((disc) => ({
        ...disc, tracks: disc.tracks.map((track) => ({ key: syncTrackKey(track), position: track.position })),
      })),
    })
    expect(albumPage!.tracks.filter((track) => track.album?.id === own.albumId)).toEqual(album.discs.flatMap((disc) => disc.tracks))
    expect(playlistPage!.playlists.map(({ id }) => id)).toEqual([shared.id, playlist.id])
    expect(playlistPage!.playlists.some(({ id }) => id === hidden.id)).toBe(false)
    const { items, ...detail } = body(await app.inject({ url: `/api/v1/playlists/${playlist.id}`, headers: user.headers }), PlaylistDetail)
    expect(playlistPage!.playlists.find(({ id }) => id === playlist.id)).toEqual({
      ...detail, items: items.map(({ track, ...item }) => ({ ...item, key: syncTrackKey(track) })),
    })
    const listedLikes = body(await app.inject({ url: '/api/v1/me/likes/track', headers: user.headers }), TrackPage)
    expect(likePage!.tracks).toEqual(listedLikes.items)
    expect(likePage!.likes.map(({ key }) => key)).toEqual(listedLikes.items.map(syncTrackKey))
  })

  it('returns current rows, removals, likes, ratings and playlist edits after the cursor', async () => {
    const user = await signIn()
    const own = await createAlbum()
    const albumId = own.albumId
    const id = own.tracks[0]!.recordingId
    const key = `${id}|${albumId}`
    const first = await getSnapshot(user.headers)
    const hash = first.library!.hash

    await likeEntity(user.id, 'album', albumId)
    const saved = await getChanges(user.headers, first.seq, hash)
    expect(saved.albums.map((album) => album.id)).toEqual([albumId])
    expect(saved.tracks.map(syncTrackKey)).toContain(key)
    // A saved album does not bring its artist into the library: only the artist's heart does.
    expect(saved.artists).toEqual([])
    expect(saved.library!.order.title).toContain(albumId)
    expect(saved.library!.order.title).not.toContain(own.artist.id)

    await likeEntity(user.id, 'track', id)
    const liked = await getChanges(user.headers, saved.seq)
    expect(liked.tracks).toContainEqual(expect.objectContaining({ id, liked: true }))
    // A heart moves Liked Songs in the orders by time; the others are not sent again.
    const heart = await getChanges(user.headers, saved.seq, saved.library!.hash)
    expect(Object.keys(heart.library!.order).sort()).toEqual(['played', 'recent'])
    expect(heart.library!.pins).toBeUndefined()
    expect(heart.library!.hash).toBe(liked.library!.hash)
    expect(heart.library!.hash.split('.')).toHaveLength(syncLibraryParts.length)
    expect(liked.likes).toEqual([{ id, key, likedAt: expect.any(String) }])
    expect(liked.liked).toEqual({ count: 1, latest: liked.likes[0]!.likedAt })

    const other = await createAlbum()
    const playlist = await createPlaylist(user.id, { name: 'Test playlist' })
    const start = await currentSeq()
    const added = await addPlaylistItems(user.id, playlist.id, [{ trackId: id, albumId: other.albumId }])
    const item = added.items[0]!
    const updated = await getChanges(user.headers, start)
    expect(updated.playlists[0]?.items).toEqual([{ itemId: item.itemId, addedAt: item.addedAt, key: syncTrackKey(item.track), addedByName: user.username }])
    expect(updated.tracks).toEqual([])

    await setRating(user.id, 'track', id, 5)
    const rated = await getChanges(user.headers, updated.seq)
    expect(rated.tracks.map(syncTrackKey)).toEqual([key, `${id}|${other.albumId}`])
    expect(rated.tracks.every((track) => track.rating === 5)).toBe(true)
    expect(rated.likes).toEqual(liked.likes)

    await removePlaylistItem(user.id, playlist.id, item.itemId)
    const removedItem = await getChanges(user.headers, rated.seq)
    expect(removedItem.playlists[0]?.items).toEqual([])
    await deletePlaylist(user.id, playlist.id)
    const deleted = await getChanges(user.headers, removedItem.seq)
    expect(deleted.removedPlaylists).toEqual([playlist.id])
    expect(deleted.library?.order.title).not.toContain(playlist.id)

    await unlikeEntity(user.id, 'album', albumId)
    const unsaved = await getChanges(user.headers, deleted.seq, deleted.library!.hash)
    expect(unsaved.removedAlbums).toEqual([albumId])
    expect(unsaved.removedArtists).toEqual([])
    expect(unsaved.library?.order.title).not.toContain(albumId)
    await invalidate({ user: user.id }, [queryKeys.libraryItems()])
    const redundant = await getChanges(user.headers, unsaved.seq, unsaved.library!.hash)
    expect(redundant.library).toBeNull()

    await unlikeEntity(user.id, 'track', id)
    const unliked = await getChanges(user.headers, redundant.seq)
    expect(unliked.likes).toEqual([{ id, key, likedAt: null }])
    expect(unliked.tracks).toEqual([])

    await likeEntity(user.id, 'artist', own.artist.id)
    const followed = await getChanges(user.headers, unliked.seq)
    expect(followed.artists.map((artist) => artist.id)).toEqual([own.artist.id])
    await unlikeEntity(user.id, 'artist', own.artist.id)
    const unfollowed = await getChanges(user.headers, followed.seq)
    expect(unfollowed.removedArtists).toEqual([own.artist.id])
  })

  it('handles old playlists gaining and losing visibility', async () => {
    const owner = await createUser()
    const user = await signIn()
    const playlist = await createPlaylist(owner.id, { name: 'Private' })
    await db.execute(sql`update playlists set updated_at = now() - interval '1 day' where id = ${playlist.id}`)
    const before = await currentSeq()
    await setPlaylistCollaborator(owner.id, playlist.id, user.id, 'add')
    const visible = await getChanges(user.headers, before)
    expect(visible.playlists).toContainEqual(expect.objectContaining({ id: playlist.id, collaboratorRole: 'add' }))
    await setPlaylistCollaborator(owner.id, playlist.id, user.id, null)
    expect((await getChanges(user.headers, visible.seq)).removedPlaylists).toEqual([playlist.id])

    await updatePlaylist(owner.id, playlist.id, { isPublic: true })
    const publicSeq = await currentSeq()
    await updatePlaylist(owner.id, playlist.id, { isPublic: false })
    expect((await getChanges(user.headers, publicSeq)).removedPlaylists).toEqual([playlist.id])
  })

  it('updates scope-only playlist changes and clears a deleted folder from older playlists', async () => {
    const user = await signIn()
    const folder = await createPlaylistFolder(user.id, 'Folder')
    const playlist = await createPlaylist(user.id, { name: 'Archived' })
    await updatePlaylist(user.id, playlist.id, { folderId: folder.id })
    const before = await currentSeq()
    await db.execute(sql`update playlists set name = 'Fresh', updated_at = now() where id = ${playlist.id}`)
    await invalidate({ user: user.id }, [queryKeys.playlists()])
    const scope = await getChanges(user.headers, before)
    expect(scope.playlists).toContainEqual(expect.objectContaining({ id: playlist.id, name: 'Fresh' }))

    await db.execute(sql`update playlists set updated_at = now() - interval '1 day' where id = ${playlist.id}`)
    await deletePlaylistFolder(user.id, folder.id)
    const folderRemoved = await getChanges(user.headers, scope.seq)
    expect(folderRemoved.playlists).toContainEqual(expect.objectContaining({ id: playlist.id, folderId: null }))
  })

  it('filters global and other-user changes and advances through an empty range', async () => {
    const user = await signIn()
    const other = await createUser()
    const { albumId } = await createAlbum()
    const before = await currentSeq()
    await publishChanges('all', [{ kind: 'updated', entity: 'album', ids: [albumId] }])
    await invalidate('admins', [queryKeys.album(albumId)])
    const globalSeq = await currentSeq()
    await publishChanges({ user: other.id }, [{ kind: 'updated', entity: 'album', ids: [albumId] }])
    const delta = await getChanges(user.headers, before)
    expect(BigInt(delta.seq)).toBeGreaterThanOrEqual(BigInt(globalSeq))
    expect(delta).toMatchObject({ seq: await currentSeq(), resync: false, albums: [], removedAlbums: [] })
    expect((await getChanges(user.headers, delta.seq)).seq).toBe(await currentSeq())
  })

  it('reads past a busy server’s changes elsewhere without counting them', async () => {
    const user = await signIn()
    const own = await createAlbum()
    const before = await currentSeq()
    // A scan or a delivery somewhere else: thousands of songs this user's library never lists.
    await recordSync('all', Array.from({ length: 2_500 }, () => ({ entity: 'track' as const, id: newId() })))
    await recordSync('all', [{ entity: 'library' }])
    await likeEntity(user.id, 'album', own.albumId)
    const delta = await getChanges(user.headers, before)
    expect(delta.resync).toBe(false)
    expect(delta.albums.map((album) => album.id)).toEqual([own.albumId])
    expect(delta.seq).toBe(await currentSeq())
    // Too many of the user's own still asks for a snapshot.
    await recordSync({ user: user.id }, Array.from({ length: 2_001 }, () => ({ entity: 'track' as const, id: newId() })))
    expect((await getChanges(user.headers, delta.seq)).resync).toBe(true)
  })

  it('reports an album that is gone, whoever’s change it was, and counts only likes of songs that exist', async () => {
    const user = await signIn()
    const own = await createAlbum()
    await likeEntity(user.id, 'album', own.albumId)
    await likeEntity(user.id, 'track', own.tracks[0]!.recordingId)
    await db.insert(likes).values({ userId: user.id, entityType: 'recording', entityId: newId() })
    const before = await currentSeq()
    const other = await createAlbum()
    await db.execute(sql`update albums set merged_into_id = ${other.albumId} where id = ${own.albumId}`)
    await publishChanges('all', [{ kind: 'deleted', entity: 'album', ids: [own.albumId] }])
    await invalidate({ user: user.id }, [queryKeys.likes()])
    const delta = await getChanges(user.headers, before)
    expect(delta.removedAlbums).toEqual([own.albumId])
    expect(delta.liked?.count).toBe(1)
  })

  it('answers rows of library albums, artists and visible playlists it is asked for, and no others', async () => {
    const user = await signIn()
    const other = await createUser()
    const own = await createAlbum()
    const outside = await createAlbum()
    await likeEntity(user.id, 'album', own.albumId)
    await likeEntity(user.id, 'artist', own.artist.id)
    const playlist = await createPlaylist(user.id, { name: 'Mine' })
    const empty = await createPlaylist(user.id, { name: 'Also mine' })
    await addPlaylistItems(user.id, playlist.id, [{ trackId: outside.tracks[0]!.recordingId, albumId: outside.albumId }])
    const hidden = await createPlaylist(other.id, { name: 'Private' })
    const request = (payload: Record<string, unknown>, headers: Record<string, string> = user.headers) =>
      app.inject({ method: 'POST', url: '/api/v1/sync/rows', headers, payload })
    const rows = body(await request({
      albums: [own.albumId, outside.albumId], artists: [own.artist.id, outside.artist.id], playlists: [empty.id, hidden.id, playlist.id.toUpperCase()],
    }), SyncRows)
    expect(rows.albums.map((album) => album.id)).toEqual([own.albumId])
    expect(rows.artists.map((artist) => artist.id)).toEqual([own.artist.id])
    expect(rows.playlists.map((one) => one.id)).toEqual([empty.id, playlist.id])
    const keys = rows.tracks.map(syncTrackKey)
    for (const disc of rows.albums[0]!.discs) for (const track of disc.tracks) expect(keys).toContain(track.key)
    expect(keys).toContain(rows.playlists[1]!.items[0]!.key)
    expect((await request({ albums: Array.from({ length: SYNC_ROWS_LIMIT + 1 }, () => own.albumId) })).statusCode).toBe(400)
    expect((await request({}, {})).statusCode).toBe(401)
  })

  it('resyncs for a broad invalidation, expired history, future cursor or too many distinct entities', async () => {
    const user = await signIn()
    const before = await currentSeq()
    await invalidate({ user: user.id }, [['album']])
    const broad = await getChanges(user.headers, before)
    expect(broad).toMatchObject({ resync: true, albums: [], tracks: [], liked: null, library: null })

    await db.execute(sql`update sync_changes set created_at = now() - interval '15 days' where seq <= ${BigInt(broad.seq)}`)
    await pruneSyncLog()
    await pruneSyncLog()
    expect((await getChanges(user.headers, before)).resync).toBe(true)
    expect((await getChanges(user.headers, broad.seq)).resync).toBe(false)
    expect((await getChanges(user.headers, (BigInt(broad.seq) + 1n).toString())).resync).toBe(true)

    const seq = await recordSync({ user: user.id }, Array.from({ length: 2_001 }, () => ({ entity: 'track', id: newId() })))
    expect(await getChanges(user.headers, broad.seq)).toMatchObject({ seq, resync: true })
  })

  it('prunes old rows in batches and sends a client from before them for a snapshot', async () => {
    const user = await signIn()
    const before = await currentSeq()
    const seq = (await recordSync('all', Array.from({ length: 6_000 }, () => ({ entity: 'track' as const, id: newId() }))))!
    await db.execute(sql`update sync_changes set created_at = now() - interval '15 days' where seq <= ${BigInt(seq)}`)
    await pruneSyncLog()
    const [left] = await db.execute<{ count: number }>(sql`select count(*)::int as count from sync_changes where seq <= ${BigInt(seq)}`)
    expect(left!.count).toBe(0)
    expect((await getChanges(user.headers, before)).resync).toBe(true)
    expect((await getChanges(user.headers, seq)).resync).toBe(false)
  })

  it('validates route access, cursors and hydration keys', async () => {
    const user = await signIn()
    const { albumId, tracks: [track] } = await createAlbum()
    const id = track!.recordingId
    const key = `${id}|${albumId}`
    const request = (keys: string[]) => app.inject({ method: 'POST', url: '/api/v1/sync/tracks', headers: user.headers, payload: { keys } })
    const hydrated = body(await request([key, key, 'invalid', `${id}|${newId()}`, `${newId()}|`]), SyncTracks)
    expect(hydrated.tracks.map(syncTrackKey)).toEqual([key])
    expect((await request(Array.from({ length: SYNC_TRACKS_LIMIT + 1 }, () => key))).statusCode).toBe(400)
    expect(errorCode(await app.inject({ url: '/api/v1/sync/snapshot?cursor=invalid', headers: user.headers }), 400)).toBe('invalid_cursor')
    for (const url of ['/api/v1/sync/snapshot', '/api/v1/sync/changes?since=0']) {
      expect((await app.inject({ url })).statusCode).toBe(401)
    }
    expect((await app.inject({ method: 'POST', url: '/api/v1/sync/tracks', payload: { keys: [] } })).statusCode).toBe(401)
  })

  it('syncs saved mixes in snapshot, deltas, row hydration and slot removal', async () => {
    const user = await signIn()
    const artist = await createArtist({ name: 'Mora' })
    const album = await createAlbum({ artist, title: 'Harbor', owned: true, tracks: [{ title: 'Wave' }] })
    const mixTrack = { id: album.tracks[0]!.recordingId, albumId: album.albumId, durationMs: 180_000 }
    const mixId = newId()
    await db.insert(mixes).values({ id: mixId, userId: user.id, position: 1, label: 'Ambient', artistIds: [artist.id], tracks: [mixTrack] })
    await likeEntity(user.id, 'mix', mixId)

    const pages = await walkSnapshot(user.headers)
    const syncedMixes = pages.flatMap((page) => page.mixes)
    expect(syncedMixes).toEqual([expect.objectContaining({ id: mixId, name: 'Mix 1 · Ambient', liked: true, tracks: [`${mixTrack.id}|${album.albumId}`] })])
    expect(pages.flatMap((page) => page.tracks).map((track) => track.id)).toContain(mixTrack.id)
    expect(pages[0]!.library!.order.played).toContain(mixId)

    // Hydrating missing mix rows via POST /sync/rows.
    const rows = body(await app.inject({ method: 'POST', url: '/api/v1/sync/rows', headers: user.headers, payload: { mixes: [mixId, newId()] } }), SyncRows)
    expect(rows.mixes.map((mix) => mix.id)).toEqual([mixId])
    expect(rows.tracks.map((track) => track.id)).toEqual([mixTrack.id])

    // Unliking reports the mix removed and drops it from library order.
    const since = pages[0]!.seq
    await unlikeEntity(user.id, 'mix', mixId)
    const afterUnlike = await getChanges(user.headers, since, pages[0]!.library!.hash)
    expect(afterUnlike.removedMixes).toEqual([mixId])
    expect(afterUnlike.library?.order.played).not.toContain(mixId)

    // Re-saving and shrinking slots cleans up the saved mix.
    await likeEntity(user.id, 'mix', mixId)
    const afterRelike = await getChanges(user.headers, afterUnlike.seq)
    expect(afterRelike.mixes.map((mix) => mix.id)).toEqual([mixId])
    const saved = await saveMixes(user.id, [])
    expect(saved.savedDeletedIds).toEqual([mixId])
    await publishChanges({ user: user.id }, [{ kind: 'deleted', entity: 'mix', ids: saved.savedDeletedIds }])
    const afterDrop = await getChanges(user.headers, afterRelike.seq)
    expect(afterDrop.removedMixes).toEqual([mixId])
  })

  it('includes custom mixes in Library Sync snapshot orders, playedAt, pins, and mix rows', async () => {
    const user = await signIn({ settings: { libraryIncludesServerMusic: true } })
    const artist = await createArtist({ name: 'Custom Sync Artist' })
    const album = await createAlbum({ artist, title: 'Custom Sync Album', owned: true, tracks: [{ title: 'Custom Sync Song' }] })
    const created = body(await app.inject({
      method: 'POST',
      url: '/api/v1/mixes',
      headers: user.headers,
      payload: {
        name: 'Synced Custom Mix',
        config: CustomMixConfig.parse({ sources: [{ kind: 'library', weight: 100 }] }),
        schedule: { cadence: 'manual' },
      },
    }), MixDetail, 201)

    // Unpinned: custom mix must appear in order.played, playedAt, and snapshot mixes even without a likes row.
    const unpinnedPages = await walkSnapshot(user.headers)
    expect(unpinnedPages[0]!.library!.order.played).toContain(created.id)
    expect(unpinnedPages[0]!.library!.playedAt[created.id]).toBeTruthy()
    expect(unpinnedPages.flatMap((page) => page.mixes).map((mix) => mix.id)).toContain(created.id)
    expect(unpinnedPages.flatMap((page) => page.tracks).map((track) => track.id)).toContain(album.tracks[0]!.recordingId)

    // Pinned: custom mix must appear in library.pins and stay pinned across snapshot.
    await pinLibraryItem(user.id, 'mix', created.id)
    const pinnedPages = await walkSnapshot(user.headers)
    expect(pinnedPages[0]!.library!.pins).toContain(created.id)
    expect(pinnedPages[0]!.library!.order.played).not.toContain(created.id)
    expect(pinnedPages.flatMap((page) => page.mixes).map((mix) => mix.id)).toContain(created.id)
  })

  it('narrows explicit-off albumContexts to albums that can actually substitute the changed track', async () => {
    const user = await signIn({ settings: { allowExplicit: false, libraryIncludesServerMusic: true } })
    const artist = await createArtist({ name: 'Sync Clean Artist' })
    const explicitAlbum = await createAlbum({
      artist,
      title: 'Explicit Album',
      owned: true,
      tracks: [{ title: 'Sharp Tongue', explicit: true }, { title: 'Quiet Interlude', explicit: false }],
    })
    const cleanAlbum = await createAlbum({
      artist,
      title: 'Clean Album',
      owned: true,
      tracks: [{ title: 'Sharp Tongue (Clean)', explicit: false }],
    })
    const unrelatedOne = await createAlbum({
      artist,
      title: 'Unrelated One',
      owned: true,
      tracks: [{ title: 'Different Song One', explicit: false }],
    })
    const unrelatedTwo = await createAlbum({
      artist,
      title: 'Unrelated Two',
      owned: true,
      tracks: [{ title: 'Different Song Two', explicit: true }],
    })

    const cleanTrackId = cleanAlbum.tracks[0]!.recordingId
    const beforeClean = await currentSeq()
    await setRating(user.id, 'track', cleanTrackId, 5)

    const dialect = new PgDialect()
    const readAlbumIds = (calls: readonly unknown[][]) => calls
      .flatMap(([query]) => (query && typeof query === 'object' && 'getSQL' in query
        ? [dialect.sqlToQuery((query as { getSQL: () => Parameters<PgDialect['sqlToQuery']>[0] }).getSQL())]
        : []))
      .filter(({ sql: text }) => text.includes('from unnest(') && text.includes('left join releases rl on rl.id = coalesce(req.edition_id'))
      .flatMap(({ params }) => params.map(String))
      .join('\n')

    const execute = vi.spyOn(getDb(), 'execute')
    try {
      // Rating the clean substitute updates its substituted entry on Explicit Album without reading unrelated albums.
      const cleanDelta = await getChanges(user.headers, beforeClean)
      expect(cleanDelta.tracks.map(syncTrackKey)).toContain(`${cleanTrackId}|${explicitAlbum.albumId}`)
      expect(cleanDelta.tracks.map(syncTrackKey)).toContain(`${cleanTrackId}|${cleanAlbum.albumId}`)
      expect(cleanDelta.tracks.every((track) => track.rating === 5)).toBe(true)
      const hydratedForClean = readAlbumIds(execute.mock.calls)
      expect(hydratedForClean).toContain(explicitAlbum.albumId)
      expect(hydratedForClean).not.toContain(unrelatedOne.albumId)
      expect(hydratedForClean).not.toContain(unrelatedTwo.albumId)

      // Rating an unrelated track only reads its own album, not any other album by the same artist.
      execute.mockClear()
      const unrelatedTrackId = unrelatedOne.tracks[0]!.recordingId
      await setRating(user.id, 'track', unrelatedTrackId, 4)
      const unrelatedDelta = await getChanges(user.headers, cleanDelta.seq)
      expect(unrelatedDelta.tracks.map(syncTrackKey)).toEqual([`${unrelatedTrackId}|${unrelatedOne.albumId}`])
      const hydratedForUnrelated = readAlbumIds(execute.mock.calls)
      expect(hydratedForUnrelated).toContain(unrelatedOne.albumId)
      expect(hydratedForUnrelated).not.toContain(explicitAlbum.albumId)
      expect(hydratedForUnrelated).not.toContain(cleanAlbum.albumId)
      expect(hydratedForUnrelated).not.toContain(unrelatedTwo.albumId)
    } finally {
      execute.mockRestore()
    }
  })

  it('avoids hydrating track summaries on playlist rename in /sync/changes', async () => {
    const user = await signIn({ settings: { libraryIncludesServerMusic: false, allowExplicit: false } })
    const artist = await createArtist({ name: 'Rename Sync Artist' })
    const ownedAlbum = await createAlbum({
      artist,
      title: 'Owned Album',
      owned: true,
      tracks: Array.from({ length: 10 }, (_, index) => ({ title: `Owned ${index + 1}`, explicit: index === 0 })),
    })
    const unavailableAlbum = await createAlbum({
      artist,
      title: 'Unavailable Album',
      owned: false,
      tracks: [{ title: 'Unowned Track' }],
    })
    const tracks = [
      ...ownedAlbum.tracks.map((track) => ({ trackId: track.recordingId, albumId: ownedAlbum.albumId })),
      { trackId: unavailableAlbum.tracks[0]!.recordingId, albumId: unavailableAlbum.albumId },
    ]
    await db.insert(likes).values({ userId: user.id, entityType: 'recording', entityId: ownedAlbum.tracks[0]!.recordingId })
    await db.insert(ratings).values({ userId: user.id, entityType: 'recording', entityId: ownedAlbum.tracks[0]!.recordingId, rating: 5 })
    await db.insert(lyrics).values({ recordingId: ownedAlbum.tracks[0]!.recordingId, plain: 'words', source: 'embedded' })
    await db.insert(recordingCredits).values({ recordingId: ownedAlbum.tracks[0]!.recordingId, artistId: artist.id, role: 'producer' })
    await db.insert(blockedTracks).values({ userId: user.id, recordingId: ownedAlbum.tracks[1]!.recordingId })

    const playlist = await createPlaylist(user.id, { name: 'Before Rename' }, tracks)
    const snap = await getSnapshot(user.headers)
    const before = await currentSeq()
    await updatePlaylist(user.id, playlist.id, { name: 'After Rename' })

    const dialect = new PgDialect()
    const collectSql = (calls: readonly unknown[][]) => calls.flatMap(([query]) => (
      query && typeof query === 'object' && 'getSQL' in query
        ? [dialect.sqlToQuery((query as { getSQL: () => Parameters<PgDialect['sqlToQuery']>[0] }).getSQL()).sql]
        : []
    ))

    const execute = vi.spyOn(getDb(), 'execute')
    try {
      const delta = await getChanges(user.headers, before, snap.library!.hash)
      expect(delta.tracks).toEqual([])
      expect(delta.playlists).toHaveLength(1)
      expect(delta.playlists[0]!.name).toBe('After Rename')
      const queries = collectSql(execute.mock.calls)
      // None of alignedTrackSummaries's catalog hydration queries should execute.
      expect(queries.some((text) => text.includes('from recording_artists'))).toBe(false)
      expect(queries.some((text) => text.includes('from recording_credits'))).toBe(false)
      expect(queries.some((text) => text.includes('from recording_works'))).toBe(false)
      expect(queries.some((text) => text.includes('from lyrics'))).toBe(false)
      expect(queries.some((text) => text.includes('left join blocked_tracks'))).toBe(false)
      expect(queries.some((text) => text.includes('from media_files') && text.includes('missing_since is null'))).toBe(false)
      // When every item carries a live albumId, the null-album fallback lateral should not run either.
      expect(queries.some((text) => text.includes('from recordings r') && text.includes('left join lateral'))).toBe(false)

      // Exact parity with full playlist hydration.
      const hydrated = (await syncPlaylists(user.id, [playlist.id])).get(playlist.id)!.playlist
      expect(delta.playlists[0]).toEqual(hydrated)

      // Adding a null-album item uses only the targeted fallback query without hydrating full summaries.
      await db.insert(playlistItems).values({
        id: newId(),
        playlistId: playlist.id,
        position: tracks.length,
        recordingId: unavailableAlbum.tracks[0]!.recordingId,
        albumId: null,
        addedBy: user.id,
      })
      const beforeNullAlbum = await currentSeq()
      await updatePlaylist(user.id, playlist.id, { name: 'After Null Album Rename' })
      execute.mockClear()
      const nullAlbumDelta = await getChanges(user.headers, beforeNullAlbum, delta.library?.hash ?? snap.library!.hash)
      const nullAlbumQueries = collectSql(execute.mock.calls)
      expect(nullAlbumQueries.some((text) => text.includes('from recording_artists'))).toBe(false)
      expect(nullAlbumQueries.some((text) => text.includes('from recording_credits'))).toBe(false)
      expect(nullAlbumQueries.some((text) => text.includes('from recording_works'))).toBe(false)
      const hydratedWithNull = (await syncPlaylists(user.id, [playlist.id])).get(playlist.id)!.playlist
      expect(nullAlbumDelta.playlists[0]).toEqual(hydratedWithNull)
    } finally {
      execute.mockRestore()
    }
  })

  it('keeps playlist delta projection in parity across visibility, ordering, duplicates, metadata, blocked/explicit and unavailable items', async () => {
    const owner = await signIn({ username: 'pl_owner', explicitRestricted: true, settings: { allowExplicit: false, libraryIncludesServerMusic: false } })
    const editor = await signIn({ username: 'pl_editor', settings: { allowExplicit: true } })
    const viewer = await signIn({ username: 'pl_viewer', settings: { allowExplicit: false } })
    const outsider = await signIn({ username: 'pl_outsider' })

    const mainArtist = await createArtist({ name: 'Parity Artist' })
    const blockedArtist = await createArtist({ name: 'Blocked Artist' })
    const albumA = await createAlbum({
      artist: mainArtist,
      title: 'Album A',
      owned: true,
      tracks: [
        { title: 'Explicit Song', explicit: true, durationMs: 200_000 },
        { title: 'Clean Song', explicit: false, durationMs: 190_000 },
        { title: 'Blocked Song', explicit: false, durationMs: 180_000 },
      ],
    })
    // Clean substitute for Explicit Song on another album: playlist items must NOT clean-substitute.
    await createAlbum({
      artist: mainArtist,
      title: 'Album A Clean',
      owned: true,
      tracks: [{ title: 'Explicit Song (Clean)', explicit: false, durationMs: 200_000 }],
    })
    const albumB = await createAlbum({
      artist: blockedArtist,
      title: 'Blocked Artist Album',
      owned: true,
      tracks: [{ title: 'By Blocked Artist', durationMs: 210_000 }],
    })
    const unavailableAlbum = await createAlbum({
      artist: mainArtist,
      title: 'Unowned Album',
      owned: false,
      tracks: [{ title: 'Unowned Song', durationMs: 170_000 }],
    })
    const missingFileAlbum = await createAlbum({
      artist: mainArtist,
      title: 'Missing File Album',
      owned: true,
      tracks: [{ title: 'Missing File Song', durationMs: 160_000 }],
    })
    await db.update(mediaFiles)
      .set({ missingSince: new Date() })
      .where(eq(mediaFiles.id, missingFileAlbum.tracks[0]!.fileId!))

    // Standalone recording with no album/release/file and one with album_hint_id.
    const orphanRecordingId = newId()
    const hintedRecordingId = newId()
    await db.insert(recordings).values([
      { id: orphanRecordingId, title: 'Orphan', titleKey: 'orphan', artistCredit: mainArtist.name, primaryArtistId: mainArtist.id, matchKey: 'parity artist|orphan', durationMs: 120_000 },
      { id: hintedRecordingId, title: 'Hinted', titleKey: 'hinted', artistCredit: mainArtist.name, primaryArtistId: mainArtist.id, albumHintId: unavailableAlbum.albumId, matchKey: 'parity artist|hinted', durationMs: 130_000 },
    ])

    // Merged recording + merged album + broken redirects.
    const mergedRecFrom = newId()
    const brokenRecId = newId()
    await db.insert(recordings).values([
      { id: mergedRecFrom, title: 'Merged Rec', titleKey: 'merged rec', artistCredit: mainArtist.name, primaryArtistId: mainArtist.id, matchKey: 'parity artist|merged rec', mergedIntoId: albumA.tracks[1]!.recordingId },
      { id: brokenRecId, title: 'Broken Rec', titleKey: 'broken rec', artistCredit: mainArtist.name, primaryArtistId: mainArtist.id, matchKey: 'parity artist|broken rec', mergedIntoId: newId() },
    ])
    const mergedAlbumFrom = newId()
    const brokenAlbumId = newId()
    await db.insert(albums).values([
      { id: mergedAlbumFrom, title: 'Merged Album', titleKey: 'merged album', artistCredit: mainArtist.name, primaryArtistId: mainArtist.id, matchKey: 'parity artist|merged album', mergedIntoId: albumA.albumId },
      { id: brokenAlbumId, title: 'Broken Album', titleKey: 'broken album', artistCredit: mainArtist.name, primaryArtistId: mainArtist.id, matchKey: 'parity artist|broken album', mergedIntoId: newId() },
    ])

    // File-tagged explicit advisory on Clean Song + blocks for owner.
    await db.update(mediaFiles)
      .set({ tags: { title: 'Clean Song', artist: mainArtist.name, album: 'Album A', explicit: true } })
      .where(eq(mediaFiles.id, albumA.tracks[1]!.fileId!))
    await db.insert(blockedTracks).values({ userId: owner.id, recordingId: albumA.tracks[2]!.recordingId })
    await db.insert(blockedArtists).values({ userId: owner.id, artistId: blockedArtist.id })

    const folder = await createPlaylistFolder(owner.id, 'Parity Folder')
    const playlist = await createPlaylist(owner.id, { name: 'Parity List', description: 'Initial', isPublic: false })
    await setPlaylistCollaborator(owner.id, playlist.id, editor.id, 'edit')
    await setPlaylistCollaborator(owner.id, playlist.id, viewer.id, 'add')

    const explicitRec = albumA.tracks[0]!.recordingId
    const cleanRec = albumA.tracks[1]!.recordingId
    const blockedRec = albumA.tracks[2]!.recordingId
    const blockedArtistRec = albumB.tracks[0]!.recordingId
    const unownedRec = unavailableAlbum.tracks[0]!.recordingId
    const missingFileRec = missingFileAlbum.tracks[0]!.recordingId

    const rawItems = [
      // Explicit track, duplicated with same album, different album, and null album.
      { recordingId: explicitRec, albumId: albumA.albumId, addedBy: owner.id },
      { recordingId: explicitRec, albumId: albumA.albumId, addedBy: editor.id },
      { recordingId: explicitRec, albumId: unavailableAlbum.albumId, addedBy: viewer.id },
      { recordingId: explicitRec, albumId: null, addedBy: owner.id },
      // File-tagged explicit, blocked track, blocked artist.
      { recordingId: cleanRec, albumId: albumA.albumId, addedBy: owner.id },
      { recordingId: blockedRec, albumId: albumA.albumId, addedBy: owner.id },
      { recordingId: blockedArtistRec, albumId: albumB.albumId, addedBy: editor.id },
      // Unavailable items: unowned with context, unowned with null album, missing file with null album, orphan, hinted.
      { recordingId: unownedRec, albumId: unavailableAlbum.albumId, addedBy: owner.id },
      { recordingId: unownedRec, albumId: null, addedBy: owner.id },
      { recordingId: missingFileRec, albumId: null, addedBy: owner.id },
      { recordingId: orphanRecordingId, albumId: null, addedBy: owner.id },
      { recordingId: hintedRecordingId, albumId: null, addedBy: owner.id },
      // Merged recording, merged album, broken album (falls back), broken recording (omitted).
      { recordingId: mergedRecFrom, albumId: mergedAlbumFrom, addedBy: owner.id },
      { recordingId: cleanRec, albumId: brokenAlbumId, addedBy: owner.id },
      { recordingId: brokenRecId, albumId: albumA.albumId, addedBy: owner.id },
    ]
    const insertedIds = rawItems.map(() => newId())
    await db.insert(playlistItems).values(rawItems.map((item, position) => ({
      id: insertedIds[position]!,
      playlistId: playlist.id,
      position,
      recordingId: item.recordingId,
      albumId: item.albumId,
      addedBy: item.addedBy,
    })))

    // Reorder items, change metadata (name, description, folder, custom cover, user displayName, recording duration), and rate a track in the same window.
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#339bee' } }).png().toBuffer()
    const beforeEdits = await currentSeq()
    await movePlaylistItem(owner.id, playlist.id, { itemId: insertedIds[0]!, toIndex: 3 })
    await db.update(users).set({ displayName: 'Editor Display' }).where(eq(users.id, editor.id))
    await db.update(recordings).set({ durationMs: 222_000 }).where(eq(recordings.id, explicitRec))
    await setPlaylistCover(owner.id, playlist.id, png)
    await updatePlaylist(owner.id, playlist.id, { name: 'Renamed Parity List', description: 'Updated desc', folderId: folder.id })
    await setRating(owner.id, 'track', explicitRec, 5)

    // Parity for owner (explicit-restricted + blocked), editor (collaborator edit), viewer (collaborator add), and outsider (no access).
    for (const account of [owner, editor, viewer]) {
      const delta = await getChanges(account.headers, beforeEdits)
      const hydrated = (await syncPlaylists(account.id, [playlist.id])).get(playlist.id)!.playlist
      expect(delta.playlists).toHaveLength(1)
      expect(delta.playlists[0]).toEqual(hydrated)
      expect(delta.removedPlaylists).toEqual([])
      // Broken recording row is omitted while all other 14 items (including duplicates, blocked, explicit, unavailable, orphan) stay in order.
      expect(delta.playlists[0]!.items).toHaveLength(rawItems.length - 1)
      expect(delta.playlists[0]!.items.map((item) => item.key)).toContain(`${orphanRecordingId}|`)
      expect(delta.playlists[0]!.items.map((item) => item.key)).toContain(`${hintedRecordingId}|${unavailableAlbum.albumId}`)
      expect(delta.playlists[0]!.items.map((item) => item.key)).toContain(`${explicitRec}|${albumA.albumId}`)
      expect(delta.playlists[0]!.items.map((item) => item.key)).toContain(`${blockedRec}|${albumA.albumId}`)
      expect(delta.playlists[0]!.items.map((item) => item.key)).toContain(`${blockedArtistRec}|${albumB.albumId}`)
      expect(delta.playlists[0]!.items.map((item) => item.key)).toContain(`${unownedRec}|${unavailableAlbum.albumId}`)
      expect(delta.playlists[0]!.items.map((item) => item.key)).toContain(`${missingFileRec}|${missingFileAlbum.albumId}`)
      // Folder is owner-only; collaboratorRole matches each viewer.
      expect(delta.playlists[0]!.folderId).toBe(account.id === owner.id ? folder.id : null)
      expect(delta.playlists[0]!.customCover).toBe(true)
      expect(delta.playlists[0]!.name).toBe('Renamed Parity List')
      expect(delta.playlists[0]!.description).toBe('Updated desc')
      expect(delta.playlists[0]!.items.some((item) => item.addedByName === 'Editor Display')).toBe(true)
    }
    // Simultaneous track rating in the same delta still delivers the rated track summaries.
    const ownerDelta = await getChanges(owner.headers, beforeEdits)
    expect(ownerDelta.tracks.map(syncTrackKey)).toContain(`${explicitRec}|${albumA.albumId}`)
    expect(ownerDelta.tracks.map(syncTrackKey)).toContain(`${explicitRec}|${unavailableAlbum.albumId}`)

    // Outsider cannot see the private playlist.
    const outsiderPrivate = await getChanges(outsider.headers, beforeEdits)
    expect(outsiderPrivate.playlists).toEqual([])
    expect(outsiderPrivate.removedPlaylists).toEqual([])

    // Publishing makes it visible to outsider with exact parity; making it private again removes it for outsider while keeping it for owner/collaborators.
    const beforePublic = await currentSeq()
    await updatePlaylist(owner.id, playlist.id, { isPublic: true })
    const outsiderPublic = await getChanges(outsider.headers, beforePublic)
    expect(outsiderPublic.playlists).toEqual([(await syncPlaylists(outsider.id, [playlist.id])).get(playlist.id)!.playlist])
    expect(outsiderPublic.playlists[0]!.folderId).toBeNull()
    expect(outsiderPublic.playlists[0]!.collaboratorRole).toBeNull()

    const beforeRevoke = await currentSeq()
    await updatePlaylist(owner.id, playlist.id, { isPublic: false })
    await setPlaylistCollaborator(owner.id, playlist.id, viewer.id, null)
    expect((await getChanges(outsider.headers, beforeRevoke)).removedPlaylists).toEqual([playlist.id])
    expect((await getChanges(viewer.headers, beforeRevoke)).removedPlaylists).toEqual([playlist.id])
    const editorAfterRevoke = await getChanges(editor.headers, beforeRevoke)
    expect(editorAfterRevoke.playlists).toEqual([(await syncPlaylists(editor.id, [playlist.id])).get(playlist.id)!.playlist])
  })

  it.skipIf(process.env.SQUIRMY_TEST_SYNC_TIMING !== '1')('times a 300-album, 10,000-like snapshot', async () => {
    const user = await signIn()
    const artist = await createArtist()
    const tracks = Array.from({ length: 12 }, (_, index) => ({ title: `Track ${index + 1}` }))
    for (let index = 0; index < 300; index++) {
      const { albumId } = await createAlbum({ artist, tracks })
      await db.insert(likes).values({ userId: user.id, entityType: 'album', entityId: albumId })
    }
    await db.execute(sql`
      with songs as (
        insert into recordings (id, title, title_key, artist_credit, match_key)
        select gen_random_uuid(), 'Liked ' || n, 'liked ' || n, 'Test artist', 'liked ' || n from generate_series(1, 10000) n
        returning id
      )
      insert into likes (user_id, entity_type, entity_id) select ${user.id}, 'recording', id from songs`)
    const start = performance.now()
    const pages = await walkSnapshot(user.headers)
    console.info(`Library sync snapshot: ${pages.length} pages in ${Math.round(performance.now() - start)} ms`)
    expect(pages.flatMap((page) => page.albums)).toHaveLength(300)
    expect(pages.flatMap((page) => page.likes)).toHaveLength(10_000)
  }, 120_000)
})
