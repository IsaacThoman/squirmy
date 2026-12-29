import { execFile } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { SessionClient } from '@squirmy/client-core'
import { createSocketTransport, subscribeVisualizer, type SquirmySocket, type VisualizerSample } from '@squirmy/client-core/socket'
import { PlaybackDescriptor, type SessionCommand } from '@squirmy/contracts'
import { bytesPerFrame, FakeSink, ffmpegDecoder, outputFormat, PcmEngine, SPEAKER_CODECS, startSpeaker, type Speaker } from '@squirmy/speaker'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { mediaFiles, recordings } from '../../database/schema.js'
import { disconnectSockets, startRealtime } from '../../realtime/index.js'
import { makeSplitTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createLibraryRoot, createUser } from '../../test/factories.js'
import { createSession } from '../auth/service.js'
import { measureLoudness } from '../loudness/measure.js'
import { sessionsModule } from './index.js'
import { configureSessions, getSnapshot } from './service.js'

const exec = promisify(execFile)

async function eventually(check: () => void | Promise<void>, timeoutMs = 10_000): Promise<void> {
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

/**
 * End to end: the speaker daemon's own code (`startSpeaker`, `PcmEngine`, the ffmpeg decoder)
 * against the real server, with a fake sound card. A phone's `SessionClient` plays an album and
 * sends it to the speaker. The server, the clients and the speaker share one fake clock, which
 * the test moves; ffmpeg decodes the server's real streams as fast as it can.
 */
describe('a Squirmy speaker', () => {
  useTestDatabase()
  let app: FastifyInstance
  let url = ''
  let root = ''
  let rootId = ''
  let time = 0
  const now = () => time
  const running: { stop(): void }[] = []

  beforeAll(async () => {
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    root = await mkdtemp(path.join(tmpdir(), 'squirmy-speaker-'))
    rootId = (await createLibraryRoot({ path: root })).id
  })
  beforeEach(() => {
    time = 1_800_000_000_000
    configureSessions({ now, deviceGraceMs: 20_000 })
  })
  afterEach(async () => {
    for (const item of running.splice(0)) item.stop()
    await sessionsModule.stop!()
  })
  afterAll(async () => {
    await app.close()
    await rm(root, { recursive: true, force: true })
  })

  /** Two tracks cut from one chirp at a frame no codec's packets line up with, measured as the library would. */
  let albums = 0
  async function splitAlbum(format: 'flac' | 'alac') {
    const fixture = await makeSplitTone(path.join(root, `${format}-${++albums}`), { format })
    const album = await createAlbum({ owned: true, rootId, tracks: [{ title: 'First' }, { title: 'Second' }] })
    for (const [index, file] of fixture.halves.entries()) {
      const measured = await measureLoudness(file)
      const durationMs = Math.round(measured.decodedFrames * 1000 / fixture.rate)
      await db.update(mediaFiles).set({
        relPath: path.relative(root, file), size: (await stat(file)).size,
        container: format === 'alac' ? 'mp4' : 'flac', codec: format, lossless: true, sampleRate: fixture.rate, bitDepth: 24, durationMs,
        decodedFrames: measured.decodedFrames, decodedRate: measured.decodedRate, primingFrames: measured.primingFrames, paddingFrames: measured.paddingFrames,
      }).where(eq(mediaFiles.id, album.tracks[index]!.fileId!))
      await db.update(recordings).set({ durationMs }).where(eq(recordings.id, album.tracks[index]!.recordingId))
    }
    // What the two halves are together, decoded as the speaker writes it.
    const { stdout } = await exec(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-v', 'error', '-i', fixture.whole, '-ac', '2', '-c:a', 'pcm_s32le', '-f', 's32le', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 })
    return { album, fixture, whole: Buffer.from(stdout) }
  }

  async function signIn(kind: string) {
    const user = await createUser()
    const token = (await createSession(db, { userId: user.id, clientKind: kind })).token
    return { user, token }
  }

  function speaker(token: string, id: string, onSignedOut = () => {}): { speaker: Speaker; sink: FakeSink } {
    const sink = new FakeSink(now)
    const engine = new PcmEngine({
      decoder: ffmpegDecoder(),
      sink,
      formatFor: (media) => outputFormat({ rate: 'source', maxRate: 192_000, encoding: 's32le' }, media),
      now,
      // A tick for each step of the test's clock (see `play`).
      tickMs: 1,
      // The test compares samples from the very first one; the speaker's de-click fade would change a few.
      fadeInMs: 0,
    })
    const created = startSpeaker({
      server: url, token, device: { id, name: 'Living room', kind: 'speaker' }, engine, now,
      onSignedOut, onLog: () => {}, reportIntervalMs: 3_600_000,
    })
    running.push(created)
    return { speaker: created, sink }
  }

  function phone(token: string, listen?: (sample: VisualizerSample | null) => void): SessionClient {
    const socket: SquirmySocket = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, autoConnect: false, auth: { token } })
    const client = new SessionClient({ transport: createSocketTransport(socket), device: { id: 'phone-speaker-test', name: 'Phone', kind: 'ios' }, now })
    if (listen) running.push({ stop: subscribeVisualizer(socket, listen) })
    client.start()
    socket.connect()
    running.push({ stop: () => { client.dispose(); socket.disconnect() } })
    return client
  }

  async function startQualityTest(id: string, trackCount: 1 | 2) {
    // Keep the speaker clock within the server's signed URL lifetime.
    time = Date.now()
    const { album } = await splitAlbum('flac')
    const { user, token } = await signIn('speaker')
    const phoneToken = (await createSession(db, { userId: user.id, clientKind: 'ios' })).token
    const { speaker: living, sink } = speaker(token, id)
    const remote = phone(phoneToken)
    await eventually(() => expect(remote.getSnapshot().devices.some((device) => device.id === id)).toBe(true))
    const song: SessionCommand = {
      type: 'playTracks',
      tracks: album.tracks.slice(0, trackCount).map((track) => ({ trackId: track.recordingId, albumId: album.albumId, durationMs: 0 })),
      seed: 1, context: { type: 'album', id: album.albumId, title: album.title },
    }
    remote.dispatch({ type: 'setAutoplay', value: false })
    remote.dispatch(song)
    remote.dispatch({ type: 'transfer', deviceId: id, play: true })
    await eventually(() => expect(sink.isOpen).toBe(true))
    async function changeQuality() {
      const response = await app.inject({
        method: 'PATCH', url: '/api/v1/me/settings', headers: { authorization: `Bearer ${phoneToken}` },
        payload: { qualityWifi: 'high', normalization: 'off' },
      })
      expect(response.statusCode).toBe(200)
    }
    return { living, sink, remote, song, changeQuality }
  }

  it('applies a phone quality change when replaying a recently heard song', async () => {
    const { living, sink, remote, song, changeQuality } = await startQualityTest('speaker-quality-test', 1)
    const first = living.client.getSnapshot().signal!
    expect(first.delivery.profile).toBe('original')
    expect(first.normalization.mode).toBe('auto')

    await changeQuality()
    // Normalization and quality arrive together. The current stream should keep playing.
    await eventually(() => expect(living.client.getSnapshot().signal?.normalization.mode).toBe('off'))
    expect(living.client.getSnapshot().signal?.delivery.profile).toBe('original')
    expect(sink.opens).toHaveLength(1)

    remote.dispatch(song)
    await eventually(() => {
      const next = living.client.getSnapshot().signal
      expect(next).toBeTruthy()
      expect(next!.entryId).not.toBe(first.entryId)
    })
    expect(living.client.getSnapshot().signal?.delivery.profile).toBe('opus_mp4_192')
    await eventually(() => expect(sink.opens).toHaveLength(2))
  })

  async function startQualityRace(id: string, trackCount: 1 | 2) {
    const realFetch = globalThis.fetch
    const gates: (() => void)[] = []
    let playbackRequests = 0
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const { pathname } = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      if (pathname.endsWith('/playback')) playbackRequests++
      const response = await realFetch(input, init)
      if (pathname !== '/api/v1/me/settings') return response
      // Read the original settings before changing them. Delay delivery to the speaker only.
      const body = await response.text()
      await new Promise<void>((resolve) => gates.push(resolve))
      return new Response(body, { status: response.status, headers: response.headers })
    })
    onTestFinished(() => {
      for (const open of gates) open()
      spy.mockRestore()
    })
    const { living, remote, song, changeQuality } = await startQualityTest(id, trackCount)
    await eventually(() => expect(gates).toHaveLength(1))
    await changeQuality()
    await eventually(() => expect(gates).toHaveLength(2))
    async function release(index: number) {
      gates[index]!()
      // Allow the response and its promise continuations to drain before observing the client.
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    return { living, remote, song, release, requests: () => playbackRequests }
  }

  it('ignores an older settings response that resolves after a newer quality change', async () => {
    const { living, remote, song, release } = await startQualityRace('speaker-settings-order-test', 1)
    const first = living.client.getSnapshot().signal!
    await release(1)
    await eventually(() => expect(living.client.getSnapshot().signal?.normalization.mode).toBe('off'))
    await release(0)
    remote.dispatch(song)
    await eventually(() => expect(living.client.getSnapshot().signal?.entryId ?? first.entryId).not.toBe(first.entryId))
    expect(living.client.getSnapshot().signal?.delivery.profile).toBe('opus_mp4_192')
    expect(living.client.getSnapshot().signal?.normalization.mode).toBe('off')
  })

  it('ignores a pending settings response that resolves after stop()', async () => {
    const preload = vi.spyOn(PcmEngine.prototype, 'preload')
    onTestFinished(() => { preload.mockRestore() })
    const { living, release, requests } = await startQualityRace('speaker-settings-stop-test', 2)
    await eventually(() => expect(preload).toHaveBeenCalledTimes(1))
    living.stop()
    const playbackBefore = requests()
    const preloadBefore = preload.mock.calls.length
    await release(1)
    expect(requests()).toBe(playbackBefore)
    expect(preload).toHaveBeenCalledTimes(preloadBefore)
  })

  /** Moves the shared clock in small steps, letting the real decoders and sockets keep up. */
  async function play(ms: number) {
    for (let elapsed = 0; elapsed < ms; elapsed += 20) {
      time += 20
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
  }

  it('rejoins after the server closes its socket and still follows the phone', async () => {
    const { user, token } = await signIn('ios')
    const auth = await createSession(db, { userId: user.id, clientKind: 'speaker' })
    const id = 'speaker-reconnect-test'
    const { speaker: living } = speaker(auth.token, id)
    const remote = phone(token)
    await eventually(() => expect(remote.getSnapshot().devices.some(device => device.id === id)).toBe(true))
    const previous = living.socket.id

    // A role change closes the socket but leaves the session valid.
    await disconnectSockets(user.id, { only: auth.sessionId })
    await eventually(() => {
      expect(living.socket.id).not.toBe(previous)
      expect(living.client.getSnapshot().connection).toBe('online')
    }, 3000)
    remote.dispatch({ type: 'transfer', deviceId: id })
    await eventually(() => expect(living.client.getSnapshot().isActiveDevice).toBe(true))
  })

  it('returns to pairing when the phone revokes the speaker session', async () => {
    const { user, token } = await signIn('ios')
    const auth = await createSession(db, { userId: user.id, clientKind: 'speaker' })
    let signedOut = false
    const { speaker: living } = speaker(auth.token, 'speaker-revoke-test', () => { signedOut = true })
    await eventually(() => expect(living.client.getSnapshot().connection).toBe('online'))

    const response = await app.inject({
      method: 'DELETE', url: `/api/v1/auth/sessions/${auth.sessionId}`, headers: { authorization: `Bearer ${token}` },
    })
    expect(response.statusCode).toBe(200)
    await eventually(() => expect(signedOut).toBe(true), 3000)
    expect(living.socket.connected).toBe(false)
  })

  for (const format of ['flac', 'alac'] as const) {
    it(`appears as a speaker, takes the session and plays the queue gaplessly (${format === 'flac' ? 'originals' : 'flac_mp4'})`, async () => {
      const { album, whole } = await splitAlbum(format)
      const { user, token } = await signIn('speaker')
      const { speaker: living, sink } = speaker(token, `speaker-${format}-test`)
      const levels: number[] = []
      const remote = phone(token, sample => {
        if (sample) levels.push(Math.max(...Array.from(sample.bands)))
      })
      await eventually(() => expect(remote.getSnapshot().connection).toBe('online'))
      await eventually(() => expect(remote.getSnapshot().devices).toContainEqual(expect.objectContaining({
        id: `speaker-${format}-test`, name: 'Living room', kind: 'speaker', canPlay: true, isActive: false,
      })))

      const playAlbum: SessionCommand = {
        type: 'playTracks',
        tracks: album.tracks.map((track) => ({ trackId: track.recordingId, albumId: album.albumId, durationMs: 0 })),
        seed: 1,
        context: { type: 'album', id: album.albumId, title: album.title },
      }
      // Nothing after the album: autoplay would go on to the other tests' albums.
      remote.dispatch({ type: 'setAutoplay', value: false })
      remote.dispatch(playAlbum)
      remote.dispatch({ type: 'transfer', deviceId: `speaker-${format}-test`, play: true })
      await eventually(() => expect(living.client.getSnapshot().isActiveDevice).toBe(true))
      await eventually(() => expect(sink.isOpen).toBe(true))
      const first = remote.getSnapshot().session.current!

      // 133,077 + 88,533 frames at 44.1 kHz: five seconds, with room to spare.
      await play(1000)
      expect(remote.getSnapshot().session).toMatchObject({ playing: true, current: { id: first.id } })
      await play(5500)
      await eventually(async () => {
        const { state } = await getSnapshot(user.id)
        expect(state.current?.trackId).toBe(album.tracks[1]!.recordingId)
        expect(state.playing).toBe(false)
      })
      const heard = sink.heard()
      // Every sample of both songs, back to back, bit for bit what the uncut chirp decodes to.
      expect(heard.length).toBe(whole.length)
      expect(heard.equals(whole)).toBe(true)
      await eventually(() => expect(Math.max(...levels)).toBeGreaterThan(0.5))
      // One stream from the first sample to the last.
      expect(sink.opens).toEqual([{ sampleRate: 44_100, channels: 2, encoding: 's32le' }])
    })
  }

  it('keeps a remote mute through a gapless transition after preloading at full volume', async () => {
    const { album, whole } = await splitAlbum('flac')
    const { token } = await signIn('speaker')
    const id = 'speaker-muted-test'
    const { speaker: living, sink } = speaker(token, id)
    const preload = vi.spyOn(PcmEngine.prototype, 'preload')
    onTestFinished(() => { preload.mockRestore() })
    const remote = phone(token)
    await eventually(() => expect(remote.getSnapshot().devices.some((device) => device.id === id)).toBe(true))
    remote.dispatch({ type: 'setAutoplay', value: false })
    remote.dispatch({
      type: 'playTracks', tracks: album.tracks.map((track) => ({ trackId: track.recordingId, albumId: album.albumId, durationMs: 0 })),
      seed: 1, context: { type: 'album', id: album.albumId, title: album.title },
    })
    remote.dispatch({ type: 'transfer', deviceId: id, play: true })
    await eventually(() => expect(sink.isOpen).toBe(true))
    await eventually(() => expect(preload).toHaveBeenCalledWith(expect.objectContaining({ gain: 1 })))
    await play(500)
    expect(sink.heard().some(byte => byte !== 0)).toBe(true)

    remote.dispatch({ type: 'setVolume', deviceId: id, value: 0 })
    await eventually(() => expect(living.client.getSnapshot().session.volumes[id]).toBe(0))
    await play(5000)
    const heard = sink.heard()
    expect(heard.length).toBe(whole.length)
    // Disregard the first second, including the 300 ms already written when the phone muted.
    const firstAudibleByte = heard.findIndex((byte, offset) => offset >= 44_100 * 8 && byte !== 0)
    expect(firstAudibleByte).toBe(-1)
    expect(sink.opens).toHaveLength(1)
  })

  it('pauses and seeks when the phone says so', async () => {
    const { album } = await splitAlbum('flac')
    const { token } = await signIn('speaker')
    const { speaker: living, sink } = speaker(token, 'speaker-control-test')
    const remote = phone(token)
    await eventually(() => expect(remote.getSnapshot().devices.some((device) => device.kind === 'speaker')).toBe(true))
    remote.dispatch({ type: 'setAutoplay', value: false })
    remote.dispatch({
      type: 'playTracks', tracks: album.tracks.map((track) => ({ trackId: track.recordingId, albumId: album.albumId, durationMs: 0 })),
      seed: 1, context: { type: 'album', id: album.albumId, title: album.title },
    })
    remote.dispatch({ type: 'transfer', deviceId: 'speaker-control-test', play: true })
    await eventually(() => expect(living.client.getSnapshot().isActiveDevice).toBe(true))
    await eventually(() => expect(sink.isOpen).toBe(true))
    await play(500)
    remote.dispatch({ type: 'pause' })
    await eventually(() => expect(sink.isOpen).toBe(false))
    const paused = living.client.getPositionMs()
    await play(2000)
    expect(living.client.getPositionMs()).toBe(paused)
    remote.dispatch({ type: 'seek', positionMs: 2000 })
    remote.dispatch({ type: 'play' })
    await eventually(() => expect(sink.isOpen).toBe(true))
    await play(400)
    await eventually(() => expect(remote.getPositionMs()).toBeGreaterThanOrEqual(2300))
    expect(remote.getPositionMs()).toBeLessThan(2600)
  })

  it('seeks in an unmeasured transcode when the sound card uses a different sample rate', async () => {
    const { album } = await splitAlbum('flac')
    const track = album.tracks[0]!
    // Before measurement the stream still has a sample rate, but no exact frame count.
    await db.update(mediaFiles).set({
      decodedFrames: null, decodedRate: null, primingFrames: null, paddingFrames: null,
    }).where(eq(mediaFiles.id, track.fileId!))
    const { token } = await signIn('speaker')
    const response = await app.inject({
      method: 'GET', url: `/api/v1/tracks/${track.recordingId}/playback?quality=high&codecs=${SPEAKER_CODECS}&containers=fmp4&engine=native`,
      headers: { authorization: `Bearer ${token}` },
    })
    const media = PlaybackDescriptor.parse(response.json())
    expect(media).toMatchObject({ profile: 'opus_mp4_192', sampleRate: 48_000, gapless: null })
    const format = outputFormat({ rate: 96_000, maxRate: 96_000, encoding: 's32le' }, media)
    const decoder = ffmpegDecoder()({ url: new URL(media.url, url).href, media, format, startFrame: 2 * format.sampleRate })
    let frames = 0
    try {
      for (;;) {
        const chunk = await decoder.read()
        if (chunk === null) break
        frames += chunk.length / bytesPerFrame(format)
      }
    } finally {
      decoder.close()
    }
    // Two seconds into the first chirp. Without exact trimming allow one Opus packet of padding.
    expect(Math.abs(frames * 1000 / format.sampleRate - (media.durationMs - 2000))).toBeLessThanOrEqual(20)
  })
})
