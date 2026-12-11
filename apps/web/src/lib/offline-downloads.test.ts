import { Blob } from 'node:buffer'
import { ApiError, type ApiClient } from '@squirmy/client-core'
import type { PlaybackDescriptor } from '@squirmy/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { albumDetail, lyricsFor, summary, track } from '@/fixtures/catalog'
import { OfflinePlayback, offlineAudioBlob } from '@/offline/playback'
import { downloadedTrack, downloadKey, emptyDownloads, offlineTrackKey, OfflineDownloadStore, type DownloadStorage, type DownloadTarget } from './offline-downloads'

const song = track('night-swimming')
const nextSong = track('blue-in-the-dark')
const album = song.album!
const single = { kind: 'track', summary: song } satisfies DownloadTarget
const collection = { kind: 'album', summary: summary(albumDetail(album.id)!) } satisfies DownloadTarget
const request = { trackId: song.id, albumId: album.id }
const descriptor: PlaybackDescriptor = {
  trackId: song.id, albumId: album.id, fileId: song.id, url: '/api/v1/stream/test?sig=private',
  expiresAt: '2026-11-29T00:00:00Z', profile: 'original', transcoded: false, mime: 'audio/flac',
  codec: 'flac', lossless: true, bitrate: 512, sampleRate: 44100, bitDepth: 16,
  durationMs: song.durationMs ?? 0, bytes: 5, normalization: null,
  source: { codec: 'flac', lossless: true, bitrate: 512, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 5, versionId: null },
  transcodeReason: null, timing: null,
}

function memory() {
  let index = emptyDownloads
  const responses = new Map<string, Response>()
  const cache = {
    match: vi.fn(async key => responses.get(key)?.clone()),
    put: vi.fn(async (key, value) => { responses.set(key, value) }),
    delete: vi.fn(async key => responses.delete(key)),
    keys: vi.fn(async () => [...responses.keys()].map(key => new Request(new URL(key, 'https://squirmy.test')))),
  }
  const storage: DownloadStorage = {
    read: async () => index,
    write: async next => { index = next },
    openCache: async () => cache,
  }
  return { responses, storage, cache }
}

function setup() {
  const { responses, storage, cache } = memory()
  const store = new OfflineDownloadStore('alice', storage)
  const playback = vi.fn(async () => descriptor)
  const lyrics = vi.fn(async () => lyricsFor(song.id))
  const api = { streaming: { playback }, catalog: { lyrics } } as unknown as ApiClient
  const fetch = vi.fn(async () => new Response('music', { headers: { 'content-type': 'audio/flac' } }))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('Blob', Blob)
  const download = (target: DownloadTarget, tracks = [song], signal = new AbortController().signal) =>
    store.download(target, () => tracks, api, { codecs: 'flac' }, signal)
  return { store, storage, responses, cache, playback, fetch, download }
}

afterEach(() => vi.unstubAllGlobals())

