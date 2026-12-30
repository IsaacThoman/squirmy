import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { brotliDecompressSync } from 'node:zlib'
import { FakeEngine, SessionClient } from '@squirmy/client-core'
import { createSocketTransport, publishVisualizer, type SquirmySocket } from '@squirmy/client-core/socket'
import {
  AlbumDetail, AlbumPage, ArtistDetail, ArtistPage, CustomMixConfig, GenrePage, GenreRecommendations, JamAlbumDetail, JamCommandResponse, JamJoined,
  JamHomeShelves, JamLibraryItemPage, JamLikes, JamLink, JamMixDetail, JamMixPage, JamPlaylist, JamPlaylistAddResult, JamPlaylistDetail, JamPlaylistPage, JamSnapshot,
  JamTrackDetails, LIKED_SONGS_ID, MixSchedule, Ok,
  SearchResponse, SearchResults, TrackPage, TrackSummariesResponse, TrackSummary,
  type CommandAck, type PlaybackDescriptor, type QueueEntry, type SessionCommand,
} from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { resetConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { albumArtists, albums, artists, blockedArtists, blockedTracks, customMixes, libraryRoots, likes, mediaFiles, mixes, playbackSessions, ratings, recordings, users } from '../../database/schema.js'
import { hashToken } from '../../lib/crypto.js'
import { newId } from '../../lib/ids.js'
import { invalidate, publishChanges, startRealtime } from '../../realtime/index.js'
import { body, completedSearch, errorCode, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useHttpFixtures } from '../../test/http.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createUser } from '../../test/factories.js'
import { announceAvailability } from '../acquisition/resolve.js'
import { createSession } from '../auth/service.js'
import { albumVersions } from '../catalog/versions.js'
import { empty as emptySearchResults } from '../search/catalog.js'
import { addPlaylistItems, createPlaylist, deletePlaylist, getPlaylist, setPlaylistCollaborator, updatePlaylist } from '../userdata/playlists.js'
import { sessionsModule } from './index.js'
import { configureSessions, getSnapshot, remotes } from './service.js'
import { serial } from './store.js'

const hooks = vi.hoisted(() => ({
  onEnvelope: null as ((file: unknown) => Promise<{ kind: 'stream'; body: PassThrough } | null>) | null,
  onSearch: null as ((signal: AbortSignal | undefined) => Promise<SearchResponse>) | null,
}))

// Playback should not start an unrelated artist radio lookup against the catalog fixtures.
vi.mock('../radio/suggest.js', () => ({ suggestAutoplay: async () => [] }))
vi.mock('../radio/similar.js', () => ({ similarArtists: async () => [] }))
vi.mock('../sonic/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sonic/index.js')>()
  return {
    ...actual,
    openVisualizerEnvelope: async (file: Parameters<typeof actual.openVisualizerEnvelope>[0]) => {
      if (hooks.onEnvelope) {
        const overridden = await hooks.onEnvelope(file)
        if (overridden) return overridden
      }
      return actual.openVisualizerEnvelope(file)
    },
  }
})
vi.mock('../search/routes.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../search/routes.js')>()
  return {
    ...actual,
    searchMusic: async (...args: Parameters<typeof actual.searchMusic>) => {
      if (hooks.onSearch) return hooks.onSearch(args[4])
      return actual.searchMusic(...args)
    },
  }
})

/**
 * Only the signed-in host connects a SessionClient and an engine. Guests use HTTP.
 * A second account verifies that a browser's existing login never joins the session.
 */

