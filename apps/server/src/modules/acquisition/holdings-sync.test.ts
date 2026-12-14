import type { ProviderHolding, ProviderHoldingsRequest } from '@squirmy/contracts'
import { createProviderServer, HoldingsLedger, ListingExpiredError, ProviderBusyError, type HoldingsPage, type ProviderServer } from '@squirmy/provider-kit'
import { eq, sql } from 'drizzle-orm'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import { acquisitionHoldings, acquisitionProviders, albums, libraryRoots, mediaFiles, recordings } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { updateServerSettings } from '../../lib/settings.js'
import { createHoldingProvider } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { trackAvailability } from '../catalog/availability.js'
import { libraryModule } from '../library/index.js'
import { matchingModule } from '../matching/index.js'
import { removeHoldings, runHoldingsSync } from './holdings-sync.js'
import { acquisitionModule } from './index.js'
import { checkProviders, invalidateProviders, providerIdentity, requestHoldingsSync } from './providers.js'

/**
 * The holdings sync against a real provider (the kit's server over a `HoldingsLedger`), with
 * the real ingest behind it. `list` can be swapped for a scripted one to make the provider
 * page, fail or forget a listing.
 */

function held(album: string, track: number, extra: Partial<ProviderHolding> = {}): ProviderHolding {
  const path = `${album}/${String(track).padStart(2, '0')}.flac`
  return {
    id: path, version: '1', offerId: `file:${path}`, path, bytes: 1_000_000, modifiedAt: '2024-03-01T00:00:00.000Z', durationMs: 180_000 + track * 1000,
    format: 'flac', lossless: true, sampleRate: 44_100, bitDepth: 16, channels: 2,
    tags: { title: `${album} song ${track}`, artist: 'Held Artist', albumArtist: 'Held Artist', album, track, date: '2019-05-17' },
    ...extra,
  }
}

type Row = { id: string; itemId: string; relPath: string; recordingId: string | null; albumId: string | null; xmin: string; seenRun: number; title: string | null }

