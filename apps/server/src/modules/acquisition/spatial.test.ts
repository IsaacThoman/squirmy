import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { tonePitch } from '@squirmy/adapter-mock'
import { AcquisitionPolicy, AcquireResponse, AlbumDetail, type ProviderOffer, type ProviderResolveItem } from '@squirmy/contracts'
import { createProviderServer, type ProviderServer } from '@squirmy/provider-kit'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, acquisitionMisses, acquisitionOffers, mediaFiles } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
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
import { updateAcquisitionPolicy } from './policy.js'
import { createProvider, updateProvider } from './providers.js'

const stereo = { offerId: 'stereo', format: 'aac', lossless: false, channels: 2, bitrate: 128_000 } satisfies ProviderOffer
const atmos = { offerId: 'atmos', format: 'eac3', lossless: false, spatial: 'dolby_atmos', channels: 6, bitrate: 768_000 } satisfies ProviderOffer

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
})

describe('acquiring Dolby Atmos', () => {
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
  const deliverStereo = new Set<string>()
  const held = new Map<string, Promise<void>>()
  const offers = new Map<string, { item: ProviderResolveItem; spatial: boolean }>()

  function startProvider() {
    return createProviderServer({
      secret,
      capabilities: { name: 'Tone provider', coverage: 'assume_available', formats: ['aac', 'EAC3'], kinds: ['album', 'recording'], maxConcurrent: 4 },
      resolve(item) {
        const title = item.kind === 'album' ? item.album.title : item.recording.title
        if (empty.has(title)) return []
        const variants = stereoOnly.has(title) ? [stereo] : atmosOnly.has(title) ? [atmos] : [stereo, atmos]
        return variants.map((entry) => {
          const offerId = String(++serial)
          offers.set(offerId, { item, spatial: 'spatial' in entry })
          return { ...entry, offerId }
        })
      },
      async fetch(offerId) {
        const { item, spatial } = offers.get(offerId)!
        await held.get(item.kind === 'album' ? item.album.title : item.recording.title)
        const album = item.kind === 'album' ? item.album : item.recording.album
        const artist = item.kind === 'album' ? item.album.artist : item.recording.artist
        const tracks = item.kind === 'album'
          ? item.album.tracks.filter((track) => track.wanted !== false)
          : [{ ...item.recording, position: item.recording.album?.position ?? 1, disc: item.recording.album?.disc ?? 1 }]
        const folder = await mkdtemp(path.join(tmpdir(), 'squirmy-spatial-tone-'))
        const files = []
        for (const track of tracks) {
          const eac3 = spatial && !deliverStereo.has(track.title)
          const name = `${track.disc}-${track.position}.m4a`
          const file = await makeTone(folder, {
            path: name, eac3, layout: eac3 ? '5.1(side)' : 'stereo', sampleRate: eac3 ? 48_000 : 44_100,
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

    expect(body(await post(`${url}?spatial=dolby_atmos`), AcquireResponse, 202).items[0]?.spatial).toBe('dolby_atmos')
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
    expect(detail.ownedVersions?.map((version) => version.quality.tier)).toEqual(['dolby_atmos', 'lossy'])
    expect(detail.dolbyAtmosAvailable).toBeUndefined()
    expect(errorCode(await post(`${url}?spatial=dolby_atmos`), 409)).toBe('already_available')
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
      expect(body(await post(`${url}&spatial=dolby_atmos`), AcquireResponse, 202).items[0]?.id).toBe(spatial.id)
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

  it('fetches a companion for a normal track or album only when the policy is enabled', async () => {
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
})
