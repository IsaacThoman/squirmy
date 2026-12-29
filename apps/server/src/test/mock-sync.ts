import type { MockProvider, MockSettings } from '@squirmy/adapter-mock'
import type { SquirmySocket } from '@squirmy/client-core/socket'
import type { ProviderResolveItem } from '@squirmy/contracts'
import { and, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../database/client.js'
import { acquisitionJobs } from '../database/schema.js'
import { drainJobs } from '../jobs/index.js'
import { finishJob } from '../modules/acquisition/jobs.js'

export type FetchGate = {
  beforeFetch: NonNullable<MockSettings['beforeFetch']>
  /** Lets every blocked (and future) matching fetch proceed. */
  release: () => void
  /** Unblocks every waiting fetch with an error so abandoned provider work stops at once. */
  abort: () => void
  /** Resolves once at least `count` matching fetches have reached the gate. */
  waitEntered: (count?: number, timeoutMs?: number) => Promise<void>
  readonly entered: number
}

/**
 * Deterministic synchronization gate for `MockProvider.settings.beforeFetch`.
 * Holds matching fetches until `release()` or `abort()` (or provider shutdown via `signal`),
 * replacing arbitrary `delayMs` sleeps in acquisition and session tests.
 */
export function createFetchGate(match: (item: ProviderResolveItem) => boolean = () => true): FetchGate {
  let resolveGate!: () => void
  let rejectGate!: (error: Error) => void
  let settled = false
  let entered = 0
  const entryWaiters: Array<() => void> = []

  const gate = new Promise<void>((resolve, reject) => {
    resolveGate = () => {
      if (settled) return
      settled = true
      resolve()
    }
    rejectGate = (error: Error) => {
      if (settled) return
      settled = true
      reject(error)
    }
  })
  // Prevent unhandled rejections if `abort()` runs when no fetch is awaiting the gate.
  gate.catch(() => {})

  const beforeFetch: NonNullable<MockSettings['beforeFetch']> = async (item, { signal }) => {
    if (!match(item)) return
    entered += 1
    while (entryWaiters.length) entryWaiters.shift()!()
    if (settled) return gate
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error('Provider closed while waiting at fetch gate'))
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      gate.then(
        () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  return {
    beforeFetch,
    release: resolveGate,
    abort: () => rejectGate(new Error('Fetch gate aborted by test cleanup')),
    get entered() {
      return entered
    },
    waitEntered: async (count = 1, timeoutMs = 10_000) => {
      const deadline = performance.now() + timeoutMs
      while (entered < count) {
        const remaining = deadline - performance.now()
        if (remaining <= 0) throw new Error(`Timed out waiting for ${count} gated fetch(es); saw ${entered}`)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            const idx = entryWaiters.indexOf(wake)
            if (idx >= 0) entryWaiters.splice(idx, 1)
            resolve()
          }, remaining)
          const wake = () => {
            clearTimeout(timer)
            resolve()
          }
          entryWaiters.push(wake)
        })
      }
    },
  }
}

/** Installs a `FetchGate` on `mock.settings.beforeFetch` and tracks it for cleanup. */
export function attachFetchGate(
  mock: MockProvider,
  gates: FetchGate[],
  match: (item: ProviderResolveItem) => boolean = () => true,
): FetchGate {
  const gate = createFetchGate(match)
  gates.push(gate)
  mock.settings.beforeFetch = gate.beforeFetch
  return gate
}

/**
 * Runs `fn` while `gate` holds matching fetches: releases `gate` on normal completion,
 * or aborts `gate` if `fn` throws so failed tests never trigger post-failure tone synthesis.
 */
export async function withFetchGate<T>(gate: FetchGate, fn: () => Promise<T>): Promise<T> {
  let succeeded = false
  try {
    const result = await fn()
    gate.release()
    succeeded = true
    return result
  } finally {
    if (!succeeded) gate.abort()
  }
}

/**
 * Deterministically ends open acquisition jobs, aborts active fetch gates, awaits provider
 * tasks, deletes scoped deferred `acquisition.start` retries for ended jobs, and drains
 * pg-boss until quiescent before restoring `mock.settings`.
 *
 * Waiting `resolving` jobs are ended before active `queued`/`downloading`/`importing` jobs
 * while `beforeFetch` rejects incoming fetches, so `finishJob` -> `wakeWaiting` never starts
 * tone synthesis during teardown. A bounded quiescence loop catches deferred retries created
 * by active workers that finished mid-cleanup.
 */
