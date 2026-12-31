import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMockProvider, type MockProvider } from '@squirmy/adapter-mock'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db, getSql } from '../../database/client.js'
import { albums, imports, recordings, releases } from '../../database/schema.js'
import { jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { importsModule, sweepImports } from '../imports/index.js'
import { libraryModule } from '../library/index.js'
import { insertRoot } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { requestRecording } from './coverage.js'
import { acquisitionModule } from './index.js'
import { configureAcquisition, sweepJobs } from './jobs.js'
import { updateAcquisitionPolicy } from './policy.js'
import { createProvider } from './providers.js'

/**
 * Songs asked for while MusicBrainz answers every request with 503. Their albums are search
 * stubs, so placing and matching the deliveries both wait on it; hearing them must not.
 */
describe('fetching while the metadata service fails', () => {
  useTestDatabase()
  let app: FastifyInstance
  let mock: MockProvider
  let metadata: Server
  let rootDir = ''

  beforeAll(async () => {
    metadata = createServer((_request, response) => void response.writeHead(503).end())
    await new Promise<void>((resolve) => metadata.listen(0, '127.0.0.1', resolve))
    await updateServerSettings({
      musicBrainzEnabled: true, musicBrainzBaseUrl: `http://127.0.0.1:${(metadata.address() as AddressInfo).port}`,
      deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false, lrclibEnabled: false,
    })
    app = await buildApp()
    await app.listen({ host: '127.0.0.1', port: 0 })
    const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    for (const module of [libraryModule, matchingModule, importsModule, acquisitionModule]) await module.jobs!(jobs)
    await startJobs({ work: true })
    configureAcquisition({ pollMs: 100 })
    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-outage-')))
    const root = await insertRoot({ name: 'Acquired', path: rootDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: root.id })
    await updateAcquisitionPolicy({ deliveryBaseUrl: url })
    mock = createMockProvider({ secret: 'outage-secret', onError: () => {} })
    await createProvider({ name: 'Mock', baseUrl: await mock.listen(), secret: 'outage-secret', enabled: true, priority: 0 })
  }, 60_000)

  afterAll(async () => {
    await stopJobs()
    await mock.close()
    await app.close()
    metadata.closeAllConnections()
    await new Promise((resolve) => metadata.close(resolve))
    await rm(rootDir, { recursive: true, force: true })
  })

  /** A song on an album a search named, whose track list only MusicBrainz has. */
  async function searchResult(n: number) {
    const album = await createAlbum({ title: `Outage Album ${n}`, mbid: newId(), tracks: [{ title: `Outage Song ${n}`, durationMs: 3000 + n * 100 }] })
    const id = album.tracks[0]!.recordingId
    await db.update(albums).set({ canonicalReleaseId: null, detailLevel: 0 }).where(eq(albums.id, album.albumId))
    await db.delete(releases).where(eq(releases.albumId, album.albumId))
    await db.update(recordings).set({ albumHintId: album.albumId }).where(eq(recordings.id, id))
    return { id, albumId: album.albumId }
  }

  it('delivers every song in seconds, however many are waiting to be identified', async () => {
    const fan = await signIn({ canAcquire: true })
    const songs = await Promise.all(Array.from({ length: 7 }, (_, index) => searchResult(index)))
    // What the sessions hear, which is when a waiting song starts.
    const ready = new Set<string>()
    const { unlisten } = await getSql().listen('squirmy_acquisition', (payload) => {
      for (const id of (JSON.parse(payload) as { ready: string[] }).ready) ready.add(id)
    })
    try {
      for (const song of songs) await requestRecording({ userId: fan.id, recordingId: song.id, albumId: song.albumId })
      await vi.waitFor(() => expect(songs.map((song) => ready.has(song.id))).toEqual(songs.map(() => true)), { timeout: 40_000, interval: 100 })
      // None of them has been identified: that still waits for the metadata service.
      const deliveries = await db.select({ status: imports.status }).from(imports)
      expect(deliveries.map((row) => row.status)).toEqual(songs.map(() => 'processing'))

      // Periodic sweeps must not re-enqueue already-announced deliveries or reset deferred import backoffs.
      await vi.waitFor(async () => {
        const [active] = await db.execute<{ n: number }>(sql`
          select count(*)::int as n from pgboss.job
          where name = 'acquisition.finish' and state in ('created', 'retry', 'active')`)
        expect(active?.n).toBe(0)
      }, { timeout: 10_000, interval: 100 })
      await sweepJobs()
      await sweepImports()
      const [finishQueued] = await db.execute<{ n: number }>(sql`
        select count(*)::int as n from pgboss.job
        where name = 'acquisition.finish' and state in ('created', 'retry', 'active')`)
      expect(finishQueued?.n).toBe(0)
      const [priorityZeroImports] = await db.execute<{ n: number }>(sql`
        select count(*)::int as n from pgboss.job
        where name = 'imports.process' and state in ('created', 'retry') and priority = 0`)
      expect(priorityZeroImports?.n).toBe(0)
    } finally {
      await unlisten()
    }
  }, 60_000)
})