async function eventually(check: () => void | Promise<void>, timeoutMs = 5000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    try {
      await check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

type Listener = { userId: string; token: string; name: string }
type Device = { id: string; client: SessionClient; engine: FakeEngine; socket: SquirmySocket }

describe('listen together', () => {
  useTestDatabase()
  useHttpFixtures('deezer', 'musicbrainz')
  const liveFetch = globalThis.fetch
  let app: FastifyInstance
  let url = ''
  let time = 0
  const now = () => time
  const devices: Device[] = []
  let album: Awaited<ReturnType<typeof createAlbum>>
  let host: Listener
  let guest: Listener
  const fenceWaiters = new Map<string, () => void>()

  async function flushRealtime(): Promise<void> {
    const id = newId()
    const arrived = new Promise<void>((resolve) => { fenceWaiters.set(id, resolve) })
    await invalidate({ user: host.userId }, [['test-fence', id]])
    await arrived
  }

  beforeAll(async () => {
    app = await buildApp()
    const realtime = await startRealtime(app)
    await sessionsModule.realtime!(realtime)
    realtime.onInvalidate((_targets, keys) => {
      for (const [root, id] of keys) {
        if (root !== 'test-fence' || typeof id !== 'string') continue
        const resolve = fenceWaiters.get(id)
        if (!resolve) continue
        fenceWaiters.delete(id)
        resolve()
      }
    })
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    album = await createAlbum({ owned: true, tracks: [{ title: 'One', durationMs: 200_000 }, { title: 'Two', durationMs: 200_000 }, { title: 'Three', durationMs: 200_000 }] })
  })
  beforeEach(async () => {
    time = 1_800_000_000_000
    configureSessions({ now, deviceGraceMs: 20_000, timers: null })
    host = await listener()
    guest = await listener()
  })
  afterEach(async () => {
    hooks.onEnvelope = null
    hooks.onSearch = null
    for (const device of devices.splice(0)) {
      device.client.dispose()
      device.socket.disconnect()
    }
    await sessionsModule.stop!()
  })
  afterAll(async () => {
    await app.close()
  })

  async function listener(): Promise<Listener> {
    const user = await createUser()
    return { userId: user.id, token: (await createSession(db, { userId: user.id, clientKind: 'test' })).token, name: user.username }
  }

  function descriptor(entry: QueueEntry): PlaybackDescriptor {
    return {
      trackId: entry.trackId, albumId: entry.albumId, fileId: newId(), url: `/api/v1/stream/${entry.trackId}`,
      expiresAt: new Date(time + 12 * 3600_000).toISOString(), profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac',
      lossless: true, bitrate: null, sampleRate: null, bitDepth: null, durationMs: 200_000, bytes: null, normalization: null,
      source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: null, bitDepth: null, channels: null, bytes: null, versionId: null },
      transcodeReason: null,
      timing: null,
    }
  }

  async function device(owner: Listener, id: string, name = id): Promise<Device> {
    const socket: SquirmySocket = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, autoConnect: false, auth: { token: owner.token } })
    const engine = new FakeEngine(now)
    engine.durationMs = 200_000
    const client = new SessionClient({
      transport: createSocketTransport(socket),
      device: { id, name, kind: 'web' },
      player: { engine, resolvePlayback: async (entry) => descriptor(entry), baseUrl: url, normalization: 'off' },
      now,
      reportIntervalMs: 3_600_000,
    })
    client.start()
    const created = { id, client, engine, socket }
    devices.push(created)
    socket.connect()
    await eventually(() => expect(client.getSnapshot().connection).toBe('online'))
    return created
  }

  /** Sends a command over the device's socket as an older client would, without the client's own checks. */
  function rawCommand(target: Device, command: SessionCommand): Promise<CommandAck> {
    return new Promise((resolve) => target.socket.emit('session:command', { commandId: newId(), command }, resolve))
  }

  const playAlbum = (startIndex?: number): Extract<SessionCommand, { type: 'playTracks' }> => ({
    type: 'playTracks',
    tracks: album.tracks.map((track) => ({ trackId: track.recordingId, albumId: album.albumId, durationMs: 0 })),
    startIndex,
    seed: 1,
    context: { type: 'album', id: album.albumId, title: album.title },
  })

  const account = (listener: Listener) => ({ authorization: `Bearer ${listener.token}` })
  const headers = (guestToken: string) => ({ 'x-jam-token': guestToken })
  const link = (owner = host) => app.inject({ url: '/api/v1/me/jam/link', headers: account(owner) })
  const get = (guestToken: string, path = '/session') => app.inject({ url: `/api/v1/jam${path}`, headers: headers(guestToken) })
  const post = (guestToken: string, path: string, payload: object = {}) =>
    app.inject({ method: 'POST', url: `/api/v1/jam${path}`, headers: headers(guestToken), payload })
  const edit = (key: string, method: 'PUT' | 'DELETE', path: string) =>
    app.inject({ method, url: `/api/v1/jam/library${path}`, headers: { ...account(guest), ...headers(key) } })
  const join = (token: string, options: { name?: string; guestToken?: string } = {}) =>
    app.inject({ method: 'POST', url: '/api/v1/jam/join', payload: { token, ...options } })
  const read = async (key: string) => body(await get(key), JamSnapshot)
  const send = async (key: string, command: object, commandId = newId()) =>
    body(await post(key, '/command', { command, commandId }), JamCommandResponse)

  async function invite() {
    const response = await link()
    const result = body(response, JamLink)
    expect(response.headers['cache-control']).toContain('no-store')
    expect(result.qrCodeDataUrl).toMatch(/^data:image\/svg\+xml;base64,/)
    const shared = new URL(result.url)
    expect(shared.pathname).toMatch(/^\/jam\/[\w-]{32}$/)
    return shared.pathname.split('/').at(-1)!
  }

  async function start(speakerName?: string) {
    const speaker = await device(host, 'living-room', speakerName)
    const started = await speaker.client.jam({ action: 'start' })
    if (!started.ok || !started.jam) throw new Error('Could not start session')
    const token = await invite()
    expect(token).not.toEqual(started.jam.id)
    expect(JSON.stringify(started)).not.toContain(token)
    return { speaker, token, id: started.jam.id }
  }

  /** As `start`, with the host letting guests edit the Library, which is off in a new session. */
  async function startEditable() {
    const started = await start()
    expect(await started.speaker.client.jam({ action: 'setLibraryEdits', allowed: true })).toMatchObject({ ok: true, jam: { allowLibraryEdits: true } })
    return started
  }

  it('streams levels only to a live participant and closes the stream immediately on removal', async () => {
    const { speaker, token } = await start()
    const { guestToken, participantId } = body(await join(token), JamJoined)
    expect((await get(token, '/visualizer')).statusCode).toBe(401)
    await send(guestToken, playAlbum())
    await eventually(() => expect(speaker.engine.getStatus().state).toBe('playing'))
    let publishing = false
    const stop = publishVisualizer(speaker.socket, send => {
      publishing = true
      const timer = setInterval(() => send({ bands: [1] }), 40)
      return () => {
        clearInterval(timer)
        publishing = false
      }
    })
    const response = await liveFetch(url + '/api/v1/jam/visualizer', { headers: headers(guestToken), signal: AbortSignal.timeout(8000) })
    const reader = response.body!.getReader()
    try {
      expect(response.headers.get('cache-control')).toContain('no-store')
      expect(response.headers.get('content-type')).toBe('application/octet-stream')
      let data = Buffer.alloc(0)
      while (data.length < 96 || data.length % 48 !== 0 || data[data.length - 48] !== 255) {
        const { value, done } = await reader.read()
        expect(done).toBe(false)
        data = Buffer.concat([data, value!])
      }
      expect(data.readDoubleBE(data.length - 8)).toBeGreaterThan(0)
      expect(await speaker.client.jam({ action: 'remove', userId: participantId })).toMatchObject({ ok: true })
      while (!(await reader.read()).done) { /* drain any already in flight */ }
      await eventually(() => expect(publishing).toBe(false))
      expect((await get(guestToken, '/visualizer')).statusCode).toBe(403)
    } finally {
      await reader.cancel()
      stop()
    }
  })

  it('serves track visualizer envelopes and NDJSON playhead sync to guests without leaking file IDs', async () => {
    const { speaker, token } = await start()
    const { guestToken, participantId } = body(await join(token), JamJoined)
    expect((await get(token, '/visualizer/envelope')).statusCode).toBe(401)
    expect((await get(token, '/visualizer/sync')).statusCode).toBe(401)
    await send(guestToken, playAlbum())
    await eventually(() => expect(speaker.engine.getStatus().state).toBe('playing'))

    // Attach a real short audio fixture to the playing recording so ffmpeg generates a valid SVIS envelope.
    const dir = await mkdtemp(path.join(tmpdir(), 'squirmy-jam-vis-'))
    const trackId = speaker.client.getSnapshot().session.current!.trackId
    const [existingFile] = await db.select().from(mediaFiles).where(eq(mediaFiles.recordingId, trackId))
    const prevRootId = existingFile!.rootId
    const prevRelPath = existingFile!.relPath
    const relPath = 'jam-vis.flac'
    const realRootId = newId()
    await makeTone(dir, { path: relPath, durationSec: 2, frequency: 440 })
    await db.insert(libraryRoots).values({ id: realRootId, name: 'JamVis', path: dir, mode: 'read_only', watch: false })
    await db.update(mediaFiles).set({ rootId: realRootId, relPath }).where(eq(mediaFiles.id, existingFile!.id))

    let sendSync: ((sync: { entryId: string; fileId?: string; positionMs: number; at: number; rate: number }) => void) | null = null
    const stop = publishVisualizer(speaker.socket, {
      sync: (emit, entryId) => {
        sendSync = sync => emit({ ...sync, entryId })
        return () => { sendSync = null }
      },
    })
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    try {
      const envRes = await liveFetch(url + '/api/v1/jam/visualizer/envelope', { headers: headers(guestToken), signal: AbortSignal.timeout(8000) })
      expect(envRes.status).toBe(200)
      const envBytes = new Uint8Array(await envRes.arrayBuffer())
      expect(envBytes.byteLength).toBeGreaterThan(16)
      expect(new DataView(envBytes.buffer).getUint32(0, true)).toBe(0x53495653)

      const syncRes = await liveFetch(url + '/api/v1/jam/visualizer/sync', { headers: headers(guestToken), signal: AbortSignal.timeout(8000) })
      reader = syncRes.body!.getReader()
      await eventually(() => expect(sendSync).not.toBeNull())
      const entryId = speaker.client.getSnapshot().session.current!.id
      sendSync!({ entryId, fileId: '00000000-0000-4000-8000-000000000001', positionMs: 1234, at: Date.now(), rate: 1 })
      const decoder = new TextDecoder()
      let text = ''
      let found: Record<string, unknown> | null = null
      while (!found) {
        const { value, done } = await reader.read()
        expect(done).toBe(false)
        text += decoder.decode(value, { stream: true })
        for (const line of text.split('\n')) {
          if (!line.trim()) continue
          const parsed = JSON.parse(line) as Record<string, unknown> | null
          if (parsed && parsed.positionMs === 1234) found = parsed
        }
      }
      expect(found).toMatchObject({ entryId, positionMs: 1234, rate: 1 })
      expect(found).not.toHaveProperty('fileId')
      expect(await speaker.client.jam({ action: 'remove', userId: participantId })).toMatchObject({ ok: true })
      while (!(await reader.read()).done) { /* drain */ }
    } finally {
      await reader?.cancel()
      stop()
      await db.update(mediaFiles).set({ rootId: prevRootId, relPath: prevRelPath }).where(eq(mediaFiles.id, existingFile!.id))
      await db.delete(libraryRoots).where(eq(libraryRoots.id, realRootId))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('uses the configured HTTPS origin for a QR code even when the host connects locally', async () => {
    const { token } = await start()
    vi.stubEnv('PUBLIC_URL', 'https://music.example.com:8443/')
    resetConfig()
    try {
      const { url } = body(await link(), JamLink)
      expect(url).toBe(`https://music.example.com:8443/jam/${token}`)
    } finally {
      vi.unstubAllEnvs()
      resetConfig()
    }
  })

  it('wraps public HTTPS guest links through SQUIRMY_IOS_APP_CLIP_BRIDGE_URL and leaves local or direct-associated hosts direct', async () => {
    const { token } = await start()
    vi.stubEnv('SQUIRMY_IOS_APP_CLIP_BRIDGE_URL', 'https://jam.squirmy.fm')
    try {
      vi.stubEnv('PUBLIC_URL', 'https://Music.Example.com/')
      resetConfig()
      expect(body(await link(), JamLink).url).toBe(`https://jam.squirmy.fm/s/music.example.com/${token}`)

      vi.stubEnv('PUBLIC_URL', 'https://music.example.com:8443')
      resetConfig()
      expect(body(await link(), JamLink).url).toBe(`https://jam.squirmy.fm/s/music.example.com:8443/${token}`)

      // Plain HTTP, IP, and local hostnames keep direct links for the web remote.
      for (const local of ['http://192.168.1.50:4747', 'https://nas.local', 'https://192.168.1.50']) {
        vi.stubEnv('PUBLIC_URL', local)
        resetConfig()
        expect(body(await link(), JamLink).url, local).toBe(`${local}/jam/${token}`)
      }

      // Direct domain association takes precedence over the bridge.
      vi.stubEnv('PUBLIC_URL', 'https://music.example.com')
      vi.stubEnv('SQUIRMY_IOS_APP_CLIP_PARENT_ID', 'ABCDE12345.com.example.squirmy')
      resetConfig()
      expect(body(await link(), JamLink).url).toBe(`https://music.example.com/jam/${token}`)
    } finally {
      vi.unstubAllEnvs()
      resetConfig()
    }
  })

  it('makes one reusable link for the host and gives each visitor an optional name and a separate identity', async () => {
    expect((await link()).statusCode).toBe(404)
    const { token, speaker, id } = await start()
    expect(await speaker.client.jam({ action: 'start' })).toMatchObject({ ok: true, jam: { id } })
    expect(await invite()).toBe(token)
    expect((await link(guest)).statusCode).toBe(404)
    expect((await app.inject({ url: '/api/v1/me/jam/link' })).statusCode).toBe(401)
    expect(errorCode(await join(id), 404)).toBe('jam_not_found')
    expect((await join(token, { name: 'Alex\u202etest' })).statusCode).toBe(400)
    expect((await join(token, { name: 'g'.repeat(33) })).statusCode).toBe(400)
    const response = await join(token)
    expect(response.headers['cache-control']).toContain('no-store')
    const one = body(response, JamJoined)
    const two = body(await join(token, { name: '  Ali 🎶  ' }), JamJoined)
    expect(one.participantId).not.toBe(two.participantId)
    expect(two.snapshot.members.map(member => member.name)).toEqual([host.name, 'Guest 1', 'Ali 🎶'])
    expect(two.snapshot.deviceName).toBe(speaker.id)
    expect(two.snapshot.deviceKind).toBe('web')
    for (const privateValue of [host.userId, host.token, token, id, one.guestToken]) {
      expect(JSON.stringify(two)).not.toContain(privateValue)
    }
    expect((await post(one.guestToken, '/name', { name: 'Jo' })).statusCode).toBe(200)
    const resumed = body(await join(token, { guestToken: one.guestToken }), JamJoined)
    expect(resumed.participantId).toBe(one.participantId)
    expect(resumed.snapshot.members.map(member => member.name)).toEqual([host.name, 'Jo', 'Ali 🎶'])
    await eventually(() => expect(speaker.client.getSnapshot().session.jam?.members.map(member => member.name)).toEqual([host.name, 'Jo', 'Ali 🎶']))
    await post(one.guestToken, '/name', { name: ' ' })
    expect((await read(two.guestToken)).members[1]?.name).toBe('Guest 1')
    expect((await post(one.guestToken, '/leave')).statusCode).toBe(200)
    expect(errorCode(await get(one.guestToken), 403)).toBe('jam_removed')
    expect(await invite()).toBe(token)
    expect((await read(two.guestToken)).members).toHaveLength(2)
  })

  it('names the guest’s own latest command in the first snapshot that includes it', async () => {
    const { token, speaker } = await start()
    const { guestToken: key, participantId, snapshot } = body(await join(token), JamJoined)
    const other = body(await join(token), JamJoined).guestToken
    expect(snapshot.appliedCommandId).toBeNull()
    await rawCommand(speaker, playAlbum())
    // No engine reports while paused, so the polls below wait for the command.
    await rawCommand(speaker, { type: 'pause' })
    await eventually(() => expect(speaker.engine.getStatus().state).toBe('paused'))
    for (const [id, command] of Object.entries({ seek: { type: 'seek', positionMs: 9000 }, add: { type: 'enqueue', placement: 'next', tracks: [playAlbum().tracks[0]] } })) {
      const before = await read(key)
      const waiting = get(key, `/session?version=${before.version}`)
      const watching = get(other, `/session?version=${before.version}`)
      await eventually(() => expect(remotes.guestFor(key).waiting + remotes.guestFor(other).waiting).toBe(2))
      await send(key, command, id)
      const update = body(await waiting, JamSnapshot)
      expect(update).toMatchObject({ appliedCommandId: id })
      expect(update.version).toBeGreaterThan(before.version)
      expect(body(await watching, JamSnapshot).appliedCommandId).toBeNull()
    }
    // A guest can name the entries their command makes before the server does.
    expect((await read(key)).queue!.manual[0]!.id).toBe(`${hashToken(`${participantId}:add`)}.0`)
    // Refused, so nothing in the session comes from it.
    expect((await post(key, '/command', { commandId: 'late', command: { type: 'seek', positionMs: 0 }, ifEntryId: 'gone' })).statusCode).toBe(409)
    expect((await read(key)).appliedCommandId).toBe('add')
  })

  it('changes the audio on the host alone, even with a different account cookie on the joining browser', async () => {
    const other = await device(guest, 'other-phone')
    const before = await getSnapshot(guest.userId)
    const { speaker, token } = await start()
    const joined = await app.inject({
      method: 'POST', url: '/api/v1/jam/join', cookies: { squirmy_session: guest.token }, payload: { token },
    })
    const { guestToken, participantId } = body(joined, JamJoined)
    const second = body(await join(token), JamJoined).guestToken
    await send(guestToken, playAlbum())
    await eventually(() => expect(speaker.engine.getStatus().state).toBe('playing'))
    await speaker.socket.emitWithAck('session:sync', {})
    expect(speaker.client.getSnapshot().session.current).toMatchObject({ addedBy: participantId, durationMs: 200_000 })
    time += 12_000
    const started = await read(second)
    const wait = get(second, `/session?version=${started.version}&queueVersion=${started.queueVersion}`)
    const paused = await send(second, { type: 'pause' })
    // An engine report can arrive between the first read and the pause.
    let update = body(await wait, JamSnapshot)
    if (update.version < paused.version) update = body(await get(second, `/session?queueVersion=${started.queueVersion}`), JamSnapshot)
    expect(update.version).toBeGreaterThanOrEqual(paused.version)
    expect(update.state).toMatchObject({ playing: false, positionMs: 12_000 })
    expect(update.queue).toBeUndefined()
    await eventually(() => expect(speaker.engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 12_000 }))
    await send(second, { type: 'seek', positionMs: 95_000 })
    await send(guestToken, { type: 'play' })
    await eventually(() => expect(speaker.engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 95_000 }))
    await send(second, { type: 'next' })
    expect((await read(guestToken)).state.current?.trackId).toBe(album.tracks[1]!.recordingId)
    await send(guestToken, { type: 'previous' })
    await send(second, { type: 'setVolume', value: 0.32 })
    await send(guestToken, { type: 'setRate', rate: 1.25 })
    await send(second, { type: 'setRepeat', value: 'all' })
    await send(guestToken, { type: 'setAutoplay', value: false })
    await send(second, { type: 'setShuffle', value: true, seed: 1 })
    await send(guestToken, { type: 'setSleepTimer', timer: { kind: 'queue' } })
    expect(await read(second)).toMatchObject({
      deviceName: speaker.id, volume: 0.32, state: {
        current: { trackId: album.tracks[0]!.recordingId }, rate: 1.25, shuffle: true, repeat: 'all', autoplay: false, sleepTimer: { kind: 'queue' },
      },
    })
    expect((await getSnapshot(host.userId)).state).toMatchObject({ activeDeviceId: speaker.id, volumes: { [speaker.id]: 0.32 } })
    expect((await getSnapshot(guest.userId)).state).toEqual(before.state)
    expect(other.client.getSnapshot().session.current).toBeNull()
    expect(other.engine.getStatus().state).not.toBe('playing')
  })

  it('serializes edits across guests, de-duplicates retries per guest and preserves queue attribution', async () => {
    const { token, speaker } = await start()
    const one = body(await join(token), JamJoined)
    const two = body(await join(token), JamJoined)
    const a = one.guestToken
    const b = two.guestToken
    await rawCommand(speaker, playAlbum())
    const enqueue = { type: 'enqueue', placement: 'last', tracks: [{ ...playAlbum().tracks[2], addedBy: host.userId }] }
    await Promise.all([send(a, enqueue, 'same'), send(b, enqueue, 'same'), send(a, enqueue, 'same')])
    const { queue } = await read(a)
    expect(queue?.manual.map(item => item.addedBy).sort()).toEqual([one.participantId, two.participantId].sort())
    const [first, last] = queue!.manual
    expect(first!.id).not.toBe(last!.id)
    await send(b, { type: 'moveInQueue', entryId: first!.id, toIndex: 1 })
    expect((await read(a)).queue!.manual.map(entry => entry.id)).toEqual([last!.id, first!.id])
    await send(a, { type: 'removeFromQueue', entryId: last!.id }, 'edit')
    expect((await read(b)).queue!.manual).toHaveLength(1)
    await send(a, { type: 'undo', commandId: 'edit' })
    expect((await read(b)).queue!.manual).toHaveLength(2)
    await send(b, { type: 'playQueueEntry', entryId: last!.id })
    expect((await read(a)).state.current?.id).toBe(last!.id)
    await send(a, { type: 'clearQueue' })
    const final = await read(b)
    expect(final.queue!.manual).toHaveLength(0)
    expect(final.queue!.history.map(entry => entry.trackId)).toEqual([album.tracks[0]!.recordingId])
    expect(JSON.stringify(final)).not.toContain(host.userId)
    expect(final.state).not.toHaveProperty('activeDeviceId')
  })

  it('shows blocked queue entries as unavailable without disclosing the host’s blocks', async () => {
    const { token, speaker } = await start()
    const id = album.tracks[1]!.recordingId
    await db.insert(blockedTracks).values({ userId: host.userId, recordingId: id })
    expect(await rawCommand(speaker, playAlbum())).toMatchObject({ ok: true })
    expect((await getSnapshot(host.userId)).queue.queue[0]).toMatchObject({ trackId: id, blocked: true })
    const { guestToken, snapshot } = body(await join(token), JamJoined)
    expect(snapshot.queue!.queue[0]).toMatchObject({ trackId: id, state: 'failed' })
    expect((await get(guestToken)).body).not.toContain('"blocked"')
    expect(body(await get(guestToken, `/tracks/${id}`), TrackSummary)).toMatchObject({ blocked: false, availability: 'none' })
    await send(guestToken, { type: 'next' })
    expect((await read(guestToken)).state.current?.trackId).toBe(album.tracks[2]!.recordingId)
  })

  it('shows the host’s hearts throughout the catalog without exposing ratings, blocks or account data', async () => {
    const { token } = await start()
    const key = body(await join(token), JamJoined).guestToken
    const id = album.tracks[0]!.recordingId
    await db.insert(likes).values([
      { userId: host.userId, entityType: 'recording', entityId: id },
      { userId: host.userId, entityType: 'album', entityId: album.albumId },
      { userId: host.userId, entityType: 'artist', entityId: album.artist.id },
    ])
    await db.insert(ratings).values({ userId: host.userId, entityType: 'recording', entityId: id, rating: 4 })
    const local = body(await get(key, '/search?q=One&catalog=false'), SearchResponse)
    expect(local.library.tracks.find(track => track.id === id)).toMatchObject({ liked: true, inLibrary: true, rating: null })
    expect(local.library.playlists).toBeUndefined()
    const shelves = body(await get(key, `/artists/${album.artist.id}/releases?section=album`), AlbumPage)
    expect(shelves.items).toContainEqual(expect.objectContaining({ id: album.albumId, liked: true }))
    const artist = body(await get(key, `/artists/${album.artist.id}?wait=0`), ArtistDetail)
    expect(artist).toMatchObject({ name: album.artist.name, liked: true, inLibrary: true })
    const detail = body(await get(key, `/albums/${album.albumId}?wait=0`), AlbumDetail)
    expect(detail).toMatchObject({ liked: true, wanted: false, library: 'saved', ownedVersions: [] })
    expect(detail.discs[0]!.tracks[0]).toMatchObject({ liked: true, inLibrary: true, rating: null })
    expect(body(await get(key, `/tracks/${id}`), TrackSummary)).toMatchObject({ liked: true, inLibrary: true, rating: null })
    const batch = body(await post(key, '/tracks/summaries', { tracks: [{ id: newId() }, { id }] }), TrackSummariesResponse)
    expect(batch.requestedIds).toEqual([id])
    expect(batch.tracks[0]).toMatchObject({ id, liked: true, inLibrary: true, rating: null })
    const remote = await completedSearch(() => get(key, '/search?q=Radiohead+OK+Computer&limit=5'))
    expect(remote.catalog?.albums.length).toBeGreaterThan(0)
    expect(remote.catalog?.tracks.length).toBeGreaterThan(0)
  })

  it('shares the playing format without disclosing file, output or account details', async () => {
    const { token, speaker } = await start('Kitchen')
    const { guestToken: key } = body(await join(token), JamJoined)
    const song = album.tracks[0]!
    const path = '/tracks/' + song.recordingId
    expect(body(await get(key, path), JamTrackDetails).audioSections).toBeUndefined()
    await send(key, playAlbum())
    await send(key, { type: 'pause' })
    // This speaker reports the codec but no other properties. Its actual
    // signal takes precedence, even when the server's file has more tags.
    const record = remotes.guestFor(key).record
    await eventually(() => expect(record.signal?.trackId).toBe(song.recordingId))
    const original = record.signal!
    expect((await read(key)).streamFormat?.label).toBe('FLAC')
    record.signal = { ...original, delivery: { ...original.delivery, codec: 'aac', lossless: false, bitrate: 256000, transcoded: true } }
    const live = await get(key)
    expect(body(live, JamSnapshot).streamFormat).toEqual({ label: 'AAC 256kbps', accessibilityLabel: 'AAC, 256 kilobits per second' })
    for (const value of [original.fileId!, original.deviceId, 'normalization', 'delivery', 'transcoded', 'local']) {
      expect(live.body).not.toContain(value)
    }
    record.signal = { ...original, entryId: 'stale' }
    expect((await read(key)).streamFormat).toBeUndefined()
    record.signal = { ...original, deviceId: 'another-device' }
    expect((await read(key)).streamFormat).toBeUndefined()
    record.signal = original
    const reported = body(await get(key, path), JamTrackDetails)
    expect(reported.audioSections?.[0]?.rows.map(row => row.label)).toEqual(['Format'])
    expect(reported.audioSections?.slice(1)).toEqual([{ title: 'Playback', rows: [{ label: 'Stream', value: 'Original file' }] }])
    record.signal = null
    expect((await read(key)).streamFormat).toBeUndefined()
    const detail = await get(key, path)
    const info = body(detail, JamTrackDetails)
    expect(info.audioSections?.map(section => section.title)).toEqual(['File'])
    expect(info.audioSections?.[0]?.rows.map(row => row.label)).toEqual(['Format', 'Sample rate', 'Bit depth', 'Bitrate', 'Channels'])
    expect(info.audioSections?.[0]?.rows[0]?.value).toContain('FLAC')
    const page = await get(key, '/albums/' + album.albumId + '?wait=0')
    expect(body(page, JamAlbumDetail)).toMatchObject({
      formatLabel: 'FLAC', formatAccessibilityLabel: 'FLAC, lossless', ownedVersions: [], versionId: null,
    })
    for (const value of [song.fileId!, speaker.id, host.userId, '/stream/', '01 One.flac', 'audioFormats', 'File size', '"bytes"']) {
      expect(detail.body + page.body).not.toContain(value)
    }
    await send(key, { type: 'next' })
    expect(body(await get(key, path), JamTrackDetails).audioSections).toBeUndefined()
  })

  it('pages the artist’s shared hearts without an account-wide listening history query', async () => {
    const { token, speaker } = await start()
    const { guestToken: key } = body(await join(token), JamJoined)
    const ids = album.tracks.map(track => track.recordingId)
    await db.insert(likes).values(ids.map((entityId, index) => ({
      userId: index === 2 ? guest.userId : host.userId, entityId, entityType: 'recording' as const,
      createdAt: new Date(time + index * 1000),
    })))
    await db.insert(ratings).values({ userId: host.userId, entityType: 'recording', entityId: ids[1]!, rating: 3 })
    await speaker.client.jam({ action: 'setLibraryEdits', allowed: false })
    const root = '/library/artists/' + album.artist.id
    const first = body(await get(key, root + '/liked?limit=1'), TrackPage)
    expect(first.items).toMatchObject([{ id: ids[1], liked: true, rating: null }])
    expect(first.nextCursor).toBeTruthy()
    expect(first.nextCursor).not.toContain(ids[1])
    const end = body(await get(key, root + '/liked?limit=1&cursor=' + first.nextCursor), TrackPage)
    expect(end.items).toMatchObject([{ id: ids[0], liked: true, rating: null }])
    expect(end.nextCursor).toBeNull()
    expect((await get(key, root + '/liked?cursor=wrong')).statusCode).toBe(400)
    expect((await get(key, root + '/most-listened')).statusCode).toBe(404)
  })

  it('offers read-only Similar Songs with shared hearts and no host ratings or private mix data', async () => {
    const { token, speaker } = await start()
    const { guestToken: key, participantId, snapshot } = body(await join(token), JamJoined)
    expect(snapshot.supportsSimilarSongs).toBe(true)
    await speaker.client.jam({ action: 'setLibraryEdits', allowed: false })
    const id = album.tracks[0]!.recordingId
    await db.insert(likes).values({ userId: host.userId, entityType: 'recording', entityId: id })
    await db.insert(ratings).values({ userId: host.userId, entityType: 'recording', entityId: id, rating: 2 })
    const root = '/library/similar/'
    for (const seed of ['track/' + id, 'album/' + album.albumId, 'artist/' + album.artist.id]) {
      const response = await get(key, root + seed)
      const detail = body(response, JamMixDetail)
      expect(detail.name).toBeTruthy()
      expect(detail.trackCount).toBeGreaterThan(0)
      expect(detail.trackCount).toBe(detail.tracks.length)
      expect(detail.tracks.every(track => track.rating === null && track.availability !== 'none')).toBe(true)
      if (seed.startsWith('track/')) expect(detail.tracks[0]).toMatchObject({ id, liked: true })
      for (const value of [host.userId, 'generatedAt', 'openedAt', 'ownerId', 'userId']) expect(response.body).not.toContain(value)
      expect((await get(key, '/library/mixes/' + detail.id)).statusCode).toBe(404)
    }
    expect((await get(key, root + 'playlist/' + id)).statusCode).toBe(400)
    expect((await get(key, root + 'track/invalid')).statusCode).toBe(400)
    expect((await get(key, root + 'track/' + newId())).statusCode).toBe(404)
    await db.insert(blockedTracks).values({ userId: host.userId, recordingId: id })
    expect((await get(key, root + 'track/' + id)).statusCode).toBe(409)
    await speaker.client.jam({ action: 'remove', userId: participantId })
    expect((await get(key, root + 'track/' + id)).statusCode).toBe(403)
  })

  it('checks compilation credits even when the first song has a different artist', async () => {
    const { token } = await start()
    const { guestToken: key } = body(await join(token), JamJoined)
    const compilation = await createAlbum({ owned: true, tracks: [{ title: 'Opening' }] })
    const other = await createArtist()
    await db.insert(albumArtists).values({ albumId: compilation.albumId, artistId: other.id, creditedName: other.name, position: 2 })
    await db.insert(blockedArtists).values({ userId: host.userId, artistId: other.id })
    const response = await get(key, '/library/similar/album/' + compilation.albumId)
    expect(response.statusCode).toBe(409)
    expect(response.body).not.toContain(other.id)
  })

  it.each(['Songs', 'Similar Songs'])('keeps the %s context through Continue From and rejects arbitrary other context data', async title => {
    const { token, speaker } = await start()
    const { guestToken: key, snapshot } = body(await join(token), JamJoined)
    expect(snapshot.supportsLibraryFilters).toBe(true)
    const context = { type: 'other', title, id: title === 'Songs' ? null : 'album:' + album.albumId }
    await send(key, { ...playAlbum(), context })
    expect((await read(key)).state.context).toEqual(context)
    const entry = (await read(key)).state.current!.id
    const resume = { type: 'continueFrom', index: 0, seed: 1, tracks: playAlbum().tracks, context }
    await send(key, resume)
    expect((await read(key)).state).toMatchObject({ current: { id: entry }, context })
    for (const invalid of [{ ...context, title: 'Private title' }, { ...context, id: newId() },
      { ...context, id: 'playlist:' + newId() }, { ...context, id: 'album:private' }, { ...context, userId: host.userId }]) {
      for (const command of [playAlbum(), resume]) {
        expect((await post(key, '/command', { commandId: newId(), command: { ...command, context: invalid } })).statusCode).toBe(400)
      }
    }
    await rawCommand(speaker, { ...playAlbum(), context: { type: 'other', id: null, title: 'Private title' } })
    expect((await read(key)).state.context).toBeNull()
  })

  it('shows the same playable clean edition as the host with the correct heart', async () => {
    const { token } = await start()
    const key = body(await join(token), JamJoined).guestToken
    const original = await createAlbum({ artist: album.artist, owned: true, tracks: [
      { title: 'Bright Lights', explicit: true }, { title: 'Stormy Skies', explicit: true },
    ] })
    const clean = await createAlbum({ artist: album.artist, owned: true, tracks: [{ title: 'Bright Lights (Clean)', explicit: false }] })
    const id = clean.tracks[0]!.recordingId
    await db.insert(likes).values({ userId: host.userId, entityType: 'recording', entityId: id })
    await db.update(users).set({ explicitRestricted: true }).where(eq(users.id, host.userId))
    const detail = body(await get(key, `/albums/${original.albumId}?wait=0`), AlbumDetail)
    expect(detail.discs[0]!.tracks).toMatchObject([
      { id, explicit: false, availability: 'server', liked: true, inLibrary: true },
      { explicit: true, availability: 'none' },
    ])
    const tracks = original.tracks.map(track => ({ trackId: track.recordingId, albumId: original.albumId, durationMs: 1 }))
    await send(key, { type: 'playTracks', tracks, seed: 1 })
    const { state, queue } = await read(key)
    expect(state.current?.trackId).toBe(id)
    expect(queue?.queue).toHaveLength(0)
  })

  it('saves to the host once edits are allowed and refreshes other guests without a playback or queue update', async () => {
    const { token, speaker } = await startEditable()
    const first = body(await join(token), JamJoined)
    const { guestToken: other, snapshot } = body(await join(token), JamJoined)
    const key = first.guestToken
    expect(snapshot.allowLibraryEdits).toBe(true)
    expect(speaker.client.getSnapshot().session.jam?.allowLibraryEdits).toBe(true)
    const id = album.tracks[0]!.recordingId
    const poll = (since: JamSnapshot) => get(other,
      `/session?version=${since.version}&queueVersion=${since.queueVersion}&libraryVersion=${since.libraryVersion}`)
    const pending = poll(snapshot)
    await eventually(() => expect(remotes.guestFor(other).waiting).toBe(1))
    body(await edit(key, 'PUT', `/likes/track/${id}`), Ok)
    const refreshed = body(await pending, JamSnapshot)
    expect(refreshed.version).toBe(snapshot.version)
    expect(refreshed.libraryVersion).toBeGreaterThan(snapshot.libraryVersion!)
    expect(refreshed.queue).toBeUndefined()
    expect(body(await poll(snapshot), JamSnapshot).libraryVersion).toBe(refreshed.libraryVersion)
    const liked = (owner: Listener) => app.inject({ url: '/api/v1/me/likes/track', headers: account(owner) })
    expect(body(await liked(host), TrackPage).items).toMatchObject([{ id, liked: true }])
    expect(body(await liked(guest), TrackPage).items).toEqual([])
    expect(body(await get(other, '/library/liked'), TrackPage).items).toMatchObject([{ id, liked: true }])
    // A host editing from another device also wakes a stationary guest.
    const waiting = poll(refreshed)
    await eventually(() => expect(remotes.guestFor(other).waiting).toBe(1))
    const hostEdit = await app.inject({ method: 'DELETE', url: `/api/v1/me/likes/track/${id}`, headers: account(host) })
    expect(hostEdit.statusCode).toBe(200)
    expect(body(await waiting, JamSnapshot).libraryVersion).toBeGreaterThan(refreshed.libraryVersion!)
    expect(body(await get(key, '/library/liked'), TrackPage).items).toEqual([])
    body(await edit(key, 'PUT', `/likes/album/${album.albumId}`), Ok)
    body(await edit(key, 'PUT', `/likes/artist/${album.artist.id}`), Ok)
    expect(body(await get(other, '/library/albums'), AlbumPage).items).toMatchObject([{ id: album.albumId, liked: true }])
    expect(body(await get(other, '/library/artists'), ArtistPage).items).toMatchObject([{ id: album.artist.id, liked: true }])
    expect(body(await get(other, '/library/tracks'), TrackPage).items).toHaveLength(3)
    body(await edit(key, 'PUT', `/pins/liked/${LIKED_SONGS_ID}`), Ok)
    const page = await get(other, '/library/items?limit=1')
    expect(page.body).not.toContain('playedAt')
    expect(page.body).not.toContain(host.userId)
    expect(page.headers['cache-control']).toContain('no-store')
    const { items, nextCursor } = body(page, JamLibraryItemPage)
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({ kind: 'liked', pinned: true })
    expect(nextCursor).toBeTruthy()
    const more = body(await get(key, `/library/items?limit=1&cursor=${nextCursor}`), JamLibraryItemPage)
    expect([items[1]!.kind, more.items[0]!.kind].sort()).toEqual(['album', 'artist'])
    expect(more.nextCursor).toBeNull()
    expect(errorCode(await get(other, '/library/items?cursor=wrong'), 400)).toBe('invalid_cursor')
    body(await edit(other, 'DELETE', `/pins/liked/${LIKED_SONGS_ID}`), Ok)
    body(await edit(other, 'DELETE', `/likes/album/${album.albumId}`), Ok)
    expect(body(await get(key, '/library/albums'), AlbumPage).items).toEqual([])
    await speaker.client.jam({ action: 'end' })
    expect(body(await app.inject({ url: '/api/v1/library/artists', headers: account(host) }), ArtistPage).items[0]?.id).toBe(album.artist.id)
  })

  it('starts view only, and lets guests change the host’s Library only while the host allows it', async () => {
    const { token, speaker } = await start()
    const { guestToken: key, snapshot } = body(await join(token), JamJoined)
    expect(snapshot.allowLibraryEdits).toBe(false)
    const id = album.tracks[0]!.recordingId
    const list = await createPlaylist(host.userId, { name: 'Private evening' })
    await addPlaylistItems(host.userId, list.id, playAlbum().tracks.slice(0, 2))
    const items = async () => (await getPlaylist(host.userId, list.id)).items
    const [first, second] = await items()
    const path = `/playlists/${list.id}`
    // Whether edits are allowed never changes what guests can see: private playlists show either way.
    const sees = async () => {
      expect(body(await get(key, '/library/playlists'), JamPlaylistPage).items).toMatchObject([{ name: 'Private evening' }])
      expect(body(await get(key, `/library${path}`), JamPlaylistDetail).items.length).toBeGreaterThan(0)
      for (const url of ['/home', '/items', '/albums', '/artists', '/tracks', '/liked', '/mixes', '/genres', '/collection/albums']) {
        expect((await get(key, `/library${url}`)).statusCode).toBe(200)
      }
      await send(key, { type: 'enqueue', placement: 'last', tracks: playAlbum().tracks.slice(0, 1) })
    }
    const writes = [
      () => edit(key, 'PUT', `/likes/track/${id}`), () => edit(key, 'DELETE', `/likes/track/${id}`),
      () => edit(key, 'PUT', `/pins/playlist/${list.id}`), () => edit(key, 'DELETE', `/pins/playlist/${list.id}`),
      () => post(key, '/library/playlists', { name: 'By a guest' }), () => post(key, `/library${path}/items`, { tracks: [{ trackId: id }] }),
      () => post(key, `/library${path}/items/move`, { itemId: second!.itemId, toIndex: 0 }),
      () => edit(key, 'DELETE', `${path}/items/${first!.itemId}`),
    ]
    await sees()
    for (const write of writes) expect(errorCode(await write(), 403)).toBe('library_read_only')
    expect(await items()).toEqual([first, second])

    await speaker.client.jam({ action: 'setLibraryEdits', allowed: true })
    await sees()
    for (const write of writes) expect((await write()).statusCode).toBe(200)
    expect((await items()).map(item => item.itemId)).toEqual([second!.itemId, expect.any(String)])
    // Never through a guest, allowed or not: renaming, publishing or deleting a playlist, and the host's history.
    for (const method of ['PATCH', 'DELETE'] as const) {
      expect((await app.inject({ method, url: `/api/v1/jam/library${path}`, headers: { 'x-jam-token': key }, payload: {} })).statusCode).toBe(404)
    }
    expect((await get(key, '/library/history')).statusCode).toBe(404)
    await speaker.client.jam({ action: 'setLibraryEdits', allowed: false })
    expect(errorCode(await writes[0]!(), 403)).toBe('library_read_only')
  })

  it('filters Library before paging and keeps only pins that belong to a category', async () => {
    const { token } = await startEditable()
    const { guestToken: key, snapshot } = body(await join(token), JamJoined)
    expect(snapshot.supportsLibraryFilters).toBe(true)
    const other = await createAlbum({ owned: true, title: 'Later' })
    const list = body(await post(key, '/library/playlists', { name: 'Evening' }), JamPlaylist)
    for (const id of [album.albumId, other.albumId]) body(await edit(key, 'PUT', `/likes/album/${id}`), Ok)
    body(await edit(key, 'PUT', `/likes/artist/${album.artist.id}`), Ok)
    body(await edit(key, 'PUT', `/pins/liked/${LIKED_SONGS_ID}`), Ok)
    body(await edit(key, 'PUT', `/pins/artist/${album.artist.id}`), Ok)
    const page = async (query: string) => body(await get(key, '/library/items?' + query), JamLibraryItemPage)
    for (const sort of ['played', 'recent', 'title', 'artist', 'year']) {
      const path = `kind=album&sort=${sort}&limit=1`
      const first = await page(path)
      expect(first.nextCursor).toBeTruthy()
      const last = await page(path + '&cursor=' + first.nextCursor)
      expect(last.nextCursor).toBeNull()
      expect([...first.items, ...last.items].map(item => item.kind === 'album' && item.album.id).sort())
        .toEqual([album.albumId, other.albumId].sort())
      expect((await page('kind=artist&sort=' + sort)).items).toMatchObject([{ kind: 'artist', pinned: true, artist: { id: album.artist.id } }])
      expect((await page('kind=playlist&sort=' + sort)).items).toMatchObject([
        { kind: 'liked', pinned: true }, { kind: 'playlist', pinned: false, playlist: { id: list.id } },
      ])
      expect(await page('kind=mix&sort=' + sort)).toEqual({ items: [], nextCursor: null })
    }
    expect((await get(key, '/library/items?kind=unknown')).statusCode).toBe(400)
    expect((await get(key, '/library/items?kind=artist&genre=Jazz')).statusCode).toBe(400)
  })

  it('finds only shared library music and genres, including when the host turns editing off', async () => {
    const { token, speaker } = await startEditable()
    const { guestToken: key } = body(await join(token), JamJoined)
    const saved = await createAlbum({ title: 'Winter Blues', owned: true, tracks: [{ title: 'Snowdrift' }] })
    const outside = await createAlbum({ title: 'Winter Elsewhere', owned: true, tracks: [{ title: 'Snowdrift' }] })
    await db.update(albums).set({ genres: ['Blues', 'Soul'] }).where(eq(albums.id, saved.albumId))
    await db.update(albums).set({ genres: ['Jazz'], artworkAssetId: (await createAsset()).id }).where(eq(albums.id, outside.albumId))
    body(await edit(key, 'PUT', `/likes/album/${saved.albumId}`), Ok)
    const id = saved.tracks[0]!.recordingId
    body(await edit(key, 'PUT', `/likes/track/${id}`), Ok)
    await db.insert(ratings).values({ userId: host.userId, entityType: 'recording', entityId: id, rating: 2 })
    await speaker.client.jam({ action: 'setLibraryEdits', allowed: false })
    const hits = await get(key, '/library/search?q=Snowdrift')
    expect(hits.headers['cache-control']).toContain('no-store')
    expect(hits.body).not.toContain(host.userId)
    expect(hits.body).not.toContain(outside.tracks[0]!.recordingId)
    expect(body(hits, SearchResults).tracks).toMatchObject([{ id, inLibrary: true, liked: true, rating: null }])
    const winter = body(await get(key, '/library/search?q=Winter'), SearchResults)
    expect(winter.albums).toMatchObject([{ id: saved.albumId, liked: true }])
    expect(winter.playlists).toBeUndefined()
    const match = body(await get(key, '/library/collection/search?q=Winter'), SearchResults)
    expect(match.albums.map(item => item.id).sort()).toEqual([saved.albumId, outside.albumId].sort())
    expect(match.playlists).toBeUndefined()
    const songs = body(await get(key, '/library/collection/search?q=Snowdrift'), SearchResults)
    expect(songs.tracks.find(track => track.id === id)).toMatchObject({ rating: null, liked: true })
    expect(songs.tracks.some(track => track.id === outside.tracks[0]!.recordingId)).toBe(true)
    const recent = body(await get(key, '/library/home'), JamHomeShelves).recent
    expect(recent.find(item => item.id === saved.albumId)).toMatchObject({ liked: true })
    expect(recent.some(item => item.id === outside.albumId)).toBe(true)
    const all = '/library/collection/albums?sort=recent&limit=1'
    const first = body(await get(key, all), AlbumPage)
    expect(first.items).toEqual(recent.slice(0, 1))
    expect(first.nextCursor).toBeTruthy()
    expect(body(await get(key, all + '&cursor=' + first.nextCursor), AlbumPage).items).toEqual(recent.slice(1, 2))
    expect((await get(key, all + '&cursor=bad')).statusCode).toBe(400)
    expect((await get(key, '/library/search?q=Winter&scope=server')).statusCode).toBe(400)
    const blues = body(await get(key, '/library/genres?limit=1'), GenrePage)
    expect(blues.items).toEqual([{ name: 'Blues', albumCount: 1 }])
    expect(blues.nextCursor).toBeTruthy()
    expect(body(await get(key, '/library/genres?cursor=' + blues.nextCursor), GenrePage)).toEqual({
      items: [{ name: 'Soul', albumCount: 1 }], nextCursor: null,
    })
    const genre = body(await get(key, '/library/items?kind=album&genre=soul'), JamLibraryItemPage)
    expect(genre.items).toMatchObject([{ kind: 'album', album: { id: saved.albumId } }])
    const picks = '/library/genres/recommended?genre=Jazz'
    const beforePlay = body(await get(key, picks), GenreRecommendations)
    await createPlay({ userId: host.userId, recordingId: outside.tracks[0]!.recordingId, albumId: outside.albumId, minutesAgo: 30 })
    const recommendations = await get(key, picks)
    expect(body(recommendations, GenreRecommendations)).toEqual(beforePlay)
    expect(body(recommendations, GenreRecommendations).albums).toContainEqual(expect.objectContaining({ id: outside.albumId }))
    expect(recommendations.body).not.toContain(host.userId)
    expect((await get(key, '/library/genres/recommended')).statusCode).toBe(400)
    expect((await get(key, '/library/genres?cursor=wrong')).statusCode).toBe(400)
    await speaker.client.jam({ action: 'end' })
    for (const path of ['/library/search?q=Winter', '/library/genres']) expect(errorCode(await get(key, path), 410)).toBe('jam_ended')
  })

  it('keeps the host’s Library and all playback controls available when the host disables edits', async () => {
    const { token, speaker } = await startEditable()
    const { guestToken: key } = body(await join(token), JamJoined)
    const id = album.tracks[0]!.recordingId
    const list = body(await post(key, '/library/playlists', { name: 'Evening' }), JamPlaylist)
    body(await edit(key, 'PUT', `/likes/track/${id}`), Ok)
    const change = (allowed: boolean) => speaker.client.jam({ action: 'setLibraryEdits', allowed })
    const before = await read(key)
    expect(await change(false)).toMatchObject({ ok: true, jam: { allowLibraryEdits: false } })
    expect(await invite()).toBe(token)
    const after = await read(key)
    expect(after.allowLibraryEdits).toBe(false)
    expect(after.libraryVersion).toBeGreaterThan(before.libraryVersion!)
    expect(after.queueVersion).toBe(before.queueVersion)
    expect(body(await get(key, '/library/liked'), TrackPage).items).toMatchObject([{ id, liked: true }])
    const visible = { tracks: [id, album.tracks[1]!.recordingId], artists: [album.artist.id], albums: [] }
    expect(body(await post(key, '/library/likes', visible), JamLikes)).toEqual({ tracks: [id], artists: [], albums: [] })
    expect((await post(key, '/library/likes', { ...visible, tracks: Array.from({ length: 501 }, () => id) })).statusCode).toBe(400)
    expect(body(await get(key, '/library/playlists'), JamPlaylistPage).items).toContainEqual({ ...list, editable: false })
    const path = `/playlists/${list.id}/items`
    for (const attempt of [
      edit(key, 'DELETE', `/likes/track/${id}`), edit(key, 'PUT', `/likes/artist/${album.artist.id}`),
      edit(key, 'PUT', `/pins/liked/${LIKED_SONGS_ID}`), edit(key, 'DELETE', `/pins/liked/${LIKED_SONGS_ID}`),
      post(key, '/library/playlists', { name: 'Denied' }), post(key, '/library' + path, { tracks: [{ trackId: id }] }),
      edit(key, 'DELETE', path + '/' + newId()), post(key, '/library' + path + '/move', { itemId: newId(), toIndex: 0 }),
    ]) expect(errorCode(await attempt, 403)).toBe('library_read_only')
    expect((await post(key, '/command', { commandId: newId(), command: { type: 'setLibraryEdits', allowed: true } })).statusCode).toBe(400)
    expect(body(await get(key, '/library/liked'), TrackPage).items).toHaveLength(1)
    expect(body(await get(key, '/search?q=One&catalog=false'), SearchResponse).library.tracks.some(track => track.id === id)).toBe(true)
    await send(key, { ...playAlbum(), context: { type: 'liked', title: 'Liked Songs', id: null } })
    await send(key, { type: 'enqueue', placement: 'next', tracks: playAlbum().tracks.slice(0, 1) })
    await send(key, { type: 'pause' })
    const state = await read(key)
    expect(state.state.playing).toBe(false)
    expect(state.queue?.manual).toHaveLength(1)
    expect(await speaker.client.jam({ action: 'rotate' })).toMatchObject({ ok: true, jam: { allowLibraryEdits: false } })
    const second = body(await join(await invite()), JamJoined)
    expect(second.snapshot.allowLibraryEdits).toBe(false)
    expect((await change(true)).ok).toBe(true)
    body(await edit(second.guestToken, 'DELETE', `/likes/track/${id}`), Ok)
    expect(body(await get(key, '/library/liked'), TrackPage).items).toEqual([])
    await change(false)
    await speaker.client.jam({ action: 'end' })
    expect(errorCode(await edit(key, 'PUT', `/likes/track/${id}`), 410)).toBe('jam_ended')
    expect(await speaker.client.jam({ action: 'start' })).toMatchObject({ ok: true, jam: { allowLibraryEdits: false } })
  })

  it('uses the host’s playlist membership, redacts account details and limits track edits to host-owned lists', async () => {
    const { token } = await startEditable()
    const { guestToken: key } = body(await join(token), JamJoined)
    const tracks = playAlbum().tracks.slice(0, 2)
    const privateList = await createPlaylist(guest.userId, { name: 'Secret' })
    const shared = await createPlaylist(guest.userId, { name: 'Friends', description: 'Private note' })
    await setPlaylistCollaborator(guest.userId, shared.id, host.userId, 'edit')
    const visible = await get(key, '/library/playlists')
    expect(body(visible, JamPlaylistPage).items).toMatchObject([{ name: 'Friends', editable: false }])
    for (const value of ['ownerId', 'ownerName', 'folderId', 'collaboratorRole', 'Private note', 'Secret', guest.name, guest.userId]) {
      expect(visible.body).not.toContain(value)
    }
    expect((await get(key, `/library/playlists/${privateList.id}`)).statusCode).toBe(404)
    expect((await post(key, `/library/playlists/${shared.id}/items`, { tracks })).statusCode).toBe(404)
    expect((await post(key, '/library/playlists', { name: 'Publish', isPublic: true })).statusCode).toBe(400)
    const created = body(await post(key, '/library/playlists', { name: 'Morning' }), JamPlaylist)
    const shelves = await get(key, '/library/home')
    expect(body(shelves, JamHomeShelves).playlists).toMatchObject([{ name: 'Morning', editable: true }])
    for (const value of ['ownerId', 'ownerName', 'collaboratorRole', 'Private note', 'Secret', guest.userId, host.userId]) {
      expect(shelves.body).not.toContain(value)
    }
    expect(created.editable).toBe(true)
    const path = `/playlists/${created.id}`
    const added = await post(key, '/library' + path + '/items', { tracks })
    expect(added.json()).toEqual({ ok: true, skipped: false })
    expect(body(added, Ok)).toEqual({ ok: true })
    const skipped = await post(key, '/library' + path + '/items', { tracks: tracks.slice(0, 1), skipDuplicates: true })
    expect(body(skipped, JamPlaylistAddResult)).toEqual({ ok: true, skipped: true })
    const detail = await get(key, '/library' + path)
    expect(detail.body).not.toContain('addedByName')
    expect(detail.body).not.toContain(host.userId)
    const { items } = body(detail, JamPlaylistDetail)
    expect(items).toHaveLength(2)
    body(await post(key, '/library' + path + '/items/move', { itemId: items[1]!.itemId, toIndex: 0 }), Ok)
    const saved = await getPlaylist(host.userId, created.id)
    expect(saved.isPublic).toBe(false)
    expect(saved.items.map(item => item.track.id)).toEqual(tracks.map(track => track.trackId).reverse())
    body(await edit(key, 'DELETE', path + '/items/' + items[0]!.itemId), Ok)
    expect((await getPlaylist(host.userId, created.id)).items).toHaveLength(1)
    expect((await edit(key, 'DELETE', path)).statusCode).toBe(404)
    expect((await get(key, '/library/history')).statusCode).toBe(404)
    expect((await app.inject({ url: '/api/v1/jam/library/items', headers: account(host) })).statusCode).toBe(401)
  })

  it('reports a simultaneous playlist add only to the listener whose duplicate was skipped', async () => {
    const { token } = await startEditable()
    const [one, two] = await Promise.all([join(token), join(token)])
    const keys = [one, two].map(reply => body(reply, JamJoined).guestToken)
    const playlist = await createPlaylist(host.userId, { name: 'Morning' })
    const path = `/library/playlists/${playlist.id}/items`
    const tracks = playAlbum().tracks.slice(0, 1)
    const results = await Promise.all(keys.map(key => post(key, path, { tracks, skipDuplicates: true })))
    expect(results.map(result => result.json())).toEqual(expect.arrayContaining([
      { ok: true, skipped: false }, { ok: true, skipped: true },
    ]))
    expect((await getPlaylist(host.userId, playlist.id)).items).toHaveLength(1)
    const again = await post(keys[0]!, path, { tracks })
    expect(body(again, JamPlaylistAddResult)).toEqual({ ok: true, skipped: false })
    expect((await getPlaylist(host.userId, playlist.id)).items).toHaveLength(2)
  })

  it('rejects a stale guest undo when another listener just moved the same occurrence', async () => {
    const { token } = await startEditable()
    const one = body(await join(token), JamJoined).guestToken
    const two = body(await join(token), JamJoined).guestToken
    const playlist = await createPlaylist(host.userId, { name: 'Daybreak' })
    const path = `/library/playlists/${playlist.id}`
    // The same recording occurs three times. Only playlist item IDs distinguish the moves.
    const track = playAlbum().tracks[0]!
    body(await post(one, path + '/items', { tracks: [track, track, track] }), Ok)
    const order = async () => body(await get(one, path), JamPlaylistDetail).items.map(item => item.itemId)
    const [a, b, c] = await order()
    const move = path + '/items/move'
    body(await post(one, move, { itemId: a, toIndex: 2, anchor: { itemId: c, side: 'after' } }), Ok)
    expect(await order()).toEqual([b, c, a])
    const undo = { itemId: a, toIndex: 0, anchor: { itemId: b, side: 'before' }, expectedSource: { previousId: c } }
    body(await post(two, move, { itemId: a, toIndex: 1, anchor: { itemId: b, side: 'after' } }), Ok)
    expect(errorCode(await post(one, move, undo), 409)).toBe('playlist_changed')
    // The previous item matches but this occurrence is no longer last.
    expect(errorCode(await post(one, move, { ...undo, expectedSource: { previousId: b } }), 409)).toBe('playlist_changed')
    expect(await order()).toEqual([b, a, c])
    body(await post(one, move, { ...undo, expectedSource: { previousId: b, nextId: c } }), Ok)
    expect(await order()).toEqual([a, b, c])
  })

  it('shows saved mixes with music but without recipes and excludes unsaved mixes', async () => {
    const { token } = await startEditable()
    const { guestToken: key } = body(await join(token), JamJoined)
    const id = newId()
    const track = { id: album.tracks[0]!.recordingId, albumId: album.albumId, durationMs: 200_000 }
    await db.insert(mixes).values({ id, userId: host.userId, position: 1, label: 'Night Drive', artistIds: [album.artist.id], tracks: [track] })
    const path = `/library/mixes/${id}`
    expect((await get(key, path)).statusCode).toBe(404)
    body(await edit(key, 'PUT', `/likes/mix/${id}`), Ok)
    expect(body(await get(key, '/library/mixes'), JamMixPage).items).toMatchObject([{ id, liked: true }])
    const shelves = await get(key, '/library/home')
    expect(body(shelves, JamHomeShelves).mixes).toMatchObject([{ id, liked: true, description: expect.any(String) }])
    for (const value of ['config', 'schedule', 'lastRunError', 'generatedAt', host.userId]) expect(shelves.body).not.toContain(value)
    const response = await get(key, path)
    expect(body(response, JamMixDetail).tracks).toMatchObject([{ id: track.id }])
    for (const value of ['config', 'schedule', 'lastRunError', 'generatedAt', host.userId]) expect(response.body).not.toContain(value)
    body(await edit(key, 'DELETE', `/likes/mix/${id}`), Ok)
    expect((await get(key, path)).statusCode).toBe(404)
  })

  it('rechecks queued Library edits after a host revokes access or removes a guest', async () => {
    const { token, speaker } = await start()
    const { guestToken: key, participantId } = body(await join(token), JamJoined)
    const path = `/likes/track/${album.tracks[0]!.recordingId}`
    const received = vi.spyOn(remotes.guestFor(key).commands, 'take')
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    void serial(host.userId, () => gate)
    const disable = remotes.manage(host.userId, speaker.id, { action: 'setLibraryEdits', allowed: false })
    const write = edit(key, 'PUT', path)
    try {
      await eventually(() => expect(received).toHaveBeenCalled())
    } finally {
      release()
    }
    expect((await disable).ok).toBe(true)
    expect(errorCode(await write, 403)).toBe('library_read_only')
    expect(body(await get(key, '/library/liked'), TrackPage).items).toEqual([])
    await speaker.client.jam({ action: 'setLibraryEdits', allowed: true })
    await speaker.client.jam({ action: 'remove', userId: participantId })
    expect(errorCode(await edit(key, 'PUT', path), 403)).toBe('jam_removed')
    expect(errorCode(await get(key, '/library/items'), 403)).toBe('jam_removed')
  })

  it('shares the songs played since the session started and nothing heard before it', async () => {
    const speaker = await device(host, 'living-room')
    const song = (index: number) => ({ ...playAlbum().tracks[index]! })
    const ids = album.tracks.map(track => track.recordingId)
    await rawCommand(speaker, playAlbum())
    await rawCommand(speaker, { type: 'next' })
    await speaker.client.jam({ action: 'start' })
    const { guestToken, snapshot } = body(await join(await invite()), JamJoined)
    const heard = async () => {
      const { queue } = await read(guestToken)
      return { history: queue!.history.map(entry => entry.trackId), previous: queue!.playedInCycle.map(entry => entry.trackId) }
    }
    expect(snapshot.state.current?.trackId).toBe(ids[1])
    expect(await heard()).toEqual({ history: [], previous: [] })
    // Previous can't reach it either, however soon it is pressed.
    await send(guestToken, { type: 'seek', positionMs: 2000 })
    await send(guestToken, { type: 'previous' })
    expect((await read(guestToken)).state).toMatchObject({ current: { trackId: ids[1] }, positionMs: 0 })
    expect(errorCode(await post(guestToken, '/command', { commandId: newId(), command: { type: 'previous', restart: false } }), 409)).toBe('entry_unavailable')
    await send(guestToken, { type: 'next' })
    expect(await heard()).toEqual({ history: [ids[1]], previous: [ids[1]] })

    // A song from earlier in the session plays again, one from before it stays out of reach.
    const { queue: before } = await getSnapshot(host.userId)
    expect(errorCode(await post(guestToken, '/command', {
      commandId: newId(), command: { type: 'playQueueEntry', entryId: before.playedInCycle[0]!.id },
    }), 409)).toBe('entry_unavailable')
    await send(guestToken, { type: 'playQueueEntry', entryId: before.playedInCycle[1]!.id })
    expect((await read(guestToken)).state.current?.trackId).toBe(ids[1])
    expect(await heard()).toEqual({ history: [], previous: [] })

    // Recently Played, started partway through, puts older listening behind the song picked from it.
    await rawCommand(speaker, { ...playAlbum(2), context: { type: 'history', id: null, title: 'Recently Played' } })
    expect(await heard()).toEqual({ history: [ids[1]], previous: [] })
    // A guest already knows the list they started themselves.
    await send(guestToken, { type: 'playTracks', tracks: [song(0), song(1), song(2)], startIndex: 2, seed: 1 })
    expect(await heard()).toEqual({ history: [ids[1], ids[2]], previous: [ids[0], ids[1]] })
    // Leaving one entry out must not make an older one look like the song Previous goes back to.
    await rawCommand(speaker, { ...playAlbum(1) })
    await send(guestToken, { type: 'next' })
    expect((await heard()).previous).toEqual([ids[1]])
  })

  it('does not issue account sessions, expose private history, or allow playback credentials or device commands', async () => {
    const speaker = await device(host, 'living-room')
    await rawCommand(speaker, { ...playAlbum(), context: { type: 'playlist', id: newId(), title: 'My private title' } })
    await rawCommand(speaker, { type: 'next' })
    await speaker.client.jam({ action: 'start' })
    const token = await invite()
    const joined = await join(token)
    expect(joined.headers['set-cookie']).toBeUndefined()
    const { guestToken, snapshot } = body(joined, JamJoined)
    expect(snapshot.state.context).toBeNull()
    const id = album.tracks[0]!.recordingId
    expect(joined.body).not.toContain('My private title')
    expect(joined.body).not.toContain(id)
    expect(joined.body).not.toContain('/stream/')
    expect(errorCode(await get(token), 401)).toBe('jam_expired')
    expect(errorCode(await get(guestToken + 'x'), 401)).toBe('jam_expired')
    for (const path of ['/me/session', '/me/jam/link', '/me/devices', `/tracks/${id}/playback`, '/search?q=One']) {
      const response = await app.inject({ url: `/api/v1${path}`, headers: { ...headers(guestToken), authorization: `Bearer ${guestToken}` } })
      expect(response.statusCode, path).toBe(401)
    }
    for (const path of ['/jams/people', `/jams/${token}`, `/jam/tracks/${id}/playback`, `/jam/stream/${id}`]) {
      expect((await app.inject({ url: `/api/v1${path}`, headers: account(host) })).statusCode).toBe(404)
    }
    for (const command of [
      { type: 'transfer', deviceId: 'any' }, { type: 'setVolume', deviceId: speaker.id, value: 0.5 },
      { type: 'trackEnded', entryId: snapshot.state.current!.id }, { type: 'play', playHere: true },
      { ...playAlbum(), playHere: true }, { type: 'clearHistory' }, { type: 'end' },
    ]) {
      expect((await post(guestToken, '/command', { commandId: newId(), command })).statusCode, command.type).toBe(400)
    }
    const previous = (await getSnapshot(host.userId)).queue.history[0]!
    expect(errorCode(await post(guestToken, '/command', {
      commandId: newId(), command: { type: 'removeFromQueue', entryId: previous.id },
    }), 409)).toBe('entry_unavailable')
  })

  it('rotates invitations without disrupting existing guests, revokes a removed guest, and closes outstanding polls', async () => {
    const { token, speaker } = await start()
    const one = body(await join(token), JamJoined)
    const two = body(await join(token), JamJoined)
    const current = async (key: string) => {
      const { version } = await read(key)
      const wait = liveFetch(`${url}/api/v1/jam/session?version=${version}`, { headers: headers(key) })
      await eventually(() => expect(remotes.guestFor(key).waiting).toBe(1))
      return { wait }
    }
    expect(await speaker.client.jam({ action: 'rotate' })).toMatchObject({ ok: true })
    const next = await invite()
    expect(next).not.toBe(token)
    expect(errorCode(await join(token), 404)).toBe('jam_not_found')
    expect(body(await join(token, { guestToken: one.guestToken }), JamJoined).participantId).toBe(one.participantId)
    const { wait: removed } = await current(two.guestToken)
    expect(await speaker.client.jam({ action: 'remove', userId: two.participantId })).toMatchObject({ ok: true })
    expect((await removed).status).toBe(403)
    expect(errorCode(await join(next), 404)).toBe('jam_not_found')
    expect(errorCode(await get(two.guestToken), 403)).toBe('jam_removed')
    expect(errorCode(await join(token, { guestToken: two.guestToken }), 403)).toBe('jam_removed')
    await send(one.guestToken, playAlbum())
    await eventually(() => expect(speaker.engine.getStatus().state).toBe('playing'))
    await speaker.socket.emitWithAck('session:sync', {})
    const { wait: ended } = await current(one.guestToken)
    expect(await speaker.client.jam({ action: 'end' })).toEqual({ ok: true, jam: null })
    expect((await ended).status).toBe(410)
    expect(errorCode(await get(one.guestToken), 410)).toBe('jam_ended')
    await eventually(() => expect(speaker.engine.getStatus().state).toBe('playing'))
    expect((await getSnapshot(host.userId)).state.jam).toBeUndefined()
  })

  it('cancels a disconnected long poll and disallows a command queued behind removal', async () => {
    const { token, speaker } = await start()
    const { guestToken, participantId, snapshot } = body(await join(token), JamJoined)
    const controller = new AbortController()
    const wait = liveFetch(`${url}/api/v1/jam/session?version=${snapshot.version}`, { signal: controller.signal, headers: headers(guestToken) })
    const visitor = remotes.guestFor(guestToken)
    await eventually(() => expect(visitor.waiting).toBe(1))
    controller.abort()
    await expect(wait).rejects.toMatchObject({ name: 'AbortError' })
    await eventually(() => expect(visitor.waiting).toBe(0))
    const revoke = remotes.manage(host.userId, speaker.id, { action: 'remove', userId: participantId })
    const command = post(guestToken, '/command', { commandId: newId(), command: playAlbum() })
    await revoke
    expect(errorCode(await command, 403)).toBe('jam_removed')
    expect((await getSnapshot(host.userId)).state.current).toBeNull()
  })

  it('preserves the queue across restart and reads a saved session from the previous invitation format', async () => {
    const { token, speaker } = await start()
    const { guestToken } = body(await join(token), JamJoined)
    await send(guestToken, playAlbum())
    speaker.client.dispose()
    speaker.socket.disconnect()
    await sessionsModule.stop!()
    expect(errorCode(await join(token), 404)).toBe('jam_not_found')
    expect(errorCode(await get(guestToken), 410)).toBe('jam_ended')
    const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, host.userId))
    const saved = row!.state as { state: Record<string, unknown> }
    expect(saved.state).not.toHaveProperty('jam')
    expect(JSON.stringify(saved)).not.toContain(token)
    saved.state.jam = { role: 'host', id: 'legacy-room', queuePolicy: 'everyone', hostUserId: host.userId, members: [] }
    await db.update(playbackSessions).set({ state: saved }).where(eq(playbackSessions.userId, host.userId))
    const restored = await getSnapshot(host.userId)
    expect(restored.state.jam).toBeUndefined()
    expect(restored.state.current!.trackId).toBe(album.tracks[0]!.recordingId)
    expect(restored.queue.queue).toHaveLength(2)
  })

  it('pauses a legacy follower when its previous output reconnects after an upgrade', async () => {
    const { token, speaker } = await start()
    const { guestToken } = body(await join(token), JamJoined)
    await send(guestToken, playAlbum())
    const { state, queue, version, queueVersion } = await getSnapshot(host.userId)
    const deviceId = 'previous-phone'
    const jam = { role: 'member', hostUserId: host.userId, id: 'legacy-room', members: [] }
    const old = { ...state, jam, activeDeviceId: deviceId, playing: true, positionMs: 12_500 }
    await db.insert(playbackSessions).values({ userId: guest.userId, version, queueVersion, state: { state: old, queue } })
    const returned = await device(guest, deviceId)
    expect(returned.client.getSnapshot().session).toMatchObject({ playing: false, positionMs: 12_500, current: { id: state.current!.id } })
    expect(returned.client.getSnapshot().session.jam).toBeUndefined()
    expect(returned.client.getSnapshot().queue.queue).toHaveLength(2)
    expect(returned.engine.getStatus().state).not.toBe('playing')
    expect(speaker.client.getSnapshot().session.jam).toBeDefined()
  })

  it('keeps a live output, but starts paused on the starter if the old player disconnected during grace', async () => {
    const first = await device(host, 'existing-output')
    const phone = await device(host, 'new-output')
    await rawCommand(first, playAlbum())
    await eventually(() => expect(first.engine.getStatus().state).toBe('playing'))
    await first.socket.emitWithAck('session:sync', {})
    expect(await phone.client.jam({ action: 'start' })).toMatchObject({ ok: true })
    expect(body(await join(await invite()), JamJoined).snapshot.deviceName).toBe(first.id)
    await phone.client.jam({ action: 'end' })
    time += 5000
    first.client.dispose()
    first.socket.disconnect()
    await eventually(async () => expect((await getSnapshot(host.userId)).state).toMatchObject({ stalled: true, activeDeviceId: first.id }))
    time += 3000
    expect(await phone.client.jam({ action: 'start' })).toMatchObject({ ok: true })
    const { guestToken, snapshot } = body(await join(await invite()), JamJoined)
    expect(snapshot).toMatchObject({ deviceName: phone.id, state: { playing: false, stalled: false, positionMs: 5000 } })
    await send(guestToken, { type: 'play' })
    await eventually(() => expect(phone.engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 5000 }))
  })

  it('restores the last output after playing separately unless the host has picked a different one', async () => {
    const { speaker, token } = await start()
    const { guestToken } = body(await join(token), JamJoined)
    await send(guestToken, playAlbum())
    await eventually(() => expect(speaker.engine.getStatus().state).toBe('playing'))
    expect(await speaker.client.detach()).toEqual({ ok: true })
    expect(await read(guestToken)).toMatchObject({ deviceName: null, deviceKind: null })
    expect(await speaker.client.attach()).toEqual({ ok: true })
    expect(await read(guestToken)).toMatchObject({ deviceName: speaker.id, state: { playing: false } })
    await send(guestToken, { type: 'play' })
    await eventually(() => expect(speaker.engine.getStatus().state).toBe('playing'))
    const other = await device(host, 'second-output')
    expect(await speaker.client.detach()).toEqual({ ok: true })
    expect(await rawCommand(other, { type: 'transfer', deviceId: other.id, play: false })).toMatchObject({ ok: true })
    expect(await speaker.client.attach()).toEqual({ ok: true })
    expect((await read(guestToken)).deviceName).toBe(other.id)
  })

  it('rejects delayed slider edits after a skip or a transfer between identically named outputs', async () => {
    const { speaker, token } = await start()
    const other = await device(host, 'another-speaker', speaker.id)
    const { guestToken } = body(await join(token), JamJoined)
    await send(guestToken, playAlbum())
    const before = await read(guestToken)
    const seek = { ifEntryId: before.state.current!.id, command: { type: 'seek', positionMs: 24_000 } }
    const volume = { ifOutputId: before.outputId, command: { type: 'setVolume', value: 0.4 } }
    for (const edit of [seek, volume]) {
      expect((await post(guestToken, '/command', { commandId: newId(), ...edit })).statusCode).toBe(200)
    }
    await send(guestToken, { type: 'next' })
    expect(await rawCommand(speaker, { type: 'transfer', deviceId: other.id, play: false })).toMatchObject({ ok: true })
    for (const edit of [seek, volume]) {
      expect(errorCode(await post(guestToken, '/command', { commandId: newId(), ...edit }), 409)).toBe('output_changed')
    }
    const after = await read(guestToken)
    expect(after.outputId).not.toEqual(before.outputId)
    expect(after.deviceName).toBe(before.deviceName)
    expect(after).toMatchObject({ state: { positionMs: 0 }, volume: 1 })
    expect(JSON.stringify(after)).not.toContain(other.id)
  })

  it('waits for the same output to reconnect and never starts audio on an unrelated device', async () => {
    configureSessions({ now, deviceGraceMs: 15 })
    const { token, speaker } = await start()
    const { guestToken } = body(await join(token), JamJoined)
    await send(guestToken, playAlbum())
    speaker.client.dispose()
    speaker.socket.disconnect()
    await eventually(async () => expect((await getSnapshot(host.userId)).state.activeDeviceId).toBeNull())
    await device(host, 'other-output')
    expect((await read(guestToken)).deviceName).toBeNull()
    expect(errorCode(await post(guestToken, '/command', { commandId: newId(), command: { type: 'play' } }), 409)).toBe('device_unavailable')
    const returned = await device(host, speaker.id)
    expect(await read(guestToken)).toMatchObject({ deviceName: speaker.id, state: { playing: false } })
    await send(guestToken, { type: 'play' })
    await eventually(() => expect(returned.engine.getStatus().state).toBe('playing'))
  })

  it.each(['disable', 'delete'])('ends the session when an administrator chooses to %s the host', async action => {
    const { token } = await start()
    const { guestToken } = body(await join(token), JamJoined)
    const admin = await signIn({ role: 'admin' })
    const response = await app.inject({
      method: action === 'delete' ? 'DELETE' : 'PATCH', url: `/api/v1/admin/users/${host.userId}`, headers: admin.headers,
      ...(action === 'disable' ? { payload: { disabled: true } } : {}),
    })
    expect(response.statusCode, response.body).toBe(200)
    expect(errorCode(await get(guestToken), 410)).toBe('jam_ended')
    expect(errorCode(await join(token), 404)).toBe('jam_not_found')
  })

  it('expires an idle room, even when the guest has kept polling', async () => {
    let expire: (() => void) | undefined
    configureSessions({ now, timers: { set: callback => { expire = callback }, clear: () => { expire = undefined } } })
    const { token } = await start()
    const { guestToken } = body(await join(token), JamJoined)
    time += 11 * 3600_000
    expect((await get(guestToken)).statusCode).toBe(200)
    time += 3600_000
    expire!()
    await serial(host.userId, () => {})
    expect(errorCode(await get(guestToken), 410)).toBe('jam_ended')
    expect(errorCode(await join(token), 404)).toBe('jam_not_found')
    expect((await getSnapshot(host.userId)).state.jam).toBeUndefined()
  })

  it('shares memoized queue and compressed poll responses across woken guests and updates on rename/remove', async () => {
    const { token, speaker } = await start()
    const g1 = body(await join(token, { name: 'Alex' }), JamJoined)
    const g2 = body(await join(token, { name: 'Sam' }), JamJoined)
    // Build a queue larger than the 1 KiB compression threshold.
    const bigSeeds = Array.from({ length: 12 }, (_, i) => ({
      trackId: album.tracks[i % album.tracks.length]!.recordingId,
      albumId: album.albumId,
      durationMs: 1,
    }))
    await rawCommand(speaker, { type: 'playTracks', tracks: bigSeeds, seed: 1 })
    const initial = await read(g1.guestToken)

    // Both guests long-poll with Accept-Encoding: br and wake on one host skip.
    const poll1 = app.inject({
      url: `/api/v1/jam/session?version=${initial.version}&queueVersion=${initial.queueVersion}`,
      headers: { 'x-jam-token': g1.guestToken, 'accept-encoding': 'br' },
    })
    const poll2 = app.inject({
      url: `/api/v1/jam/session?version=${initial.version}&queueVersion=${initial.queueVersion}`,
      headers: { 'x-jam-token': g2.guestToken, 'accept-encoding': 'br' },
    })
    await rawCommand(speaker, { type: 'next' })
    const [res1, res2] = await Promise.all([poll1, poll2])
    expect(res1.statusCode).toBe(200)
    expect(res2.statusCode).toBe(200)
    expect(res1.headers['content-encoding']).toBe('br')
    expect(res2.headers['content-encoding']).toBe('br')
    const snap1 = JamSnapshot.parse(JSON.parse(brotliDecompressSync(res1.rawPayload).toString()))
    const snap2 = JamSnapshot.parse(JSON.parse(brotliDecompressSync(res2.rawPayload).toString()))
    expect(snap1.version).toBe(initial.version + 1)
    expect(snap1.queue?.queue).toHaveLength(10)
    expect(snap2.queue).toEqual(snap1.queue)

    // Renaming a guest refreshes the memoized members list immediately.
    expect((await post(g1.guestToken, '/name', { name: 'Avery' })).statusCode).toBe(200)
    const afterRename = await read(g2.guestToken)
    expect(afterRename.members.map(m => m.name)).toContain('Avery')
  })

  it('preserves shared playlist, saved mix and liked contexts while stripping private and unsaved ones', async () => {
    const ownedList = await createPlaylist(host.userId, { name: 'Party Hits' })
    const secretList = await createPlaylist(guest.userId, { name: 'Other User Secret' })
    const collabList = await createPlaylist(guest.userId, { name: 'Shared Deck' })
    await setPlaylistCollaborator(guest.userId, collabList.id, host.userId, 'add')

    const savedMixId = newId()
    const unsavedMixId = newId()
    const customMixId = newId()
    const track = { id: album.tracks[0]!.recordingId, albumId: album.albumId, durationMs: 200_000 }
    await db.insert(mixes).values([
      { id: savedMixId, userId: host.userId, position: 1, label: 'Night Drive', artistIds: [album.artist.id], tracks: [track] },
      { id: unsavedMixId, userId: host.userId, position: 2, label: 'Private Unsaved', artistIds: [album.artist.id], tracks: [track] },
    ])
    await db.insert(likes).values({ userId: host.userId, entityType: 'mix', entityId: savedMixId })
    await db.insert(customMixes).values({
      id: customMixId, userId: host.userId, name: 'Studio Cuts',
      config: CustomMixConfig.parse({ sources: [{ kind: 'library', weight: 100 }] }),
      schedule: MixSchedule.parse({ cadence: 'manual' }),
      artistIds: [album.artist.id], tracks: [track],
    })

    // Starting a jam while already playing a shared playlist preserves its canonical context.
    const speaker = await device(host, 'living-room')
    await rawCommand(speaker, { ...playAlbum(), context: { type: 'playlist', id: ownedList.id, title: 'Forged Title' } })
    expect(await speaker.client.jam({ action: 'start' })).toMatchObject({ ok: true })
    const { guestToken: key, snapshot } = body(await join(await invite()), JamJoined)
    expect(snapshot.state.context).toEqual({ type: 'playlist', id: ownedList.id, title: 'Party Hits' })

    // Collaborated playlist, saved mix, custom mix and Liked Songs are preserved even when editing is off.
    await speaker.client.jam({ action: 'setLibraryEdits', allowed: false })
    await send(key, { ...playAlbum(), context: { type: 'playlist', id: collabList.id, title: 'Shared Deck' } })
    expect((await read(key)).state.context).toEqual({ type: 'playlist', id: collabList.id, title: 'Shared Deck' })

    await send(key, { ...playAlbum(), context: { type: 'mix', id: savedMixId, title: 'Mix 1 · Night Drive' } })
    expect((await read(key)).state.context).toEqual({ type: 'mix', id: savedMixId, title: 'Mix 1 · Night Drive' })

    await send(key, { ...playAlbum(), context: { type: 'mix', id: customMixId, title: 'Studio Cuts' } })
    expect((await read(key)).state.context).toEqual({ type: 'mix', id: customMixId, title: 'Studio Cuts' })

    await send(key, { ...playAlbum(), context: { type: 'liked', id: null, title: 'Arbitrary Secret' } })
    expect((await read(key)).state.context).toEqual({ type: 'liked', id: null, title: 'Liked Songs' })

    // Continue from here preserves playlist context too.
    const continueCtx = { type: 'playlist' as const, id: ownedList.id, title: 'Party Hits' }
    await send(key, { type: 'continueFrom', index: 0, seed: 1, tracks: playAlbum().tracks, context: continueCtx })
    expect((await read(key)).state.context).toEqual(continueCtx)

    // Renaming and deleting the active playlist updates/clears the visible context via libraryChanged.
    await updatePlaylist(host.userId, ownedList.id, { name: 'Late Night' })
    await eventually(async () => expect((await read(key)).state.context).toEqual({ type: 'playlist', id: ownedList.id, title: 'Late Night' }))
    await deletePlaylist(host.userId, ownedList.id)
    await eventually(async () => expect((await read(key)).state.context).toBeNull())

    // Unliking a playing saved mix clears its visible context.
    await send(key, { ...playAlbum(), context: { type: 'mix', id: savedMixId, title: 'Mix 1 · Night Drive' } })
    expect((await read(key)).state.context).toEqual({ type: 'mix', id: savedMixId, title: 'Mix 1 · Night Drive' })
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/me/likes/mix/${savedMixId}`, headers: account(host) })).statusCode).toBe(200)
    await eventually(async () => expect((await read(key)).state.context).toBeNull())

    // Unsaved mixes, another user's private playlist, search and history stay hidden.
    for (const privateCtx of [
      { type: 'mix' as const, id: unsavedMixId, title: 'Private Unsaved' },
      { type: 'playlist' as const, id: secretList.id, title: 'Other User Secret' },
      { type: 'search' as const, id: null, title: 'secret query' },
      { type: 'history' as const, id: null, title: 'Recently Played' },
    ]) {
      await rawCommand(speaker, { ...playAlbum(), context: privateCtx })
      const snap = await read(key)
      expect(snap.state.context, privateCtx.type).toBeNull()
    }
  })

  it('excludes unowned host likes and host like ranking from On this server collection search', async () => {
    const { token } = await start()
    const { guestToken: key } = body(await join(token), JamJoined)
    const unownedArtist = await createArtist({ name: 'Ghostlike Quartet' })
    const unowned = await createAlbum({
      artist: unownedArtist, title: 'Ghostlike Unowned LP', owned: false,
      tracks: [{ title: 'Ghostlike Unowned Song' }],
    })
    await db.insert(likes).values([
      { userId: host.userId, entityType: 'artist', entityId: unownedArtist.id },
      { userId: host.userId, entityType: 'album', entityId: unowned.albumId },
      { userId: host.userId, entityType: 'recording', entityId: unowned.tracks[0]!.recordingId },
    ])

    // Unowned saves belong in the host's Library search, never in On this server search.
    const inLibrary = body(await get(key, '/library/search?q=Ghostlike'), SearchResults)
    expect(inLibrary.artists.map(a => a.id)).toContain(unownedArtist.id)
    expect(inLibrary.albums.map(a => a.id)).toContain(unowned.albumId)
    expect(inLibrary.tracks.map(t => t.id)).toContain(unowned.tracks[0]!.recordingId)

    const onServer = body(await get(key, '/library/collection/search?q=Ghostlike'), SearchResults)
    expect(onServer.artists).toEqual([])
    expect(onServer.albums).toEqual([])
    expect(onServer.tracks).toEqual([])

    // Tied owned server tracks keep deterministic order independent of host likes.
    const a1 = await createAlbum({ artist: await createArtist({ name: 'Tie Act A' }), title: 'Tie LP A', owned: true, tracks: [{ title: 'ZebraTie' }] })
    const a2 = await createAlbum({ artist: await createArtist({ name: 'Tie Act B' }), title: 'Tie LP B', owned: true, tracks: [{ title: 'ZebraTie' }] })
    const beforeOrder = body(await get(key, '/library/collection/search?q=ZebraTie'), SearchResults).tracks.map(t => t.id)
    expect(beforeOrder).toHaveLength(2)
    const secondId = beforeOrder[1]!
    await db.insert(likes).values({ userId: host.userId, entityType: 'recording', entityId: secondId })
    const after = body(await get(key, '/library/collection/search?q=ZebraTie'), SearchResults)
    expect(after.tracks.map(t => t.id)).toEqual(beforeOrder)
    expect(after.tracks.find(t => t.id === secondId)?.liked).toBe(true)
    expect([a1.tracks[0]!.recordingId, a2.tracks[0]!.recordingId].sort()).toEqual([...beforeOrder].sort())
  })

  it('advances jam snapshot version on signal changes and paused active-device presence without a 15s blind window', async () => {
    const { token, speaker } = await start()
    const { guestToken: key } = body(await join(token), JamJoined)
    await send(key, playAlbum())
    await send(key, { type: 'pause' })
    await eventually(() => expect(remotes.guestFor(key).record.signal?.trackId).toBe(album.tracks[0]!.recordingId))

    // 1. Signal change fires in the gap between guest polls -> next poll with old version returns immediately.
    const beforeSignal = await read(key)
    const hostVersionBefore = (await getSnapshot(host.userId)).version
    const originalSignal = remotes.guestFor(key).record.signal!
    speaker.socket.emit('session:signal', {
      ...originalSignal,
      delivery: { ...originalSignal.delivery, codec: 'aac', lossless: false, bitrate: 256000, transcoded: true },
    })
    await eventually(() => expect(remotes.guestFor(key).record.signal?.delivery.codec).toBe('aac'))
    const signalStartedAt = performance.now()
    const afterSignal = body(await get(key, `/session?version=${beforeSignal.version}&queueVersion=${beforeSignal.queueVersion}`), JamSnapshot)
    expect(performance.now() - signalStartedAt).toBeLessThan(2000)
    expect(afterSignal.version).toBeGreaterThan(beforeSignal.version)
    expect(afterSignal.streamFormat).toEqual({ label: 'AAC 256kbps', accessibilityLabel: 'AAC, 256 kilobits per second' })
    expect((await getSnapshot(host.userId)).version).toBe(hostVersionBefore)

    // Subsequent guest command version stays monotonic in the same version space as JamSnapshot.version.
    const cmdReply = await send(key, { type: 'seek', positionMs: 5000 })
    const afterCmd = await read(key)
    expect(cmdReply.version).toBe(afterCmd.version)
    expect(cmdReply.version).toBeGreaterThan(afterSignal.version)

    // 2. Paused active speaker disconnects in the gap between polls -> next poll returns immediately.
    const beforeDrop = await read(key)
    speaker.client.dispose()
    speaker.socket.disconnect()
    await eventually(async () => expect((await read(key)).deviceName).toBeNull())
    const dropStartedAt = performance.now()
    const afterDrop = body(await get(key, `/session?version=${beforeDrop.version}&queueVersion=${beforeDrop.queueVersion}`), JamSnapshot)
    expect(performance.now() - dropStartedAt).toBeLessThan(2000)
    expect(afterDrop.version).toBeGreaterThan(beforeDrop.version)
    expect(afterDrop.deviceName).toBeNull()

    // 3. Paused active speaker reconnects in the gap between polls -> next poll returns immediately.
    await device(host, speaker.id)
    const backStartedAt = performance.now()
    const afterBack = body(await get(key, `/session?version=${afterDrop.version}&queueVersion=${afterDrop.queueVersion}`), JamSnapshot)
    expect(performance.now() - backStartedAt).toBeLessThan(2000)
    expect(afterBack.version).toBeGreaterThan(afterDrop.version)
    expect(afterBack.deviceName).toBe(speaker.id)
  })

  it('advances libraryVersion on track blocks, availability, version picks, settings and mix updates (but not ratings)', async () => {
    const { token } = await start()
    const { guestToken: key } = body(await join(token), JamJoined)
    const trackId = album.tracks[0]!.recordingId

    const expectLibraryBump = async (trigger: () => Promise<void>) => {
      const before = await read(key)
      const waiting = get(key, `/session?version=${before.version}&queueVersion=${before.queueVersion}&libraryVersion=${before.libraryVersion}`)
      await eventually(() => expect(remotes.guestFor(key).waiting).toBe(1))
      await trigger()
      const after = body(await waiting, JamSnapshot)
      expect(after.libraryVersion).toBeGreaterThan(before.libraryVersion!)
      // Drain any trailing async NOTIFY deliveries from the same trigger (e.g. publishChanges + invalidate)
      // so the next poll observes a settled libraryVersion instead of racing an in-flight bump.
      await flushRealtime()
    }

    // Track block & unblock.
    await expectLibraryBump(async () => {
      expect((await app.inject({ method: 'PUT', url: `/api/v1/me/blocked-tracks/${trackId}`, headers: account(host) })).statusCode).toBe(200)
    })
    await expectLibraryBump(async () => {
      expect((await app.inject({ method: 'DELETE', url: `/api/v1/me/blocked-tracks/${trackId}`, headers: account(host) })).statusCode).toBe(200)
    })

    // Availability change (e.g. from worker resolve).
    await expectLibraryBump(async () => {
      await announceAvailability([trackId])
    })

    // Album version pick change.
    const { versions } = await albumVersions(album.albumId)
    expect(versions.length).toBeGreaterThan(0)
    await expectLibraryBump(async () => {
      expect((await app.inject({
        method: 'PUT', url: `/api/v1/me/versions/album/${album.albumId}`, headers: account(host),
        payload: { versionId: versions[0]!.id },
      })).statusCode).toBe(200)
    })

    // Host settings change (audioFormats / allowExplicit).
    await expectLibraryBump(async () => {
      expect((await app.inject({
        method: 'PATCH', url: '/api/v1/me/settings', headers: account(host),
        payload: { dolbyAtmos: 'off' },
      })).statusCode).toBe(200)
    })

    // Mix updated via publishChanges.
    await expectLibraryBump(async () => {
      await publishChanges({ user: host.userId }, [{ kind: 'updated', entity: 'mix', ids: [newId()] }])
    })

    // Private track ratings must NOT wake guests or advance libraryVersion.
    const beforeRating = await read(key)
    expect((await app.inject({
      method: 'PUT', url: `/api/v1/me/ratings/track/${trackId}`, headers: account(host),
      payload: { rating: 5 },
    })).statusCode).toBe(200)
    await flushRealtime()
    expect((await read(key)).libraryVersion).toBe(beforeRating.libraryVersion)
  })

  it('falls back to the next playable album or artist track for Similar Songs when #1 is explicit or blocked', async () => {
    const { token } = await start()
    const { guestToken: key } = body(await join(token), JamJoined)

    // Album with #1 explicit and #2 clean: succeeds for an explicit-restricted host and opens on #2.
    const mixedExplicit = await createAlbum({
      owned: true, title: 'Mixed Explicit LP',
      tracks: [{ title: 'Explicit Lead', explicit: true }, { title: 'Clean Followup', explicit: false }],
    })
    await db.update(recordings).set({ popularity: 99 }).where(eq(recordings.id, mixedExplicit.tracks[0]!.recordingId))
    await db.update(recordings).set({ popularity: 10 }).where(eq(recordings.id, mixedExplicit.tracks[1]!.recordingId))
    const allExplicit = await createAlbum({
      owned: true, title: 'All Explicit LP',
      tracks: [{ title: 'Only Explicit', explicit: true }],
    })
    await db.update(users).set({ explicitRestricted: true }).where(eq(users.id, host.userId))

    const explicitAlbumMix = body(await get(key, `/library/similar/album/${mixedExplicit.albumId}`), JamMixDetail)
    expect(explicitAlbumMix.tracks[0]!.id).toBe(mixedExplicit.tracks[1]!.recordingId)
    expect(explicitAlbumMix.tracks.every(t => t.explicit !== true)).toBe(true)

    const explicitArtistMix = body(await get(key, `/library/similar/artist/${mixedExplicit.artist.id}`), JamMixDetail)
    expect(explicitArtistMix.tracks[0]!.id).toBe(mixedExplicit.tracks[1]!.recordingId)
    expect(explicitArtistMix.tracks.every(t => t.explicit !== true)).toBe(true)

    // Still 409 when every track on the album/artist is explicit.
    expect((await get(key, `/library/similar/album/${allExplicit.albumId}`)).statusCode).toBe(409)
    expect((await get(key, `/library/similar/artist/${allExplicit.artist.id}`)).statusCode).toBe(409)

    await db.update(users).set({ explicitRestricted: false }).where(eq(users.id, host.userId))

    // Album and artist with #1 blocked by host and #2 unblocked: falls back to #2 instead of 409.
    const mixedBlocked = await createAlbum({
      owned: true, title: 'Mixed Blocked LP',
      tracks: [{ title: 'Blocked Lead' }, { title: 'Playable Second' }],
    })
    await db.update(recordings).set({ popularity: 99 }).where(eq(recordings.id, mixedBlocked.tracks[0]!.recordingId))
    await db.update(recordings).set({ popularity: 10 }).where(eq(recordings.id, mixedBlocked.tracks[1]!.recordingId))
    await db.insert(blockedTracks).values({ userId: host.userId, recordingId: mixedBlocked.tracks[0]!.recordingId })

    const blockedAlbumMix = body(await get(key, `/library/similar/album/${mixedBlocked.albumId}`), JamMixDetail)
    expect(blockedAlbumMix.tracks[0]!.id).toBe(mixedBlocked.tracks[1]!.recordingId)
    expect(blockedAlbumMix.tracks.some(t => t.id === mixedBlocked.tracks[0]!.recordingId)).toBe(false)

    const blockedArtistMix = body(await get(key, `/library/similar/artist/${mixedBlocked.artist.id}`), JamMixDetail)
    expect(blockedArtistMix.tracks[0]!.id).toBe(mixedBlocked.tracks[1]!.recordingId)
    expect(blockedArtistMix.tracks.some(t => t.id === mixedBlocked.tracks[0]!.recordingId)).toBe(false)

    // Still 409 when all tracks are blocked.
    await db.insert(blockedTracks).values({ userId: host.userId, recordingId: mixedBlocked.tracks[1]!.recordingId })
    expect((await get(key, `/library/similar/album/${mixedBlocked.albumId}`)).statusCode).toBe(409)
    expect((await get(key, `/library/similar/artist/${mixedBlocked.artist.id}`)).statusCode).toBe(409)
  })

  it('resolves merged artists and handles unliked cursor boundaries on /library/artists/:id/liked', async () => {
    const { token } = await startEditable()
    const { guestToken: key } = body(await join(token), JamJoined)
    const winner = await createArtist({ name: 'Merged Winner' })
    const loser = await createArtist({ name: 'Merged Loser' })
    await db.update(artists).set({ mergedIntoId: winner.id }).where(eq(artists.id, loser.id))
    const mergedAlbum = await createAlbum({
      artist: winner, owned: true,
      tracks: [{ title: 'Liked One' }, { title: 'Liked Two' }, { title: 'Liked Three' }],
    })
    const ids = mergedAlbum.tracks.map(t => t.recordingId)
    await db.insert(likes).values(ids.map((entityId, index) => ({
      userId: host.userId, entityType: 'recording' as const, entityId, createdAt: new Date(time + index * 1000),
    })))

    // Merge redirect resolves loser artist id to winner's liked songs.
    const first = body(await get(key, `/library/artists/${loser.id}/liked?limit=1`), TrackPage)
    expect(first.items.map(t => t.id)).toEqual([ids[2]])
    expect(first.nextCursor).toBeTruthy()

    // Unliking the boundary track from page 1 must NOT cause 400 invalid_cursor on page 2.
    expect((await edit(key, 'DELETE', `/likes/track/${ids[2]}`)).statusCode).toBe(200)
    const second = body(await get(key, `/library/artists/${loser.id}/liked?limit=1&cursor=${first.nextCursor}`), TrackPage)
    expect(second.items.map(t => t.id)).toEqual([ids[1]])
    expect(second.nextCursor).toBeTruthy()
    const third = body(await get(key, `/library/artists/${winner.id}/liked?limit=1&cursor=${second.nextCursor}`), TrackPage)
    expect(third.items.map(t => t.id)).toEqual([ids[0]])
    expect(third.nextCursor).toBeNull()

    // Unknown artist returns 404.
    expect((await get(key, `/library/artists/${newId()}/liked`)).statusCode).toBe(404)
  })

  it('filters unplayable explicit albums from /library/genres/recommended when host disables explicit content', async () => {
    const { token } = await start()
    const { guestToken: key } = body(await join(token), JamJoined)
    const explicitOnly = await createAlbum({
      owned: true, title: 'Explicit Shoegaze',
      tracks: [{ title: 'Explicit 1', explicit: true }, { title: 'Explicit 2', explicit: true }],
    })
    const cleanAlbum = await createAlbum({
      owned: true, title: 'Clean Shoegaze',
      tracks: [{ title: 'Clean 1', explicit: false }],
    })
    const asset = await createAsset()
    await db.update(albums).set({ genres: ['ShoegazeFilterTest'], artworkAssetId: asset.id }).where(eq(albums.id, explicitOnly.albumId))
    await db.update(albums).set({ genres: ['ShoegazeFilterTest'], artworkAssetId: asset.id }).where(eq(albums.id, cleanAlbum.albumId))

    const allowed = body(await get(key, '/library/genres/recommended?genre=ShoegazeFilterTest'), GenreRecommendations)
    expect(allowed.albums.map(a => a.id)).toEqual(expect.arrayContaining([explicitOnly.albumId, cleanAlbum.albumId]))

    await db.update(users).set({ explicitRestricted: true }).where(eq(users.id, host.userId))
    const restricted = body(await get(key, '/library/genres/recommended?genre=ShoegazeFilterTest'), GenreRecommendations)
    expect(restricted.albums.map(a => a.id)).toContain(cleanAlbum.albumId)
    expect(restricted.albums.map(a => a.id)).not.toContain(explicitOnly.albumId)
  })

  it('rechecks guest membership after awaiting openVisualizerEnvelope and destroys stream if removed', async () => {
    const { token, speaker } = await start()
    const { guestToken: key, participantId } = body(await join(token), JamJoined)
    await send(key, playAlbum())
    await send(key, { type: 'pause' })

    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { entered = resolve })
    const stream = new PassThrough()
    hooks.onEnvelope = async () => {
      entered()
      await gate
      return { kind: 'stream', body: stream }
    }

    const request = get(key, '/visualizer/envelope')
    await started
    expect(await speaker.client.jam({ action: 'remove', userId: participantId })).toMatchObject({ ok: true })
    release()
    expect(errorCode(await request, 403)).toBe('jam_removed')
    expect(stream.destroyed).toBe(true)
  })

  it('propagates request AbortSignal to searchMusic on /jam/search', async () => {
    const { token } = await start()
    const { guestToken: key } = body(await join(token), JamJoined)

    let entered!: (signal: AbortSignal | undefined) => void
    const started = new Promise<AbortSignal | undefined>(resolve => { entered = resolve })
    let onAbort!: () => void
    const aborted = new Promise<void>(resolve => { onAbort = resolve })
    hooks.onSearch = async (signal) => {
      entered(signal)
      if (signal && !signal.aborted) {
        signal.addEventListener('abort', onAbort, { once: true })
        await aborted
      }
      return { library: emptySearchResults, catalog: null, catalogStatus: 'ready' }
    }

    const controller = new AbortController()
    const request = liveFetch(`${url}/api/v1/jam/search?q=One&catalog=false`, {
      headers: headers(key), signal: controller.signal,
    })
    const receivedSignal = await started
    const initiallyAborted = receivedSignal?.aborted
    // Close the live request even if the route failed to pass a signal.
    controller.abort()
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(receivedSignal).toBeDefined()
    expect(initiallyAborted).toBe(false)
    await aborted
    expect(receivedSignal?.aborted).toBe(true)
  })
})
