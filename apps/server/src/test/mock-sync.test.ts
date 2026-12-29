import type { MockProvider, MockSettings } from '@squirmy/adapter-mock'
import type { ProviderResolveItem } from '@squirmy/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

const select = vi.hoisted(() => vi.fn())
vi.mock('../database/client.js', () => ({ db: { select, execute: vi.fn().mockResolvedValue([]) } }))
vi.mock('../jobs/index.js', () => ({ drainJobs: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../modules/acquisition/jobs.js', () => ({ finishJob: vi.fn().mockResolvedValue(null) }))

import { attachFetchGate, cleanupAcquisitionWork, type FetchGate } from './mock-sync.js'

const item = {
  ref: '0',
  kind: 'recording',
  recording: { title: 'T', artist: 'A', album: null, durationMs: 1000, mbid: null, isrcs: [] },
} satisfies ProviderResolveItem

describe('cleanupAcquisitionWork', () => {
  afterEach(() => vi.resetAllMocks())

  it('releases its temporary holdGate and attached gates if the DB read throws', async () => {
    const mock = { settings: {} as MockSettings, jobs: new Map() } as unknown as MockProvider
    const gates: FetchGate[] = []
    const attached = attachFetchGate(mock, gates)
    const { signal } = new AbortController()
    const attachedFetch = Promise.resolve(attached.beforeFetch(item, { signal })).catch((error: unknown) => error)
    let holdFetch!: Promise<unknown>
    const dbFailure = new Error('db read failed')

    select
      .mockImplementationOnce(() => ({
        from: () => ({
          where: async () => {
            holdFetch = Promise.resolve(mock.settings.beforeFetch!(item, { signal })).catch((error: unknown) => error)
            throw dbFailure
          },
        }),
      }))
      .mockImplementation(() => ({ from: () => ({ where: async () => [] }) }))

    await expect(cleanupAcquisitionWork({ mock, gates, restoreSettings: () => { mock.settings.beforeFetch = undefined } })).rejects.toBe(dbFailure)
    expect(await attachedFetch).toBeInstanceOf(Error)
    expect(await holdFetch).toBeInstanceOf(Error)
    expect(gates).toEqual([])
    await cleanupAcquisitionWork({ mock, gates })
  })
})
