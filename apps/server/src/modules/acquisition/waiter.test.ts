import { createMockProvider, type MockProvider } from '@squirmy/adapter-mock'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../../database/client.js'
import { acquisitionJobs } from '../../database/schema.js'
import { jobs, startJobs } from '../../jobs/index.js'
import { createFile } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createLibraryRoot, createUser } from '../../test/factories.js'
import { acquireAndWait } from './coverage.js'
import { acquisitionModule } from './index.js'
import * as acquisition from './jobs.js'
import { announceOutcome, startOutcomes, stopOutcomes } from './outcomes.js'
import { createProvider } from './providers.js'

describe('waiting for a Subsonic acquisition', () => {
  useTestDatabase()
  let userId: string
  let rootId: string
  let mock: MockProvider

  beforeAll(async () => {
    await acquisitionModule.jobs!(jobs)
    await startJobs({ work: false })
    mock = createMockProvider({ secret: 'waiter-test-secret' })
    await createProvider({ name: 'Mock', baseUrl: await mock.listen(), secret: 'waiter-test-secret', enabled: true, priority: 0 })
    userId = (await createUser({ role: 'admin' })).id
    rootId = (await createLibraryRoot({ mode: 'managed' })).id
  })
  beforeEach(startOutcomes)
  afterEach(stopOutcomes)
  afterAll(async () => { await mock.close() })

  async function recording() {
    return (await createAlbum({ tracks: [{ title: 'Waiting song' }] })).tracks[0]!.recordingId
  }

  const waitMs = 10_000
  const wait = (id: string, controller = new AbortController()) => acquireAndWait(userId, id, waitMs, controller.signal)
  const jobsFor = (id: string) => db.select().from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, id))
  async function jobFor(id: string) {
    const rows = await vi.waitUntil(async () => {
      const active = (await jobsFor(id)).filter(row => row.completedAt === null)
      return active.length ? active : undefined
    }, { timeout: waitMs })
    expect(rows).toHaveLength(1)
    return rows[0]!
  }

  it('returns immediately for an owned song or a previously disconnected request', async () => {
    const id = await recording()
    const gone = new AbortController()
    gone.abort()
    expect(await wait(id, gone)).toBe('aborted')
    await createFile({ rootId, recordingId: id })
    expect(await wait(id)).toBe('ready')
    expect(await jobsFor(id)).toHaveLength(0)
  })

  it.each(['unavailable', 'error', 'outage'] as const)('wakes all requests with the worker failure %s', async (cause) => {
    const id = await recording()
    const first = wait(id)
    const second = wait(id)
    const job = await jobFor(id)
    await acquisition.finishJob(job.id, { status: 'failed', cause, missed: cause === 'unavailable' ? [id] : [] })
    expect(await Promise.all([first, second])).toEqual(Array(2).fill(cause === 'outage' ? 'error' : cause))
    expect(await jobsFor(id)).toHaveLength(1)
  })

  it('shares an admission still in progress and lets a later request retry a failed job', async () => {
    const id = await recording()
    const requestTrack = acquisition.requestTrack
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const admission = vi.spyOn(acquisition, 'requestTrack').mockImplementation(async (...args) => {
      const job = await requestTrack(...args)
      await gate
      return job
    })
    try {
      const first = wait(id)
      const job = await jobFor(id)
      const second = wait(id)
      await acquisition.finishJob(job.id, { status: 'failed', cause: 'error' })
      release()
      expect(await Promise.all([first, second])).toEqual(['error', 'error'])
      expect(admission).toHaveBeenCalledTimes(1)

      const retry = wait(id)
      const retryJob = await jobFor(id)
      expect(retryJob.id).not.toBe(job.id)
      await acquisition.finishJob(retryJob.id, { status: 'failed', cause: 'error' })
      expect(await retry).toBe('error')
    } finally {
      release()
      admission.mockRestore()
    }
  })

  it('keeps a retry waiting after stale outcomes and lets it finish after its peer disconnects', async () => {
    const id = await recording()
    const controller = new AbortController()
    const first = wait(id, controller)
    const second = wait(id)
    const job = await jobFor(id)
    await announceOutcome({ ready: [id] })
    await announceOutcome({ failed: [id], cause: 'unavailable' })
    controller.abort()
    expect(await first).toBe('aborted')
    await createFile({ rootId, recordingId: id })
    await acquisition.finishJob(job.id, { status: 'completed', ready: [id] })
    expect(await second).toBe('ready')
  })

  it('reconciles when the listener misses a delivery', async () => {
    await stopOutcomes()
    const id = await recording()
    const result = wait(id)
    await jobFor(id)
    await createFile({ rootId, recordingId: id })
    expect(await result).toBe('ready')
  })

  it('releases waiting requests on timeout and API shutdown while preserving their job', async () => {
    const id = await recording()
    const first = wait(id)
    const job = await jobFor(id)
    expect(await acquireAndWait(userId, id, 20, new AbortController().signal)).toBe('timeout')
    await stopOutcomes()
    expect(await first).toBe('aborted')
    expect(await jobsFor(id)).toMatchObject([{ id: job.id, completedAt: null }])
  })
})
