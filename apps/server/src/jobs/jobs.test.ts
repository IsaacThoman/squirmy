import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../database/client.js'
import { serverSettings } from '../database/schema.js'
import { useTestDatabase } from '../test/database.js'
import { countPendingJobs, drainJobs, enqueue, enqueueMany, getQueueStats, jobs, schedule, startJobs, stopJobs } from './index.js'

describe('jobs', () => {
  useTestDatabase()

  const seen: { data: { value: string }; attempt: number }[] = []
  const failures = new Map<string, number>()
  let release: (() => void) | undefined
  const finishSlowJob = async () => {
    await expect.poll(() => release, { timeout: 5000 }).toBeDefined()
    release!()
    release = undefined
    await drainJobs()
  }

  beforeAll(async () => {
    jobs.define<{ value: string }>('test.record', { concurrency: 2 }, async (data, context) => {
      seen.push({ data, attempt: context.attempt })
    })
    jobs.define<{ value: string; failTimes: number }>('test.flaky', { retryLimit: 2 }, async (data, context) => {
      failures.set(data.value, context.attempt)
      if (context.attempt <= data.failTimes) throw new Error(`attempt ${context.attempt} fails`)
    })
    jobs.define<{ value: string }>('test.fails-once', { concurrency: 4 }, async (data, context) => {
      failures.set(data.value, context.attempt)
      // Fails at a varying moment, so some failures land while drainJobs is between queries.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 20))
      if (context.attempt === 1) throw new Error('first attempt fails')
    })
    jobs.define<{ value: string }>('test.slow', {}, async () => {
      await new Promise<void>((resolve) => { release = resolve })
    })
    jobs.define<{ value: string }>('test.stately', { policy: 'stately' }, async (data) => {
      seen.push({ data, attempt: 1 })
      if (data.value === 'first') await new Promise<void>((resolve) => { release = resolve })
    })
    jobs.define<{ value: string }>('test.abortable', {}, async (_data, { signal }) => {
      release = () => {}
      try {
        await sleep(60_000, undefined, { signal })
      } catch (error) {
        if (!signal.aborted) throw error
      }
    })
    await schedule('test.record', '0 4 * * *')
    await startJobs({ work: true })
  })
  afterAll(stopJobs)

  it('runs enqueued jobs and drains', async () => {
    await enqueue('test.record', { value: 'a' })
    await enqueue('test.record', { value: 'b' })
    await drainJobs()
    expect(seen.map((job) => job.data.value).sort()).toEqual(['a', 'b'])
    expect(seen.every((job) => job.attempt === 1)).toBe(true)
  })

  it('drops a duplicate singleton key while the first job is queued or active', async () => {
    const first = enqueue('test.slow', { value: 'one' }, { singletonKey: 'k' })
    expect(await first).not.toBeNull()
    expect(await enqueue('test.slow', { value: 'two' }, { singletonKey: 'k' })).toBeNull()
    await expect.poll(() => release, { timeout: 5000 }).toBeDefined()
    expect(await enqueue('test.slow', { value: 'three' }, { singletonKey: 'k' })).toBeNull()
    await finishSlowJob()
    expect(await enqueue('test.slow', { value: 'four' }, { singletonKey: 'k' })).not.toBeNull()
    await finishSlowJob()
  })

  it('retries a failing job and fails it after the retry limit', async () => {
    await enqueue('test.flaky', { value: 'recovers', failTimes: 1 })
    await enqueue('test.flaky', { value: 'gives-up', failTimes: 10 })
    await drainJobs()
    expect(failures.get('recovers')).toBe(2)
    expect(failures.get('gives-up')).toBe(3)
    const stats = await getQueueStats()
    expect(stats.find((queue) => queue.name === 'test.flaky')).toEqual({ name: 'test.flaky', queued: 0, active: 0, failed: 1 })
  })

  it('waits for the retry of a job that fails while it drains', async () => {
    for (let round = 0; round < 40; round++) {
      await enqueue('test.fails-once', { value: `round-${round}` })
      await drainJobs()
      expect(failures.get(`round-${round}`), `round ${round}`).toBe(2)
    }
  })

  it('commits a job with the caller transaction and discards it on rollback', async () => {
    await expect(db.transaction(async (tx) => {
      await tx.insert(serverSettings).values({ key: 'rolled-back', value: 1 })
      await enqueue('test.record', { value: 'rolled-back' }, { tx })
      throw new Error('rollback')
    })).rejects.toThrow('rollback')

    await db.transaction(async (tx) => {
      await tx.insert(serverSettings).values({ key: 'committed', value: 1 })
      await enqueue('test.record', { value: 'committed' }, { tx })
    })
    await drainJobs()
    const values = seen.map((job) => job.data.value)
    expect(values).toContain('committed')
    expect(values).not.toContain('rolled-back')
  })

  it('leaves deferred jobs queued and honors priority', async () => {
    await enqueue('test.record', { value: 'later' }, { startAfter: 3600, priority: -5 })
    await drainJobs()
    expect(seen.map((job) => job.data.value)).not.toContain('later')
    const [row] = await db.execute<{ priority: number }>(sql`select priority from pgboss.job where data->>'value' = 'later'`)
    expect(row?.priority).toBe(-5)
    expect((await getQueueStats()).find((queue) => queue.name === 'test.record')?.queued).toBe(1)
  })

  it('runs a deferred job when it is due, not at the next 30 second poll', async () => {
    const started = Date.now()
    await enqueue('test.record', { value: 'soon' }, { startAfter: 1 })
    // No drainJobs: it would wake the workers itself.
    await expect.poll(() => seen.some((job) => job.data.value === 'soon'), { timeout: 5000, interval: 50 }).toBe(true)
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000)
  })

  it('registers schedules', async () => {
    const [row] = await db.execute<{ cron: string }>(sql`select cron from pgboss.schedule where name = 'test.record'`)
    expect(row?.cron).toBe('0 4 * * *')
  })

  it('works through a backlog without waiting between jobs', async () => {
    const values = Array.from({ length: 12 }, (_, index) => `backlog-${index}`)
    await enqueueMany('test.record', values.map((value) => ({ data: { value } })))
    // No drainJobs here: it wakes workers itself, which would hide a worker idling between jobs.
    await expect.poll(() => seen.filter((job) => job.data.value.startsWith('backlog-')).length, { timeout: 5000 }).toBe(12)
  })

  it('skips keys already queued when enqueueing many', async () => {
    await enqueueMany('test.slow', [{ data: { value: 'a' }, singletonKey: 'same' }, { data: { value: 'b' }, singletonKey: 'same' }, { data: { value: 'c' }, singletonKey: 'other' }])
    const [row] = await db.execute<{ count: number }>(sql`select count(*)::int as count from pgboss.job where name = 'test.slow' and state in ('created', 'active')`)
    expect(row?.count).toBe(2)
    for (let job = 0; job < 2; job += 1) {
      await expect.poll(() => release, { timeout: 5000 }).toBeDefined()
      release!()
      release = undefined
    }
    await drainJobs()
  })

  it('keeps one follow-up of a stately job requested while it runs', async () => {
    await enqueue('test.stately', { value: 'first' }, { singletonKey: 'group' })
    await expect.poll(() => release, { timeout: 5000 }).toBeDefined()
    expect(await enqueue('test.stately', { value: 'follow-up' }, { singletonKey: 'group' })).not.toBeNull()
    expect(await enqueue('test.stately', { value: 'dropped' }, { singletonKey: 'group' })).toBeNull()
    release!()
    release = undefined
    await drainJobs()
    const values = seen.map((job) => job.data.value)
    expect(values).toContain('follow-up')
    expect(values).not.toContain('dropped')
  })

  it('ignores completed and cancelled jobs in getQueueStats while keeping empty queues', async () => {
    await enqueue('test.record', { value: 'done-stats' })
    await drainJobs()
    await db.execute(sql`
      insert into pgboss.job (id, name, state, data)
      values
        (gen_random_uuid(), 'test.record', 'completed', '{}'::jsonb),
        (gen_random_uuid(), 'test.record', 'cancelled', '{}'::jsonb),
        (gen_random_uuid(), 'test.record', 'failed', '{}'::jsonb)`)
    const stats = await getQueueStats()
    const record = stats.find((queue) => queue.name === 'test.record')
    expect(record).toMatchObject({ name: 'test.record', active: 0 })
    expect(record!.failed).toBeGreaterThanOrEqual(1)
    expect(stats.find((queue) => queue.name === 'test.stately')).toEqual({ name: 'test.stately', queued: 0, active: 0, failed: 0 })
  })

  it('counts immediate and due jobs past transaction now() while ignoring deferred jobs', async () => {
    const rollback = Symbol('rollback')
    let baseline = -1
    let inserted: { after_now: boolean; is_immediate: boolean }[] = []
    let pending = -1

    await db.transaction(async (tx) => {
      await tx.execute(sql`select now()`)
      baseline = await countPendingJobs(['test.record'], tx)
      const rows = await tx.execute<{ after_now: boolean; is_immediate: boolean }>(sql`
        with ts as (select clock_timestamp() as after_tx_start)
        insert into pgboss.job (id, name, state, data, created_on, start_after)
        select gen_random_uuid(), 'test.record', 'created', row.data, row.created_on, row.start_after
        from ts
        cross join lateral (values
          ('{"kind":"immediate"}'::jsonb, ts.after_tx_start, ts.after_tx_start),
          ('{"kind":"due"}'::jsonb, ts.after_tx_start - interval '1 second', ts.after_tx_start),
          ('{"kind":"deferred"}'::jsonb, ts.after_tx_start, ts.after_tx_start + interval '1 hour')
        ) as row(data, created_on, start_after)
        returning (start_after > now()) as after_now, (start_after <= created_on) as is_immediate`)
      inserted = [...rows]
      pending = await countPendingJobs(['test.record'], tx)
      throw rollback
    }).catch((error) => {
      if (error !== rollback) throw error
    })

    expect(baseline).toBe(0)
    expect(inserted).toEqual([
      { after_now: true, is_immediate: true },
      { after_now: true, is_immediate: false },
      { after_now: true, is_immediate: false },
    ])
    expect(pending).toBe(2)
  })

  it('rejects when jobs stay pending past the drain timeout', async () => {
    await enqueue('test.slow', { value: 'timeout' })
    try {
      await expect.poll(() => release, { timeout: 5000 }).toBeDefined()
      await expect(drainJobs({ timeoutMs: 50 })).rejects.toThrow(/1 jobs still pending after 50 ms/)
    } finally {
      if (release) await finishSlowJob()
    }
  })

  it('aborts active job signals immediately when stopping', async () => {
    await enqueue('test.abortable', { value: 'wait' })
    await expect.poll(() => release, { timeout: 5000 }).toBeDefined()
    release = undefined
    const started = Date.now()
    await stopJobs()
    expect(Date.now() - started).toBeLessThan(5000)
  })
})
