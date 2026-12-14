import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, acquisitionProviders, mediaFiles } from '../../database/schema.js'
import { startJobs } from '../../jobs/index.js'
import { updateServerSettings } from '../../lib/settings.js'
import { createHolding, createHoldingProvider } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { subsonicClient, type SubsonicClient } from '../../test/subsonic-client.js'
import { updateAcquisitionPolicy } from '../acquisition/policy.js'
import { invalidateProviders } from '../acquisition/providers.js'
import { resetResolveQueue } from '../acquisition/resolve.js'
import { createAppPassword } from '../auth/service.js'
import { insertRoot } from '../library/roots.js'

/**
 * What a provider holds for the collection, as Subsonic apps see it: listed with the files
 * on disk while streams may wait for a fetch (`subsonicOnDemand`), for a member who may not
 * have music fetched, and left out while they may not.
 */
describe('Subsonic and provider holdings', () => {
  useTestDatabase()
  let app: FastifyInstance
  let client: SubsonicClient
  let userId = ''
  let provider: { id: string; rootId: string }
  let held: Awaited<ReturnType<typeof createAlbum>>
  let mixed: Awaited<ReturnType<typeof createAlbum>>
  let holdingId = ''
  let cacheDir = ''

  beforeAll(async () => {
    await startJobs({ work: false })
    await updateServerSettings({ musicBrainzEnabled: false, deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false })
    cacheDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-subsonic-holdings-')))
    const cache = await insertRoot({ name: 'Cache', path: cacheDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: cache.id })
    provider = await createHoldingProvider()
    invalidateProviders()
    app = await buildApp()
    const user = await createUser({ canAcquire: false, settings: { libraryIncludesServerMusic: true } })
    userId = user.id
    const { secret } = await createAppPassword(user.id, 'holdings client')
    client = subsonicClient(app, { username: user.username, secret: secret! })

    await createAlbum({ title: 'On Disk', owned: [0], tracks: [{ title: 'Here', durationMs: 10_000 }] })
    held = await createAlbum({ title: 'Kept Elsewhere', tracks: [{ title: 'Far One', durationMs: 20_000 }, { title: 'Far Two', durationMs: 30_000 }] })
    mixed = await createAlbum({ title: 'Half And Half', owned: [0], tracks: [{ title: 'Near', durationMs: 10_000 }, { title: 'Away', durationMs: 15_000 }] })
    holdingId = await createHolding({ provider, recordingId: held.tracks[0]!.recordingId, albumId: held.albumId, relPath: 'Kept Elsewhere/01 Far One.flac', durationMs: 20_000 })
    await createHolding({ provider, recordingId: held.tracks[1]!.recordingId, albumId: held.albumId, relPath: 'Kept Elsewhere/02 Far Two.flac', durationMs: 30_000 })
    await createHolding({ provider, recordingId: mixed.tracks[1]!.recordingId, albumId: mixed.albumId, relPath: 'Half And Half/02 Away.flac', durationMs: 15_000 })
  })
  afterAll(async () => {
    resetResolveQueue()
    await app.close()
    await rm(cacheDir, { recursive: true, force: true })
  })

  const albumTitles = async () => ((await client.call('getAlbumList2', { type: 'alphabeticalByName', size: 500 })).albumList2.album ?? []).map((album: { name: string }) => album.name)
  const songTitles = async (query: string) => ((await client.call('search3', { query, songCount: 50, albumCount: 0, artistCount: 0 })).searchResult3.song ?? []).map((song: { title: string }) => song.title)

  it('leaves holdings out while streams may not wait for a fetch', async () => {
    await updateAcquisitionPolicy({ subsonicOnDemand: false })
    expect(await albumTitles()).toEqual(['Half And Half', 'On Disk'])
    expect((await client.call('getAlbum', { id: `al-${mixed.albumId}` })).album).toMatchObject({ songCount: 1, song: [{ title: 'Near' }] })
    expect(await client.error('getAlbum', { id: `al-${held.albumId}` })).toBe(70)
    expect(await client.error('getSong', { id: `tr-${held.tracks[0]!.recordingId}` })).toBe(70)
    expect(await songTitles('Far')).toEqual([])
    expect(await client.error('stream', { id: `tr-${held.tracks[0]!.recordingId}` })).toBe(70)
    expect(await client.error('getLyricsBySongId', { id: `tr-${held.tracks[0]!.recordingId}` })).toBe(70)
    expect(await db.select().from(acquisitionJobs)).toEqual([])
  })

  it('lists holdings with the files on disk once streams may wait, for a member who may not fetch', async () => {
    await updateAcquisitionPolicy({ subsonicOnDemand: true, subsonicStreamWaitSeconds: 5 })
    expect(await albumTitles()).toEqual(['Half And Half', 'Kept Elsewhere', 'On Disk'])

    const album = (await client.call('getAlbum', { id: `al-${held.albumId}` })).album
    expect(album).toMatchObject({ name: 'Kept Elsewhere', songCount: 2, duration: 50, song: [{ title: 'Far One' }, { title: 'Far Two' }] })
    // Described from what the provider listed: there is no file here.
    expect(album.song[0]).toMatchObject({
      id: `tr-${held.tracks[0]!.recordingId}`, path: 'Kept Elsewhere/01 Far One.flac', suffix: 'flac', contentType: 'audio/flac', size: 1_000_000, duration: 20,
    })
    expect((await client.call('getAlbum', { id: `al-${mixed.albumId}` })).album).toMatchObject({ songCount: 2, song: [{ title: 'Near' }, { title: 'Away' }] })
    expect((await client.call('getSong', { id: `tr-${held.tracks[1]!.recordingId}` })).song).toMatchObject({ title: 'Far Two', album: 'Kept Elsewhere' })
    expect((await songTitles('Far')).toSorted()).toEqual(['Far One', 'Far Two'])
    // Metadata of a song with no file here, for a member who may not fetch: it is a holding.
    expect((await client.call('getLyricsBySongId', { id: `tr-${held.tracks[0]!.recordingId}` })).lyricsList).toEqual({ structuredLyrics: [] })
    expect((await client.call('getMusicDirectory', { id: `al-${held.albumId}` })).directory.child).toEqual(album.song)
    const artists = (await client.call('getArtists')).artists.index.flatMap((index: { artist: { id: string; albumCount: number }[] }) => index.artist)
    expect(artists.find((artist: { id: string }) => artist.id === `ar-${held.artist.id}`)).toMatchObject({ albumCount: 1 })
    const random = (await client.call('getRandomSongs', { size: 500 }, { varies: true })).randomSongs.song.map((song: { title: string }) => song.title)
    expect(random.toSorted()).toEqual(['Away', 'Far One', 'Far Two', 'Here', 'Near'])
  })

  it('describes a song on the album asked for by its holding there, not by a file on another album', async () => {
    const compilation = await createAlbum({ title: 'Greatest Hits', owned: [0], tracks: [{ title: 'Shared', durationMs: 12_000 }] })
    const original = await createAlbum({ title: 'Original', tracks: [{ title: 'Opener', durationMs: 11_000 }] })
    const shared = compilation.tracks[0]!.recordingId
    const holding = await createHolding({ provider, recordingId: shared, albumId: original.albumId, relPath: 'Original/02 Shared.flac', durationMs: 12_000 })
    try {
      const songs = (await client.call('getAlbum', { id: `al-${original.albumId}` })).album.song as { id: string; album: string; albumId: string; parent: string; path: string }[]
      expect(songs.find((song) => song.id === `tr-${shared}`)).toMatchObject({
        album: 'Original', albumId: `al-${original.albumId}`, parent: `al-${original.albumId}`, path: 'Original/02 Shared.flac',
      })
      // Asked for with no album, the file on disk describes it.
      expect((await client.call('getSong', { id: `tr-${shared}` })).song).toMatchObject({ album: 'Greatest Hits', albumId: `al-${compilation.albumId}` })
    } finally {
      await db.delete(mediaFiles).where(inArray(mediaFiles.id, [holding, compilation.tracks[0]!.fileId!]))
    }
  })

  it('never shows the stand-in root of a provider as a music folder', async () => {
    const folders = (await client.call('getMusicFolders')).musicFolders.musicFolder ?? []
    expect(folders.map((folder: { name: string }) => folder.name)).not.toContain('Archive')
  })

  it('has a stream of a holding wait for its fetch, whoever asks', async () => {
    // Nothing answers at the provider's address and no worker runs here: the wait ends, which is not "no such song".
    expect(await client.error('stream', { id: `tr-${held.tracks[0]!.recordingId}` })).toBe(0)
    const [job] = await db.select().from(acquisitionJobs)
    expect(job).toMatchObject({ requestedBy: userId, recordingId: held.tracks[0]!.recordingId, holdingFileId: holdingId, providerId: provider.id })
  }, 30_000)

  it('leaves them out again when the option is off or the provider is', async () => {
    await db.update(acquisitionProviders).set({ includeInCollection: false }).where(eq(acquisitionProviders.id, provider.id))
    invalidateProviders()
    expect(await albumTitles()).toEqual(['Half And Half', 'On Disk'])
    expect(await client.error('getSong', { id: `tr-${held.tracks[0]!.recordingId}` })).toBe(70)
    await db.update(acquisitionProviders).set({ includeInCollection: true, enabled: false }).where(eq(acquisitionProviders.id, provider.id))
    invalidateProviders()
    expect(await albumTitles()).toEqual(['Half And Half', 'On Disk'])
  })
})
