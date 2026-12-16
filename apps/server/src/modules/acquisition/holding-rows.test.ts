import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AlbumDetail } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import { albums, mediaFiles, recordings, releases, releaseTracks } from '../../database/schema.js'
import { startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { buildApp } from '../../app.js'
import { signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { createFile, createHolding, createHoldingProvider } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createLibraryRoot, createUser } from '../../test/factories.js'
import { listLibraryAlbums, listLibraryArtists, listLibraryTracks } from '../catalog/library.js'
import { syncAlbumDetail, syncAlbumDetails } from '../catalog/pages.js'
import { albumSummaries, trackSummaries } from '../catalog/summaries.js'
import { albumVersions } from '../catalog/versions.js'
import { analyzeFile } from '../library/analyze.js'
import { listDuplicates } from '../library/duplicates.js'
import { groupKeyFor } from '../library/grouping.js'
import { ingestGroup } from '../library/ingest.js'
import { listFileHealth } from '../library/health.js'
import { probeFile } from '../library/probe.js'
import { stopProgress } from '../library/progress.js'
import { insertRoot } from '../library/roots.js'
import { purgeMissing, scanRoot } from '../library/scan.js'
import { sweep as enrichmentSweep } from '../enrichment/sweep.js'
import { groupFiles } from '../matching/match.js'
import { searchLibrary } from '../search/library.js'
import { selectFile } from '../streaming/select.js'
import { invalidateProviders } from './providers.js'

/**
 * Holdings as rows: `media_files` with `source = 'holding:<provider>'` and `missing_since`
 * always set. These are the guards that keep the rest of the server from destroying them or
 * mistaking them for files on disk; the rows are inserted by hand.
 */
describe('holding rows', () => {
  useTestDatabase()
  let scratch = ''

  beforeAll(async () => {
    scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-holding-rows-')))
    await startJobs({ work: false })
  })
  afterAll(async () => {
    await stopJobs()
    await stopProgress()
    await rm(scratch, { recursive: true, force: true })
  })

  const row = async (id: string) => (await db.select().from(mediaFiles).where(eq(mediaFiles.id, id)))[0]

  it('is never present: the database refuses a holding without missing_since', async () => {
    const provider = await createHoldingProvider()
    const album = await createAlbum()
    const id = await createHolding({ provider, recordingId: album.tracks[0]!.recordingId, albumId: album.albumId })
    expect(await row(id)).toMatchObject({ remote: true, collected: true, cached: false })
    await expect(db.update(mediaFiles).set({ missingSince: null }).where(eq(mediaFiles.id, id))).rejects.toThrow()
    expect((await row(id))!.missingSince).not.toBeNull()
  })

  it('survives the purge of files missing past the grace period', async () => {
    const provider = await createHoldingProvider()
    const album = await createAlbum({ owned: true })
    const longAgo = new Date(Date.now() - 400 * 24 * 60 * 60_000)
    const holding = await createHolding({ provider, recordingId: album.tracks[0]!.recordingId, albumId: album.albumId, missingSince: longAgo })
    const lost = album.tracks[1]!.fileId!
    await db.update(mediaFiles).set({ missingSince: longAgo }).where(eq(mediaFiles.id, lost))
    await updateServerSettings({ missingFileGraceDays: 1 })

    expect(await purgeMissing()).toBe(1)
    expect(await row(lost)).toBeUndefined()
    expect(await row(holding)).toMatchObject({ id: holding, remote: true })
  })

  it('is never adopted by a file with the same audio: move detection leaves it alone', async () => {
    const library = path.join(scratch, 'moves')
    const file = await makeTone(library, { path: 'Mira Vale/Blue Hour/01 Night Swimming.flac', tags: { title: 'Night Swimming', artist: 'Mira Vale', album: 'Blue Hour' }, durationSec: 1 })
    const rootId = (await insertRoot({ name: 'Moves', path: library, mode: 'read_only', watch: false })).id
    await scanRoot({ rootId })
    const [delivered] = await db.select().from(mediaFiles).where(eq(mediaFiles.rootId, rootId))
    await probeFile({ fileId: delivered!.id })
    await analyzeFile({ fileId: delivered!.id })
    const hash = (await row(delivered!.id))!.audioHash!
    expect(hash).toBeTruthy()
    expect(file).toContain('Night Swimming')

    // The worst case: a holding that somehow carries the hash of the audio that then arrives.
    const provider = await createHoldingProvider()
    const album = await createAlbum()
    const holding = await createHolding({ provider, recordingId: album.tracks[0]!.recordingId, albumId: album.albumId, audioHash: hash, relPath: 'Blue Hour/01 Night Swimming.flac' })
    const before = await row(holding)
    await db.update(mediaFiles).set({ probeStage: 1, audioHash: null }).where(eq(mediaFiles.id, delivered!.id))
    await analyzeFile({ fileId: delivered!.id })

    expect(await row(delivered!.id)).toMatchObject({ id: delivered!.id, rootId, audioHash: hash, probeStage: 2, missingSince: null })
    const after = await row(holding)
    expect(after).toMatchObject({ id: holding, rootId: provider.rootId, relPath: before!.relPath, source: `holding:${provider.id}`, recordingId: before!.recordingId })
    expect(after!.missingSince).not.toBeNull()
  })

  it('is left alone by a scan, and is nothing a stream, a duplicate check or a health check sees', async () => {
    const provider = await createHoldingProvider()
    const album = await createAlbum({ owned: [0] })
    const recordingId = album.tracks[1]!.recordingId
    const holding = await createHolding({ provider, recordingId, albumId: album.albumId })
    // A second holding of a recording that also has a file: not a duplicate of it.
    await createHolding({ provider, recordingId: album.tracks[0]!.recordingId, albumId: album.albumId })

    expect(await scanRoot({ rootId: provider.rootId })).toBeNull()
    expect(await row(holding)).toMatchObject({ remote: true })
    expect(await selectFile(recordingId, { quality: 'original' })).toBeNull()
    expect((await listDuplicates('recordings')).items).toEqual([])
    const health = await listFileHealth()
    expect(health.items.map((item) => item.id)).not.toContain(holding)
    // Asked for by its id, it is not looked for on disk: its stand-in root is no folder.
    const app = await buildApp()
    try {
      const { headers } = await signIn()
      const response = await app.inject({ url: `/api/v1/stream/${holding}`, headers })
      expect(response.statusCode).toBe(404)
      expect(response.json()).toMatchObject({ error: { code: 'not_available' } })
    } finally {
      await app.close()
    }
  })

  it('is in the collection for a user who includes it and for the server, and for nobody else', async () => {
    const provider = await createHoldingProvider()
    const album = await createAlbum({ title: 'Held Entirely' })
    for (const track of album.tracks) await createHolding({ provider, recordingId: track.recordingId, albumId: album.albumId })
    const included = await createUser({ settings: { libraryIncludesServerMusic: true } })
    const other = await createUser()
    const query = { sort: 'title' as const, limit: 50 }

    for (const members of [included.id, null]) {
      expect((await listLibraryAlbums(members, query)).items.map((item) => item.id)).toContain(album.albumId)
      expect((await listLibraryTracks(members, query, included.id)).items.map((item) => item.id)).toEqual(expect.arrayContaining(album.tracks.map((track) => track.recordingId)))
      expect((await listLibraryArtists(members, { limit: 50 }, included.id)).items.map((item) => item.id)).toContain(album.artist.id)
    }
    expect((await listLibraryAlbums(other.id, query)).items).toEqual([])
    expect((await listLibraryTracks(other.id, query)).items).toEqual([])

    const [summary] = await trackSummaries(included.id, [{ id: album.tracks[0]!.recordingId }])
    expect(summary).toMatchObject({ inLibrary: true })
    expect(summary!.availability).not.toBe('server')
    const [outside] = await trackSummaries(other.id, [{ id: album.tracks[0]!.recordingId }])
    expect(outside).toMatchObject({ inLibrary: false })
    expect((await albumSummaries([album.albumId]))[0]).toMatchObject({ id: album.albumId })
  })

  it('lists a held edition as a version, and its tracks on the album page and in sync alike', async () => {
    const provider = await createHoldingProvider()
    invalidateProviders()
    const { id: userId } = await createUser()
    const recordingsOf = (detail: AlbumDetail) => detail.discs.flatMap((disc) => disc.tracks.map((track) => track.id))

    // A track a holding of the shown edition has that its release does not list.
    const plain = await createAlbum({ tracks: [{ title: 'Listed' }] })
    const extra = (await createAlbum({ tracks: [{ title: 'Unlisted' }] })).tracks[0]!.recordingId
    await createHolding({ provider, recordingId: plain.tracks[0]!.recordingId, albumId: plain.albumId })
    await createHolding({ provider, recordingId: extra, albumId: plain.albumId })
    const page = await syncAlbumDetail(userId, plain.albumId)
    expect(recordingsOf(page)).toEqual([plain.tracks[0]!.recordingId, extra])
    expect(recordingsOf((await syncAlbumDetails(userId, [plain.albumId]))[0]!)).toEqual(recordingsOf(page))

    // Holdings of a deluxe edition that is not the album's display release.
    const album = await createAlbum({ tracks: [{ title: 'One' }, { title: 'Two' }] })
    const bonus = (await createAlbum({ tracks: [{ title: 'Bonus' }] })).tracks[0]!.recordingId
    const deluxe = newId()
    await db.insert(releases).values({ id: deluxe, albumId: album.albumId, title: 'Deluxe', mbid: '7a1d2c3e-0000-4000-8000-0000000000d1', trackCount: 3, detailLevel: 2 })
    for (const [index, recordingId] of [...album.tracks.map((track) => track.recordingId), bonus].entries()) {
      await db.insert(releaseTracks).values({ id: newId(), releaseId: deluxe, position: index + 1, recordingId, title: `Track ${index + 1}` })
      const fileId = await createHolding({ provider, recordingId, albumId: album.albumId })
      await db.update(mediaFiles).set({ releaseId: deluxe }).where(eq(mediaFiles.id, fileId))
    }
    expect((await albumVersions(album.albumId)).versions.map((version) => version.id)).toEqual([expect.stringMatching(new RegExp(`^${deluxe}:`))])
    const deluxePage = await syncAlbumDetail(userId, album.albumId)
    expect(recordingsOf(deluxePage)).toEqual([...album.tracks.map((track) => track.recordingId), bonus])
    expect(recordingsOf((await syncAlbumDetails(userId, [album.albumId]))[0]!)).toEqual(recordingsOf(deluxePage))
  })

  it('counts as tracks and albums of the library, not as files, bytes or missing', async () => {
    await db.execute(sql`delete from media_files`)
    const provider = await createHoldingProvider()
    const root = await createLibraryRoot()
    const album = await createAlbum({ owned: [0], rootId: root.id })
    await createHolding({ provider, recordingId: album.tracks[1]!.recordingId, albumId: album.albumId })
    const held = await createAlbum()
    await createHolding({ provider, recordingId: held.tracks[0]!.recordingId, albumId: held.albumId })
    // Cache stays out, as before.
    await createFile({ rootId: root.id, recordingId: held.tracks[1]!.recordingId, albumId: held.albumId, source: 'provider:someone' })

    const app = await buildApp()
    try {
      const { headers } = await signIn({ role: 'admin' })
      const stats = (await app.inject({ method: 'GET', url: '/api/v1/admin/library/stats', headers })).json()
      expect(stats).toMatchObject({ files: 1, bytes: 1_000_000, tracks: 3, albums: 2, missing: 0, remote: 2 })
      // Identification is of the files it counts, which is what the admin page divides by.
      expect(stats.matched + stats.unmatched + stats.inReview + stats.pending).toBe(stats.files)
    } finally {
      await app.close()
    }
  })

  it('is ingested, grouped and listed from its tags alone, without a file to open', async () => {
    const provider = await createHoldingProvider()
    const tags = (track: number, title: string) => ({ title, artist: 'Ines Vargas', albumArtist: 'Ines Vargas', album: 'Paper Lanterns', track, disc: 1, year: 2019 })
    const ids: string[] = []
    for (const [index, title] of ['Lantern Light', 'Slow River'].entries()) {
      const relPath = `Ines Vargas/Paper Lanterns/0${index + 1} ${title}.flac`
      const id = await createHolding({ provider, relPath, durationMs: 200_000 + index })
      await db.update(mediaFiles).set({ tags: tags(index + 1, title), groupKey: groupKeyFor(provider.rootId, relPath, tags(index + 1, title)), tagVersion: 1 }).where(eq(mediaFiles.id, id))
      ids.push(id)
    }
    const groupKey = (await row(ids[0]!))!.groupKey!
    await ingestGroup({ rootId: provider.rootId, groupKey })

    const rows = await Promise.all(ids.map(row))
    const albumId = rows[0]!.albumId!
    expect(albumId).toBeTruthy()
    expect(rows.every((file) => file!.albumId === albumId && file!.recordingId && file!.releaseTrackId && file!.remote)).toBe(true)
    expect((await db.select().from(albums).where(eq(albums.id, albumId)))[0]).toMatchObject({ title: 'Paper Lanterns', artistCredit: 'Ines Vargas' })
    expect((await db.select().from(recordings).where(eq(recordings.id, rows[1]!.recordingId!)))[0]).toMatchObject({ title: 'Slow River' })
    // Matching sees the group; the lyrics sweep sees its recordings.
    expect((await groupFiles(db, provider.rootId, groupKey, true)).map((file) => file.id)).toEqual(ids)
    await enrichmentSweep()

    expect((await listLibraryAlbums(null, { sort: 'title', limit: 50 })).items.map((item) => item.id)).toContain(albumId)
    const viewer = await createUser({ settings: { libraryIncludesServerMusic: true } })
    const tracks = await listLibraryTracks(viewer.id, { sort: 'recent', limit: 50 })
    expect(tracks.items.map((item) => item.title)).toEqual(expect.arrayContaining(['Lantern Light', 'Slow River']))
    const byYear = await listLibraryTracks(viewer.id, { sort: 'year', limit: 50 })
    expect(byYear.items.map((item) => item.title)).toEqual(expect.arrayContaining(['Lantern Light', 'Slow River']))
    for (const scope of ['library', 'server'] as const) {
      expect((await searchLibrary(viewer.id, 'paper lanterns', 10, { scope })).albums).toContain(albumId)
      expect((await searchLibrary(viewer.id, 'slow river', 10, { scope })).tracks).toContain(rows[1]!.recordingId)
    }

    // Ingesting again changes nothing, and a second run never reads a folder that is not there.
    await ingestGroup({ rootId: provider.rootId, groupKey })
    expect((await row(ids[0]!))!.albumId).toBe(albumId)
  })
})
