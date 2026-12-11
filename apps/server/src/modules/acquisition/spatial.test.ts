import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { tonePitch } from '@squirmy/adapter-mock'
import { AcquisitionPolicy, AcquireResponse, AlbumAcquirableFormats, AlbumDetail, type ProviderOffer, type ProviderResolveItem } from '@squirmy/contracts'
import { createProviderServer, ProviderBusyError, type ProviderServer } from '@squirmy/provider-kit'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db, getSql } from '../../database/client.js'
import { acquisitionJobs, acquisitionMisses, acquisitionOffers, albums, mediaFiles } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { getImport, importsModule } from '../imports/index.js'
import { libraryModule } from '../library/index.js'
import { insertRoot } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { acquisitionModule } from './index.js'
import { chooseOffer, configureAcquisition } from './jobs.js'
import type { Outcome } from './outcomes.js'
import { updateAcquisitionPolicy } from './policy.js'
import { requestRecording } from './coverage.js'
import { createProvider, deleteProvider, updateProvider } from './providers.js'
import { trustSeeds } from '../sessions/entries.js'
import { selectFile } from '../streaming/select.js'

const stereo = { offerId: 'stereo', format: 'm4a', lossless: false, channels: 2, bitrate: 128_000 } satisfies ProviderOffer
const atmos = { offerId: 'atmos', format: 'eac3', lossless: false, spatial: 'dolby_atmos', channels: 6, bitrate: 768_000 } satisfies ProviderOffer
const lossless = { offerId: 'lossless', format: 'flac', lossless: true, sampleRate: 44_100, bitDepth: 16 } satisfies ProviderOffer
const hiRes = { ...lossless, offerId: 'hi-res', sampleRate: 96_000, bitDepth: 24, label: 'High resolution studio master' } satisfies ProviderOffer

describe('spatial offers', () => {
  it('keeps stereo and Atmos separate and ranks valid Atmos offers by bitrate', () => {
    const offers: ProviderOffer[] = [
      stereo, { ...atmos, offerId: 'lower', bitrate: 384_000 }, atmos,
      { ...atmos, offerId: 'paid', bitrate: 900_000, price: { amount: '1.00', currency: 'USD' } },
      { ...atmos, offerId: 'expired', bitrate: 900_000, expiresAt: '2000-01-01T00:00:00.000Z' },
    ]
    expect(chooseOffer(offers, true)).toEqual(stereo)
    expect(chooseOffer(offers, false, null)).toEqual(stereo)
    expect(chooseOffer(offers, true, 'dolby_atmos')).toEqual(atmos)
    expect(chooseOffer([atmos], true)).toBeNull()
    expect(chooseOffer([stereo], true, 'dolby_atmos')).toBeNull()
    expect(chooseOffer([{ ...stereo, spatial: null }], true)?.offerId).toBe('stereo')
  })

  it('picks the best offer within the requested tier and applies the stereo preference for default jobs', () => {
    const highest = { ...hiRes, offerId: 'higher', sampleRate: 192_000, bitDepth: 16 }
    const betterLossy = { ...stereo, offerId: 'higher-bitrate', bitrate: 320_000 }
    const offers = [stereo, betterLossy, atmos, lossless, hiRes, highest]
    expect(chooseOffer(offers, true, 'lossless')).toEqual(lossless)
    expect(chooseOffer(offers, false, 'hi_res_lossless')).toEqual(highest)
    expect(chooseOffer(offers, true, 'lossy')).toEqual(betterLossy)
    expect(chooseOffer(offers, false)).toEqual(betterLossy)
    expect(chooseOffer(offers, true)).toEqual(highest)
  })
})

