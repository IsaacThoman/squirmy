import { describe, expect, it, vi } from 'vitest'
import { Lyrics, PlaybackDescriptor } from '@squirmy/contracts'
import type { FetchLike } from '../api/client.js'
import { createExternalClient, loginExternal } from './client.js'
import { startPlexLink } from './plex-link.js'
import { plexApi } from './plex-api.js'
import { externalIds, externalUser } from './identity.js'

const root = 'https://music.test/pms'
const deviceId = 'phone'
const credentials = { baseUrl: root, username: '', password: 'private', deviceId, randomUUID: () => 'session' }
const response = (body: unknown, status = 200) => ({
  ok: status < 400, status, statusText: '', text: async () => typeof body === 'string' ? body : JSON.stringify(body),
})
const info = { machineIdentifier: 'abc', friendlyName: 'Music room', version: '1.43', allowSync: true }
const sections = { Directory: [{ type: 'movie', key: 2, title: 'Films' }, { type: 'artist', key: 7, title: 'Records' }] }
const part = '/library/parts/34/123/file.flac'
const track = {
  type: 'track', ratingKey: '12', parentRatingKey: '11', duration: 68000,
  Media: [{ audioCodec: 'flac', Part: [{ key: part, size: 9001, Stream: [
    { streamType: 2, samplingRate: 48000, channels: 2, bitDepth: 24, gain: '-4.5', peak: '0.9', bitrate: 1234 },
    { streamType: 4, key: '/library/streams/4', codec: 'txt' },
    { streamType: 4, key: '/library/streams/5', codec: 'lrc', timed: true },
  ] }] }],
}

async function fixture(canDownload = true) {
  const fetch = vi.fn<FetchLike>(async url => {
    const path = url.slice(root.length).split('?')[0]
    if (path === '/library/streams/5') return response('[00:00.00]First\n[00:02.50]Next')
    if (path === '/library/streams/4') return response('Plain lyrics')
    return response({ MediaContainer: path === '/' ? { ...info, allowSync: canDownload }
      : path === '/library/sections' ? sections : { Metadata: [track] } })
  })
  const auth = await loginExternal('plex', { ...credentials, fetch })
  const saved = new Map<string, string>()
  const storage = { get: (k: string) => saved.get(k) ?? null, set: (k: string, v: string) => { saved.set(k, v) } }
  const api = createExternalClient({ ...credentials, fetch, ...auth, storage })
  const { id } = externalIds(externalUser(root, auth.account).id, storage)
  return { auth, api, id, trackId: id('track', '12'), fetch, saved }
}

describe('Plex server connection', () => {
  it('discovers music libraries, stores no token in metadata and scopes the user to the credential', async () => {
    const { auth, api, fetch, id, saved } = await fixture()
    expect(auth.account).toMatchObject({ kind: 'plex', libraryId: '7', libraries: [{ id: '7', name: 'Records' }], canDownload: true })
    expect(JSON.stringify(auth.account)).not.toContain('private')
    expect(fetch.mock.calls[0]).toMatchObject([root + '/', { headers: { 'X-Plex-Token': 'private' }, redirect: 'error', credentials: 'omit' }])
    const other = await loginExternal('plex', { ...credentials, fetch, password: 'another' })
    expect(other.account.userId).not.toBe(auth.account.userId)
    const art = api.external.artwork(id('art', '/library/metadata/11/thumb/55'), 160)
    expect(art).toContain('/pms/photo/:/transcode?width=160')
    expect(art).toContain('X-Plex-Token=private')
    expect([...saved.values()].join('')).not.toContain('private')
    const guest = await loginExternal('plex', { ...credentials, fetch, password: '' })
    expect(guest.token).toBeTruthy()
    expect(fetch.mock.calls.at(-1)?.[1].headers).not.toHaveProperty('X-Plex-Token')
  })

  it('does not confuse server ownership or media deletion with shared user download permission', async () => {
    const rootInfo = { ...info, myPlexUsername: 'owner', allowMediaDeletion: true, allowSync: false, myPlexSigninState: 'none' }
    const fetch: FetchLike = async url => response({ MediaContainer: url === root + '/' ? rootInfo : sections })
    const shared = await loginExternal('plex', { ...credentials, fetch })
    expect(shared.account).toMatchObject({ username: 'Plex', canDownload: false })
    const local = await loginExternal('plex', { ...credentials, password: '', fetch })
    expect(local.account.canDownload).toBe(true)
  })

  it('rejects non-server responses, missing music libraries and foreign media paths', async () => {
    for (const body of [{}, { MediaContainer: info }]) {
      await expect(loginExternal('plex', { ...credentials, fetch: async () => response(body) })).rejects.toThrow()
    }
    const api = plexApi({ ...credentials, token: 'private', fetch: vi.fn() })
    for (const path of ['//other.test/path', 'https://other.test', '/library/../secret', '/%2e%2e/secret', '/library/t?X-Plex-Token=wrong']) {
      expect(() => api.url(path)).toThrow()
    }
  })

  it('only sends an approved server token to the selected connection and keeps cloud credentials out of the choices', async () => {
    const cloud = vi.fn<FetchLike>()
      .mockResolvedValueOnce(response({ id: 17, code: 'ABCD', expiresIn: 60 }))
      .mockResolvedValueOnce(response({ authToken: null }))
      .mockResolvedValueOnce(response({ authToken: 'cloud-secret' }))
      .mockResolvedValueOnce(response({ id: 4, username: 'listener' }))
      .mockResolvedValueOnce(response([{ provides: 'server', name: 'Music room', clientIdentifier: 'abc', owned: true, accessToken: 'server-secret',
        connections: [{ uri: 'https://user:pass@bad.example' }, { uri: 'file:///tmp/song' }, { uri: root }, { uri: root + '/' }] }]))
    const link = await startPlexLink({ deviceId, fetch: cloud })
    expect(link.code).toBe('ABCD')
    expect(await link.poll()).toBeNull()
    const servers = await link.poll()
    expect(servers).toHaveLength(1)
    expect(JSON.stringify(servers)).not.toContain('secret')
    expect(cloud.mock.calls.every(([url]) => url.startsWith('https://plex.tv/api/v2/'))).toBe(true)
    const server = vi.fn<FetchLike>().mockResolvedValueOnce(response({ MediaContainer: info })).mockResolvedValueOnce(response({ MediaContainer: sections }))
    const auth = await servers![0]!.login(server)
    expect(auth.account).toMatchObject({ userId: '4', username: 'listener', serverId: 'abc' })
    expect(server.mock.calls.every(([url, init]) => url.startsWith(root + '/') && init.headers['X-Plex-Token'] === 'server-secret')).toBe(true)
    expect(JSON.stringify(server.mock.calls)).not.toContain('cloud-secret')
    await expect(servers![0]!.login(async () => response({ MediaContainer: { machineIdentifier: 'other' } }))).rejects.toMatchObject({ code: 'wrong_server' })
  })

  it('expires a link code and surfaces revoked sessions without leaking request details', async () => {
    const expired = await startPlexLink({ deviceId, fetch: async () => response({ id: 17, code: 'ABCD', expiresIn: 0 }) })
    await expect(expired.poll()).rejects.toMatchObject({ code: 'expired' })
    const onUnauthorized = vi.fn()
    const api = plexApi({ ...credentials, token: 'private', onUnauthorized, fetch: async () => response('private', 401) })
    await expect(api.call('/')).rejects.toMatchObject({ status: 401, message: expect.not.stringContaining('private') })
    expect(onUnauthorized).toHaveBeenCalledOnce()
  })
})

