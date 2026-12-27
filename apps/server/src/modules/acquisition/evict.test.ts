import { access, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import { acquisitionOffers, acquisitionProviders, albums, cachePins, detachedSessions, devices, imports, likes, mediaFiles, playbackSessions, playlistItems, playlists, recordings } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { matchKey } from '../../lib/text.js'
import { useTestDatabase } from '../../test/database.js'
import { createPlay } from '../../test/catalog.js'
import { createAlbum, createArtist, createLibraryRoot, createUser } from '../../test/factories.js'
import { trackAvailability } from '../catalog/availability.js'
import { cacheUsage, clearCache, configureEviction, discardUnrequested, evictCache } from './evict.js'
import { invalidateAcquisitionPolicy, updateAcquisitionPolicy } from './policy.js'

const MB = 1_000_000
const day = 24 * 60

describe('the provider cache', () => {
  useTestDatabase()
  let rootDir = ''
  let rootId = ''

  beforeAll(async () => {
    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-cache-')))
    rootId = (await createLibraryRoot({ path: rootDir, mode: 'managed' })).id
  })
  beforeEach(async () => {
    configureEviction({ graceMs: 60 * 60_000 })
    await updateAcquisitionPolicy({ storageQuotaBytes: 0, keepSavedMusic: true, cachePinsEnabled: false })
  })
  afterAll(async () => {
    invalidateAcquisitionPolicy()
    await rm(rootDir, { recursive: true, force: true })
  })

  const onDisk = (relPath: string) => access(path.join(rootDir, relPath)).then(() => true, () => false)
  const present = async (ids: string[]) => (await db.select({ id: mediaFiles.id }).from(mediaFiles).where(inArray(mediaFiles.id, ids))).map((row) => row.id)

  /**
   * One single-track catalog album whose file a provider delivered, written to disk under
   * `_Fetched/`, that arrived `minutesAgo` minutes ago, with a cover beside it.
   */
  async function cached(
    title: string,
    minutesAgo = 3 * day,
    source = 'provider:test',
    options: { lossless?: boolean; probeStage?: number } = {},
  ) {
    const lossless = options.lossless ?? true
    const ext = lossless ? 'flac' : 'mp3'
    const artist = await createArtist({ name: `Artist ${title}` })
    // A catalog album, as deliveries are placed on the album they were requested from.
    const album = await createAlbum({ title, artist, rootId, owned: true, source, mbid: crypto.randomUUID(), tracks: [{ title }] })
    const track = album.tracks[0]!
    const relPath = `_Fetched/${artist.name}/${title}/01 ${title}.${ext}`
    await db.update(mediaFiles).set({
      relPath, size: MB, addedAt: new Date(Date.now() - minutesAgo * 60_000),
      lossless, container: ext, codec: ext, ...(options.probeStage === undefined ? {} : { probeStage: options.probeStage }),
    }).where(eq(mediaFiles.id, track.fileId!))
    await mkdir(path.dirname(path.join(rootDir, relPath)), { recursive: true })
    await writeFile(path.join(rootDir, relPath), 'audio')
    await writeFile(path.join(rootDir, path.dirname(relPath), 'cover.jpg'), 'image')
    return { albumId: album.albumId, recordingId: track.recordingId, fileId: track.fileId!, relPath }
  }

  it('deletes the least recently played unpinned files to 90% of the limit, and keeps every pinned one', async () => {
    const fan = await createUser()
    const neverPlayed = await cached('Never Played')
    const playedLongAgo = await cached('Long Ago')
    const playedLastWeek = await cached('Last Week')
    const playedTwoDaysAgo = await cached('Two Days Ago')
    await createPlay({ userId: fan.id, recordingId: playedLongAgo.recordingId, minutesAgo: 10 * day })
    await createPlay({ userId: fan.id, recordingId: playedLastWeek.recordingId, minutesAgo: 6 * day })
    await createPlay({ userId: fan.id, recordingId: playedTwoDaysAgo.recordingId, minutesAgo: 2 * day })

    const liked = await cached('Liked Track')
    await db.insert(likes).values({ userId: fan.id, entityType: 'recording', entityId: liked.recordingId })
    const likedAlbum = await cached('Liked Album')
    await db.insert(likes).values({ userId: fan.id, entityType: 'album', entityId: likedAlbum.albumId })
    const savedAlbum = await cached('Saved Album')
    await db.insert(likes).values({ userId: fan.id, entityType: 'album', entityId: savedAlbum.albumId })
    const savedTrack = await cached('Saved Track')
    await db.insert(likes).values({ userId: fan.id, entityType: 'recording', entityId: savedTrack.recordingId })
    const listed = await cached('In A Playlist')
    const [playlist] = await db.insert(playlists).values({ id: newId(), ownerId: fan.id, name: 'Mix' }).returning()
    await db.insert(playlistItems).values({ id: newId(), playlistId: playlist!.id, position: 0, recordingId: listed.recordingId })
    const queued = await cached('Up Next')
    const current = await cached('Playing Now')
    const autoplay = await cached('Autoplay')
    // The queue holds an id that was merged into the file's recording since it was queued.
    const oldId = newId()
    await db.insert(recordings).values({ id: oldId, title: 'Up Next', artistCredit: 'x', titleKey: 'up next', matchKey: matchKey('x up next'), mergedIntoId: queued.recordingId })
    const entry = (trackId: string) => ({ id: newId(), trackId, albumId: null, durationMs: 1000, state: 'ready' })
    await db.insert(playbackSessions).values({
      userId: fan.id,
      state: { state: { current: entry(current.recordingId) }, queue: { queue: [entry(oldId)], autoplayQueue: [entry(autoplay.recordingId)], history: [], playOrder: [], playedInCycle: [] } },
    })
    const recent = await cached('Played An Hour Ago')
    await createPlay({ userId: fan.id, recordingId: recent.recordingId, minutesAgo: 60 })
    const justArrived = await cached('Just Arrived', 5)
    // A file someone brought is never cache, whatever the limit.
    const collection = await cached('Brought By Hand', 30 * day, 'scan')

    const evictable = [neverPlayed, playedLongAgo, playedLastWeek, playedTwoDaysAgo]
    const pinned = [liked, likedAlbum, savedAlbum, savedTrack, listed, queued, current, autoplay, recent, justArrived]
    expect(await cacheUsage()).toEqual({
      cachedFiles: 14, cachedBytes: 14 * MB, pinnedFiles: 9, pinnedBytes: 9 * MB,
      lossyFiles: 0, lossyBytes: 0, lossyPinnedFiles: 0, lossyPinnedBytes: 0, limitBytes: 0,
    })

    // Unlimited: nothing goes.
    expect(await evictCache()).toEqual({ files: 0, bytes: 0 })

    // 14 MB against 13.5 MB: down to 12.15 MB takes the two least recently used.
    await updateAcquisitionPolicy({ storageQuotaBytes: 13.5 * MB })
    expect(await evictCache()).toEqual({ files: 2, bytes: 2 * MB })
    expect(await present([neverPlayed.fileId, playedLongAgo.fileId])).toEqual([])
    expect(await onDisk(neverPlayed.relPath)).toBe(false)
    // Its folder went with it, cover and all.
    expect(await readdir(path.join(rootDir, '_Fetched'))).not.toContain(`Artist Never Played`)
    expect(await present([playedLastWeek.fileId, playedTwoDaysAgo.fileId])).toHaveLength(2)
    // The track is fetchable again rather than gone, and its album is still there.
    expect((await trackAvailability([neverPlayed.recordingId])).get(neverPlayed.recordingId)).not.toBe('server')
    expect(await db.select().from(albums).where(eq(albums.id, neverPlayed.albumId))).toHaveLength(1)

    // Far under what pinned files take: everything unpinned goes, nothing pinned does.
    await updateAcquisitionPolicy({ storageQuotaBytes: 1 })
    expect(await evictCache()).toEqual({ files: 2, bytes: 2 * MB })
    expect(await present(evictable.map((file) => file.fileId))).toEqual([])
    expect((await present(pinned.map((file) => file.fileId))).sort()).toEqual(pinned.map((file) => file.fileId).sort())
    for (const file of [...pinned, collection]) expect(await onDisk(file.relPath)).toBe(true)
    expect(await cacheUsage()).toMatchObject({ cachedFiles: 10, cachedBytes: 10 * MB, pinnedBytes: 9 * MB, limitBytes: 1 })

    // Once the arrival grace is over, an unpinned new file goes too; a pin dropping frees its file.
    configureEviction({ graceMs: 0 })
    await db.delete(likes).where(eq(likes.entityId, liked.recordingId))
    expect(await evictCache()).toEqual({ files: 2, bytes: 2 * MB })
    expect(await present([justArrived.fileId, liked.fileId])).toEqual([])
  })

  it('never deletes in a read-only root, and holds a saved album\'s tracks wherever their files sit', async () => {
    const fan = await createUser()
    const backupDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-backup-')))
    try {
      const backup = await createLibraryRoot({ path: backupDir, mode: 'read_only' })
      const old = await cached('In A Backup')
      await db.update(mediaFiles).set({ rootId: backup.id }).where(eq(mediaFiles.id, old.fileId))
      await mkdir(path.dirname(path.join(backupDir, old.relPath)), { recursive: true })
      await writeFile(path.join(backupDir, old.relPath), 'audio')

      // The saved album lists the song; its delivered file was placed on a single.
      const saved = await createAlbum({ title: 'Saved Album', mbid: crypto.randomUUID(), tracks: [{ title: 'On The Single' }] })
      await db.insert(likes).values({ userId: fan.id, entityType: 'album', entityId: saved.albumId })
      const single = await cached('On The Single')
      await db.update(mediaFiles).set({ recordingId: saved.tracks[0]!.recordingId }).where(eq(mediaFiles.id, single.fileId))

      const loose = await cached('Nobody Keeps This')
      await updateAcquisitionPolicy({ storageQuotaBytes: 1 })
      expect(await evictCache()).toEqual({ files: 1, bytes: MB })
      expect(await present([old.fileId, single.fileId, loose.fileId])).toEqual(expect.arrayContaining([old.fileId, single.fileId]))
      expect(await present([loose.fileId])).toEqual([])
      expect(await access(path.join(backupDir, old.relPath)).then(() => true, () => false)).toBe(true)
    } finally {
      await rm(backupDir, { recursive: true, force: true })
    }
  })

  it('deletes what a delivery brought that was not asked for, and leaves everything else', async () => {
    const asked = await cached('Asked For', 0)
    const extra = await cached('Bonus Track', 0)
    const importId = newId()
    await db.insert(imports).values({
      id: importId, kind: 'acquisition', source: 'provider:test', status: 'completed', stagingPath: path.join(rootDir, 'staging'), targetRootId: rootId,
    })
    await db.update(mediaFiles).set({ importId }).where(inArray(mediaFiles.id, [asked.fileId, extra.fileId]))
    const other = await cached('Not This Delivery', 0)

    expect(await discardUnrequested({ recordingIds: [asked.recordingId], importId })).toBe(1)
    expect((await present([asked.fileId, extra.fileId, other.fileId])).sort()).toEqual([asked.fileId, other.fileId].sort())
    expect(await onDisk(extra.relPath)).toBe(false)
    expect(await discardUnrequested({ recordingIds: [asked.recordingId], importId })).toBe(0)
  })

  it('keeps an unrequested extra that is already in use, and drops one for a track the server has', async () => {
    const fan = await createUser()
    const asked = await cached('Track One', 0)
    // The provider sent the next track too; it became playable and is now up next.
    const queuedExtra = await cached('Track Two', 0)
    await db.insert(playbackSessions).values({
      userId: fan.id, state: { state: { current: null }, queue: { queue: [{ id: 'a', trackId: queuedExtra.recordingId, albumId: null, durationMs: 1, state: 'ready' }] } },
    })
    // And a file tagged as a track the server already has.
    const owned = await createAlbum({ rootId, owned: true, mbid: crypto.randomUUID(), tracks: [{ title: 'Already Here' }] })
    const planted = await cached('Planted', 0)
    await db.update(mediaFiles).set({ recordingId: owned.tracks[0]!.recordingId }).where(eq(mediaFiles.id, planted.fileId))
    await db.insert(likes).values({ userId: fan.id, entityType: 'recording', entityId: owned.tracks[0]!.recordingId })
    const importId = newId()
    await db.insert(imports).values({ id: importId, kind: 'acquisition', source: 'provider:test', status: 'completed', stagingPath: path.join(rootDir, 'staging'), targetRootId: rootId })
    await db.update(mediaFiles).set({ importId }).where(inArray(mediaFiles.id, [asked.fileId, queuedExtra.fileId, planted.fileId]))

    expect(await discardUnrequested({ recordingIds: [asked.recordingId], importId })).toBe(1)
    expect((await present([asked.fileId, queuedExtra.fileId, planted.fileId])).sort()).toEqual([asked.fileId, queuedExtra.fileId].sort())
    expect(await present([owned.tracks[0]!.fileId!])).toHaveLength(1)
  })

  it('evicts saved and playlist music when keepSavedMusic is off, and respects explicit cache pins when enabled', async () => {
    await db.delete(mediaFiles)
    await db.delete(likes)
    await db.delete(playlistItems)
    await db.delete(playbackSessions)
    await db.delete(cachePins)
    const fan = await createUser()
    const likedTrack = await cached('Saved Track Off')
    await db.insert(likes).values({ userId: fan.id, entityType: 'recording', entityId: likedTrack.recordingId })
    const savedAlbum = await cached('Saved Album Off')
    await db.insert(likes).values({ userId: fan.id, entityType: 'album', entityId: savedAlbum.albumId })
    const playlistTrack = await cached('Playlist Track Off')
    const [unpinnedList] = await db.insert(playlists).values({ id: newId(), ownerId: fan.id, name: 'Unpinned Mix' }).returning()
    await db.insert(playlistItems).values({ id: newId(), playlistId: unpinnedList!.id, position: 0, recordingId: playlistTrack.recordingId })

    const pinnedTrack = await cached('Cache Pinned Track')
    const pinnedAlbum = await cached('Cache Pinned Album')
    const pinnedAlbumViaTrackList = await createAlbum({ title: 'Pinned Compilation', mbid: crypto.randomUUID(), tracks: [{ title: 'On Single' }] })
    const singleForPinnedAlbum = await cached('Single For Pinned Album')
    await db.update(mediaFiles).set({ recordingId: pinnedAlbumViaTrackList.tracks[0]!.recordingId }).where(eq(mediaFiles.id, singleForPinnedAlbum.fileId))
    const pinnedPlaylistTrack = await cached('Cache Pinned Playlist Track')
    const [pinnedList] = await db.insert(playlists).values({ id: newId(), ownerId: fan.id, name: 'Pinned Mix' }).returning()
    await db.insert(playlistItems).values({ id: newId(), playlistId: pinnedList!.id, position: 0, recordingId: pinnedPlaylistTrack.recordingId })

    await db.insert(cachePins).values([
      { userId: fan.id, entityType: 'recording', entityId: pinnedTrack.recordingId },
      { userId: fan.id, entityType: 'album', entityId: pinnedAlbum.albumId },
      { userId: fan.id, entityType: 'album', entityId: pinnedAlbumViaTrackList.albumId },
      { userId: fan.id, entityType: 'playlist', entityId: pinnedList!.id },
    ])

    const recent = await cached('Recent Play Off')
    await createPlay({ userId: fan.id, recordingId: recent.recordingId, minutesAgo: 30 })
    const queued = await cached('Queued Off')
    const entry = (trackId: string) => ({ id: newId(), trackId, albumId: null, durationMs: 1000, state: 'ready' })
    await db.insert(playbackSessions).values({
      userId: fan.id,
      state: { state: { current: null }, queue: { manual: [entry(queued.recordingId)], queue: [], autoplayQueue: [], history: [], playOrder: [], playedInCycle: [] } },
    })

    // With keepSavedMusic off and cachePinsEnabled on: only explicit cache pins, queued and recent plays stay.
    await updateAcquisitionPolicy({ keepSavedMusic: false, cachePinsEnabled: true, storageQuotaBytes: 1 })
    expect(await cacheUsage()).toMatchObject({ cachedFiles: 9, cachedBytes: 9 * MB, pinnedFiles: 6, pinnedBytes: 6 * MB, limitBytes: 1 })
    expect(await evictCache()).toEqual({ files: 3, bytes: 3 * MB })
    expect(await present([likedTrack.fileId, savedAlbum.fileId, playlistTrack.fileId])).toEqual([])
    const kept = [pinnedTrack.fileId, pinnedAlbum.fileId, singleForPinnedAlbum.fileId, pinnedPlaylistTrack.fileId, recent.fileId, queued.fileId]
    expect((await present(kept)).sort()).toEqual(kept.sort())

    // Library saves themselves stay intact, and evicted tracks are no longer 'server'.
    expect(await db.select().from(likes).where(eq(likes.userId, fan.id))).toHaveLength(2)
    expect([...(await trackAvailability([likedTrack.recordingId, savedAlbum.recordingId, playlistTrack.recordingId])).values()])
      .not.toContain('server')

    // Turning cachePinsEnabled off releases the explicit cache pins without deleting their rows.
    await updateAcquisitionPolicy({ keepSavedMusic: false, cachePinsEnabled: false, storageQuotaBytes: 1 })
    expect(await cacheUsage()).toMatchObject({ cachedFiles: 6, cachedBytes: 6 * MB, pinnedFiles: 2, pinnedBytes: 2 * MB })
    expect(await evictCache()).toEqual({ files: 4, bytes: 4 * MB })
    expect((await present(kept)).sort()).toEqual([recent.fileId, queued.fileId].sort())
    expect(await db.select().from(cachePins)).toHaveLength(4)

    // An unrequested extra whose only tie is a save is also discarded when keepSavedMusic is off.
    const asked = await cached('Asked', 0)
    const savedExtra = await cached('Saved Extra', 0)
    await db.insert(likes).values({ userId: fan.id, entityType: 'recording', entityId: savedExtra.recordingId })
    const importId = newId()
    await db.insert(imports).values({ id: importId, kind: 'acquisition', source: 'provider:test', status: 'completed', stagingPath: path.join(rootDir, 'staging'), targetRootId: rootId })
    await db.update(mediaFiles).set({ importId }).where(inArray(mediaFiles.id, [asked.fileId, savedExtra.fileId]))
    expect(await discardUnrequested({ recordingIds: [asked.recordingId], importId })).toBe(1)
    expect(await present([asked.fileId, savedExtra.fileId])).toEqual([asked.fileId])
  })
})

describe('clearing the provider cache', () => {
  useTestDatabase()
  let rootDir = ''
  let rootId = ''

  beforeAll(async () => {
    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-clear-cache-')))
    rootId = (await createLibraryRoot({ path: rootDir, mode: 'managed' })).id
  })
  afterAll(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  const onDisk = (relPath: string) => access(path.join(rootDir, relPath)).then(() => true, () => false)
  const present = async (ids: string[]) => (await db.select({ id: mediaFiles.id }).from(mediaFiles).where(inArray(mediaFiles.id, ids))).map((row) => row.id)

  async function cached(
    title: string,
    source = 'provider:test',
    options: { lossless?: boolean; probeStage?: number; codec?: string; container?: string; channels?: number; minutesAgo?: number } = {},
  ) {
    const lossless = options.lossless ?? true
    const ext = options.container ?? (lossless ? 'flac' : 'mp3')
    const codec = options.codec ?? ext
    const artist = await createArtist({ name: `Artist ${title}` })
    const album = await createAlbum({ title, artist, rootId, owned: true, source, mbid: crypto.randomUUID(), tracks: [{ title }] })
    const track = album.tracks[0]!
    const relPath = `_Fetched/${artist.name}/${title}/01 ${title}.${ext}`
    await db.update(mediaFiles).set({
      relPath, size: MB, addedAt: new Date(Date.now() - (options.minutesAgo ?? 5) * 60_000),
      lossless, container: ext, codec,
      ...(options.channels === undefined ? {} : { channels: options.channels }),
      ...(options.probeStage === undefined ? {} : { probeStage: options.probeStage }),
    }).where(eq(mediaFiles.id, track.fileId!))
    await mkdir(path.dirname(path.join(rootDir, relPath)), { recursive: true })
    await writeFile(path.join(rootDir, relPath), 'audio')
    await writeFile(path.join(rootDir, path.dirname(relPath), 'cover.jpg'), 'image')
    return { albumId: album.albumId, recordingId: track.recordingId, fileId: track.fileId!, relPath }
  }

  it('clears cached files by lossy vs all and pinned options, sparing active playback, imports, unprobed and collection files', async () => {
    const fan = await createUser()
    const [provider] = await db.insert(acquisitionProviders).values({
      id: newId(), name: 'Test', baseUrl: 'http://provider.test', secretEncrypted: 'enc', enabled: true, coverage: 'must_resolve',
    }).returning()

    const lossyLoose = await cached('Lossy Loose', 'provider:test', { lossless: false })
    const lossySaved = await cached('Lossy Saved', 'provider:test', { lossless: false })
    await db.insert(likes).values({ userId: fan.id, entityType: 'recording', entityId: lossySaved.recordingId })
    const lossyPlaying = await cached('Lossy Playing', 'provider:test', { lossless: false })
    const lossyPaused = await cached('Lossy Paused', 'provider:test', { lossless: false })
    const entry = (trackId: string) => ({ id: newId(), trackId, albumId: null, durationMs: 1000, state: 'ready' })
    const otherUser = await createUser()
    await db.insert(playbackSessions).values([
      { userId: fan.id, state: { state: { current: entry(lossyPlaying.recordingId), playing: true }, queue: { queue: [], autoplayQueue: [] } } },
      { userId: otherUser.id, state: { state: { current: entry(lossyPaused.recordingId), playing: false }, queue: { queue: [], autoplayQueue: [] } } },
    ])
    const unprobed = await cached('Unprobed Flac', 'provider:test', { lossless: false, probeStage: 0 })
    const inFlight = await cached('In Flight', 'provider:test', { lossless: false })
    const activeImportId = newId()
    await db.insert(imports).values({
      id: activeImportId, kind: 'acquisition', source: 'provider:test', status: 'processing', stagingPath: path.join(rootDir, 'staging'), targetRootId: rootId,
    })
    await db.update(mediaFiles).set({ importId: activeImportId }).where(eq(mediaFiles.id, inFlight.fileId))

    const flacLoose = await cached('Flac Loose', 'provider:test', { lossless: true })
    const flacSaved = await cached('Flac Saved', 'provider:test', { lossless: true })
    await db.insert(likes).values({ userId: fan.id, entityType: 'album', entityId: flacSaved.albumId })
    const collectionLossy = await cached('Collection Mp3', 'scan', { lossless: false })

    // Cached offers for lossy recordings should be dropped when those files are cleared.
    await db.insert(acquisitionOffers).values([
      { providerId: provider!.id, recordingId: lossyLoose.recordingId, offers: [{ offerId: 'o1', format: 'mp3', lossless: false }] },
      { providerId: provider!.id, recordingId: lossySaved.recordingId, offers: [{ offerId: 'o2', format: 'mp3', lossless: false }] },
      { providerId: provider!.id, recordingId: flacLoose.recordingId, offers: [{ offerId: 'o3', format: 'flac', lossless: true }] },
    ])

    // Unprobed is not counted as lossy; collection is not counted as cache.
    expect(await cacheUsage()).toEqual({
      cachedFiles: 8, cachedBytes: 8 * MB, pinnedFiles: 4, pinnedBytes: 4 * MB,
      lossyFiles: 5, lossyBytes: 5 * MB, lossyPinnedFiles: 3, lossyPinnedBytes: 3 * MB, limitBytes: 0,
    })

    // 1. Lossy only, skip pinned: clears only unpinned settled lossy files (even within arrival grace).
    const step1 = await clearCache({ scope: 'lossy', includePinned: false })
    expect(step1.deletedFiles).toBe(1)
    expect(step1.deletedBytes).toBe(MB)
    expect(await present([lossyLoose.fileId])).toEqual([])
    expect(await onDisk(lossyLoose.relPath)).toBe(false)
    expect(await present([lossySaved.fileId, lossyPlaying.fileId, lossyPaused.fileId, unprobed.fileId, inFlight.fileId, flacLoose.fileId, flacSaved.fileId, collectionLossy.fileId])).toHaveLength(8)
    // Offer for cleared recording dropped; others kept.
    const offersAfter1 = (await db.select({ id: acquisitionOffers.recordingId }).from(acquisitionOffers)).map((row) => row.id)
    expect(offersAfter1.sort()).toEqual([flacLoose.recordingId, lossySaved.recordingId].sort())

    // 2. Lossy only, include pinned: clears saved and paused lossy files, still spares actively playing, unprobed, in-flight, lossless, and collection.
    const step2 = await clearCache({ scope: 'lossy', includePinned: true })
    expect(step2.deletedFiles).toBe(2)
    expect(step2.deletedBytes).toBe(2 * MB)
    expect(await present([lossySaved.fileId, lossyPaused.fileId])).toEqual([])
    expect(await present([lossyPlaying.fileId, unprobed.fileId, inFlight.fileId, flacLoose.fileId, flacSaved.fileId, collectionLossy.fileId])).toHaveLength(6)
    expect((await db.select({ id: acquisitionOffers.recordingId }).from(acquisitionOffers)).map((row) => row.id)).toEqual([flacLoose.recordingId])

    // 3. Everything, skip pinned: clears unpinned lossless and unprobed, keeps saved lossless, actively playing, in-flight, and collection.
    const step3 = await clearCache({ scope: 'all', includePinned: false })
    expect(step3.deletedFiles).toBe(2)
    expect(step3.deletedBytes).toBe(2 * MB)
    expect(await present([flacLoose.fileId, unprobed.fileId])).toEqual([])
    expect(await present([lossyPlaying.fileId, inFlight.fileId, flacSaved.fileId, collectionLossy.fileId])).toHaveLength(4)

    // 4. Everything, include pinned: clears saved lossless too; actively playing, in-flight import and collection stay.
    const step4 = await clearCache({ scope: 'all', includePinned: true })
    expect(step4.deletedFiles).toBe(1)
    expect(step4.deletedBytes).toBe(MB)
    expect(await present([flacSaved.fileId])).toEqual([])
    expect(await present([lossyPlaying.fileId, inFlight.fileId, collectionLossy.fileId])).toHaveLength(3)
    expect(step4.usage).toEqual({
      cachedFiles: 2, cachedBytes: 2 * MB, pinnedFiles: 1, pinnedBytes: MB,
      lossyFiles: 2, lossyBytes: 2 * MB, lossyPinnedFiles: 1, lossyPinnedBytes: MB, limitBytes: 0,
    })
  })

  it('clears saved and unpinned playlist cached files without includePinned when keepSavedMusic is off, while sparing explicit cache pins', async () => {
    await db.delete(mediaFiles)
    await db.delete(likes)
    await db.delete(playlistItems)
    await db.delete(playbackSessions)
    await db.delete(cachePins)
    await updateAcquisitionPolicy({ keepSavedMusic: false, cachePinsEnabled: true })
    try {
      const fan = await createUser()
      const savedLossy = await cached('Saved Mp3', 'provider:test', { lossless: false })
      await db.insert(likes).values({ userId: fan.id, entityType: 'album', entityId: savedLossy.albumId })
      const savedFlac = await cached('Saved Flac', 'provider:test', { lossless: true })
      await db.insert(likes).values({ userId: fan.id, entityType: 'recording', entityId: savedFlac.recordingId })
      const inPlaylist = await cached('Playlist Mp3', 'provider:test', { lossless: false })
      const [playlist] = await db.insert(playlists).values({ id: newId(), ownerId: fan.id, name: 'List' }).returning()
      await db.insert(playlistItems).values({ id: newId(), playlistId: playlist!.id, position: 0, recordingId: inPlaylist.recordingId })
      const pinnedInPlaylist = await cached('Pinned Playlist Mp3', 'provider:test', { lossless: false })
      const [pinnedPlaylist] = await db.insert(playlists).values({ id: newId(), ownerId: fan.id, name: 'Pinned List' }).returning()
      await db.insert(playlistItems).values({ id: newId(), playlistId: pinnedPlaylist!.id, position: 0, recordingId: pinnedInPlaylist.recordingId })
      await db.insert(cachePins).values({ userId: fan.id, entityType: 'playlist', entityId: pinnedPlaylist!.id })

      expect(await cacheUsage()).toMatchObject({
        cachedFiles: 4, pinnedFiles: 1, lossyFiles: 3, lossyPinnedFiles: 1,
      })

      const cleared = await clearCache({ scope: 'all', includePinned: false })
      expect(cleared.deletedFiles).toBe(3)
      expect(await present([savedLossy.fileId, savedFlac.fileId, inPlaylist.fileId, pinnedInPlaylist.fileId])).toEqual([pinnedInPlaylist.fileId])
      expect(await db.select().from(likes).where(eq(likes.userId, fan.id))).toHaveLength(2)
    } finally {
      await updateAcquisitionPolicy({ keepSavedMusic: true, cachePinsEnabled: false })
    }
  })

  it('spares tracks playing or queued in detached_sessions during eviction and clearCache', async () => {
    await db.delete(mediaFiles)
    await db.delete(likes)
    await db.delete(playlistItems)
    await db.delete(playbackSessions)
    await db.delete(detachedSessions)
    await db.delete(cachePins)

    const fan = await createUser()
    const deviceId = 'detached-phone'
    await db.insert(devices).values({ userId: fan.id, id: deviceId, name: 'Detached Phone', kind: 'ios' })

    const detachedPlaying = await cached('Detached Playing', 'provider:test', { lossless: true, minutesAgo: 3 * day })
    const detachedQueued = await cached('Detached Queued', 'provider:test', { lossless: true, minutesAgo: 3 * day })
    const detachedManual = await cached('Detached Manual', 'provider:test', { lossless: true, minutesAgo: 3 * day })
    const unpinned = await cached('Evictable Loose', 'provider:test', { lossless: true, minutesAgo: 3 * day })

    const entry = (trackId: string) => ({ id: newId(), trackId, albumId: null, durationMs: 1000, state: 'ready' })
    await db.insert(detachedSessions).values({
      userId: fan.id,
      deviceId,
      state: {
        state: { current: entry(detachedPlaying.recordingId), playing: true },
        queue: { manual: [entry(detachedManual.recordingId)], queue: [entry(detachedQueued.recordingId)], autoplayQueue: [] },
      },
    })

    // All three detached-session tracks must count as pinned in usage.
    expect(await cacheUsage()).toMatchObject({ cachedFiles: 4, pinnedFiles: 3 })

    // Quota eviction must spare all detached-session tracks and only evict the unpinned file.
    await updateAcquisitionPolicy({ storageQuotaBytes: MB })
    try {
      const evicted = await evictCache()
      expect(evicted.files).toBe(1)
      expect(await present([detachedPlaying.fileId, detachedQueued.fileId, detachedManual.fileId, unpinned.fileId]).then((ids) => ids.sort()))
        .toEqual([detachedPlaying.fileId, detachedQueued.fileId, detachedManual.fileId].sort())
    } finally {
      await updateAcquisitionPolicy({ storageQuotaBytes: 0 })
    }

    // clearCache without includePinned spares all detached-session tracks.
    const clearedUnpinned = await clearCache({ scope: 'all', includePinned: false })
    expect(clearedUnpinned.deletedFiles).toBe(0)
    expect(await present([detachedPlaying.fileId, detachedQueued.fileId, detachedManual.fileId])).toHaveLength(3)

    // clearCache with includePinned still spares the actively playing detached-session track.
    const clearedAll = await clearCache({ scope: 'all', includePinned: true })
    expect(clearedAll.deletedFiles).toBe(2)
    expect(await present([detachedPlaying.fileId, detachedQueued.fileId, detachedManual.fileId])).toEqual([detachedPlaying.fileId])
    expect(await onDisk(detachedPlaying.relPath)).toBe(true)
  })

  it('excludes Dolby Atmos cached files from lossy usage counts and clearCache(scope: lossy)', async () => {
    await db.delete(mediaFiles)
    await db.delete(likes)
    await db.delete(playlistItems)
    await db.delete(playbackSessions)
    await db.delete(detachedSessions)
    await db.delete(cachePins)

    const fan = await createUser()
    const atmosLoose = await cached('Atmos Loose', 'provider:test', { lossless: false, codec: 'eac3', container: 'mp4', channels: 6, probeStage: 1 })
    const atmosSaved = await cached('Atmos Saved', 'provider:test', { lossless: false, codec: 'e-ac-3', container: 'mp4', channels: 6, probeStage: 1 })
    await db.insert(likes).values({ userId: fan.id, entityType: 'recording', entityId: atmosSaved.recordingId })
    const lossyMp3 = await cached('Stereo Mp3', 'provider:test', { lossless: false, codec: 'mp3', container: 'mp3', channels: 2, probeStage: 1 })

    // Dolby Atmos files are cached (and pinned if saved), NOT lossy.
    expect(await cacheUsage()).toEqual({
      cachedFiles: 3, cachedBytes: 3 * MB, pinnedFiles: 1, pinnedBytes: MB,
      lossyFiles: 1, lossyBytes: MB, lossyPinnedFiles: 0, lossyPinnedBytes: 0, limitBytes: 0,
    })

    // Clearing lossy cache (both unpinned and includePinned) must leave both Atmos files intact.
    const clearedLossy = await clearCache({ scope: 'lossy', includePinned: false })
    expect(clearedLossy.deletedFiles).toBe(1)
    expect(await present([atmosLoose.fileId, atmosSaved.fileId, lossyMp3.fileId]).then((ids) => ids.sort()))
      .toEqual([atmosLoose.fileId, atmosSaved.fileId].sort())

    const clearedLossyPinned = await clearCache({ scope: 'lossy', includePinned: true })
    expect(clearedLossyPinned.deletedFiles).toBe(0)
    expect(await present([atmosLoose.fileId, atmosSaved.fileId]).then((ids) => ids.sort()))
      .toEqual([atmosLoose.fileId, atmosSaved.fileId].sort())
    expect(await onDisk(atmosLoose.relPath)).toBe(true)
    expect(await onDisk(atmosSaved.relPath)).toBe(true)

    // Clearing all unpinned cache does clear the unpinned Atmos file.
    const clearedAll = await clearCache({ scope: 'all', includePinned: false })
    expect(clearedAll.deletedFiles).toBe(1)
    expect(await present([atmosLoose.fileId, atmosSaved.fileId])).toEqual([atmosSaved.fileId])
  })

  it('evicts and clears across batch boundaries (>200 files) while sparing pinned and actively playing tracks', async () => {
    await db.delete(mediaFiles)
    await db.delete(likes)
    await db.delete(playlistItems)
    await db.delete(playbackSessions)
    await db.delete(detachedSessions)
    await db.delete(cachePins)

    const fan = await createUser()
    const artist = await createArtist({ name: 'Batch Evict Artist' })
    const album = await createAlbum({
      title: 'Batch Evict Album',
      artist,
      rootId,
      mbid: crypto.randomUUID(),
      tracks: Array.from({ length: 225 }, (_, i) => ({ title: `Batch Track ${i + 1}` })),
    })
    const batchDir = path.join(rootDir, '_Fetched', 'Batch Evict')
    await mkdir(batchDir, { recursive: true })
    const oldBase = Date.now() - 5 * day * 60_000
    const unpinnedFileIds: string[] = []
    const pinnedFileIds: string[] = []
    const rows: (typeof mediaFiles.$inferInsert)[] = []

    for (let i = 0; i < 225; i++) {
      const track = album.tracks[i]!
      const fileId = newId()
      const relPath = `_Fetched/Batch Evict/t_${String(i).padStart(3, '0')}.flac`
      await writeFile(path.join(rootDir, relPath), 'audio')
      rows.push({
        id: fileId, rootId, relPath, size: MB, mtime: new Date(oldBase), addedAt: new Date(oldBase + i * 1000),
        container: 'flac', codec: 'flac', lossless: true, durationMs: 200_000,
        recordingId: track.recordingId, albumId: album.albumId, source: 'provider:test', matchStatus: 'matched', probeStage: 2,
      })
      if (i >= 220) {
        pinnedFileIds.push(fileId)
      } else {
        unpinnedFileIds.push(fileId)
      }
    }
    await db.insert(mediaFiles).values(rows)
    // Pin the last 5 tracks (3 liked, 1 queued, 1 actively playing).
    await db.insert(likes).values(album.tracks.slice(220, 223).map((t) => ({ userId: fan.id, entityType: 'recording' as const, entityId: t.recordingId })))
    const entry = (trackId: string) => ({ id: newId(), trackId, albumId: null, durationMs: 1000, state: 'ready' })
    await db.insert(playbackSessions).values({
      userId: fan.id,
      state: {
        state: { current: entry(album.tracks[224]!.recordingId), playing: true },
        queue: { manual: [], queue: [entry(album.tracks[223]!.recordingId)], autoplayQueue: [] },
      },
    })

    // 225 MB against 20 MB quota -> target 18 MB -> must evict exactly 207 oldest unpinned files
    // (crossing the 200-file batch boundary), leaving 13 newest unpinned + 5 pinned = 18 MB.
    await updateAcquisitionPolicy({ storageQuotaBytes: 20 * MB, keepSavedMusic: true, cachePinsEnabled: false })
    try {
      const evicted = await evictCache()
      expect(evicted).toEqual({ files: 207, bytes: 207 * MB })
      expect(await present(unpinnedFileIds.slice(0, 207))).toEqual([])
      expect(await present(unpinnedFileIds.slice(207))).toHaveLength(13)
      expect(await present(pinnedFileIds)).toHaveLength(5)
    } finally {
      await updateAcquisitionPolicy({ storageQuotaBytes: 0, keepSavedMusic: true, cachePinsEnabled: false })
    }

    // clearCache with includePinned clears the remaining 13 unpinned + 4 non-playing pinned,
    // while still sparing the actively playing track.
    const cleared = await clearCache({ scope: 'all', includePinned: true })
    expect(cleared.deletedFiles).toBe(17)
    expect(await present(pinnedFileIds)).toEqual([pinnedFileIds[4]!])
  })
})
