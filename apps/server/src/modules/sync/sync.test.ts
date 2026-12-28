import {
  AlbumDetail, CustomMixConfig, LIKED_SONGS_ID, LibraryItemsSort, MixDetail, PlaylistDetail, SYNC_ROWS_LIMIT, SYNC_TRACKS_LIMIT, SyncChanges, SyncRows, SyncSnapshotPage,
  SyncTracks, TrackPage, queryKeys, syncLibraryParts, syncTrackKey, type LibraryItem,
} from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db, getDb } from '../../database/client.js'
import { likes, mixes, playlists } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createUser } from '../../test/factories.js'
import { listLibraryItems } from '../catalog/library-items.js'
import { saveMixes } from '../radio/index.js'
import { pinLibraryItem } from '../userdata/library-pins.js'
import { likeEntity, setRating, unlikeEntity } from '../userdata/likes.js'
import { addPlaylistItems, createPlaylist, createPlaylistFolder, deletePlaylist, deletePlaylistFolder, removePlaylistItem, setPlaylistCollaborator, updatePlaylist } from '../userdata/playlists.js'
import { currentSeq, pruneSyncLog, recordSync } from './log.js'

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