export async function cleanupAcquisitionWork(options: {
  mock: MockProvider
  gates: FetchGate[]
  /** When set, scopes DB/mock/deferred-job cleanup to these recordings (for mid-test phase isolation). */
  recordingIds?: readonly string[]
  /** Predicate matched during scoped cleanup so discarded fetches reject immediately. */
  rejectMatch?: (item: ProviderResolveItem) => boolean
  /** Called once all targeted work has drained cleanly. */
  restoreSettings?: () => void
}): Promise<void> {
  const { mock, gates, recordingIds, rejectMatch, restoreSettings } = options
  const scoped = recordingIds !== undefined
  const priorBeforeFetch = mock.settings.beforeFetch
  const rejectCleanup = () => Promise.reject(new Error('Fetch aborted by test cleanup'))

  mock.settings.beforeFetch = scoped && rejectMatch
    ? async (item, context) => {
        if (rejectMatch(item)) return rejectCleanup()
        if (priorBeforeFetch) return priorBeforeFetch(item, context)
      }
    : rejectCleanup

  if (!scoped) {
    Object.assign(mock.settings, { delayMs: 0, fail: false, busyTimes: 0, rateLimitedTimes: 0 })
  }

  const endedJobIds = new Set<string>()
  const openWhere = scoped
    ? and(isNull(acquisitionJobs.completedAt), inArray(acquisitionJobs.recordingId, [...recordingIds]))
    : isNull(acquisitionJobs.completedAt)

  const deleteScopedDeferred = async (): Promise<number> => {
    if (scoped) {
      if (recordingIds.length === 0) return 0
      const ids = sql.join(recordingIds.map((id) => sql`${id}::uuid`), sql`, `)
      const deleted = await db.execute<{ id: string }>(sql`
        delete from pgboss.job
        where name = 'acquisition.start'
          and state = 'created'
          and start_after > now()
          and exists (
            select 1 from acquisition_jobs j
            where j.id::text = pgboss.job.data->>'jobId'
              and j.completed_at is not null
              and j.recording_id in (${ids})
          )
        returning id`)
      return deleted.length
    }
    const deleted = await db.execute<{ id: string }>(sql`
      delete from pgboss.job
      where name = 'acquisition.start'
        and state = 'created'
        and start_after > now()
        and exists (
          select 1 from acquisition_jobs j
          where j.id::text = pgboss.job.data->>'jobId'
            and j.completed_at is not null
        )
      returning id`)
    return deleted.length
  }

  try {
    for (let pass = 0; pass < 10; pass += 1) {
      const open = await db.select({ id: acquisitionJobs.id, status: acquisitionJobs.status })
        .from(acquisitionJobs)
        .where(openWhere)
      const ordered = [
        ...open.filter((job) => job.status === 'resolving'),
        ...open.filter((job) => job.status !== 'resolving'),
      ]
      for (const job of ordered) {
        endedJobIds.add(job.id)
        await finishJob(job.id, { status: 'failed', error: 'Ended by the test' })
      }

      for (const gate of gates.splice(0)) gate.abort()

      const mockTasks = scoped
        ? [...endedJobIds].flatMap((id) => {
            const job = mock.jobs.get(id)
            return job ? [job.done] : []
          })
        : [...mock.jobs.values()].map((job) => job.done)
      await Promise.all(mockTasks)

      const deletedDeferred = await deleteScopedDeferred()
      if (!scoped) await drainJobs()
      const deletedAfterDrain = await deleteScopedDeferred()

      const stillOpen = await db.select({ id: acquisitionJobs.id }).from(acquisitionJobs).where(openWhere)
      const stillRunningMock = scoped
        ? [...endedJobIds].some((id) => {
            const status = mock.jobs.get(id)?.status
            return status === 'queued' || status === 'running'
          })
        : [...mock.jobs.values()].some((job) => job.status === 'queued' || job.status === 'running')

      if (stillOpen.length === 0 && !stillRunningMock && deletedDeferred === 0 && deletedAfterDrain === 0) {
        return
      }
    }
    throw new Error('Acquisition test cleanup did not reach quiescence within 10 passes')
  } finally {
    if (restoreSettings) restoreSettings()
    else if (scoped) mock.settings.beforeFetch = priorBeforeFetch
  }
}

/**
 * Waits for a FIFO `time:sync` ack on `socket`, proving every server event emitted on that
 * socket before this call has been delivered to client listeners.
 */
export async function flushSocket(socket: SquirmySocket, timeoutMs = 5_000): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket flush timed out')), timeoutMs)
    socket.emit('time:sync', Date.now(), () => {
      clearTimeout(timer)
      resolve()
    })
  })
}