describe('Plex playback and downloads', () => {
  it('uses original media with ReplayGain and transcodes incompatible or high bitrate audio without exposing filesystem paths', async () => {
    const { api, trackId } = await fixture()
    const file = PlaybackDescriptor.parse(await api.external.downloadFile!(trackId))
    expect(file).toMatchObject({ codec: 'flac', bytes: 9001, sampleRate: 48000, bitDepth: 24, normalization: { trackGainDb: -4.5, trackPeak: 0.9 } })
    expect(file.url).toContain(root + part + '?download=1')
    const direct = await api.streaming.playback(trackId, { codecs: 'flac,mp3' })
    expect(direct.url).not.toContain('download=')
    for (const query of [{ codecs: 'mp3' }, { quality: 'data_saver' as const }]) {
      const stream = PlaybackDescriptor.parse(await api.streaming.playback(trackId, query))
      expect(stream).toMatchObject({ codec: 'mp3', transcoded: true, bytes: null, source: { codec: 'flac' } })
      expect(stream.url).toContain('/music/:/transcode/universal/start.mp3')
      expect(stream.url).toContain('X-Plex-Client-Profile-Name=Generic')
      expect(stream.url).toContain('path=%2Flibrary%2Fmetadata%2F12')
    }
  })

  it('rechecks the music item permission before offering the original file', async () => {
    const { api, trackId, fetch } = await fixture()
    fetch.mockResolvedValueOnce(response({ MediaContainer: { allowSync: false, Metadata: [track] } }))
    await expect(api.external.downloadFile!(trackId)).rejects.toMatchObject({ status: 403 })
  })

  it('enforces download policy for transcoded and direct requests', async () => {
    const { api, trackId } = await fixture(false)
    await expect(api.external.downloadFile!(trackId)).rejects.toMatchObject({ status: 403 })
    await expect(api.streaming.playback(trackId, { intent: 'download', quality: 'high' })).rejects.toMatchObject({ status: 403 })
    await expect(api.streaming.playback(trackId)).resolves.toMatchObject({ codec: 'flac' })
  })

  it('prefers timed lyrics and falls back to plain lyrics if a stream disappeared', async () => {
    const { api, trackId, fetch } = await fixture()
    const lyrics = Lyrics.parse(await api.catalog.lyrics(trackId))
    expect(lyrics.lines[1]).toMatchObject({ startMs: 2500, text: 'Next' })
    expect(lyrics.plain).toBe('First\nNext')
    fetch.mockResolvedValueOnce(response({ MediaContainer: { Metadata: [track] } })).mockResolvedValueOnce(response('', 404))
    await expect(api.catalog.lyrics(trackId)).resolves.toMatchObject({ plain: 'Plain lyrics', lines: [] })
  })

  it('reports online progress without duplicating plays and submits qualifying offline listens', async () => {
    const { api, trackId, fetch } = await fixture()
    const play = { entryId: 'one', trackId, durationMs: 65000, listenedMs: 60000, positionMs: 60000, startedAt: 0 }
    fetch.mockClear()
    for (const state of ['playing', 'paused', 'stopped'] as const) await api.external.report({ ...play, state })
    await api.external.report({ ...play, state: 'stopped', entryId: 'two', listenedMs: 2000 })
    await api.external.report({ ...play, state: 'stopped', entryId: 'three' })
    expect(fetch.mock.calls.map(([url]) => url.split('?')[0])).toEqual([...Array(3).fill(root + '/:/timeline'), root + '/:/scrobble'])
  })
})
