import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { db } from '../../database/client.js'
import { acquisitionHoldings, acquisitionJobs, acquisitionProviders, mediaFiles } from '../../database/schema.js'
import { startJobs, stopJobs } from '../../jobs/index.js'
import { AppError } from '../../lib/errors.js'
import { updateServerSettings } from '../../lib/settings.js'
import { signIn } from '../../test/api.js'
import { createHolding, createHoldingProvider } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { insertRoot } from '../library/roots.js'
import * as holdings from './holdings.js'
import { finishJob, requestTrack } from './jobs.js'
import { invalidateProviders } from './providers.js'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

describe('holding job revalidation on raced state changes', () => {
  useTestDatabase()
  let rootDir = ''
  let provider: { id: string; rootId: string }
  let member: Awaited<ReturnType<typeof signIn>>

  beforeAll(async () => {
    await startJobs({ work: false })
    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-holding-race-')))
    const root = await insertRoot({ name: 'Cache', path: rootDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: root.id })
  })

  beforeEach(async () => {
    await db.delete(acquisitionJobs)
    await db.delete(acquisitionProviders)
    await db.execute(sql`delete from pgboss.job where name in ('acquisition.start', 'acquisition.holding-retry')`)
    provider = await createHoldingProvider({ name: 'Archive' })
    invalidateProviders()
    member = await signIn({ canAcquire: false, settings: { libraryIncludesServerMusic: true } })
  })

  afterAll(async () => {
    await stopJobs()
    await rm(rootDir, { recursive: true, force: true })
  })

  const jobsFor = (recordingId: string) => db.select().from(acquisitionJobs)
    .where(sql`${acquisitionJobs.recordingIds} @> array[${recordingId}]::uuid[]`)
    .orderBy(acquisitionJobs.id)

  const queuedStarts = () => db.execute<{ jobId: string }>(sql`
    select data->>'jobId' as "jobId" from pgboss.job
    where name = 'acquisition.start' order by created_on, id`)

  const createHeldTrack = async (title: string) => {
    const album = await createAlbum({ title: `${title} LP`, tracks: [{ title, durationMs: 3000 }] })
    const recordingId = album.tracks[0]!.recordingId
    const fileId = await createHolding({ provider, recordingId, albumId: album.albumId, durationMs: 3000 })
    return { albumId: album.albumId, recordingId, fileId }
  }

  it('rejects a raced play with not_available after prefetch failure commits backoff, then succeeds once backoff expires', async () => {
    const track = await createHeldTrack('Raced Backoff')
    const prefetch = await requestTrack(member.id, track.recordingId, track.albumId, 'prefetch')
    expect(prefetch).toMatchObject({ origin: 'prefetch', holdingFileId: track.fileId, status: 'resolving' })
    expect(await queuedStarts()).toEqual([{ jobId: prefetch.id }])

    const realCoveredHoldings = holdings.coveredHoldings
    const spy = vi.spyOn(holdings, 'coveredHoldings').mockImplementationOnce(async (...args) => {
      const result = await realCoveredHoldings(...args)
      expect(result.has(track.recordingId)).toBe(true)
      // Simulate prefetch failing after `requestTrack('play')` read coveredHoldings.
      const finished = await finishJob(prefetch.id, { status: 'failed', error: 'The disk is not answering', missed: [track.recordingId] })
      expect(finished).toMatchObject({ id: prefetch.id, status: 'failed' })
      return result
    })
    onTestFinished(() => spy.mockRestore())

    await expect(requestTrack(member.id, track.recordingId, track.albumId, 'play'))
      .rejects.toSatisfy((error: unknown) => error instanceof AppError && error.code === 'not_available')

    const afterRace = await jobsFor(track.recordingId)
    expect(afterRace).toHaveLength(1)
    expect(afterRace[0]).toMatchObject({ id: prefetch.id, status: 'failed' })
    expect(await queuedStarts()).toEqual([{ jobId: prefetch.id }])

    const [holding] = await db.select().from(acquisitionHoldings).where(eq(acquisitionHoldings.fileId, track.fileId))
    expect(holding!.retryAfter!.getTime()).toBeGreaterThan(Date.now() + 5 * 60_000)

    // Once backoff expires, a new play creates and enqueues a fresh holding job.
    await db.update(acquisitionHoldings).set({ retryAfter: new Date(Date.now() - 1000) }).where(eq(acquisitionHoldings.fileId, track.fileId))
    const retried = await requestTrack(member.id, track.recordingId, track.albumId, 'play')
    expect(retried.id).not.toBe(prefetch.id)
    expect(retried).toMatchObject({ origin: 'play', holdingFileId: track.fileId, status: 'resolving' })
    expect((await jobsFor(track.recordingId)).map((row) => [row.id, row.status])).toEqual([
      [prefetch.id, 'failed'],
      [retried.id, 'resolving'],
    ])
    expect(await queuedStarts()).toEqual([{ jobId: prefetch.id }, { jobId: retried.id }])
  })

  it('rolls back when createJob waits behind an uncommitted finishJob that backs off the holding', async () => {
    const track = await createHeldTrack('Uncommitted Finish')
    const prefetch = await requestTrack(member.id, track.recordingId, track.albumId, 'prefetch')

    const readStale = deferred()
    const realCoveredHoldings = holdings.coveredHoldings
    const realBackOff = holdings.backOffHolding

    const coveredSpy = vi.spyOn(holdings, 'coveredHoldings').mockImplementationOnce(async (...args) => {
      const result = await realCoveredHoldings(...args)
      expect(result.has(track.recordingId)).toBe(true)
      readStale.resolve()
      return result
    })
    let racedPlay: Promise<{ ok: true; job: unknown } | { ok: false; error: unknown }> | undefined
    const backOffSpy = vi.spyOn(holdings, 'backOffHolding').mockImplementationOnce(async (executor, fileId) => {
      await realBackOff(executor, fileId)
      // `finishJob` has updated `acquisition_jobs.idempotency_key` and `retry_after` inside an
      // uncommitted transaction. Start a concurrent `requestTrack` that bypasses `activeJobFor`
      // so it reads the pre-commit holding state and blocks on `createJob`'s unique insert.
      racedPlay = requestTrack(member.id, track.recordingId, track.albumId, 'play', undefined, null, { excludeJobId: prefetch.id })
        .then((job) => ({ ok: true as const, job }), (error: unknown) => ({ ok: false as const, error }))
      await readStale.promise
      // Wait until Postgres confirms the concurrent insert is blocked on our uncommitted tx.
      const deadline = performance.now() + 5000
      for (;;) {
        const waiting = await db.execute<{ pid: number }>(sql`
          select pid from pg_stat_activity
          where datname = current_database()
            and pid <> pg_backend_pid()
            and wait_event_type = 'Lock'
            and query like '%insert into "acquisition_jobs"%'`)
        if (waiting.length > 0) break
        if (performance.now() > deadline) throw new Error('Timed out waiting for concurrent createJob insert to block on finishJob')
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    })
    onTestFinished(() => {
      coveredSpy.mockRestore()
      backOffSpy.mockRestore()
    })

    const finished = await finishJob(prefetch.id, { status: 'failed', error: 'The disk is not answering', missed: [track.recordingId] })
    expect(finished).toMatchObject({ id: prefetch.id, status: 'failed' })
    expect(racedPlay).toBeDefined()
    const outcome = await racedPlay!
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error).toSatisfy((error: unknown) => error instanceof AppError && error.code === 'not_available')

    expect((await jobsFor(track.recordingId)).map((row) => row.id)).toEqual([prefetch.id])
    expect(await queuedStarts()).toEqual([{ jobId: prefetch.id }])
  })

  it('preserves idempotent joins and origin promotion for an active holding job', async () => {
    const track = await createHeldTrack('Join Promote')
    const saved = await requestTrack(member.id, track.recordingId, track.albumId, 'library')
    expect(saved.origin).toBe('library')

    // Join through `activeJobFor` promotes `library` -> `prefetch`.
    const prefetched = await requestTrack(member.id, track.recordingId, track.albumId, 'prefetch')
    expect(prefetched).toMatchObject({ id: saved.id, origin: 'prefetch' })

    // Join through `createJob`'s unique-conflict path promotes `prefetch` -> `play`.
    const played = await requestTrack(member.id, track.recordingId, track.albumId, 'play', undefined, null, { excludeJobId: saved.id })
    expect(played).toMatchObject({ id: saved.id, origin: 'play' })

    expect((await jobsFor(track.recordingId)).map((row) => [row.id, row.origin])).toEqual([[saved.id, 'play']])
    expect(await queuedStarts()).toEqual([{ jobId: saved.id }])
  })

  it('revalidates live provider and holding identity inside the transaction without relying on cache invalidation', async () => {
    const cases: Array<{ name: string; invalidate: (track: { fileId: string; recordingId: string }) => Promise<void> }> = [
      {
        name: 'provider collection flag turned off',
        invalidate: async () => {
          await db.update(acquisitionProviders).set({ includeInCollection: false }).where(eq(acquisitionProviders.id, provider.id))
        },
      },
      {
        name: 'provider disabled',
        invalidate: async () => {
          await db.update(acquisitionProviders).set({ enabled: false }).where(eq(acquisitionProviders.id, provider.id))
        },
      },
      {
        name: 'provider unconfigured in capabilities',
        invalidate: async () => {
          await db.update(acquisitionProviders).set({
            capabilities: {
              protocol: 1, name: 'Archive', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 2,
              holdings: { revision: '1' }, settings: { fields: [], configured: false },
            },
          }).where(eq(acquisitionProviders.id, provider.id))
        },
      },
      {
        name: 'provider no longer declares holdings capability',
        invalidate: async () => {
          await db.update(acquisitionProviders).set({
            capabilities: { protocol: 1, name: 'Archive', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 2 },
          }).where(eq(acquisitionProviders.id, provider.id))
        },
      },
      {
        name: 'holding file reassigned to another recording',
        invalidate: async ({ fileId }) => {
          const other = await createAlbum({ title: 'Other LP', tracks: [{ title: 'Other Track', durationMs: 3000 }] })
          await db.update(mediaFiles).set({ recordingId: other.tracks[0]!.recordingId }).where(eq(mediaFiles.id, fileId))
        },
      },
      {
        name: 'holding file no longer remote',
        invalidate: async ({ fileId }) => {
          await db.update(mediaFiles).set({ source: 'scan' }).where(eq(mediaFiles.id, fileId))
        },
      },
      {
        name: 'holding file deleted',
        invalidate: async ({ fileId }) => {
          await db.delete(mediaFiles).where(eq(mediaFiles.id, fileId))
        },
      },
    ]

    for (const testCase of cases) {
      // Reset provider to active collection state and warm the in-memory provider cache.
      await db.update(acquisitionProviders).set({
        enabled: true,
        includeInCollection: true,
        capabilities: { protocol: 1, name: 'Archive', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 2, holdings: { revision: '1' } },
      }).where(eq(acquisitionProviders.id, provider.id))
      invalidateProviders()

      const track = await createHeldTrack(testCase.name)
      const realCoveredHoldings = holdings.coveredHoldings
      const spy = vi.spyOn(holdings, 'coveredHoldings').mockImplementationOnce(async (...args) => {
        const result = await realCoveredHoldings(...args)
        expect(result.has(track.recordingId)).toBe(true)
        // Intentionally do NOT call `invalidateProviders()`: transactional revalidation must
        // read live DB state rather than the stale 30s in-memory provider cache.
        await testCase.invalidate(track)
        return result
      })

      try {
        await expect(requestTrack(member.id, track.recordingId, track.albumId, 'play'), testCase.name)
          .rejects.toSatisfy((error: unknown) => error instanceof AppError && error.code === 'not_available')
      } finally {
        spy.mockRestore()
      }

      expect(await jobsFor(track.recordingId), testCase.name).toEqual([])
      expect(await queuedStarts(), testCase.name).toEqual([])
    }
  })
})