describe('offline downloads', () => {
  it('prefers the requested album, otherwise the first downloaded copy, and follows index changes', async () => {
    const { store, download } = setup()
    const alternate = { ...song, album: { ...album, id: '00000000-0000-4000-8200-000000000099' } }
    await download(collection, [song, alternate])
    expect(downloadedTrack(store.getIndex(), song.id)?.track).toEqual(song)
    expect(downloadedTrack(store.getIndex(), song.id, alternate.album.id)?.track).toEqual(alternate)
    expect(downloadedTrack(store.getIndex(), song.id, 'another-album')).toBeUndefined()
    await store.removeTrack(song)
    expect(downloadedTrack(store.getIndex(), song.id)?.track).toEqual(alternate)
    expect(downloadedTrack(store.getIndex(), song.id, album.id)).toBeUndefined()
  })

  it('saves the audio, metadata and lyrics and reuses a copy shared by collections', async () => {
    const { store, storage, playback, responses, download } = setup()
    await download(collection, [song, nextSong, song])
    await download(single)
    expect(playback).toHaveBeenCalledTimes(2)
    expect(playback).toHaveBeenCalledWith(song.id, { codecs: 'flac', albumId: album.id, download: true, intent: 'download' })
    expect(responses.size).toBe(2)

    const restored = new OfflineDownloadStore('alice', storage)
    await restored.initialize()
    const key = offlineTrackKey(song.id, album.id)
    const item = restored.getIndex().tracks[key]!
    expect(item).toMatchObject({ track: song, bytes: 5, lyrics: lyricsFor(song.id), descriptor: { url: '', fileId: descriptor.fileId } })
    expect(restored.getIndex().groups[downloadKey(collection)]?.keys).toEqual([key, offlineTrackKey(nextSong.id, nextSong.album?.id), key])
    expect(await (await restored.audio(item))?.text()).toBe('music')

    await store.remove(downloadKey(collection))
    expect(responses.size).toBe(1)
    await restored.removeTrack(song)
    expect(responses.size).toBe(0)
    expect(restored.getIndex()).toEqual(emptyDownloads)
  })

  it('keeps complete files when an album download fails and retries the missing songs', async () => {
    const { store, download, fetch, playback, responses } = setup()
    fetch.mockResolvedValueOnce(new Response('cut', { headers: { 'content-type': 'audio/flac' } }))
    await expect(download(collection, [song, nextSong])).rejects.toThrow('One song couldn’t be downloaded')
    expect(responses.size).toBe(1)
    expect(store.getProgress()).toBeNull()
    await download(collection, [song, nextSong])
    expect(playback).toHaveBeenCalledTimes(3)
    expect(responses.size).toBe(2)
  })

  it('reconciles evicted audio while keeping other accounts’ bytes', async () => {
    const { store, download, responses } = setup()
    await download(single)
    const [key] = responses.keys()
    responses.delete(key!)
    responses.set('/.squirmy-offline-audio/alice/abandoned', new Response('orphan'))
    responses.set('/.squirmy-offline-audio/bob/kept', new Response('kept'))
    await store.initialize()
    expect(store.getIndex().tracks).toEqual({})
    expect([...responses.keys()]).toEqual(['/.squirmy-offline-audio/bob/kept'])
  })

  it('resolves a Blob URL without a network request and falls back online after removal', async () => {
    const { store, download } = setup()
    await download(single)
    const remote = vi.fn(async () => descriptor)
    const blobUrl = 'blob:https://squirmy.test/audio'
    const revoke = vi.fn()
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => blobUrl, revokeObjectURL: revoke }))
    const resolver = new OfflinePlayback(store)
    const local = await resolver.resolve(request, remote, true)
    expect(local).toMatchObject({ url: blobUrl, normalization: descriptor.normalization })
    expect(await offlineAudioBlob(blobUrl)?.text()).toBe('music')
    expect(remote).not.toHaveBeenCalled()
    expect((await resolver.resolve(request, remote, false)).url).toBe(blobUrl)

    await store.remove()
    await expect(resolver.resolve(request, remote, true)).rejects.toThrow('This song isn’t downloaded')
    expect(remote).not.toHaveBeenCalled()
    await expect(resolver.resolve(request, remote, false)).resolves.toEqual(descriptor)
    resolver.dispose()
    expect(revoke).toHaveBeenCalledExactlyOnceWith(blobUrl)
    expect(offlineAudioBlob(blobUrl)).toBeUndefined()
  })

  it('throws 403 explicit_blocked when resolving a downloaded explicit track with explicit content off', async () => {
    const { store, download } = setup()
    const explicitTrack = { ...song, explicit: true }
    await download({ kind: 'track', summary: explicitTrack }, [explicitTrack])
    const remote = vi.fn(async () => descriptor)
    const resolver = new OfflinePlayback(store)
    resolver.setExplicitAllowed(false)
    for (const offline of [true, false]) {
      await expect(resolver.resolve(request, remote, offline)).rejects.toSatisfy(
        (error: unknown) => error instanceof ApiError && error.status === 403 && error.code === 'explicit_blocked',
      )
    }
    expect(remote).not.toHaveBeenCalled()
    resolver.dispose()
  })
})
