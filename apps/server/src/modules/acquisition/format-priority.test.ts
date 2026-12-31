import { mkdtemp, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { tonePitch } from '@squirmy/adapter-mock'
import { FakeEngine, SessionClient } from '@squirmy/client-core'
import { createSocketTransport, type SquirmySocket } from '@squirmy/client-core/socket'
import { UserSettings, type AudioFormatRule, type ProviderOffer, type ProviderResolveItem } from '@squirmy/contracts'
import { createProviderServer, type ProviderServer } from '@squirmy/provider-kit'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, mediaFiles } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { updateServerSettings } from '../../lib/settings.js'
import { startRealtime } from '../../realtime/index.js'
import { body, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { importsModule } from '../imports/index.js'
import { libraryModule } from '../library/index.js'
import { insertRoot } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { sessionsModule } from '../sessions/index.js'
import { markRecordingTierFailed } from '../sessions/service.js'
import { selectFile } from '../streaming/select.js'
import { acquisitionModule } from './index.js'
import { configureAcquisition, finishJob, requestTrack } from './jobs.js'
import { applyOutcome, recentOutcomes } from './outcomes.js'
import { updateAcquisitionPolicy } from './policy.js'
import { createProvider } from './providers.js'

const lossyOffer: ProviderOffer = { offerId: 'lossy', format: 'm4a', lossless: false, channels: 2, bitrate: 256_000 }
const losslessOffer: ProviderOffer = { offerId: 'lossless', format: 'flac', lossless: true, channels: 2, sampleRate: 44_100, bitDepth: 16 }
const atmosOffer: ProviderOffer = { offerId: 'atmos', format: 'eac3', lossless: false, spatial: 'dolby_atmos', channels: 6, bitrate: 768_000 }

const ATMOS_LOSSY_LOSSLESS: AudioFormatRule[] = [
  { tier: 'dolby_atmos', acquireOnDemand: true },
  { tier: 'lossy', acquireOnDemand: true },
  { tier: 'lossless', acquireOnDemand: true },
  { tier: 'hi_res_lossless', acquireOnDemand: false },
]

async function waitFor(check: () => void | Promise<void>, timeoutMs = 10_000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    try {
      await check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function eventually(check: () => void | Promise<void>, timeoutMs = 25_000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    try {
      await drainJobs()
      await check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe('prioritized audio formats and automatic on-demand fallback', () => {
  useTestDatabase()
  const secret = 'format-priority-secret'
  type User = Awaited<ReturnType<typeof signIn>>
  let app: FastifyInstance
  let baseUrl = ''
  let provider: ProviderServer
  let rootDir = ''
  let rootId = ''
  let serial = 0
  const trackOffers = new Map<string, ProviderOffer[]>()
  const heldResolves = new Map<string, Promise<void>>()
  const offered = new Map<string, { item: ProviderResolveItem; offer: ProviderOffer }>()
  const openDevices: { client: SessionClient; socket: SquirmySocket }[] = []

  function startProvider() {
    return createProviderServer({
      secret,
      capabilities: { name: 'Multi-tier provider', coverage: 'assume_available', formats: ['m4a', 'FLAC', 'EAC3'], kinds: ['recording'], maxConcurrent: 4 },
      async resolve(item) {
        if (item.kind !== 'recording') return []
        await heldResolves.get(item.recording.title)
        const list = trackOffers.get(item.recording.title) ?? []
        return list.map((entry) => {
          const offerId = String(++serial)
          const offer = { ...entry, offerId }
          offered.set(offerId, { item, offer })
          return offer
        })
      },
      async fetch(offerId) {
        const { item, offer } = offered.get(offerId)!
        if (item.kind !== 'recording') throw new Error('Expected recording offer')
        const track = item.recording
        const folder = await mkdtemp(path.join(tmpdir(), 'squirmy-priority-tone-'))
        const eac3 = offer.spatial === 'dolby_atmos'
        const flac = offer.lossless
        const name = `1-1.${flac ? 'flac' : 'm4a'}`
        const file = await makeTone(folder, {
          path: name,
          eac3,
          layout: eac3 ? '5.1(side)' : 'stereo',
          sampleRate: eac3 ? 48_000 : offer.sampleRate ?? 44_100,
          bitDepth: flac ? (offer.bitDepth === 24 ? 24 : 16) : undefined,
          durationSec: (track.durationMs ?? 2000) / 1000,
          frequency: Number(tonePitch(track.artist, track.title)),
          tags: { title: track.title, artist: track.artist, album_artist: track.artist, album: track.album?.title ?? 'Single', track: 1, disc: 1 },
        })
        return { files: [{ path: file, name }], cleanup: () => rm(folder, { recursive: true, force: true }) }
      },
    })
  }

  beforeAll(async () => {
    await updateServerSettings({ musicBrainzEnabled: false, deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false, lrclibEnabled: false })
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    for (const module of [libraryModule, matchingModule, importsModule, acquisitionModule]) await module.jobs!(jobs)
    await startJobs({ work: true })
    await acquisitionModule.start!({ role: 'api' })
    configureAcquisition({ pollMs: 50 })

    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-priority-')))
    // The owned-track factory supplies database rows. Give their root some audio on disk too.
    await makeTone(rootDir, { path: 'local.flac' })
    rootId = (await insertRoot({ name: 'Priority', path: rootDir, mode: 'managed', watch: false })).id
    await updateAcquisitionPolicy({ deliveryBaseUrl: baseUrl, targetRootId: rootId })
    provider = startProvider()
    await createProvider({ name: 'Multi-tier provider', secret, baseUrl: await provider.listen(), enabled: true, priority: 0 })
  })

  afterEach(async () => {
    for (const item of openDevices.splice(0)) {
      item.client.dispose()
      item.socket.disconnect()
    }
    await sessionsModule.stop!()
  })

  afterAll(async () => {
    await sessionsModule.stop!()
    await acquisitionModule.stop!()
    await stopJobs()
    await provider?.close()
    await app?.close()
    if (rootDir) await rm(rootDir, { recursive: true, force: true })
  })

  async function setFormats(user: User, audioFormats: AudioFormatRule[]) {
    return body(await app.inject({ method: 'PATCH', url: '/api/v1/me/settings', headers: user.headers, payload: { audioFormats } }), UserSettings)
  }

  async function connectDevice(user: User, options: { id: string; atmosCapable?: boolean }) {
    const token = user.headers.authorization.slice('Bearer '.length)
    const socket: SquirmySocket = connect(baseUrl, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token } })
    const engine = new FakeEngine()
    const client = new SessionClient({
      transport: createSocketTransport(socket),
      device: { id: options.id, name: options.id, kind: 'web' },
      player: {
        engine,
        baseUrl,
        atmosCapable: options.atmosCapable,
        resolvePlayback: async () => { throw new Error('playback not needed in this test') },
      },
    })
    let serverVersion = 0
    client.start()
    socket.on('session:state', (envelope: { version?: number }) => {
      if (typeof envelope?.version === 'number') serverVersion = envelope.version
    })
    openDevices.push({ client, socket })
    await eventually(() => expect(client.getSnapshot().connection).toBe('online'), 5000)
    return { client, socket, version: () => serverVersion }
  }

  const jobsFor = (recordingId: string) => db.select().from(acquisitionJobs)
    .where(sql`${acquisitionJobs.recordingIds} @> array[${recordingId}]::uuid[]`).orderBy(acquisitionJobs.id)
  const filesFor = (recordingId: string) => db.select().from(mediaFiles)
    .where(and(eq(mediaFiles.recordingId, recordingId), isNull(mediaFiles.missingSince)))

  it('acquires Atmos on demand over owned FLAC, falls back to Lossy when Atmos is missing, and falls back to owned FLAC when neither is available', async () => {
    const user = await signIn({ canAcquire: true })
    await setFormats(user, ATMOS_LOSSY_LOSSLESS)
    const { client, version } = await connectDevice(user, { id: 'atmos-device-1', atmosCapable: true })

    // 1. Owned FLAC + Atmos available -> acquires Atmos and plays Atmos!
    const withAtmos = await createAlbum({ title: 'Has Atmos', owned: true, rootId, tracks: [{ title: 'Atmos Song', durationMs: 2000 }] })
    const atmosRec = withAtmos.tracks[0]!.recordingId
    trackOffers.set('Atmos Song', [atmosOffer, lossyOffer, losslessOffer])
    let before = version()
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: atmosRec, albumId: withAtmos.albumId, durationMs: 2000 }], seed: 1, playHere: true })
    await eventually(() => {
      const snap = client.getSnapshot()
      expect(version()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: atmosRec, state: 'ready' })
    })
    await eventually(async () => {
      expect((await jobsFor(atmosRec)).map((job) => [job.tier, job.status])).toEqual([['dolby_atmos', 'completed']])
    })
    expect(await selectFile(atmosRec, { albumId: withAtmos.albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: user.id }))
      .toMatchObject({ file: { codec: 'eac3', channels: 6 }, profile: 'original' })

    // 2. Owned FLAC + NO Atmos, HAS Lossy -> tries Atmos (fails) -> automatically fetches Lossy -> plays Lossy!
    const withLossy = await createAlbum({ title: 'No Atmos Only Lossy', owned: true, rootId, tracks: [{ title: 'Lossy Fallback Song', durationMs: 2000 }] })
    const lossyRec = withLossy.tracks[0]!.recordingId
    trackOffers.set('Lossy Fallback Song', [lossyOffer, losslessOffer])
    before = version()
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: lossyRec, albumId: withLossy.albumId, durationMs: 2000 }], seed: 2, playHere: true })
    await eventually(() => {
      const snap = client.getSnapshot()
      expect(version()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: lossyRec, state: 'ready' })
    })
    await eventually(async () => {
      expect((await jobsFor(lossyRec)).map((job) => [job.tier, job.status])).toEqual([
        ['dolby_atmos', 'failed'],
        ['lossy', 'completed'],
      ])
    })
    expect(await selectFile(lossyRec, { albumId: withLossy.albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: user.id }))
      .toMatchObject({ file: { codec: 'aac', channels: 2 }, profile: 'original' })

    // 3. Owned FLAC + NEITHER Atmos NOR Lossy available -> tries Atmos (fails), skips unoffered Lossy, falls back to owned FLAC (ready, NOT failed)!
    const flacOnly = await createAlbum({ title: 'Flac Only', owned: true, rootId, tracks: [{ title: 'Flac Only Song', durationMs: 2000 }] })
    const flacRec = flacOnly.tracks[0]!.recordingId
    trackOffers.set('Flac Only Song', [losslessOffer])
    before = version()
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: flacRec, albumId: flacOnly.albumId, durationMs: 2000 }], seed: 3, playHere: true })
    await eventually(() => {
      const snap = client.getSnapshot()
      expect(version()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: flacRec, state: 'ready' })
    })
    expect((await jobsFor(flacRec)).map((job) => [job.tier, job.status])).toEqual([['dolby_atmos', 'failed']])
    expect(await filesFor(flacRec)).toHaveLength(1)
    expect(await selectFile(flacRec, { albumId: flacOnly.albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: user.id }))
      .toMatchObject({ file: { id: flacOnly.tracks[0]!.fileId }, profile: 'original' })
  })

  it('cascades through priority tiers for brand-new on-demand tracks and fails cleanly without looping when none can be acquired', async () => {
    const user = await signIn({ canAcquire: true })
    await setFormats(user, ATMOS_LOSSY_LOSSLESS)
    const { client } = await connectDevice(user, { id: 'atmos-device-2', atmosCapable: true })

    // Brand-new on-demand track where provider only has Lossless (FLAC): tries Atmos -> fails, skips unoffered Lossy -> acquires Lossless!
    const remote = await createAlbum({ title: 'Remote Flac', tracks: [{ title: 'Remote Flac Song', durationMs: 2000 }] })
    const remoteRec = remote.tracks[0]!.recordingId
    trackOffers.set('Remote Flac Song', [losslessOffer])
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: remoteRec, albumId: remote.albumId, durationMs: 2000, state: 'preparing' }], seed: 1, playHere: true })
    await eventually(() => expect(client.getSnapshot().session.current).toMatchObject({ trackId: remoteRec, state: 'ready' }))
    expect((await jobsFor(remoteRec)).map((job) => [job.tier, job.status])).toEqual([
      ['dolby_atmos', 'failed'],
      ['lossless', 'completed'],
    ])
    expect(await selectFile(remoteRec, { albumId: remote.albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: user.id }))
      .toMatchObject({ file: { codec: 'flac', channels: 2 }, profile: 'original' })

    // Brand-new on-demand track where provider has NO offers at all: fails cleanly without infinite retry!
    const missing = await createAlbum({ title: 'Missing Everywhere', tracks: [{ title: 'Ghost Song', durationMs: 2000 }] })
    const missingRec = missing.tracks[0]!.recordingId
    trackOffers.set('Ghost Song', [])
    client.dispatch({
      type: 'playTracks',
      tracks: [{ trackId: missingRec, albumId: missing.albumId, durationMs: 2000, state: 'preparing' }],
      startedFrom: 'song',
      seed: 2,
      playHere: true,
    })
    await eventually(() => expect(client.getSnapshot().session.current).toMatchObject({ trackId: missingRec, state: 'failed' }))
    const failedJobs = await jobsFor(missingRec)
    expect(failedJobs.length).toBeGreaterThanOrEqual(1)
    expect(failedJobs.length).toBeLessThanOrEqual(3)
    expect(failedJobs.every((job) => job.status === 'failed')).toBe(true)
  })

  it('skips Dolby Atmos acquisition when the active device reports atmosCapable: false and respects acquireOnDemand: false', async () => {
    const user = await signIn({ canAcquire: true })
    await setFormats(user, ATMOS_LOSSY_LOSSLESS)
    const { client, version } = await connectDevice(user, { id: 'stereo-browser', atmosCapable: false })

    // Owned FLAC + provider offers BOTH Atmos and Lossy -> stereo-only browser skips Atmos and fetches Lossy directly!
    const album = await createAlbum({ title: 'Browser Stereo', owned: true, rootId, tracks: [{ title: 'Stereo Browser Song', durationMs: 2000 }] })
    const rec = album.tracks[0]!.recordingId
    trackOffers.set('Stereo Browser Song', [atmosOffer, lossyOffer, losslessOffer])
    let before = version()
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: rec, albumId: album.albumId, durationMs: 2000 }], seed: 1, playHere: true })
    await eventually(() => {
      const snap = client.getSnapshot()
      expect(version()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: rec, state: 'ready' })
    })
    expect((await jobsFor(rec)).map((job) => [job.tier, job.status])).toEqual([['lossy', 'completed']])

    // When Atmos is #1 with acquireOnDemand: false and Lossless is owned -> immediately ready without fetching Atmos!
    await setFormats(user, [
      { tier: 'dolby_atmos', acquireOnDemand: false },
      { tier: 'lossless', acquireOnDemand: true },
      { tier: 'lossy', acquireOnDemand: true },
      { tier: 'hi_res_lossless', acquireOnDemand: false },
    ])
    const { client: atmosClient, version: atmosVersion } = await connectDevice(user, { id: 'atmos-no-fetch', atmosCapable: true })
    const noFetch = await createAlbum({ title: 'No Atmos Fetch', owned: true, rootId, tracks: [{ title: 'Keep Local Flac', durationMs: 2000 }] })
    const noFetchRec = noFetch.tracks[0]!.recordingId
    trackOffers.set('Keep Local Flac', [atmosOffer, losslessOffer])
    before = atmosVersion()
    atmosClient.dispatch({ type: 'playTracks', tracks: [{ trackId: noFetchRec, albumId: noFetch.albumId, durationMs: 2000 }], seed: 2, playHere: true })
    await eventually(() => {
      const snap = atmosClient.getSnapshot()
      expect(atmosVersion()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: noFetchRec, state: 'ready' })
    })
    expect(await jobsFor(noFetchRec)).toEqual([])
  })

  it('falls back cleanly for prefetched upcoming tracks and pauses without downgrading on provider outage', async () => {
    const user = await signIn({ canAcquire: true })
    await setFormats(user, ATMOS_LOSSY_LOSSLESS)
    const { client, version } = await connectDevice(user, { id: 'prefetch-atmos', atmosCapable: true })

    // Track 1 already owns Atmos (immediately ready); Track 2 owns FLAC and provider only offers Lossy (prefetch falls back Atmos -> Lossy!).
    const album = await createAlbum({
      title: 'Prefetch Album',
      owned: true,
      rootId,
      tracks: [{ title: 'Opening', durationMs: 2000 }, { title: 'Upcoming', durationMs: 2000 }],
    })
    const [first, second] = album.tracks as [typeof album.tracks[0], typeof album.tracks[0]]
    // Give Opening a Dolby Atmos file so it starts ready immediately while Upcoming prefetches.
    await db.insert(mediaFiles).values({
      id: (await import('../../lib/ids.js')).newId(),
      rootId,
      relPath: 'prefetch/opening-atmos.m4a',
      size: 1,
      mtime: new Date(),
      container: 'mp4',
      codec: 'ec-3',
      channels: 6,
      bitrate: 768_000,
      recordingId: first.recordingId,
      albumId: album.albumId,
      releaseId: album.releaseId,
    })
    trackOffers.set('Upcoming', [lossyOffer])
    const before = version()
    client.dispatch({
      type: 'playTracks',
      tracks: [
        { trackId: first.recordingId, albumId: album.albumId, durationMs: 2000 },
        { trackId: second.recordingId, albumId: album.albumId, durationMs: 2000 },
      ],
      seed: 1,
      playHere: true,
    })
    await eventually(() => {
      const snap = client.getSnapshot()
      expect(version()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: first.recordingId, state: 'ready' })
      expect(snap.queue.queue[0]).toMatchObject({ trackId: second.recordingId, state: 'ready' })
    })
    expect((await jobsFor(second.recordingId)).map((job) => [job.tier, job.status])).toEqual([
      ['dolby_atmos', 'failed'],
      ['lossy', 'completed'],
    ])

    // Provider outage on a tier must pause on outage rather than silently falling back to a lower tier.
    const stalled = await createAlbum({ title: 'Stalled', owned: true, rootId, tracks: [{ title: 'Stalled Song', durationMs: 2000 }] })
    const stalledRec = stalled.tracks[0]!.recordingId
    let releaseStalled!: () => void
    heldResolves.set('Stalled Song', new Promise<void>((resolve) => { releaseStalled = resolve }))
    try {
      const outageUser = await signIn({ canAcquire: true })
      await setFormats(outageUser, ATMOS_LOSSY_LOSSLESS)
      const { client: outageClient } = await connectDevice(outageUser, { id: 'outage-dev', atmosCapable: true })
      outageClient.dispatch({
        type: 'playTracks',
        tracks: [{ trackId: stalledRec, albumId: stalled.albumId, durationMs: 2000 }],
        seed: 1,
        playHere: true,
      })
      await waitFor(() => expect(outageClient.getSnapshot().session.current).toMatchObject({ trackId: stalledRec, state: 'preparing' }), 5000)
      await markRecordingTierFailed(stalledRec, 'dolby_atmos', { failure: 'outage', reason: 'Provider unreachable' })
      await waitFor(() => {
        const snap = outageClient.getSnapshot()
        expect(snap.session.playing).toBe(false)
        expect(snap.session.current).toMatchObject({ trackId: stalledRec, state: 'failed' })
        expect(snap.outage).toMatchObject({ kind: 'outage' })
      }, 5000)
      expect((await jobsFor(stalledRec)).every((job) => job.tier === 'dolby_atmos')).toBe(true)
    } finally {
      releaseStalled()
      heldResolves.delete('Stalled Song')
      await drainJobs()
    }
  })

  it('uses the default audioFormats (lossy, dolby_atmos on demand; lossless, hi-res off) for a fresh user', async () => {
    const user = await signIn({ canAcquire: true })
    const { client, version } = await connectDevice(user, { id: 'default-formats-dev', atmosCapable: true })

    // 1. Owned FLAC + provider offers Lossy, Atmos, Lossless -> acquires Lossy (#1) and plays Lossy.
    const lossyFirst = await createAlbum({ title: 'Default Lossy', owned: true, rootId, tracks: [{ title: 'Default Lossy Song', durationMs: 2000 }] })
    const lossyRec = lossyFirst.tracks[0]!.recordingId
    trackOffers.set('Default Lossy Song', [lossyOffer, atmosOffer, losslessOffer])
    let before = version()
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: lossyRec, albumId: lossyFirst.albumId, durationMs: 2000 }], seed: 1, playHere: true })
    await eventually(() => {
      const snap = client.getSnapshot()
      expect(version()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: lossyRec, state: 'ready' })
    })
    expect((await jobsFor(lossyRec)).map((job) => [job.tier, job.status])).toEqual([['lossy', 'completed']])
    expect(await selectFile(lossyRec, { albumId: lossyFirst.albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: user.id }))
      .toMatchObject({ file: { codec: 'aac', channels: 2 }, profile: 'original' })

    // 2. Owned FLAC + provider offers Atmos & Lossless (no Lossy) -> tries Lossy (fails), acquires Atmos (#2) and plays Atmos.
    const atmosFallback = await createAlbum({ title: 'Default Atmos', owned: true, rootId, tracks: [{ title: 'Default Atmos Song', durationMs: 2000 }] })
    const atmosRec = atmosFallback.tracks[0]!.recordingId
    trackOffers.set('Default Atmos Song', [atmosOffer, losslessOffer])
    before = version()
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: atmosRec, albumId: atmosFallback.albumId, durationMs: 2000 }], seed: 2, playHere: true })
    await eventually(() => {
      const snap = client.getSnapshot()
      expect(version()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: atmosRec, state: 'ready' })
    })
    expect((await jobsFor(atmosRec)).map((job) => [job.tier, job.status])).toEqual([
      ['lossy', 'failed'],
      ['dolby_atmos', 'completed'],
    ])
    expect(await selectFile(atmosRec, { albumId: atmosFallback.albumId, quality: 'original', codecs: 'eac3,aac,flac', userId: user.id }))
      .toMatchObject({ file: { codec: 'eac3', channels: 6 }, profile: 'original' })

    // 3. Brand-new on-demand track where multi-tier provider only offers Lossless -> does not acquire Lossless when off by default.
    const losslessOnly = await createAlbum({ title: 'Default No Lossless', tracks: [{ title: 'Default Lossless Only Song', durationMs: 2000 }] })
    const losslessRec = losslessOnly.tracks[0]!.recordingId
    trackOffers.set('Default Lossless Only Song', [losslessOffer])
    before = version()
    client.dispatch({
      type: 'playTracks',
      tracks: [{ trackId: losslessRec, albumId: losslessOnly.albumId, durationMs: 2000, state: 'preparing' }],
      startedFrom: 'song',
      seed: 3,
      playHere: true,
    })
    await eventually(() => {
      const snap = client.getSnapshot()
      expect(version()).toBeGreaterThan(before)
      expect(snap.session.current).toMatchObject({ trackId: losslessRec, state: 'failed' })
    })
    expect((await jobsFor(losslessRec)).every((job) => job.tier !== 'lossless' && job.tier !== 'hi_res_lossless')).toBe(true)
  })

  it('notifies waiting sessions when a joined library-origin tier job fails and reconciles tier failures in recentOutcomes', async () => {
    const user = await signIn({ canAcquire: true })
    await setFormats(user, ATMOS_LOSSY_LOSSLESS)
    const { client, version } = await connectDevice(user, { id: 'joined-library-tier', atmosCapable: true })

    // Start a library-origin Dolby Atmos job first (like `fetchAtmosCompanion` or a library save),
    // held while resolving so a playback session joins it, then fail it without delivering Atmos.
    const album = await createAlbum({ title: 'Joined Library Tier', tracks: [{ title: 'Joined Song', durationMs: 2000 }] })
    const rec = album.tracks[0]!.recordingId
    trackOffers.set('Joined Song', [lossyOffer])
    let releaseHold!: () => void
    heldResolves.set('Joined Song', new Promise<void>((resolve) => { releaseHold = resolve }))
    try {
      const libraryJob = await requestTrack(user.id, rec, album.albumId, 'library', undefined, 'dolby_atmos')
      expect(libraryJob.origin).toBe('library')

      // Fail the library job directly (simulating a race where it finishes before `promote` can
      // bump its origin to `play`), while the session waits on `rec` in `preparing`.
      const before = version()
      client.dispatch({
        type: 'playTracks',
        tracks: [{ trackId: rec, albumId: album.albumId, durationMs: 2000, state: 'preparing' }],
        seed: 1,
        playHere: true,
      })
      await waitFor(async () => {
        expect(version()).toBeGreaterThan(before)
        expect(client.getSnapshot().session.current).toMatchObject({ trackId: rec, state: 'preparing' })
        expect((await jobsFor(rec))[0]?.origin).toBe('play')
      }, 5000)

      // Force origin back to 'library' before ending the job so we verify finishJob still emits tierFallback.
      await db.update(acquisitionJobs).set({ origin: 'library' }).where(eq(acquisitionJobs.id, libraryJob.id))
      releaseHold()
      heldResolves.delete('Joined Song')
      await finishJob(libraryJob.id, { status: 'failed', error: 'No Atmos offer', cause: 'unavailable' })

      // The session must cascade to the next priority tier (`lossy`) and become ready without stalling.
      await eventually(() => expect(client.getSnapshot().session.current).toMatchObject({ trackId: rec, state: 'ready' }))
      expect((await jobsFor(rec)).map((job) => [job.tier, job.status])).toEqual([
        ['dolby_atmos', 'failed'],
        ['lossy', 'completed'],
      ])
    } finally {
      releaseHold()
      heldResolves.delete('Joined Song')
      await drainJobs()
    }

    // Verify `recentOutcomes()` emits tier-scoped failures so reconciliation cascades instead of failing the track.
    const reconcileAlbum = await createAlbum({ title: 'Reconcile Tier', tracks: [{ title: 'Reconcile Song', durationMs: 2000 }] })
    const reconcileRec = reconcileAlbum.tracks[0]!.recordingId
    trackOffers.set('Reconcile Song', [lossyOffer])
    let releaseReconcile!: () => void
    heldResolves.set('Reconcile Song', new Promise<void>((resolve) => { releaseReconcile = resolve }))
    try {
      const job = await requestTrack(user.id, reconcileRec, reconcileAlbum.albumId, 'play', undefined, 'dolby_atmos')
      await finishJob(job.id, { status: 'failed', error: 'No Atmos offer', cause: 'unavailable' })
      const outcomes = await recentOutcomes()
      expect(outcomes.some((outcome) => outcome.tier === 'dolby_atmos' && outcome.failed.includes(reconcileRec))).toBe(true)
      expect(outcomes.some((outcome) => !outcome.tier && outcome.failed.includes(reconcileRec))).toBe(false)
      for (const outcome of outcomes) await applyOutcome(outcome)
    } finally {
      releaseReconcile()
      heldResolves.delete('Reconcile Song')
      await drainJobs()
    }
  })
})
