import type { AddressInfo } from 'node:net'
import { FakeEngine, SessionClient } from '@squirmy/client-core'
import { createSocketTransport, type SquirmySocket } from '@squirmy/client-core/socket'
import {
  AlbumDetail, AlbumPage, ArtistDetail, JamCommandResponse, JamJoined, JamLink, JamSnapshot, SearchResponse, TrackSummariesResponse, TrackSummary,
  type CommandAck, type PlaybackDescriptor, type QueueEntry, type SessionCommand,
} from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { resetConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { blockedTracks, likes, playbackSessions, users } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { startRealtime } from '../../realtime/index.js'
import { body, completedSearch, errorCode, signIn } from '../../test/api.js'
import { useHttpFixtures } from '../../test/http.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { createSession } from '../auth/service.js'
import { sessionsModule } from './index.js'
import { configureSessions, getSnapshot, remotes } from './service.js'
import { serial } from './store.js'

// Playback should not start an unrelated artist radio lookup against the catalog fixtures.
vi.mock('../radio/suggest.js', () => ({ suggestAutoplay: async () => [] }))
vi.mock('../radio/similar.js', () => ({ similarArtists: async () => [] }))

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

  beforeAll(async () => {
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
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

  async function start() {
    const speaker = await device(host, 'living-room')
    const started = await speaker.client.jam({ action: 'start' })
    if (!started.ok || !started.jam) throw new Error('Could not start session')
    const token = await invite()
    expect(token).not.toEqual(started.jam.id)
    expect(JSON.stringify(started)).not.toContain(token)
    return { speaker, token, id: started.jam.id }
  }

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
    expect(final.queue).not.toHaveProperty('history')
    expect(final.queue).not.toHaveProperty('playedInCycle')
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

  it('uses the shared catalog without private account metadata and supports wider catalog results', async () => {
    const { token } = await start()
    const key = body(await join(token), JamJoined).guestToken
    const id = album.tracks[0]!.recordingId
    await db.insert(likes).values([
      { userId: host.userId, entityType: 'recording', entityId: id },
      { userId: host.userId, entityType: 'album', entityId: album.albumId },
    ])
    const local = body(await get(key, '/search?q=One&catalog=false'), SearchResponse)
    expect(local.library.tracks.find(track => track.id === id)).toMatchObject({ liked: false, inLibrary: false, rating: null })
    expect(local.library.playlists).toBeUndefined()
    const shelves = body(await get(key, `/artists/${album.artist.id}/releases?section=album`), AlbumPage)
    expect(shelves.items).toContainEqual(expect.objectContaining({ id: album.albumId, liked: false }))
    const artist = body(await get(key, `/artists/${album.artist.id}?wait=0`), ArtistDetail)
    expect(artist).toMatchObject({ name: album.artist.name, liked: false })
    const detail = body(await get(key, `/albums/${album.albumId}?wait=0`), AlbumDetail)
    expect(detail).toMatchObject({ liked: false, wanted: false, library: null, ownedVersions: [] })
    expect(detail.discs[0]!.tracks[0]).toMatchObject({ liked: false, inLibrary: false, rating: null })
    expect(body(await get(key, `/tracks/${id}`), TrackSummary)).toMatchObject({ liked: false, inLibrary: false, rating: null })
    const batch = body(await post(key, '/tracks/summaries', { tracks: [{ id: newId() }, { id }] }), TrackSummariesResponse)
    expect(batch.requestedIds).toEqual([id])
    expect(batch.tracks[0]).toMatchObject({ id, liked: false, inLibrary: false })
    const remote = await completedSearch(() => get(key, '/search?q=Radiohead+OK+Computer&limit=5'))
    expect(remote.catalog?.albums.length).toBeGreaterThan(0)
    expect(remote.catalog?.tracks.length).toBeGreaterThan(0)
  })

  it('shows the same playable clean edition as the host without exposing their library', async () => {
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
      { id, explicit: false, availability: 'server', liked: false, inLibrary: false },
      { explicit: true, availability: 'none' },
    ])
    const tracks = original.tracks.map(track => ({ trackId: track.recordingId, albumId: original.albumId, durationMs: 1 }))
    await send(key, { type: 'playTracks', tracks, seed: 1 })
    const { state, queue } = await read(key)
    expect(state.current?.trackId).toBe(id)
    expect(queue?.queue).toHaveLength(0)
  })

  it('does not issue account sessions, expose private history, or allow playback credentials or device commands', async () => {
    const { speaker, token } = await start()
    await rawCommand(speaker, { ...playAlbum(), context: { type: 'playlist', id: newId(), title: 'My private title' } })
    await rawCommand(speaker, { type: 'next' })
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
})