describe('acquiring audio tiers', () => {
  useTestDatabase()
  const secret = 'spatial-test-provider'
  type User = Awaited<ReturnType<typeof signIn>>
  let admin: User
  let member: User
  let viewer: User
  let app: FastifyInstance
  let provider: ProviderServer
  let providerId: string
  let rootDir: string
  let rootId: string
  let serial = 0
  const stereoOnly = new Set<string>()
  const atmosOnly = new Set<string>()
  const empty = new Set<string>()
  const noWholeAlbum = new Set<string>()
  const albumOnlyAtmos = new Set<string>()
  const deliverStereo = new Set<string>()
  const held = new Map<string, Promise<void>>()
  const albumOffers = new Map<string, ProviderOffer[]>()
  const albumQueries = new Map<string, boolean[]>()
  const offers = new Map<string, { item: ProviderResolveItem; offer: ProviderOffer }>()

  function startProvider() {
    return createProviderServer({
      secret,
      capabilities: { name: 'Tone provider', coverage: 'assume_available', formats: ['m4a', 'FLAC', 'EAC3'], kinds: ['album', 'recording'], maxConcurrent: 4 },
      resolve(item) {
        const title = item.kind === 'album' ? item.album.title : item.recording.title
        if (empty.has(title)) return []
        if (item.kind === 'album') {
          albumQueries.set(title, item.album.tracks.map((track) => track.wanted === true))
          if (noWholeAlbum.has(title)) return []
        }
        const variants: readonly ProviderOffer[] = albumOffers.get(title) ?? (stereoOnly.has(title) ? [stereo] : atmosOnly.has(title) ? [atmos] : [stereo, atmos])
        const filtered = item.kind === 'recording' && albumOnlyAtmos.has(item.recording.album?.title ?? '')
          ? variants.filter((entry) => entry.spatial !== 'dolby_atmos')
          : variants
        return filtered.map((entry) => {
          const offerId = String(++serial)
          const offer = { ...entry, offerId }
          offers.set(offerId, { item, offer })
          return offer
        })
      },
      async fetch(offerId) {
        const { item, offer } = offers.get(offerId)!
        await held.get(item.kind === 'album' ? item.album.title : item.recording.title)
        const album = item.kind === 'album' ? item.album : item.recording.album
        const artist = item.kind === 'album' ? item.album.artist : item.recording.artist
        const tracks = item.kind === 'album'
          ? item.album.tracks.filter((track) => track.wanted !== false)
          : [{ ...item.recording, position: item.recording.album?.position ?? 1, disc: item.recording.album?.disc ?? 1 }]
        const folder = await mkdtemp(path.join(tmpdir(), 'squirmy-spatial-tone-'))
        const files = []
        for (const track of tracks) {
          const wrongTier = deliverStereo.has(track.title)
          const eac3 = offer.spatial === 'dolby_atmos' && !wrongTier
          const flac = offer.lossless && !wrongTier
          const name = `${track.disc}-${track.position}.${flac ? 'flac' : 'm4a'}`
          const file = await makeTone(folder, {
            path: name, eac3, layout: eac3 ? '5.1(side)' : 'stereo', sampleRate: eac3 ? 48_000 : offer.sampleRate ?? 44_100,
            bitDepth: flac ? (offer.bitDepth === 24 ? 24 : 16) : undefined,
            durationSec: (track.durationMs ?? 2000) / 1000, frequency: Number(tonePitch(artist, track.title)),
            tags: { title: track.title, artist, album_artist: artist, album: album?.title ?? 'Single', track: track.position, disc: track.disc },
          })
          files.push({ path: file, name })
        }
        return { files, cleanup: () => rm(folder, { recursive: true, force: true }) }
      },
    })
  }

  beforeAll(async () => {
    await updateServerSettings({ musicBrainzEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false, lrclibEnabled: false })
    app = await buildApp()
    await app.listen({ host: '127.0.0.1', port: 0 })
    for (const module of [libraryModule, matchingModule, importsModule, acquisitionModule]) await module.jobs!(jobs)
    await startJobs({ work: true })
    configureAcquisition({ pollMs: 50 })
    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-spatial-')))
    rootId = (await insertRoot({ name: 'Fetched', path: rootDir, mode: 'managed', watch: false })).id
    const deliveryBaseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    await updateAcquisitionPolicy({ deliveryBaseUrl, targetRootId: rootId })
    provider = startProvider()
    providerId = (await createProvider({ name: 'Tone provider', secret, baseUrl: await provider.listen(), enabled: true, priority: 0 })).id
    admin = await signIn({ role: 'admin' })
    member = await signIn({ canAcquire: true })
    viewer = await signIn({ canAcquire: false })
  })

  afterAll(async () => {
    await acquisitionModule.stop!()
    await stopJobs()
    await provider?.close()
    await app?.close()
    if (rootDir) await rm(rootDir, { recursive: true, force: true })
  })

  const jobsFor = (recordingId: string) => db.select().from(acquisitionJobs)
    .where(sql`${acquisitionJobs.recordingIds} @> array[${recordingId}]::uuid[]`).orderBy(acquisitionJobs.id)
  const filesFor = (recordingId: string) => db.select().from(mediaFiles)
    .where(and(eq(mediaFiles.recordingId, recordingId), isNull(mediaFiles.missingSince)))
  const page = async (albumId: string, user = member) => body(await app.inject({ url: `/api/v1/albums/${albumId}`, headers: user.headers }), AlbumDetail)
  const getFormats = (albumId: string, user = member) => app.inject({ url: `/api/v1/albums/${albumId}/acquire/formats`, headers: user.headers })
  const formats = async (albumId: string) => body(await getFormats(albumId), AlbumAcquirableFormats)
  const post = (url: string) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: member.headers })
  const release = async (title: string, owned = false) => {
    const { albumId, releaseId, tracks } = await createAlbum({ title, owned, rootId, tracks: [{ title, durationMs: 2000 }] })
    return { albumId, releaseId, recordingId: tracks[0]!.recordingId }
  }

  async function settle(recordingId: string, statuses: string[]) {
    await expect.poll(async () => {
      await drainJobs()
      return (await jobsFor(recordingId)).map((job) => job.status)
    }, { timeout: 25_000, interval: 50 }).toEqual(statuses)
    await drainJobs()
    return jobsFor(recordingId)
  }

  it('delivers Atmos to an album with a stereo M4A and keeps both files', async () => {
    const { albumId, releaseId, recordingId } = await release('The Atrium')
    const url = `/albums/${albumId}/acquire`
    expect(body(await post(url), AcquireResponse, 202).items[0]?.spatial).toBeNull()
    await settle(recordingId, ['completed'])
    const [original] = await filesFor(recordingId)
    const before = await readFile(path.join(rootDir, original!.relPath))
    expect(original).toMatchObject({ codec: 'aac', channels: 2, albumId, releaseId })
    expect((await page(albumId, admin)).dolbyAtmosAvailable).toBe(true)
    expect((await page(albumId, viewer)).dolbyAtmosAvailable).toBeUndefined()

    expect(body(await post(`${url}?spatial=dolby_atmos`), AcquireResponse, 202).items[0]).toMatchObject({ spatial: 'dolby_atmos', tier: 'dolby_atmos' })
    const [, job] = await settle(recordingId, ['completed', 'completed'])
    expect(job).toMatchObject({ albumId, spatial: 'dolby_atmos', offer: { spatial: 'dolby_atmos', channels: 6 } })
    expect(job!.idempotencyKey).toBe(`album:${albumId}:dolby_atmos:${job!.id}`)
    expect((await getImport(job!.importId!)).counts).toMatchObject({ duplicatesSkipped: 0, filesFiled: 1 })
    const kept = await filesFor(recordingId)
    expect(kept).toHaveLength(2)
    const surround = kept.find((file) => file.codec === 'eac3')!
    expect(surround).toMatchObject({ albumId, releaseId, channels: 6, audioHash: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(surround.audioHash).not.toBe(original!.audioHash)
    expect(path.dirname(surround.relPath)).toBe(path.dirname(original!.relPath))
    expect(surround.relPath).toMatch(/ \(Dolby Atmos\)\.m4a$/)
    expect(await readFile(path.join(rootDir, original!.relPath))).toEqual(before)
    expect(await readFile(path.join(rootDir, surround.relPath))).not.toEqual(before)
    const detail = await page(albumId)
    expect(detail.ownedVersions?.map((version) => version.quality.tier)).toEqual(['lossy', 'dolby_atmos'])
    expect(detail.dolbyAtmosAvailable).toBeUndefined()
    expect(errorCode(await post(`${url}?spatial=dolby_atmos`), 409)).toBe('already_available')
    expect(errorCode(await post(`${url}?tier=dolby_atmos`), 409)).toBe('already_available')
    albumOffers.set('The Atrium', [stereo, atmos, lossless])
    body(await post(`${url}?tier=lossless`), AcquireResponse, 202)
    await settle(recordingId, ['completed', 'completed', 'completed'])
    expect((await page(albumId)).ownedVersions?.map((version) => version.quality.tier)).toEqual(['lossless', 'lossy', 'dolby_atmos'])
    expect(await readFile(path.join(rootDir, original!.relPath))).toEqual(before)
  })

  it('uses fresh recording offers for required and optimistic coverage', async () => {
    const { albumId, recordingId } = await release('A Small Room', true)
    const cache = (offers: ProviderOffer[], resolvedAt = new Date()) => db.insert(acquisitionOffers)
      .values({ providerId, recordingId, offers, resolvedAt })
      .onConflictDoUpdate({ target: [acquisitionOffers.providerId, acquisitionOffers.recordingId], set: { offers, resolvedAt } })

    expect((await page(albumId)).dolbyAtmosAvailable).toBe(true)
    await cache([stereo])
    expect((await page(albumId)).dolbyAtmosAvailable).toBeUndefined()
    await cache([atmos], new Date(0))
    expect((await page(albumId)).dolbyAtmosAvailable).toBe(true)
    try {
      await updateProvider(providerId, { coverage: 'must_resolve' })
      expect((await page(albumId)).dolbyAtmosAvailable).toBeUndefined()
      await cache([atmos])
      expect((await page(albumId)).dolbyAtmosAvailable).toBe(true)
      await updateProvider(providerId, { enabled: false })
      expect((await page(albumId)).dolbyAtmosAvailable).toBeUndefined()
    } finally {
      await updateProvider(providerId, { coverage: 'assume_available', enabled: true })
    }
  })

  it('lists the best offer per tier across album and recording providers, with ownership and active jobs', async () => {
    const title = 'Four formats'
    const { albumId, releaseId, tracks } = await createAlbum({ title, rootId, owned: [0], tracks: [{ title: 'The opening' }, { title: 'The closer' }] })
    albumOffers.set(title, [stereo, { ...atmos, format: 'm4a' }, lossless, { ...hiRes, sampleRate: 48_000 }, hiRes])
    let recordingCalls = 0
    let busyCalls = 0
    const recordingProvider = createProviderServer({
      secret,
      capabilities: { name: 'Recording provider', coverage: 'must_resolve', formats: ['m4a'], kinds: ['recording'], maxConcurrent: 1 },
      resolve(item) {
        recordingCalls += 1
        if (item.kind !== 'recording' || item.recording.title !== 'The opening') return []
        return [
          { ...stereo, bitrate: 256_000, label: 'Stereo AAC' },
          { ...stereo, bitrate: 320_000, price: { amount: '1.00', currency: 'USD' } },
          { ...stereo, bitrate: 320_000, expiresAt: '2000-01-01T00:00:00.000Z' },
        ]
      },
      fetch: () => { throw new Error('No delivery expected') },
    })
    const busyProvider = createProviderServer({
      secret,
      capabilities: { name: 'Busy provider', coverage: 'assume_available', formats: [], kinds: ['album'], maxConcurrent: 1 },
      resolve() {
        busyCalls += 1
        throw new ProviderBusyError()
      },
      fetch: () => { throw new Error('No delivery expected') },
    })
    const added: string[] = []
    const trackJobId = newId()
    const legacyJobId = newId()
    try {
      added.push((await createProvider({ name: 'Recording provider', secret, baseUrl: await recordingProvider.listen(), enabled: true, priority: 10 })).id)
      added.push((await createProvider({ name: 'Busy provider', secret, baseUrl: await busyProvider.listen(), enabled: true, priority: 20 })).id)
      const [opening, closer] = tracks
      const recordingId = closer!.recordingId
      await db.insert(acquisitionJobs).values([
        { id: trackJobId, providerId, recordingId, recordingIds: [recordingId], idempotencyKey: `recording:${recordingId}:hi_res_lossless`, tier: 'hi_res_lossless', status: 'downloading' },
        { id: legacyJobId, providerId, albumId, recordingIds: [opening!.recordingId, recordingId], idempotencyKey: `album:${albumId}:dolby_atmos`, spatial: 'dolby_atmos', status: 'downloading' },
      ])
      expect(await formats(albumId)).toEqual({ albumId, items: [
        { tier: 'hi_res_lossless', versionId: `${releaseId}:hi_res_lossless`, label: 'High resolution studio master', quality: { tier: 'hi_res_lossless', codec: 'flac', sampleRate: 96_000, bitDepth: 24, bitrate: null }, trackCount: 2, ownedTrackCount: 0, missingTrackCount: 2, inFlight: true },
        { tier: 'lossless', versionId: `${releaseId}:lossless`, label: null, quality: { tier: 'lossless', codec: 'flac', sampleRate: 44_100, bitDepth: 16, bitrate: null }, trackCount: 2, ownedTrackCount: 1, missingTrackCount: 1, inFlight: false },
        { tier: 'lossy', versionId: `${releaseId}:lossy`, label: 'Stereo AAC', quality: { tier: 'lossy', codec: 'aac', sampleRate: null, bitDepth: null, bitrate: 256_000 }, trackCount: 2, ownedTrackCount: 0, missingTrackCount: 2, inFlight: false },
        { tier: 'dolby_atmos', versionId: `${releaseId}:dolby_atmos`, label: null, quality: { tier: 'dolby_atmos', codec: 'eac3', sampleRate: null, bitDepth: null, bitrate: 768_000 }, trackCount: 2, ownedTrackCount: 0, missingTrackCount: 2, inFlight: true },
      ] })
      expect(albumQueries.get(title)).toEqual([true, true])
      expect([recordingCalls, busyCalls]).toEqual([2, 1])
      expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.providerId, added[0]!))).toEqual([])
      await db.update(acquisitionJobs).set({ status: 'completed', completedAt: new Date() }).where(eq(acquisitionJobs.id, trackJobId))
      expect((await formats(albumId)).items[0]?.inFlight).toBe(false)
      expect(recordingCalls).toBe(2)
    } finally {
      for (const id of [trackJobId, legacyJobId]) await db.delete(acquisitionJobs).where(eq(acquisitionJobs.id, id))
      for (const id of added) await deleteProvider(id)
      await Promise.all([recordingProvider.close(), busyProvider.close()])
    }
  })

  it('checks access, follows album redirects and returns an empty list without tracks or providers', async () => {
    const { albumId } = await release('Current album')
    const redirect = await release('Old album')
    await db.update(albums).set({ mergedIntoId: albumId }).where(eq(albums.id, redirect.albumId))
    expect(errorCode(await getFormats(albumId, viewer), 403)).toBe('acquire_not_allowed')
    expect(errorCode(await getFormats(newId()), 404)).toBe('album_not_found')
    expect((await formats(redirect.albumId)).albumId).toBe(albumId)
    const noTracks = await createAlbum({ tracks: [] })
    expect(await formats(noTracks.albumId)).toEqual({ albumId: noTracks.albumId, items: [] })
    expect((await page(albumId)).canAcquireFormats).toBe(true)
    expect((await page(albumId, viewer)).canAcquireFormats).toBeUndefined()
    try {
      await updateProvider(providerId, { enabled: false })
      expect(await formats(albumId)).toEqual({ albumId, items: [] })
      expect((await page(albumId)).canAcquireFormats).toBeUndefined()
    } finally {
      await updateProvider(providerId, { enabled: true })
    }
  })

  it('adds lossy, lossless and hi-res stereo versions to an Atmos-only album', async () => {
    const title = 'Three stereo versions'
    const { albumId, releaseId, recordingId } = await release(title)
    const url = `/albums/${albumId}/acquire`
    albumOffers.set(title, [stereo, lossless, hiRes, atmos])
    body(await post(`${url}?tier=dolby_atmos`), AcquireResponse, 202)
    await settle(recordingId, ['completed'])
    expect((await formats(albumId)).items.map(({ tier, ownedTrackCount, missingTrackCount }) => [tier, ownedTrackCount, missingTrackCount])).toEqual([
      ['hi_res_lossless', 0, 1], ['lossless', 0, 1], ['lossy', 0, 1], ['dolby_atmos', 1, 0],
    ])
    expect(errorCode(await post(`${url}?tier=dolby_atmos`), 409)).toBe('already_available')
    const lossyJob = body(await post(`${url}?tier=lossy`), AcquireResponse, 202).items[0]
    // An explicit tier takes precedence over the compatibility parameter.
    const losslessJob = body(await post(`${url}?tier=lossless&spatial=dolby_atmos`), AcquireResponse, 202).items[0]
    expect(lossyJob).toMatchObject({ tier: 'lossy', spatial: null })
    expect(losslessJob).toMatchObject({ tier: 'lossless', spatial: null })
    await settle(recordingId, ['completed', 'completed', 'completed'])
    body(await post(`${url}?tier=hi_res_lossless`), AcquireResponse, 202)
    await settle(recordingId, ['completed', 'completed', 'completed', 'completed'])
    const files = await filesFor(recordingId)
    expect(files.map((file) => file.codec).sort()).toEqual(['aac', 'eac3', 'flac', 'flac'])
    expect(files.every((file) => file.albumId === albumId && file.releaseId === releaseId)).toBe(true)
    const versions = (await page(albumId)).ownedVersions!
    expect(versions.map((version) => version.quality.tier)).toEqual(['hi_res_lossless', 'lossless', 'lossy', 'dolby_atmos'])
    for (const version of versions) {
      const saved = await app.inject({ method: 'PUT', url: `/api/v1/me/versions/album/${albumId}`, headers: member.headers, payload: { versionId: version.id } })
      expect(saved.statusCode).toBe(200)
      expect((await page(albumId)).versionId).toBe(version.id)
      expect(errorCode(await post(`${url}?tier=${version.quality.tier}`), 409)).toBe('already_available')
    }
  })

  it('discards a wrong-tier delivery and keeps stereo misses clear for explicit fetches', async () => {
    const title = 'Wrong format'
    const { albumId, recordingId } = await release(title)
    albumOffers.set(title, [atmos, lossless])
    const url = `/albums/${albumId}/acquire`
    body(await post(`${url}?tier=dolby_atmos`), AcquireResponse, 202)
    await settle(recordingId, ['completed'])
    deliverStereo.add(title)
    body(await post(`${url}?tier=lossless`), AcquireResponse, 202)
    const [, wrong] = await settle(recordingId, ['completed', 'failed'])
    expect(wrong!.importId).toBeTruthy()
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.importId, wrong!.importId!))).toEqual([])
    expect((await page(albumId)).ownedVersions?.map((version) => version.quality.tier)).toEqual(['dolby_atmos'])
    albumOffers.set(title, [atmos])
    body(await post(`/tracks/${recordingId}/acquire?albumId=${albumId}&tier=lossless`), AcquireResponse, 202)
    await settle(recordingId, ['completed', 'failed', 'failed'])
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, recordingId))).toEqual([])
  })

  it('keeps the requested tier when the album falls back to recording jobs', async () => {
    const title = 'Track by track'
    const { albumId, recordingId } = await release(title)
    albumOffers.set(title, [stereo, lossless])
    body(await post(`/albums/${albumId}/acquire?tier=lossy`), AcquireResponse, 202)
    await settle(recordingId, ['completed'])
    noWholeAlbum.add(title)
    body(await post(`/albums/${albumId}/acquire?tier=lossless`), AcquireResponse, 202)
    const [, albumJob, trackJob] = await settle(recordingId, ['completed', 'failed', 'completed'])
    expect(albumJob).toMatchObject({ recordingId: null, tier: 'lossless' })
    expect(trackJob).toMatchObject({ recordingId, albumId, tier: 'lossless', spatial: null })
    expect((await page(albumId)).ownedVersions?.map((version) => version.quality.tier)).toEqual(['lossless', 'lossy'])
  })

  it('keeps stereo available when a spatial resolve or delivery fails', async () => {
    const { albumId, recordingId } = await release('One Speaker')
    const url = `/tracks/${recordingId}/acquire?albumId=${albumId}`
    body(await post(url), AcquireResponse, 202)
    await settle(recordingId, ['completed'])
    // The provider offers Atmos but sends the same stereo audio it sent for the first job.
    deliverStereo.add('One Speaker')
    body(await post(`${url}&spatial=dolby_atmos`), AcquireResponse, 202)
    await settle(recordingId, ['completed', 'failed'])
    expect(await filesFor(recordingId)).toHaveLength(1)

    const missing = await release('The Empty Room', true)
    const missingId = missing.recordingId
    empty.add('The Empty Room')
    body(await post(`/tracks/${missingId}/acquire?albumId=${missing.albumId}&spatial=dolby_atmos`), AcquireResponse, 202)
    await settle(missingId, ['failed'])
    expect(await db.select().from(acquisitionMisses).where(sql`${acquisitionMisses.entityId} in (${recordingId}, ${missingId})`)).toEqual([])
    expect((await page(albumId)).discs[0]!.tracks[0]!.availability).toBe('server')
    expect((await page(missing.albumId)).discs[0]!.tracks[0]!.availability).toBe('server')
    expect((await page(missing.albumId)).dolbyAtmosAvailable).toBeUndefined()
  })

  it('deduplicates active jobs by format and files concurrent deliveries', async () => {
    const title = 'Two simultaneous mixes'
    const { albumId, recordingId } = await release(title)
    const url = `/tracks/${recordingId}/acquire?albumId=${albumId}`
    let releaseDelivery!: () => void
    held.set(title, new Promise<void>((resolve) => { releaseDelivery = resolve }))
    try {
      const normal = body(await post(url), AcquireResponse, 202).items[0]!
      const spatial = body(await post(`${url}&spatial=dolby_atmos`), AcquireResponse, 202).items[0]!
      expect(spatial.id).not.toBe(normal.id)
      expect(body(await post(url), AcquireResponse, 202).items[0]?.id).toBe(normal.id)
      expect(body(await post(`${url}&tier=dolby_atmos`), AcquireResponse, 202).items[0]?.id).toBe(spatial.id)
      expect((await jobsFor(recordingId)).map((job) => job.idempotencyKey)).toEqual([
        `recording:${recordingId}`, `recording:${recordingId}:dolby_atmos`,
      ])
    } finally {
      releaseDelivery()
      held.delete(title)
    }
    await settle(recordingId, ['completed', 'completed'])
    const files = await filesFor(recordingId)
    expect(files).toHaveLength(2)
    expect(new Set(files.map((file) => path.dirname(file.relPath))).size).toBe(1)
    expect(new Set(files.map((file) => file.relPath)).size).toBe(2)
    expect(files.every((file) => file.relPath.startsWith('_Fetched/'))).toBe(true)
  })

  it('keeps Atmos offers available when a provider has no stereo offer', async () => {
    const { albumId, recordingId } = await release('Surround only')
    atmosOnly.add('Surround only')
    const url = `/tracks/${recordingId}/acquire?albumId=${albumId}`
    body(await post(url), AcquireResponse, 202)
    await settle(recordingId, ['failed'])
    expect(await filesFor(recordingId)).toEqual([])
    const detail = await page(albumId)
    expect(detail.discs[0]!.tracks[0]!.availability).toBe('none')
    expect(detail.dolbyAtmosAvailable).toBe(true)
    body(await post(`${url}&spatial=dolby_atmos`), AcquireResponse, 202)
    await settle(recordingId, ['failed', 'completed'])
    expect(await filesFor(recordingId)).toMatchObject([{ codec: 'eac3', channels: 6 }])
  })

  it('fetches a companion for a stereo track or album only when the policy is enabled', async () => {
    const policyUrl = '/api/v1/admin/acquisition/policy'
    const patchPolicy = async (fetchDolbyAtmos: boolean) => body(await app.inject({
      method: 'PATCH', url: policyUrl, headers: admin.headers, payload: { fetchDolbyAtmos },
    }), AcquisitionPolicy)
    expect(body(await app.inject({ url: policyUrl, headers: admin.headers }), AcquisitionPolicy).fetchDolbyAtmos).toBe(false)
    try {
      expect((await patchPolicy(true)).fetchDolbyAtmos).toBe(true)
      for (const kind of ['track', 'album']) {
        const { albumId, recordingId } = await release(`The ${kind} in surround`)
        const url = kind === 'track' ? `/tracks/${recordingId}/acquire?albumId=${albumId}` : `/albums/${albumId}/acquire`
        body(await post(url), AcquireResponse, 202)
        const finished = await settle(recordingId, ['completed', 'completed'])
        expect(finished.map((job) => job.spatial)).toEqual([null, 'dolby_atmos'])
      }
      const requested = await release('A requested stereo tier')
      body(await post(`/albums/${requested.albumId}/acquire?tier=lossy`), AcquireResponse, 202)
      const finished = await settle(requested.recordingId, ['completed', 'completed'])
      expect(finished.map((job) => job.tier)).toEqual(['lossy', 'dolby_atmos'])
      const { albumId, recordingId } = await release('Stereo program')
      stereoOnly.add('Stereo program')
      body(await post(`/tracks/${recordingId}/acquire?albumId=${albumId}`), AcquireResponse, 202)
      await settle(recordingId, ['completed', 'failed'])
      expect((await page(albumId)).discs[0]!.tracks[0]!.availability).toBe('server')
    } finally {
      expect((await patchPolicy(false)).fetchDolbyAtmos).toBe(false)
    }
    const { albumId, recordingId } = await release('The stereo program returns')
    body(await post(`/albums/${albumId}/acquire`), AcquireResponse, 202)
    expect((await settle(recordingId, ['completed'])).map((job) => job.spatial)).toEqual([null])
  })

  it('prefers stereo offers over multichannel non-spatial offers', () => {
    const stereoFlac: ProviderOffer = { offerId: 'stereo-flac', format: 'flac', lossless: true, channels: 2, sampleRate: 44_100, bitDepth: 16 }
    const surroundFlac: ProviderOffer = { offerId: 'surround-flac', format: 'flac', lossless: true, channels: 6, sampleRate: 96_000, bitDepth: 24 }
    expect(chooseOffer([surroundFlac, stereoFlac], true, null)?.offerId).toBe('stereo-flac')
    expect(chooseOffer([surroundFlac, stereoFlac], true, 'lossless')?.offerId).toBe('stereo-flac')
  })

  it('picks an unheld format tier and acquires missing tracks in the selected format on playback', async () => {
    const title = 'Mixed Album'
    const { albumId, releaseId, tracks } = await createAlbum({ title, rootId, tracks: [{ title: 'Track One', durationMs: 2000 }, { title: 'Track Two', durationMs: 2000 }] })
    const [first, second] = tracks
    albumOffers.set(title, [stereo, atmos, lossless])

    // Requester can pick an unheld tier directly before any files arrive.
    const pickedTier = await app.inject({ method: 'PUT', url: `/api/v1/me/versions/album/${albumId}`, headers: member.headers, payload: { tier: 'lossless' } })
    expect(pickedTier.statusCode).toBe(200)
    expect((await page(albumId)).versionId).toBe(`${releaseId}:lossless`)

    // Non-requester cannot pick an unheld tier.
    const refused = await app.inject({ method: 'PUT', url: `/api/v1/me/versions/album/${albumId}`, headers: viewer.headers, payload: { tier: 'lossless' } })
    expect(refused.statusCode).toBe(404)

    // Deliver Dolby Atmos for both tracks, and lossy stereo only for Track One (mixed formats on disk).
    body(await post(`/albums/${albumId}/acquire?tier=dolby_atmos`), AcquireResponse, 202)
    await settle(second!.recordingId, ['completed'])
    body(await post(`/tracks/${first!.recordingId}/acquire?albumId=${albumId}&tier=lossy`), AcquireResponse, 202)
    await settle(first!.recordingId, ['completed', 'completed'])

    // Select lossy (AAC) for the album: Track One is ready, Track Two lacks lossy so trustSeeds marks it preparing!
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/versions/album/${albumId}`, headers: member.headers, payload: { versionId: `${releaseId}:lossy` } })).statusCode).toBe(200)
    const trusted = await trustSeeds(member.id, [
      { trackId: first!.recordingId, albumId, durationMs: 2000 },
      { trackId: second!.recordingId, albumId, durationMs: 2000 },
    ])
    expect(trusted.seeds.map((seed) => [seed.trackId, seed.state])).toEqual([
      [first!.recordingId, 'ready'],
      [second!.recordingId, 'preparing'],
    ])

    // Requesting Track Two with the user's picked tier fetches it in lossy and plays lossy!
    await requestRecording({ userId: member.id, recordingId: second!.recordingId, albumId, origin: 'play', tier: 'lossy' })
    await settle(second!.recordingId, ['completed', 'completed'])
    const selected = await selectFile(second!.recordingId, { albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: member.id })
    expect(selected).toMatchObject({ file: { codec: 'aac', channels: 2 }, versionId: `${releaseId}:lossy` })
  })

  it('ignores stale stereo offers and pre-pick failures, falls back to an album Atmos job, and places before ready', async () => {
    const title = 'PRIMA'
    const { albumId, releaseId, tracks } = await createAlbum({
      title, rootId,
      tracks: [{ title: 'Track One', durationMs: 2000 }, { title: 'Track Two', durationMs: 2000 }],
    })
    const [first, second] = tracks
    albumOffers.set(title, [stereo, atmos])

    // Both tracks are already owned in stereo AAC; only Track One is owned in Dolby Atmos.
    body(await post(`/albums/${albumId}/acquire?tier=lossy`), AcquireResponse, 202)
    await settle(second!.recordingId, ['completed'])
    body(await post(`/tracks/${first!.recordingId}/acquire?albumId=${albumId}&tier=dolby_atmos`), AcquireResponse, 202)
    await settle(first!.recordingId, ['completed', 'completed'])

    // Simulate a fresh stereo-only resolve cache and an older failed Atmos attempt before the user picks Atmos.
    await db.insert(acquisitionOffers).values({ providerId, recordingId: second!.recordingId, offers: [stereo], resolvedAt: new Date() })
      .onConflictDoUpdate({ target: [acquisitionOffers.providerId, acquisitionOffers.recordingId], set: { offers: [stereo], resolvedAt: new Date() } })
    await db.insert(acquisitionJobs).values({
      id: newId(),
      providerId,
      recordingId: second!.recordingId,
      albumId,
      recordingIds: [second!.recordingId],
      idempotencyKey: `recording:${second!.recordingId}:dolby_atmos:older`,
      tier: 'dolby_atmos',
      spatial: 'dolby_atmos',
      status: 'failed',
      completedAt: new Date(Date.now() - 5000),
    })

    // User explicitly picks Dolby Atmos for the album now (after the earlier failure).
    expect((await app.inject({
      method: 'PUT', url: `/api/v1/me/versions/album/${albumId}`, headers: member.headers,
      payload: { versionId: `${releaseId}:dolby_atmos` },
    })).statusCode).toBe(200)

    // trustSeeds must ignore the pre-pick failure and mark Track Two as preparing.
    const trusted = await trustSeeds(member.id, [
      { trackId: first!.recordingId, albumId, durationMs: 2000 },
      { trackId: second!.recordingId, albumId, durationMs: 2000 },
    ])
    expect(trusted.seeds.map((seed) => [seed.trackId, seed.state])).toEqual([
      [first!.recordingId, 'ready'],
      [second!.recordingId, 'preparing'],
    ])

    // Recording resolve only returns stereo, while album resolve offers Dolby Atmos:
    // requesting Track Two in Dolby Atmos must fall back to an album Atmos job and deliver E-AC-3 on the album.
    albumOnlyAtmos.add(title)
    try {
      await requestRecording({ userId: member.id, recordingId: second!.recordingId, albumId, origin: 'play', tier: 'dolby_atmos' })
      // Expect: 1) lossy album job (completed), 2) older failed Atmos job, 3) recording Atmos job (failed), 4) fallback album Atmos job (completed).
      await settle(second!.recordingId, ['completed', 'failed', 'failed', 'completed'])
    } finally {
      albumOnlyAtmos.delete(title)
    }

    const selected = await selectFile(second!.recordingId, { albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: member.id })
    expect(selected).toMatchObject({ file: { codec: 'eac3', channels: 6, albumId }, profile: 'original', versionId: `${releaseId}:dolby_atmos` })
  })

  it('does not fan out spurious play-priority per-track jobs when a single-track playback tier fallback album job misses', async () => {
    const title = 'No Atmos Anywhere'
    const { albumId, tracks } = await createAlbum({
      title, rootId,
      tracks: [
        { title: 'Play Target', durationMs: 2000 },
        { title: 'Untouched Two', durationMs: 2000 },
        { title: 'Untouched Three', durationMs: 2000 },
      ],
    })
    stereoOnly.add(title)
    for (const track of tracks) stereoOnly.add(track.title)
    try {
      await requestRecording({ userId: member.id, recordingId: tracks[0]!.recordingId, albumId, origin: 'play', tier: 'dolby_atmos' })
      // Expect ONLY the requested track job (failed) and the fallback album job (failed) — NEVER per-track jobs for tracks[1] or tracks[2]!
      await settle(tracks[0]!.recordingId, ['failed', 'failed'])
      const albumJobs = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.albumId, albumId)).orderBy(acquisitionJobs.id)
      expect(albumJobs.map((job) => ({ recordingId: job.recordingId, origin: job.origin, tier: job.tier, status: job.status }))).toEqual([
        { recordingId: tracks[0]!.recordingId, origin: 'play', tier: 'dolby_atmos', status: 'failed' },
        { recordingId: null, origin: 'play', tier: 'dolby_atmos', status: 'failed' },
      ])
    } finally {
      stereoOnly.delete(title)
      for (const track of tracks) stereoOnly.delete(track.title)
    }
  })

  it('enqueues replacement per-track jobs before finishing a library album job so waiting tiers do not fail prematurely', async () => {
    const title = 'Order Matters'
    const { albumId, tracks } = await createAlbum({
      title, rootId,
      tracks: [{ title: 'Order Track One', durationMs: 2000 }, { title: 'Order Track Two', durationMs: 2000 }],
    })
    albumOffers.set(title, [stereo, lossless])
    albumOffers.set('Order Track One', [stereo, lossless])
    albumOffers.set('Order Track Two', [stereo, lossless])
    noWholeAlbum.add(title)
    // Hold the per-track fetch briefly so we inspect outcomes while per-track jobs are in flight.
    let releaseTracks!: () => void
    const gate = new Promise<void>((resolve) => { releaseTracks = resolve })
    held.set('Order Track One', gate)
    held.set('Order Track Two', gate)
    const announced: Outcome[] = []
    const outcomeListener = await getSql().listen('squirmy_acquisition', (payload) => {
      announced.push(JSON.parse(payload) as Outcome)
    })
    try {
      body(await post(`/albums/${albumId}/acquire?tier=lossless`), AcquireResponse, 202)
      // Wait until parent album job fails and both replacement per-track jobs exist.
      await expect.poll(async () => {
        await drainJobs()
        const rows = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.albumId, albumId))
        const parent = rows.find((row) => row.recordingId === null)
        const children = rows.filter((row) => row.recordingId !== null)
        return parent?.status === 'failed' && children.length === 2
      }, { timeout: 15_000, interval: 50 }).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 100))

      // No tier-failure outcome was announced for either track because replacement jobs were active before the parent ended!
      const failedLossless = announced.flatMap((event) =>
        event.tier === 'lossless' ? (event.failed ?? []) : [],
      )
      expect(failedLossless).not.toContain(tracks[0]!.recordingId)
      expect(failedLossless).not.toContain(tracks[1]!.recordingId)
    } finally {
      await outcomeListener.unlisten()
      releaseTracks()
      held.delete('Order Track One')
      held.delete('Order Track Two')
      noWholeAlbum.delete(title)
    }
    await settle(tracks[0]!.recordingId, ['failed', 'completed'])
    await settle(tracks[1]!.recordingId, ['failed', 'completed'])
  })
})