describe('holdings sync', () => {
  useTestDatabase()
  const secret = 'holdings-sync-secret'
  let server: ProviderServer
  let ledger: HoldingsLedger
  let provider: { id: string; rootId: string }
  let list: (request: ProviderHoldingsRequest) => Promise<HoldingsPage> | HoldingsPage
  const requests: ProviderHoldingsRequest[] = []
  const covers = new Map<string, Uint8Array>()
  const artworkAsked: string[] = []

  beforeAll(async () => {
    await updateServerSettings({ musicBrainzEnabled: false, deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false, lrclibEnabled: false })
    for (const module of [libraryModule, matchingModule, acquisitionModule]) await module.jobs!(jobs)
    await startJobs({ work: true })
    ledger = new HoldingsLedger()
    server = createProviderServer({
      secret,
      onError: () => {},
      capabilities: { name: 'Archive', coverage: 'must_resolve', kinds: ['recording'], formats: ['flac'], maxConcurrent: 2 },
      holdings: {
        get revision() {
          return ledger.revision
        },
        list: (request) => {
          requests.push(request)
          return list(request)
        },
        artwork: (id) => {
          artworkAsked.push(id)
          const data = covers.get(id)
          return data ? { contentType: 'image/jpeg', data } : null
        },
      },
      resolve: () => [],
      fetch: () => {
        throw new Error('Nothing is fetched here')
      },
    })
    provider = await createHoldingProvider({ baseUrl: await server.listen(), secret })
    invalidateProviders()
  }, 60_000)

  beforeEach(async () => {
    list = (request) => ledger.list(request)
    requests.length = 0
  })

  afterAll(async () => {
    await stopJobs()
    await server.close()
  })

  async function sync() {
    await runHoldingsSync({ providerId: provider.id })
    await drainJobs({ timeoutMs: 60_000 })
  }

  async function rows(): Promise<Row[]> {
    return [...await db.execute<Row>(sql`
      select f.id, h.item_id as "itemId", f.rel_path as "relPath", f.recording_id as "recordingId", f.album_id as "albumId",
        f.xmin::text as xmin, h.seen_run as "seenRun", r.title
      from media_files f join acquisition_holdings h on h.file_id = f.id left join recordings r on r.id = f.recording_id
      where h.provider_id = ${provider.id} order by f.rel_path`)]
  }

  async function state() {
    const [row] = await db.select().from(acquisitionProviders).where(eq(acquisitionProviders.id, provider.id))
    return row!
  }

  async function albumTitles(): Promise<string[]> {
    const found = await db.select({ title: albums.title }).from(albums).orderBy(albums.title)
    return found.map((album) => album.title)
  }

  const first = [held('First', 1), held('First', 2), held('Second', 1)]

  it('adds what the provider lists as remote files that are part of the collection', async () => {
    ledger.replace(first)
    await sync()

    const files = await db.select().from(mediaFiles).where(eq(mediaFiles.source, `holding:${provider.id}`)).orderBy(mediaFiles.relPath)
    expect(files.map((file) => file.relPath)).toEqual(['First/01.flac', 'First/02.flac', 'Second/01.flac'])
    for (const file of files) {
      expect(file).toMatchObject({ remote: true, collected: true, cached: false, probeStage: 1, container: 'flac', codec: 'flac', lossless: true, rootId: provider.rootId })
      expect(file.missingSince).not.toBeNull()
      expect(file.recordingId).not.toBeNull()
      expect(file.albumId).not.toBeNull()
      // When the provider says the file is from, not when the sync ran.
      expect(file.addedAt.toISOString()).toBe('2024-03-01T00:00:00.000Z')
    }
    expect(files[0]!.tags).toMatchObject({ title: 'First song 1', album: 'First', track: 1, date: '2019-05-17', year: 2019 })
    expect(await albumTitles()).toEqual(['First', 'Second'])
    expect(await trackAvailability(files.map((file) => file.recordingId!))).toEqual(new Map(files.map((file) => [file.recordingId!, 'remote'])))

    const [holding] = await db.select().from(acquisitionHoldings).where(eq(acquisitionHoldings.fileId, files[0]!.id))
    expect(holding).toMatchObject({ itemId: 'First/01.flac', version: '1', offer: { offerId: 'file:First/01.flac', format: 'flac', lossless: true } })
    expect(await state()).toMatchObject({ holdingsRunning: false, holdingsCursor: null, holdingsError: null, holdingsRevision: expect.any(String) })
    expect((await state()).holdingsCheckpoint).not.toBeNull()
    expect((await state()).holdingsSyncedAt).not.toBeNull()
  })

  it('writes no file row when nothing changed, in a changes-only listing and in a full one', async () => {
    const before = await rows()
    await sync()
    expect(requests.at(-1)).toMatchObject({ cursor: null, since: (await state()).holdingsCheckpoint })
    expect(await rows()).toEqual(before)

    await requestHoldingsSync(provider.id, { full: true })
    await drainJobs({ timeoutMs: 60_000 })
    expect(requests.at(-1)).toMatchObject({ cursor: null, since: null })
    const after = await rows()
    // Only the mark that the run saw them moved.
    expect(after.map(({ seenRun: _seen, ...row }) => row)).toEqual(before.map(({ seenRun: _seen, ...row }) => row))
    expect(after.every((row) => row.seenRun === (before[0]!.seenRun + 2))).toBe(true)
  })

  it('writes a changed item again and matches it again, keeping its row', async () => {
    const before = await rows()
    ledger.replace([held('First', 1, { version: '2', tags: { ...held('First', 1).tags, title: 'Renamed' } }), first[1]!, first[2]!])
    await sync()

    const after = await rows()
    expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id))
    expect(after[0]).toMatchObject({ itemId: 'First/01.flac', title: 'Renamed' })
    // The other album was not listed and not touched; the same album's other track only by its ingest.
    expect(after[2]).toEqual(before[2])
    expect({ ...after[1], xmin: '' }).toEqual({ ...before[1], xmin: '' })
    const [holding] = await db.select().from(acquisitionHoldings).where(eq(acquisitionHoldings.fileId, after[0]!.id))
    expect(holding!.version).toBe('2')
  })

  it('removes what a changes-only listing names as gone, with the catalog rows only it used', async () => {
    const before = await rows()
    const second = before.find((row) => row.relPath === 'Second/01.flac')!
    ledger.replace([held('First', 1, { version: '2', tags: { ...held('First', 1).tags, title: 'Renamed' } }), first[1]!])
    await sync()

    expect((await rows()).map((row) => row.relPath)).toEqual(['First/01.flac', 'First/02.flac'])
    expect(await albumTitles()).toEqual(['First'])
    expect(await db.select().from(recordings).where(eq(recordings.id, second.recordingId!))).toEqual([])
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.id, second.id))).toEqual([])
  })

  it('removes what a full listing no longer lists', async () => {
    ledger.replace([...first.slice(1), held('Third', 1)])
    // A provider that cannot say what changed: every listing is everything.
    list = (request) => ledger.list({ ...request, since: null })
    await sync()

    expect((await rows()).map((row) => row.relPath)).toEqual(['First/02.flac', 'Second/01.flac', 'Third/01.flac'])
    expect(await albumTitles()).toEqual(['First', 'Second', 'Third'])
  })

  it('keeps everything when the provider lists nothing at all', async () => {
    const before = await rows()
    const kept = ledger.list({ cursor: null, since: null, limit: 500 }).items
    ledger.replace([])
    await sync()

    const unmarked = (found: Row[]) => found.map(({ seenRun: _seen, ...row }) => row)
    expect(unmarked(await rows())).toEqual(unmarked(before))
    expect(await state()).toMatchObject({ holdingsRunning: false, holdingsCheckpoint: null, holdingsError: expect.stringContaining('listed nothing') })

    // The same in a full listing.
    await sync()
    expect(requests.at(-1)).toMatchObject({ since: null })
    expect((await rows()).map(({ id, recordingId }) => ({ id, recordingId }))).toEqual(before.map(({ id, recordingId }) => ({ id, recordingId })))
    expect((await state()).holdingsError).toContain('listed nothing')

    // Its storage is back: the same items are the same rows, and the error goes.
    ledger.replace(kept)
    await sync()
    expect((await rows()).map(({ id, recordingId, title }) => ({ id, recordingId, title }))).toEqual(before.map(({ id, recordingId, title }) => ({ id, recordingId, title })))
    expect((await state()).holdingsError).toBeNull()
  })

  it('removes nothing when the provider is busy or fails, and tries again at the next check', async () => {
    const before = await rows()
    list = () => {
      throw new ProviderBusyError('The folder is away', 60)
    }
    await requestHoldingsSync(provider.id, { full: true })
    await drainJobs({ timeoutMs: 60_000 })

    expect(await rows()).toEqual(before)
    expect(await state()).toMatchObject({ holdingsRevision: null, holdingsError: expect.stringContaining('429') })

    // The check sees a revision it has not synced and queues the sync.
    list = (request) => ledger.list(request)
    await checkProviders()
    await drainJobs({ timeoutMs: 60_000 })
    expect(await state()).toMatchObject({ holdingsError: null, holdingsRunning: false, holdingsRevision: ledger.revision })
    expect((await rows()).map((row) => row.id)).toEqual(before.map((row) => row.id))
  })

  it('continues an interrupted listing from the page it stopped at, and removes only at the end', async () => {
    ledger.replace([held('Fourth', 1), held('Fourth', 2), held('Fourth', 3), held('Fourth', 4), held('Fourth', 5)])
    let failures = 1
    list = (request) => {
      if (request.cursor !== null && failures > 0) {
        failures -= 1
        throw new Error('The provider fell over')
      }
      return ledger.list({ ...request, since: null, limit: 2 })
    }
    await sync()

    // Page one is in; the older holdings are still there, since the listing did not end.
    const midway = await rows()
    expect(midway.map((row) => row.relPath)).toEqual(['First/02.flac', 'Fourth/01.flac', 'Fourth/02.flac', 'Second/01.flac', 'Third/01.flac'])
    const paused = await state()
    expect(paused).toMatchObject({ holdingsRunning: true, holdingsFull: true, holdingsError: expect.stringContaining('500') })
    expect(paused.holdingsCursor).not.toBeNull()

    requests.length = 0
    await sync()
    expect(requests[0]!.cursor).toBe(paused.holdingsCursor)
    expect((await state()).holdingsRun).toBe(paused.holdingsRun)
    expect((await rows()).map((row) => row.relPath)).toEqual(['Fourth/01.flac', 'Fourth/02.flac', 'Fourth/03.flac', 'Fourth/04.flac', 'Fourth/05.flac'])
    expect(await state()).toMatchObject({ holdingsRunning: false, holdingsCursor: null, holdingsError: null })
    expect(await albumTitles()).toEqual(['Fourth'])
  })

  it('starts the listing again when the provider can no longer continue it', async () => {
    ledger.replace([held('Fourth', 1), held('Fourth', 2), held('Fourth', 3), held('Fifth', 1)])
    let expire = true
    list = (request) => {
      if (request.cursor !== null && expire) {
        expire = false
        throw new ListingExpiredError()
      }
      return ledger.list({ ...request, since: null, limit: 2 })
    }
    await sync()

    expect(requests.filter((request) => request.cursor === null)).toHaveLength(2)
    expect((await rows()).map((row) => row.relPath)).toEqual(['Fifth/01.flac', 'Fourth/01.flac', 'Fourth/02.flac', 'Fourth/03.flac'])
    expect(await state()).toMatchObject({ holdingsRunning: false, holdingsError: null })
  })

  it('reads everything when asked to while a changes-only listing was interrupted', async () => {
    ledger.replace([...ledger.list({ cursor: null, since: null, limit: 500 }).items, held('Sixth', 1), held('Sixth', 2), held('Sixth', 3)])
    let failures = 1
    list = (request) => {
      if (request.cursor !== null && failures > 0) {
        failures -= 1
        throw new Error('The provider fell over')
      }
      return ledger.list({ ...request, limit: 2 })
    }
    await sync()
    expect(requests[0]!.since).not.toBeNull()
    expect(await state()).toMatchObject({ holdingsRunning: true, holdingsFull: false })

    // The admin's "Sync now", or a holding its provider did not deliver.
    requests.length = 0
    await requestHoldingsSync(provider.id, { full: true })
    await drainJobs({ timeoutMs: 60_000 })
    expect(requests).toContainEqual(expect.objectContaining({ cursor: null, since: null }))
    expect(await state()).toMatchObject({ holdingsRunning: false, holdingsError: null })
    expect((await rows()).map((row) => row.relPath)).toContain('Sixth/03.flac')
  })

  it('keeps the row and its match when an item with a content id moves', async () => {
    ledger.replace([held('Moves', 1, { contentId: 'sha:one' }), held('Moves', 2, { contentId: 'sha:two' })])
    await sync()
    const before = await rows()
    expect(before.map((row) => row.relPath)).toEqual(['Moves/01.flac', 'Moves/02.flac'])
    await db.update(mediaFiles).set({ matchStatus: 'matched', matchLocked: true }).where(eq(mediaFiles.id, before[0]!.id))

    // Changes only: the old id is named as removed and the new one listed.
    const moved = { ...held('Moves', 1, { contentId: 'sha:one' }), id: 'Elsewhere/01.flac', path: 'Elsewhere/01.flac', offerId: 'file:Elsewhere/01.flac' }
    ledger.replace([moved, held('Moves', 2, { contentId: 'sha:two' })])
    await sync()
    let after = await rows()
    expect(after.map((row) => ({ id: row.id, itemId: row.itemId, relPath: row.relPath, recordingId: row.recordingId }))).toEqual([
      { id: before[0]!.id, itemId: 'Elsewhere/01.flac', relPath: 'Elsewhere/01.flac', recordingId: before[0]!.recordingId },
      { id: before[1]!.id, itemId: 'Moves/02.flac', relPath: 'Moves/02.flac', recordingId: before[1]!.recordingId },
    ])
    const [file] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, before[0]!.id))
    expect(file).toMatchObject({ matchStatus: 'matched', matchLocked: true })
    const [holding] = await db.select().from(acquisitionHoldings).where(eq(acquisitionHoldings.fileId, before[0]!.id))
    expect(holding!.offer).toMatchObject({ offerId: 'file:Elsewhere/01.flac' })

    // And in a full listing, where the old id is simply not listed any more.
    const back = { ...moved, id: 'Back/01.flac', path: 'Back/01.flac', offerId: 'file:Back/01.flac' }
    ledger.replace([back, held('Moves', 2, { contentId: 'sha:two' })])
    list = (request) => ledger.list({ ...request, since: null })
    await sync()
    after = await rows()
    expect(after.map((row) => ({ id: row.id, relPath: row.relPath, recordingId: row.recordingId }))).toEqual([
      { id: before[0]!.id, relPath: 'Back/01.flac', recordingId: before[0]!.recordingId },
      { id: before[1]!.id, relPath: 'Moves/02.flac', recordingId: before[1]!.recordingId },
    ])
  })

  it('in a full listing, does not take a copy listed before its original for the original moved', async () => {
    const original = held('Kept', 1, { contentId: 'sha:kept' })
    ledger.replace([...ledger.list({ cursor: null, since: null, limit: 500 }).items, original])
    await sync()
    const [before] = (await rows()).filter((row) => row.itemId === original.id)
    await db.update(mediaFiles).set({ matchStatus: 'matched', matchLocked: true }).where(eq(mediaFiles.id, before!.id))

    // A copy with the same content, at a path the listing reaches first, one item per page.
    const copy = { ...original, id: 'A copy/01.flac', path: 'A copy/01.flac', offerId: 'file:A copy/01.flac' }
    ledger.replace([...ledger.list({ cursor: null, since: null, limit: 500 }).items, copy])
    list = (request) => ledger.list({ ...request, since: null, limit: 1 })
    await sync()
    const after = await rows()
    expect(after.find((row) => row.itemId === original.id)).toMatchObject({ id: before!.id, relPath: original.path, recordingId: before!.recordingId })
    const copied = after.find((row) => row.itemId === copy.id)
    expect(copied!.id).not.toBe(before!.id)
    const [file] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, before!.id))
    expect(file).toMatchObject({ matchStatus: 'matched', matchLocked: true })

    // Gone again, so the next tests start from what they expect.
    ledger.replace(ledger.list({ cursor: null, since: null, limit: 500 }).items.filter((item) => item.id !== original.id && item.id !== copy.id))
    list = (request) => ledger.list(request)
    await sync()
  })

  it('treats an item without a content id that moved as removed and added', async () => {
    const before = await rows()
    ledger.replace([{ ...held('Moves', 2), id: 'Other/02.flac', path: 'Other/02.flac' }, ...ledger.list({ cursor: null, since: null, limit: 500 }).items.filter((item) => item.id !== 'Moves/02.flac')])
    await sync()
    const after = await rows()
    expect(after.map((row) => row.relPath)).toEqual(['Back/01.flac', 'Other/02.flac'])
    expect(after[1]!.id).not.toBe(before[1]!.id)
  })

  it('survives a provider that lists two items at one path', async () => {
    const twin = { ...held('Twins', 1), id: 'twin-b' }
    ledger.replace([{ ...held('Twins', 1), id: 'twin-a' }, twin])
    list = (request) => ledger.list({ ...request, since: null })
    await sync()
    expect((await rows()).map((row) => row.relPath).sort()).toEqual(['Twins/01 [twin-b].flac', 'Twins/01.flac'])
  })

  it('gives an album the cover its provider lists, and leaves an album that has one alone', async () => {
    covers.set('cover:art', await sharp({ create: { width: 64, height: 64, channels: 3, background: '#335577' } }).jpeg().toBuffer())
    covers.set('cover:junk', new TextEncoder().encode('not an image'))
    const others = ledger.list({ cursor: null, since: null, limit: 500 }).items
    ledger.replace([
      ...others,
      held('Art', 1, { artwork: { id: 'cover:art' } }), held('Art', 2, { artwork: { id: 'cover:art' } }),
      held('Junk', 1, { artwork: { id: 'cover:junk' } }), held('Gone', 1, { artwork: { id: 'cover:gone' } }),
    ])
    list = (request) => ledger.list(request)
    await sync()

    const art = async (title: string) => (await db.select({ id: albums.id, artworkAssetId: albums.artworkAssetId }).from(albums).where(eq(albums.title, title)))[0]!
    const cover = (await art('Art')).artworkAssetId
    expect(cover).not.toBeNull()
    expect((await art('Junk')).artworkAssetId).toBeNull()
    expect((await art('Gone')).artworkAssetId).toBeNull()
    expect(artworkAsked.toSorted()).toEqual(['cover:art', 'cover:gone', 'cover:junk'])

    // A retag brings the album through its ingest again: the cover it has is kept and not fetched again.
    artworkAsked.length = 0
    ledger.replace(ledger.list({ cursor: null, since: null, limit: 500 }).items.map((item) => item.path === 'Art/01.flac' ? { ...item, version: '2', tags: { ...item.tags, title: 'Retitled' } } : item))
    await sync()
    expect((await art('Art')).artworkAssetId).toBe(cover)
    expect(artworkAsked).toEqual([])

    ledger.replace(others)
    await sync()
  })

  it('does not count the revision as part of what the provider is', () => {
    const capabilities = { protocol: 1 as const, name: 'Archive', coverage: 'must_resolve' as const, kinds: ['recording' as const], formats: [], maxConcurrent: 2 }
    expect(providerIdentity({ ...capabilities, holdings: { revision: 'a' } })).toBe(providerIdentity({ ...capabilities, holdings: { revision: 'b' } }))
    expect(providerIdentity({ ...capabilities, holdings: { revision: 'a' } })).not.toBe(providerIdentity(capabilities))
  })

  it('removes every holding and the stand-in root when asked to, and stops a run that was under way', async () => {
    expect((await rows()).length).toBeGreaterThan(0)
    await db.update(acquisitionProviders).set({ includeInCollection: false }).where(eq(acquisitionProviders.id, provider.id))
    expect(await removeHoldings(provider.id)).toBe(2)

    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.source, `holding:${provider.id}`))).toEqual([])
    expect(await db.select().from(libraryRoots).where(eq(libraryRoots.kind, 'provider'))).toEqual([])
    expect(await albumTitles()).toEqual([])

    // With the option off a sync does nothing.
    requests.length = 0
    await sync()
    expect(requests).toEqual([])
    expect(await rows()).toEqual([])
  })
})
