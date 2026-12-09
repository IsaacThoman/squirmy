import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { asc, eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db, type Transaction } from '../../database/client.js'
import { lyrics, mediaFiles, recordingArtists, recordings, releaseTracks } from '../../database/schema.js'
import { startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createLibraryRoot, createUser } from '../../test/factories.js'
import { subsonicClient } from '../../test/subsonic-client.js'
import { createAppPassword } from '../auth/service.js'
import { ingestGroup } from './ingest.js'
import { readFileLyrics, storeLyrics } from './lyrics.js'
import { stopProgress } from './progress.js'

vi.mock('./lyrics.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lyrics.js')>()
  return { ...actual, readFileLyrics: vi.fn<typeof actual.readFileLyrics>(async () => null), storeLyrics: vi.fn(actual.storeLyrics) }
})

type FileInput = Pick<typeof mediaFiles.$inferInsert, 'relPath' | 'tags' | 'durationMs'>

describe('ingest batches', () => {
  useTestDatabase()
  let directory: string
  let rootId: string

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'squirmy-ingest-batches-'))
    rootId = (await createLibraryRoot({ path: directory })).id
    await startJobs({ work: false })
  })
  afterEach(() => {
    vi.mocked(readFileLyrics).mockReset()
    vi.mocked(storeLyrics).mockClear()
  })
  afterAll(async () => {
    await stopJobs()
    await stopProgress()
    await rm(directory, { recursive: true, force: true })
  })

  const ingest = (groupKey: string) => ingestGroup({ rootId, groupKey })
  const filesIn = (groupKey: string) => db.select().from(mediaFiles)
    .where(eq(mediaFiles.groupKey, groupKey)).orderBy(asc(mediaFiles.relPath))

  async function seed(groupKey: string, files: FileInput[]) {
    await db.insert(mediaFiles).values(files.map(({ relPath, tags, ...rest }) => ({
      id: newId(), rootId, groupKey, size: 100, mtime: new Date(), probeStage: 1, container: 'flac', codec: 'flac',
      relPath: `${groupKey}/${relPath}`, tags: { album: groupKey, albumArtist: 'Test Artist', ...tags }, ...rest,
    })))
  }

  // Run a second writer once the ingest transaction is blocked on a known lock.
  async function whileIngestWaits<T>(groupKey: string, lock: string, change: (tx: Transaction) => Promise<T>) {
    let running: Promise<void> | undefined
    try {
      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lock}))`)
        running = ingest(groupKey)
        void running.catch(() => {})
        await vi.waitFor(async () => {
          const [row] = await tx.execute<{ waiting: boolean }>(sql`
            select exists (
              select 1 from pg_locks
              where locktype = 'advisory' and not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
            ) as waiting`)
          expect(row?.waiting).toBe(true)
        }, { timeout: 5_000 })
        return change(tx)
      })
      await running
      return result
    } finally {
      await running?.catch(() => {})
    }
  }

  it('creates and refreshes all catalog links for a 10,001-track group', async () => {
    const group = 'Large group'
    const count = 10_001
    await db.execute(sql`
      insert into media_files (id, root_id, group_key, size, mtime, probe_stage, container, codec, rel_path, tags, duration_ms)
      select gen_random_uuid(), ${rootId}, ${group}, 100, now(), 1, 'flac', 'flac',
        ${group} || '/' || n || '.flac',
        jsonb_build_object('album', ${group}::text, 'albumArtist', 'Batch Band', 'artist', 'Batch Band feat. Guest',
          'title', 'Song ' || n, 'track', n), 1000
      from generate_series(1, ${count}) as n`)

    const linked = async (durationMs: number) => (await db.execute<{ files: number; credits: number }>(sql`
      select count(*)::int as files, sum((select count(*) from recording_artists ra where ra.recording_id = r.id))::int as credits
      from media_files f join release_tracks rt on rt.id = f.release_track_id and rt.release_id = f.release_id
      join recordings r on r.id = f.recording_id and r.id = rt.recording_id
      where f.group_key = ${group} and f.album_id is not null and f.match_source = 'tags' and rt.duration_ms = ${durationMs}`))[0]

    await ingest(group)
    expect(await linked(1_000)).toEqual({ files: count, credits: count * 2 })

    await db.update(mediaFiles).set({ durationMs: 1_100 }).where(eq(mediaFiles.groupKey, group))
    await ingest(group)
    expect(await linked(1_100)).toEqual({ files: count, credits: count * 2 })
  })

  it('keeps the last copy’s release-track metadata on every ingest', async () => {
    const group = 'Duplicate tracks'
    const mbTrackId = newId()
    await seed(group, [
      { relPath: '01 first.flac', durationMs: 1_000, tags: { title: 'Signal', artist: 'First Artist', track: 1 } },
      { relPath: '02 last.flac', durationMs: 1_010, tags: { title: 'SIGNAL', artist: 'Last Artist', track: 1, mbTrackId } },
    ])

    await ingest(group)
    const [first, last] = await filesIn(group)
    expect(first?.releaseTrackId).toBeTruthy()
    expect(last?.releaseTrackId).toBe(first?.releaseTrackId)
    const stored = () => db.select({ title: releaseTracks.title, artistCredit: releaseTracks.artistCredit, durationMs: releaseTracks.durationMs,
      mbid: releaseTracks.mbid, xmin: sql<string>`xmin::text` }).from(releaseTracks).where(eq(releaseTracks.id, first!.releaseTrackId!))
    const initial = await stored()
    expect(initial).toEqual([{ title: 'SIGNAL', artistCredit: 'Last Artist', durationMs: 1_010, mbid: mbTrackId, xmin: expect.any(String) }])
    await ingest(group)
    await ingest(group)
    expect(await stored()).toEqual(initial)
  })

  it('bounds concurrent reads and stores only the last copy with lyrics', async () => {
    const group = 'Lyric copies'
    const count = 24
    await seed(group, Array.from({ length: count }, (_, i) => ({
      relPath: `${String(i).padStart(2, '0')}.flac`, tags: { title: 'Same Song', track: 1, hasLyrics: true },
    })))

    let active = 0
    let peak = 0
    let releaseFirst!: () => void
    const firstMayFinish = new Promise<void>((resolve) => { releaseFirst = resolve })
    const winner = { source: 'sidecar', plain: 'Last', synced: '[00:02.00]Last', translation: '[00:02.00]Translation' } as const
    vi.mocked(readFileLyrics).mockImplementation(async (file) => {
      peak = Math.max(peak, ++active)
      try {
        const name = path.basename(file)
        if (name === '00.flac') {
          await firstMayFinish
          await delay(25)
          return { source: 'embedded', plain: 'First', synced: null }
        }
        await delay(1)
        if (name === '01.flac') {
          releaseFirst()
          return winner
        }
        return null
      } finally {
        active--
      }
    })

    await ingest(group)
    expect(readFileLyrics).toHaveBeenCalledTimes(count)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(6)
    const [file] = await filesIn(group)
    expect(storeLyrics).toHaveBeenCalledExactlyOnceWith(file?.recordingId, winner)
    const [stored] = await db.select().from(lyrics).where(eq(lyrics.recordingId, file!.recordingId!))
    expect(stored).toMatchObject(winner)
  })

  it('links new and existing release tracks to the committed winner of an MBID conflict', async () => {
    const group = 'MBID conflict'
    const mbid = newId()
    const winner = newId()
    const artist = await createArtist({ name: 'Canonical Artist' })
    await seed(group, [{ relPath: '01.flac', tags: { title: 'Tagged conflict', track: 1 } }])
    await ingest(group)
    const [initial] = await filesIn(group)
    await db.update(mediaFiles).set({ tags: { ...initial!.tags, mbRecordingId: mbid } }).where(eq(mediaFiles.id, initial!.id))
    await seed(group, [
      { relPath: '02.flac', tags: { title: 'Same recording', track: 2, mbRecordingId: mbid } },
      { relPath: '03.flac', tags: { title: 'Local recording', track: 3 } },
    ])
    await db.execute(sql`
      create function pause_tagged_recording() returns trigger language plpgsql as $$
      begin
        perform pg_advisory_xact_lock(hashtext('ingest-test-mbid'));
        return new;
      end
      $$`)
    await db.execute(sql`
      create trigger pause_tagged_recording before insert on recordings for each row
      when (new.title = 'Tagged conflict') execute function pause_tagged_recording()`)

    await whileIngestWaits(group, 'ingest-test-mbid', async (tx) => {
      await tx.insert(recordings).values({
        id: winner, mbid, title: 'Canonical Song', titleKey: 'canonical song', matchKey: 'canonical artist|canonical song',
        artistCredit: artist.name, primaryArtistId: artist.id,
      })
      await tx.insert(recordingArtists).values({ recordingId: winner, artistId: artist.id, position: 0, creditedName: artist.name })
    })

    const files = await filesIn(group)
    expect(files.slice(0, 2).map((file) => file.recordingId)).toEqual([winner, winner])
    expect(files[0]?.releaseTrackId).toBe(initial?.releaseTrackId)
    const tracks = await db.select().from(releaseTracks).where(eq(releaseTracks.releaseId, files[0]!.releaseId!)).orderBy(asc(releaseTracks.position))
    expect(tracks.map((track) => [track.id, track.recordingId])).toEqual(files.map((file) => [file.releaseTrackId, file.recordingId]))
    const [recording] = await db.select().from(recordings).where(eq(recordings.mbid, mbid))
    expect(recording).toMatchObject({ id: winner, title: 'Canonical Song', artistCredit: artist.name })
    const credits = await db.select().from(recordingArtists).where(eq(recordingArtists.recordingId, winner))
    expect(credits.map((credit) => credit.artistId)).toEqual([artist.id])
    expect(await db.select().from(recordingArtists).where(eq(recordingArtists.recordingId, files[2]!.recordingId!))).toHaveLength(1)
  })

  it('advances the Subsonic index token when an older ingest transaction links files', async () => {
    const group = 'New album for index'
    const artist = 'New Index Artist'
    await seed(group, [{ relPath: '01.flac', tags: { albumArtist: artist, artist, title: 'New Song', track: 1 } }])
    const other = await createAlbum({ rootId, owned: true, tracks: [{ title: 'Existing Song' }] })
    const user = await createUser({ settings: { libraryIncludesServerMusic: true } })
    const { secret } = await createAppPassword(user.id, 'Subsonic')
    const app = await buildApp()
    try {
      const client = subsonicClient(app, { username: user.username, secret: secret! })
      const before = await whileIngestWaits(group, 'squirmy:library-catalog', async () => {
        // Simulate a file probe and a client poll between the ingest transaction's start and its write.
        await db.update(mediaFiles).set({ updatedAt: sql`clock_timestamp()` }).where(eq(mediaFiles.id, other.tracks[0]!.fileId!))
        const { indexes } = await client.call('getIndexes')
        expect(indexes.lastModified).toBeGreaterThan(0)
        await delay(5)
        return indexes.lastModified
      })
      const { indexes } = await client.call('getIndexes', { ifModifiedSince: before })
      expect(indexes.lastModified).toBeGreaterThan(before)
      expect(indexes.index.flatMap((letter: { artist: { name: string }[] }) => letter.artist)).toContainEqual(expect.objectContaining({ name: artist }))
    } finally {
      await app.close()
    }
  })
})
