import { describe, expect, it } from 'vitest'
import {
  AcquireQuery, AcquisitionJob, AcquisitionPolicy, AcquisitionUsage, ClearAcquisitionCacheRequest, ClearAcquisitionCacheResponse, CreateAcquisitionProviderRequest, CreateCustomProviderRequest, ProviderCapabilities, ProviderOffer, ProviderSettingFields, UpdateAcquisitionPolicy,
  UpdateAcquisitionProviderRequest,
} from './acquisition.js'

describe('acquisition patches', () => {
  it('never fill in keys the caller left out', () => {
    expect(UpdateAcquisitionProviderRequest.parse({ enabled: false })).toEqual({ enabled: false })
    expect(UpdateAcquisitionProviderRequest.parse({})).toEqual({})
    expect(UpdateAcquisitionPolicy.parse({ timeoutSeconds: 60 })).toEqual({ timeoutSeconds: 60 })
    expect(UpdateAcquisitionPolicy.parse({ keepSavedMusic: false })).toEqual({ keepSavedMusic: false })
    expect(AcquisitionPolicy.parse({}).keepSavedMusic).toBe(true)
  })

  it('can change everything a provider or the policy stores', () => {
    // Coverage comes from the provider's capabilities on create; a patch can only override it.
    // Settings are saved once the provider has said which it takes.
    expect(Object.keys(UpdateAcquisitionProviderRequest.shape).sort()).toEqual([...Object.keys(CreateCustomProviderRequest.shape), 'coverage', 'includeInCollection', 'settings'].sort())
    expect(Object.keys(UpdateAcquisitionPolicy.shape).sort()).toEqual(Object.keys(AcquisitionPolicy.shape).sort())
  })

  it('reads a create request as a managed provider when it names an adapter, and as a custom one otherwise', () => {
    expect(CreateAcquisitionProviderRequest.parse({ adapterId: 'cold-storage' })).toEqual({ adapterId: 'cold-storage', settings: {} })
    expect(CreateAcquisitionProviderRequest.parse({ name: ' Shelf ', baseUrl: 'http://shelf.lan:4800', secret: 'long-enough' }))
      .toEqual({ name: 'Shelf', baseUrl: 'http://shelf.lan:4800', secret: 'long-enough', enabled: true, priority: 0 })
    expect(CreateAcquisitionProviderRequest.safeParse({ adapterId: 'Cold Storage', settings: {} }).success).toBe(false)
    expect(CreateAcquisitionProviderRequest.safeParse({ name: 'Shelf' }).success).toBe(false)
  })

  it('reads the settings a provider declares, and refuses repeated keys or more than 24', () => {
    const field = { key: 'folder', label: 'Folder', type: 'folder' }
    const capabilities = { protocol: 1, name: 'Folder', coverage: 'must_resolve', kinds: ['recording'] }
    expect(ProviderCapabilities.parse(capabilities).settings).toBeUndefined()
    expect(ProviderCapabilities.parse({ ...capabilities, settings: { configured: false, fields: [field] } }).settings)
      .toEqual({ configured: false, fields: [{ ...field, required: false }] })
    expect(ProviderSettingFields.safeParse([field, field]).success).toBe(false)
    expect(ProviderSettingFields.safeParse([{ ...field, key: 'Folder' }]).success).toBe(false)
    expect(ProviderSettingFields.safeParse(Array.from({ length: 25 }, (_, index) => ({ ...field, key: `field${index}` }))).success).toBe(false)
  })

  it('reads a priced offer, which the server then ignores', () => {
    expect(ProviderOffer.parse({ offerId: 'a', format: 'flac', lossless: true, price: { amount: '1.00', currency: 'EUR' } }).price).toEqual({ amount: '1.00', currency: 'EUR' })
  })
})

describe('the streaming model fields', () => {
  const job = {
    id: '00000000-0000-4000-8000-000000000001', providerId: '00000000-0000-4000-8000-000000000002', providerName: 'p',
    requestedBy: null, trackId: null, albumId: null, title: 't', status: 'completed', error: null, importId: null,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', completedAt: null,
  }

  it('reads a job\'s origin, which every job has', () => {
    expect(AcquisitionJob.safeParse(job).success).toBe(false)
    expect(AcquisitionJob.parse({ ...job, origin: 'prefetch' }).origin).toBe('prefetch')
    expect(() => AcquisitionJob.parse({ ...job, origin: 'elsewhere' })).toThrow()
  })

  it('lets clients name only library and download as an acquire origin', () => {
    expect(AcquireQuery.parse({})).toEqual({})
    expect(AcquireQuery.parse({ origin: 'download' })).toEqual({ origin: 'download' })
    expect(() => AcquireQuery.parse({ origin: 'play' })).toThrow()
  })

  it('patches coverage only when asked', () => {
    expect(UpdateAcquisitionProviderRequest.parse({ coverage: 'assume_available' })).toEqual({ coverage: 'assume_available' })
    expect(() => UpdateAcquisitionProviderRequest.parse({ coverage: 'sometimes' })).toThrow()
  })

  it('reads cache usage and clear cache payloads', () => {
    const usage = {
      cachedFiles: 13, cachedBytes: 120_000_000, pinnedFiles: 4, pinnedBytes: 40_000_000,
      lossyFiles: 5, lossyBytes: 30_000_000, lossyPinnedFiles: 2, lossyPinnedBytes: 12_000_000, limitBytes: 0,
    }
    expect(AcquisitionUsage.parse(usage)).toEqual(usage)
    expect(() => AcquisitionUsage.parse({ ...usage, cachedBytes: -1 })).toThrow()
    expect(ClearAcquisitionCacheRequest.parse({})).toEqual({ scope: 'lossy', includePinned: false })
    expect(ClearAcquisitionCacheRequest.parse({ scope: 'all', includePinned: true })).toEqual({ scope: 'all', includePinned: true })
    expect(() => ClearAcquisitionCacheRequest.parse({ scope: 'flac' })).toThrow()
    expect(ClearAcquisitionCacheResponse.parse({ deletedFiles: 3, deletedBytes: 18_000_000, usage })).toEqual({
      deletedFiles: 3, deletedBytes: 18_000_000, usage,
    })
  })

  it('defaults policy retention flags to keeping saved music with explicit cache pins off', () => {
    const parsed = AcquisitionPolicy.parse({})
    expect(parsed.keepSavedMusic).toBe(true)
    expect(parsed.cachePinsEnabled).toBe(false)
    expect(UpdateAcquisitionPolicy.parse({ keepSavedMusic: false, cachePinsEnabled: true })).toEqual({
      keepSavedMusic: false,
      cachePinsEnabled: true,
    })
  })
})
