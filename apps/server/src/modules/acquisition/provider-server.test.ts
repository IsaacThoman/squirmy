import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMockProvider, type MockProvider } from '@squirmy/adapter-mock'
import {
  AcquisitionJobList, ProviderAcquireResponse, ProviderCapabilities, ProviderJobStatus,
  ProviderPeerKey, ProviderPeerKeyList, ProviderResolveResponse, ProviderServerSettings,
} from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionProviderJobs, mediaFiles } from '../../database/schema.js'
import { drainJobs, jobs, startJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { importsModule } from '../imports/index.js'
import { libraryModule } from '../library/index.js'
import { insertRoot, requestScan } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { fetchCapabilities, MAX_HOPS_HEADER, ORIGIN_CHAIN_HEADER } from './client.js'
import { acquisitionModule } from './index.js'
import { configureAcquisition } from './jobs.js'
import { updateAcquisitionPolicy } from './policy.js'
import { createProvider, deleteProvider } from './providers.js'
import { configureProviderServer } from './server-jobs.js'
import { getInstanceId, invalidateProviderServerSettings, updateProviderServerSettings } from './server-settings.js'

type ReceivedUpload = {
  authorization: string | undefined
  contentType: string | undefined
  raw: Buffer
}
type ReceivedComplete = {
  authorization: string | undefined
  body: Record<string, unknown>
}

async function startDeliveryReceiver() {
  const uploads: ReceivedUpload[] = []
  const completions: ReceivedComplete[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks)
    if (request.url?.endsWith('/files')) {
      uploads.push({
        authorization: request.headers.authorization,
        contentType: request.headers['content-type'],
        raw,
      })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ files: [{ name: 'track.flac', status: 'accepted' }] }))
      return
    }
    if (request.url?.endsWith('/complete')) {
      completions.push({
        authorization: request.headers.authorization,
        body: JSON.parse(raw.toString('utf8')) as Record<string, unknown>,
      })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true }))
      return
    }
    response.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  return {
    port,
    uploads,
    completions,
    reset() {
      uploads.length = 0
      completions.length = 0
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

describe('Squirmy as an acquisition provider', () => {
  useTestDatabase()
  let app: FastifyInstance
  let serverUrl = ''
  let libraryDir = ''
  let managedDir = ''
  let admin: Awaited<ReturnType<typeof signIn>>
  let member: Awaited<ReturnType<typeof signIn>>
  let receiver: Awaited<ReturnType<typeof startDeliveryReceiver>>
  let mock: MockProvider | null = null
  let mockProviderId: string | null = null

  const mbidA = '11111111-1111-4111-8111-111111111111'
  const mbidB = '22222222-2222-4222-8222-222222222222'
  const albumMbid = '33333333-3333-4333-8333-333333333333'
  const isrcB = 'USRC17607839'

  beforeAll(async () => {
    await updateServerSettings({
      serverName: 'Dev Squirmy',
      musicBrainzEnabled: false,
      deezerEnabled: false,
      coverArtArchiveEnabled: false,
      wikidataEnabled: false,
      lrclibEnabled: false,
    })
    app = await buildApp()
    await app.listen({ host: '127.0.0.1', port: 0 })
    serverUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    for (const module of [libraryModule, matchingModule, importsModule, acquisitionModule]) await module.jobs!(jobs)
    await startJobs({ work: true })
    await acquisitionModule.start!({ role: 'api' })
    configureAcquisition({ pollMs: 100 })

    libraryDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-provider-lib-')))
    managedDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-provider-managed-')))
    const relAlbum = 'Lune Park/Harbor Light'

    // Track 1: FLAC + MP3 for the same recording (both lossless and lossy offers).
    await makeTone(libraryDir, {
      path: `${relAlbum}/01 Low Tide.flac`,
      durationSec: 2,
      frequency: 440,
      tags: {
        title: 'Low Tide',
        artist: 'Lune Park',
        album: 'Harbor Light',
        album_artist: 'Lune Park',
        track: 1,
        disc: 1,
        date: 2024,
        MUSICBRAINZ_TRACKID: mbidA,
        MUSICBRAINZ_RELEASEGROUPID: albumMbid,
      },
    })
    await makeTone(libraryDir, {
      path: `${relAlbum}/01 Low Tide.mp3`,
      durationSec: 2,
      frequency: 440,
      tags: {
        title: 'Low Tide',
        artist: 'Lune Park',
        album: 'Harbor Light',
        album_artist: 'Lune Park',
        track: 1,
        disc: 1,
        date: 2024,
        MUSICBRAINZ_TRACKID: mbidA,
        MUSICBRAINZ_RELEASEGROUPID: albumMbid,
      },
    })
    // Track 2: FLAC with ISRC and edition suffix in title.
    await makeTone(libraryDir, {
      path: `${relAlbum}/02 Harbor Fog (2024 Remaster).flac`,
      durationSec: 2,
      frequency: 520,
      tags: {
        title: 'Harbor Fog (2024 Remaster)',
        artist: 'Lune Park',
        album: 'Harbor Light',
        album_artist: 'Lune Park',
        track: 2,
        disc: 1,
        date: 2024,
        MUSICBRAINZ_TRACKID: mbidB,
        MUSICBRAINZ_RELEASEGROUPID: albumMbid,
        ISRC: isrcB,
      },
    })

    const roRoot = await insertRoot({ name: 'Library', path: libraryDir, mode: 'read_only', watch: false })
    const managedRoot = await insertRoot({ name: 'Managed', path: managedDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: managedRoot.id })
    await updateAcquisitionPolicy({ deliveryBaseUrl: serverUrl })
    await requestScan(roRoot.id)
    await drainJobs()

    admin = await signIn({ role: 'admin' })
    member = await signIn({ role: 'member' })
    receiver = await startDeliveryReceiver()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    configureProviderServer({ passthroughTimeoutMs: null })
    receiver.reset()
    if (mockProviderId) {
      await deleteProvider(mockProviderId).catch(() => {})
      mockProviderId = null
    }
    if (mock) {
      await mock.close()
      mock = null
    }
    await db.delete(acquisitionProviderJobs)
  })

  afterAll(async () => {
    invalidateProviderServerSettings()
    await receiver.close()
    await app.close()
    await rm(libraryDir, { recursive: true, force: true })
    await rm(managedDir, { recursive: true, force: true })
  })

  async function createKey(name = 'Preview deployments'): Promise<{ id: string; secret: string }> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/acquisition/server/keys',
      headers: admin.headers,
      payload: { name },
    })
    const created = body(response, ProviderPeerKey, 201)
    expect(created.secret).toMatch(/^sqp_/)
    return { id: created.id, secret: created.secret! }
  }

  /**
   * Routes outbound HTTPS posts to `https://peer.example` to our local test delivery receiver,
   * each one waiting for `hold` first when given.
   */
  function routePeerDelivery(hold?: Promise<unknown>) {
    const originalFetch = globalThis.fetch
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (target.startsWith('https://peer.example/')) {
        await hold
        const rewritten = target.replace('https://peer.example', `http://127.0.0.1:${receiver.port}`)
        return originalFetch(rewritten, {
          method: init?.method,
          headers: init?.headers,
          body: init?.body,
          redirect: init?.redirect,
        })
      }
      return originalFetch(input, init)
    })
  }

  it('requires admin auth for settings and peer keys, stays disabled by default, and enforces peer auth', async () => {
    expect((await app.inject({ url: '/api/v1/admin/acquisition/server', headers: member.headers })).statusCode).toBe(403)
    expect((await app.inject({ url: '/api/v1/admin/acquisition/server/keys', headers: member.headers })).statusCode).toBe(403)

    const initial = body(await app.inject({ url: '/api/v1/admin/acquisition/server', headers: admin.headers }), ProviderServerSettings)
    expect(initial.enabled).toBe(false)

    const key = await createKey('Test peer')
    const listed = body(await app.inject({ url: '/api/v1/admin/acquisition/server/keys', headers: admin.headers }), ProviderPeerKeyList)
    expect(listed.items.find((item) => item.id === key.id)?.secret).toBeUndefined()

    // Disabled by default: returns 404 even with a valid peer key.
    const disabledRes = await app.inject({
      url: '/api/v1/acquisition/provider/capabilities',
      headers: { authorization: `Bearer ${key.secret}` },
    })
    expect(disabledRes.statusCode).toBe(404)

    // Enable provider server.
    const enabled = body(await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/acquisition/server',
      headers: admin.headers,
      payload: { enabled: true, maxConcurrent: 4 },
    }), ProviderServerSettings)
    expect(enabled.enabled).toBe(true)

    // Invalid secret is refused with 401.
    const unauth = await app.inject({
      url: '/api/v1/acquisition/provider/capabilities',
      headers: { authorization: 'Bearer wrong-secret' },
    })
    expect(unauth.statusCode).toBe(401)

    // Valid secret returns protocol v1 capabilities.
    const caps = body(await app.inject({
      url: '/api/v1/acquisition/provider/capabilities',
      headers: { authorization: `Bearer ${key.secret}` },
    }), ProviderCapabilities)
    expect(caps).toMatchObject({
      protocol: 1,
      name: 'Dev Squirmy',
      coverage: 'must_resolve',
      kinds: ['recording', 'album'],
      maxConcurrent: 4,
    })
    expect(caps.formats).toEqual(expect.arrayContaining(['flac', 'mp3']))

    // Revoking the key immediately blocks access.
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/admin/acquisition/server/keys/${key.id}`, headers: admin.headers })).statusCode).toBe(200)
    expect((await app.inject({
      url: '/api/v1/acquisition/provider/capabilities',
      headers: { authorization: `Bearer ${key.secret}` },
    })).statusCode).toBe(401)
  })

  it('resolves recordings by MBID, ISRC, and edition-free title+artist, and delivers local files and albums', async () => {
    await updateProviderServerSettings({ enabled: true, passthroughEnabled: false, maxConcurrent: 4 })
    const key = await createKey('Local consumer')
    const headers = { authorization: `Bearer ${key.secret}` }

    const resolved = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/resolve',
      headers,
      payload: {
        items: [
          // 1. Exact MBID -> should return both FLAC and MP3 offers.
          {
            ref: 'mbid',
            kind: 'recording',
            recording: { mbid: mbidA, isrcs: [], title: 'Different Title', artist: 'Someone', durationMs: 2000, album: null },
          },
          // 2. ISRC match.
          {
            ref: 'isrc',
            kind: 'recording',
            recording: { mbid: null, isrcs: [isrcB], title: 'Anything', artist: 'Anyone', durationMs: 2000, album: null },
          },
          // 3. Edition-free title + artist match.
          {
            ref: 'title',
            kind: 'recording',
            recording: { mbid: null, isrcs: [], title: 'Harbor Fog', artist: 'Lune Park', durationMs: 2000, album: null },
          },
          // 4. Conflicting MBID must NOT match even with identical title & artist.
          {
            ref: 'conflict',
            kind: 'recording',
            recording: { mbid: '99999999-9999-4999-8999-999999999999', isrcs: [], title: 'Low Tide', artist: 'Lune Park', durationMs: 2000, album: null },
          },
          // 5. Whole album with track 1 already owned (`wanted: false`) and track 2 wanted.
          {
            ref: 'album',
            kind: 'album',
            album: {
              mbid: albumMbid,
              title: 'Harbor Light',
              artist: 'Lune Park',
              year: 2024,
              barcode: null,
              tracks: [
                { disc: 1, position: 1, title: 'Low Tide', durationMs: 2000, recordingMbid: mbidA, isrcs: [], wanted: false },
                { disc: 1, position: 2, title: 'Harbor Fog', durationMs: 2000, recordingMbid: mbidB, isrcs: [isrcB] },
              ],
            },
          },
        ],
      },
    }), ProviderResolveResponse)

    const byRef = new Map(resolved.items.map((item) => [item.ref, item.offers]))
    expect(byRef.get('mbid')?.map((o) => o.format).sort()).toEqual(['flac', 'mp3'])
    expect(byRef.get('isrc')?.[0]?.format).toBe('flac')
    expect(byRef.get('title')?.[0]?.format).toBe('flac')
    expect(byRef.get('conflict')).toEqual([])
    expect(byRef.get('album')?.length).toBeGreaterThan(0)

    // Deliver the single FLAC track and verify upload + completion + token cleanup. The worker
    // may pick the job up before the repeat below lands, so deliveries wait for the repeat.
    let repeated!: () => void
    routePeerDelivery(new Promise<void>((resolve) => { repeated = resolve }))
    const flacOffer = byRef.get('mbid')!.find((o) => o.lossless)!
    const jobId = newId()
    const accepted = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId,
        offerId: flacOffer.offerId,
        delivery: {
          uploadUrl: `https://peer.example/api/v1/acquisition/deliveries/${jobId}/files`,
          completeUrl: `https://peer.example/api/v1/acquisition/deliveries/${jobId}/complete`,
          token: 'delivery-token-1',
        },
      },
    }), ProviderAcquireResponse)
    expect(accepted.accepted).toBe(true)
    expect(accepted.providerJobId).toBeTruthy()

    // Idempotent repeat rotates token without starting a duplicate job.
    const repeat = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId,
        offerId: flacOffer.offerId,
        delivery: {
          uploadUrl: `https://peer.example/api/v1/acquisition/deliveries/${jobId}/files`,
          completeUrl: `https://peer.example/api/v1/acquisition/deliveries/${jobId}/complete`,
          token: 'delivery-token-2',
        },
      },
    }), ProviderAcquireResponse)
    expect(repeat).toEqual(accepted)
    repeated()

    await drainJobs()

    expect(receiver.uploads).toHaveLength(1)
    // The upload carries whichever token was current when the worker read it; the completion,
    // read after the repeat, carries the rotated one.
    expect(['Bearer delivery-token-1', 'Bearer delivery-token-2']).toContain(receiver.uploads[0]?.authorization)
    expect(receiver.completions[0]?.authorization).toBe('Bearer delivery-token-2')
    expect(receiver.uploads[0]?.raw.toString('utf8')).toContain('Harbor Light/01 Low Tide.flac')
    expect(receiver.completions).toHaveLength(1)
    expect(receiver.completions[0]?.body).toEqual({ status: 'completed' })

    const status = body(await app.inject({
      url: `/api/v1/acquisition/provider/jobs/${accepted.providerJobId}`,
      headers,
    }), ProviderJobStatus)
    expect(status.status).toBe('completed')

    // Encrypted delivery token is wiped once finished.
    const [storedJob] = await db.select().from(acquisitionProviderJobs).where(eq(acquisitionProviderJobs.id, accepted.providerJobId!))
    expect(storedJob?.deliveryTokenEncrypted).toBeNull()

    // Deliver the album offer -> uploads only wanted track 2 (not `wanted: false` track 1).
    receiver.reset()
    const albumOffer = byRef.get('album')![0]!
    const albumJobId = newId()
    const albumAccepted = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId: albumJobId,
        offerId: albumOffer.offerId,
        delivery: {
          uploadUrl: `https://peer.example/api/v1/acquisition/deliveries/${albumJobId}/files`,
          completeUrl: `https://peer.example/api/v1/acquisition/deliveries/${albumJobId}/complete`,
          token: 'album-token',
        },
      },
    }), ProviderAcquireResponse)
    expect(albumAccepted.accepted).toBe(true)
    await drainJobs()
    expect(receiver.uploads).toHaveLength(1)
    expect(receiver.uploads[0]?.raw.toString('utf8')).toContain('02 Harbor Fog')
    expect(receiver.completions[0]?.body).toEqual({ status: 'completed' })
  })

  it('rejects self-loops, malformed delivery URLs, SSRF destinations, and enforces concurrency limits', async () => {
    await updateProviderServerSettings({ enabled: true, maxConcurrent: 1, allowPrivateDelivery: false })
    const key = await createKey('Guardrails peer')
    const headers = { authorization: `Bearer ${key.secret}` }

    // Self-loop via Squirmy's real acquisition client (`fetchCapabilities` sends own instanceId).
    await expect(fetchCapabilities({ baseUrl: `${serverUrl}/api/v1/acquisition/provider`, secret: key.secret }))
      .rejects.toThrow(/loop detected/i)

    // Explicit loop header on /resolve is rejected with 400 loop_detected.
    const selfId = await getInstanceId()
    const loopRes = await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/resolve',
      headers: { ...headers, [ORIGIN_CHAIN_HEADER]: `other-instance,${selfId}` },
      payload: {
        items: [{ ref: '1', kind: 'recording', recording: { mbid: mbidA, isrcs: [], title: 'Low Tide', artist: 'Lune Park', durationMs: 2000, album: null } }],
      },
    })
    expect(errorCode(loopRes, 400)).toBe('loop_detected')

    // Mismatched upload/complete origins are rejected before accepting.
    const [file] = await db.select().from(mediaFiles).limit(1)
    const badOrigin = await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId: newId(),
        offerId: `local:file:${file!.id}`,
        delivery: {
          uploadUrl: 'https://a.example/files',
          completeUrl: 'https://b.example/complete',
          token: 'tok',
        },
      },
    })
    expect(errorCode(badOrigin, 400)).toBe('invalid_delivery_url')

    // Concurrency limit: insert one active job so maxConcurrent: 1 answers busy.
    await db.insert(acquisitionProviderJobs).values({
      id: newId(),
      peerKeyId: key.id,
      downstreamJobId: newId(),
      offerId: `local:file:${file!.id}`,
      status: 'running',
      deliveryUploadUrl: 'https://peer.example/files',
      deliveryCompleteUrl: 'https://peer.example/complete',
    })
    const busy = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId: newId(),
        offerId: `local:file:${file!.id}`,
        delivery: {
          uploadUrl: 'https://peer.example/files',
          completeUrl: 'https://peer.example/complete',
          token: 'tok',
        },
      },
    }), ProviderAcquireResponse)
    expect(busy).toMatchObject({ accepted: false, reason: 'busy' })

    // Clear the fake running job and verify SSRF refuses private delivery destinations.
    await db.delete(acquisitionProviderJobs)
    const ssrfJobId = newId()
    const ssrfAccepted = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId: ssrfJobId,
        offerId: `local:file:${file!.id}`,
        delivery: {
          uploadUrl: 'http://169.254.169.254/latest/meta-data/files',
          completeUrl: 'http://169.254.169.254/latest/meta-data/complete',
          token: 'tok',
        },
      },
    }), ProviderAcquireResponse)
    expect(ssrfAccepted.accepted).toBe(true)
    await drainJobs()
    const ssrfStatus = body(await app.inject({
      url: `/api/v1/acquisition/provider/jobs/${ssrfAccepted.providerJobId}`,
      headers,
    }), ProviderJobStatus)
    expect(ssrfStatus.status).toBe('failed')
    expect(ssrfStatus.error).toMatch(/allowed networks/i)
  })

  it('passes missing tracks through to upstream providers, warms local cache, respects hop limits and timeout', async () => {
    const upstreamSecret = 'mock-upstream-secret'
    mock = createMockProvider({ secret: upstreamSecret, onError: () => {} })
    const created = await createProvider({ name: 'Mock Upstream', baseUrl: await mock.listen(), secret: upstreamSecret, enabled: true, priority: 10 })
    mockProviderId = created.id

    await updateProviderServerSettings({
      enabled: true,
      includeCachedFiles: true,
      passthroughEnabled: true,
      passthroughTimeoutSeconds: 30,
      passthroughMaxHops: 1,
      maxConcurrent: 4,
    })
    const key = await createKey('Preview PR 42')
    const headers = { authorization: `Bearer ${key.secret}` }

    // Capabilities now advertise assume_available + passthrough version tag.
    const caps = body(await app.inject({ url: '/api/v1/acquisition/provider/capabilities', headers }), ProviderCapabilities)
    expect(caps.coverage).toBe('assume_available')
    expect(caps.version).toMatch(/:passthrough$/)

    const remoteMbid = '44444444-4444-4444-8444-444444444444'
    const remoteQuery = {
      mbid: remoteMbid,
      isrcs: ['GBAYE0000123'],
      title: 'Passthrough Song',
      artist: 'Remote Band',
      durationMs: 2000,
      album: { title: 'Remote LP', mbid: null, year: 2025, disc: 1, position: 1 },
    }

    // With X-Squirmy-Max-Hops: 0, passthrough is skipped (returns empty offers).
    const hopZero = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/resolve',
      headers: { ...headers, [MAX_HOPS_HEADER]: '0' },
      payload: { items: [{ ref: 'r1', kind: 'recording', recording: remoteQuery }] },
    }), ProviderResolveResponse)
    expect(hopZero.items).toEqual([{ ref: 'r1', offers: [] }])

    // Normal resolve forwards to mock upstream and returns a wrapped offer:<uuid>.
    const forwarded = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/resolve',
      headers,
      payload: { items: [{ ref: 'r1', kind: 'recording', recording: remoteQuery }] },
    }), ProviderResolveResponse)
    const offer = forwarded.items[0]?.offers[0]
    expect(offer?.offerId).toMatch(/^offer:/)

    // Acquire triggers upstream fetch into Server A's _Fetched/ cache, then uploads to receiver.
    routePeerDelivery()
    const peerJobId = newId()
    const accepted = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId: peerJobId,
        offerId: offer!.offerId,
        delivery: {
          uploadUrl: `https://peer.example/api/v1/acquisition/deliveries/${peerJobId}/files`,
          completeUrl: `https://peer.example/api/v1/acquisition/deliveries/${peerJobId}/complete`,
          token: 'passthrough-token',
        },
      },
    }), ProviderAcquireResponse)
    expect(accepted.accepted).toBe(true)

    await drainJobs()

    expect(receiver.uploads).toHaveLength(1)
    expect(receiver.completions).toHaveLength(1)
    expect(receiver.completions[0]?.body).toEqual({ status: 'completed' })

    // Upstream job is attributed to the peer key in Admin -> Requests.
    const adminJobs = body(await app.inject({ url: '/api/v1/admin/acquisition/jobs', headers: admin.headers }), AcquisitionJobList)
    expect(adminJobs.items.some((job) => job.requestedByPeer === 'Preview PR 42')).toBe(true)

    // Second resolve for the same track is now a local cache hit (`local:file:...`) without calling upstream!
    const mockResolvedBefore = mock.resolved.length
    const warm = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/resolve',
      headers,
      payload: { items: [{ ref: 'r1', kind: 'recording', recording: remoteQuery }] },
    }), ProviderResolveResponse)
    expect(warm.items[0]?.offers[0]?.offerId).toMatch(/^local:file:/)
    expect(mock.resolved.length).toBe(mockResolvedBefore)

    // Turning includeCachedFiles off hides cached deliveries from peers.
    await updateProviderServerSettings({ includeCachedFiles: false, passthroughEnabled: false })
    const hidden = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/resolve',
      headers,
      payload: { items: [{ ref: 'r1', kind: 'recording', recording: remoteQuery }] },
    }), ProviderResolveResponse)
    expect(hidden.items).toEqual([{ ref: 'r1', offers: [] }])
  })

  it('bounds passthrough waits by passthroughTimeoutSeconds and propagates upstream failures', async () => {
    const upstreamSecret = 'slow-mock-secret'
    mock = createMockProvider({ secret: upstreamSecret, onError: () => {} })
    const created = await createProvider({ name: 'Slow Mock', baseUrl: await mock.listen(), secret: upstreamSecret, enabled: true, priority: 10 })
    mockProviderId = created.id

    await updateProviderServerSettings({
      enabled: true,
      includeCachedFiles: true,
      passthroughEnabled: true,
      passthroughTimeoutSeconds: 10,
      passthroughMaxHops: 1,
      maxConcurrent: 4,
    })
    const key = await createKey('Timeout test peer')
    const headers = { authorization: `Bearer ${key.secret}` }

    // 1. Upstream timeout: mock delays 2.5s while passthrough wait is capped at 400ms.
    const slowQuery = {
      mbid: '55555555-5555-4555-8555-555555555555',
      isrcs: [],
      title: 'Very Slow Track',
      artist: 'Patient Band',
      durationMs: 2000,
      album: null,
    }
    const slowResolved = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/resolve',
      headers,
      payload: { items: [{ ref: 's1', kind: 'recording', recording: slowQuery }] },
    }), ProviderResolveResponse)
    const slowOffer = slowResolved.items[0]?.offers[0]
    expect(slowOffer?.offerId).toMatch(/^offer:/)

    mock.settings.delayMs = 2_500
    configureProviderServer({ passthroughTimeoutMs: 400 })
    routePeerDelivery()
    const slowJobId = newId()
    const slowAccepted = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId: slowJobId,
        offerId: slowOffer!.offerId,
        delivery: {
          uploadUrl: `https://peer.example/api/v1/acquisition/deliveries/${slowJobId}/files`,
          completeUrl: `https://peer.example/api/v1/acquisition/deliveries/${slowJobId}/complete`,
          token: 'timeout-token',
        },
      },
    }), ProviderAcquireResponse)
    expect(slowAccepted.accepted).toBe(true)

    await drainJobs()

    const timeoutStatus = body(await app.inject({
      url: `/api/v1/acquisition/provider/jobs/${slowAccepted.providerJobId}`,
      headers,
    }), ProviderJobStatus)
    expect(timeoutStatus.status).toBe('failed')
    expect(timeoutStatus.error).toMatch(/did not deliver within/i)
    expect(receiver.completions[0]?.body.status).toBe('failed')

    // 2. Definite upstream failure propagates cleanly without waiting out the timeout.
    receiver.reset()
    configureProviderServer({ passthroughTimeoutMs: null })
    mock.settings.delayMs = 0
    mock.settings.fail = true
    const failQuery = {
      mbid: '66666666-6666-4666-8666-666666666666',
      isrcs: [],
      title: 'Failing Track',
      artist: 'Broken Band',
      durationMs: 2000,
      album: null,
    }
    const failResolved = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/resolve',
      headers,
      payload: { items: [{ ref: 'f1', kind: 'recording', recording: failQuery }] },
    }), ProviderResolveResponse)
    const failOffer = failResolved.items[0]?.offers[0]
    expect(failOffer?.offerId).toMatch(/^offer:/)

    const failJobId = newId()
    const failAccepted = body(await app.inject({
      method: 'POST',
      url: '/api/v1/acquisition/provider/acquire',
      headers,
      payload: {
        jobId: failJobId,
        offerId: failOffer!.offerId,
        delivery: {
          uploadUrl: `https://peer.example/api/v1/acquisition/deliveries/${failJobId}/files`,
          completeUrl: `https://peer.example/api/v1/acquisition/deliveries/${failJobId}/complete`,
          token: 'fail-token',
        },
      },
    }), ProviderAcquireResponse)
    expect(failAccepted.accepted).toBe(true)

    await drainJobs()

    const failStatus = body(await app.inject({
      url: `/api/v1/acquisition/provider/jobs/${failAccepted.providerJobId}`,
      headers,
    }), ProviderJobStatus)
    expect(failStatus.status).toBe('failed')
    expect(receiver.completions).toHaveLength(1)
    expect(receiver.completions[0]?.body.status).toBe('failed')
  })
})
