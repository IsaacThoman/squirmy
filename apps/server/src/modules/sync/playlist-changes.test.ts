import { SyncChanges, SyncSnapshotPage, syncTrackKey } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db, getDb } from '../../database/client.js'
import { albums, blockedArtists, blockedTracks, likes, lyrics, mediaFiles, playlistItems, ratings, recordingCredits, recordings, users } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { body, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { setRating } from '../userdata/likes.js'
import { createPlaylist, createPlaylistFolder, movePlaylistItem, setPlaylistCollaborator, setPlaylistCover, updatePlaylist } from '../userdata/playlists.js'
import { currentSeq } from './log.js'
import { syncPlaylists } from './rows.js'

describe('library sync playlist changes', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => { app = await buildApp() })
  afterAll(async () => { await app.close() })

  async function getSnapshot(headers: Record<string, string>, cursor?: string) {
    return body(await app.inject({ url: '/api/v1/sync/snapshot', headers, query: cursor ? { cursor } : undefined }), SyncSnapshotPage)
  }

  async function getChanges(headers: Record<string, string>, since: string, library?: string) {
    return body(await app.inject({ url: '/api/v1/sync/changes', headers, query: { since, ...library && { library } } }), SyncChanges)
  }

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
})
