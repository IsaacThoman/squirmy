import type { ApiClient } from '@squirmy/client-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActionError } from '@/api/errors'
import { downloadExternalTrackFile, downloadTrackFile, trackDownloadUrl } from './file-download'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('file download helper', () => {
  it('builds the download URL with optional album context', () => {
    expect(trackDownloadUrl({ id: 'track-1', album: null })).toBe('/api/v1/tracks/track-1/download')
    expect(trackDownloadUrl({ id: 'track-1', album: { id: 'album-1', title: 'Blue Hour', artwork: null } })).toBe('/api/v1/tracks/track-1/download?albumId=album-1')
  })

  it('verifies with HEAD and triggers an attachment download link', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const clicked: { href: string; download: string | null }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute('href') ?? '', download: this.getAttribute('download') })
    })

    await downloadTrackFile({ id: 'track-1', album: { id: 'album-1', title: 'Blue Hour', artwork: null } })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/tracks/track-1/download?albumId=album-1', { method: 'HEAD', credentials: 'same-origin' })
    expect(clicked).toEqual([{ href: '/api/v1/tracks/track-1/download?albumId=album-1', download: '' }])
  })

  it('surfaces clear ActionError messages when the server refuses or cannot be reached', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })))
    await expect(downloadTrackFile({ id: 'track-1', album: null })).rejects.toThrow(new ActionError('File downloads are not allowed for this account.'))

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
    await expect(downloadTrackFile({ id: 'track-1', album: null })).rejects.toThrow(new ActionError('This file is not available on the server.'))

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(downloadTrackFile({ id: 'track-1', album: null })).rejects.toThrow(new ActionError('Can’t reach the server. Check your connection and try again.'))

    expect(click).not.toHaveBeenCalled()
  })

  it('downloads external server files via a temporary Blob URL without putting credentials in anchor hrefs', async () => {
    const api = {
      streaming: {
        playback: vi.fn(async () => ({
          trackId: 'track-1',
          albumId: 'album-1',
          fileId: 'track-1',
          url: 'https://music.example.com/rest/download?id=1&apiKey=secret-token',
          expiresAt: '2026-12-01T00:00:00Z',
          profile: 'original',
          transcoded: false,
          mime: 'audio/flac',
          codec: 'flac',
          lossless: true,
          bitrate: null,
          sampleRate: null,
          bitDepth: null,
          durationMs: 120000,
          bytes: 5,
          normalization: null,
          source: null,
          transcodeReason: null,
          timing: null,
        })),
      },
    } as unknown as ApiClient
    const fetchImpl = vi.fn(async () => new Response('audio', {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
    }))
    const createObjectURL = vi.fn(() => 'blob:https://squirmy.test/file-1')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }))
    const clicked: { href: string; download: string | null }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute('href') ?? '', download: this.getAttribute('download') })
    })

    await downloadExternalTrackFile(
      api,
      { id: 'track-1', album: { id: 'album-1', title: 'Blue Hour', artwork: null }, title: 'Night Swimming', artistCredit: 'Mira Vale' },
      fetchImpl,
    )

    expect(api.streaming.playback).toHaveBeenCalledWith('track-1', { albumId: 'album-1', download: true, intent: 'download' })
    expect(fetchImpl).toHaveBeenCalledWith('https://music.example.com/rest/download?id=1&apiKey=secret-token')
    expect(clicked).toEqual([{ href: 'blob:https://squirmy.test/file-1', download: 'Mira Vale - Night Swimming.flac' }])
    expect(clicked[0]!.href).not.toContain('secret-token')
  })
  it('requests the original Jellyfin attachment when browser playback would transcode it', async () => {
    const downloadFile = vi.fn(async () => ({
      url: 'https://music.example.com/Items/42/Download?ApiKey=secret', mime: 'audio/x-ms-wma', bytes: 5,
    }))
    const playback = vi.fn()
    const api = { streaming: { playback }, external: { downloadFile } } as unknown as ApiClient
    const fetch = vi.fn(async () => new Response('audio', { headers: { 'content-type': 'audio/x-ms-wma' } }))
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await downloadExternalTrackFile(api, { id: '42', title: 'Quiet', artistCredit: 'Fire', album: null }, fetch)
    expect(downloadFile).toHaveBeenCalledWith('42')
    expect(playback).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledWith('https://music.example.com/Items/42/Download?ApiKey=secret')
    expect(click.mock.instances[0]).toMatchObject({ download: 'Fire - Quiet.wma', href: 'blob:test' })
  })

  it.each([
    [200, 'application/json', '{}'],
    [200, 'text/html', '<html>Sign in</html>'],
    [206, 'audio/flac', 'audio'],
    [200, 'audio/flac', 'cut'],
  ] as const)('rejects %s %s when it is not a complete audio file', async (status, mime, content) => {
    const api = { streaming: { playback: async () => ({ url: 'https://music.example.com/song', mime: 'audio/flac', bytes: 5 }) } } as unknown as ApiClient
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await expect(downloadExternalTrackFile(api, { id: '1', album: null, title: 'Title', artistCredit: 'Artist' },
      async () => new Response(content, { status, headers: { 'content-type': mime } }))).rejects.toThrow(ActionError)
    expect(click).not.toHaveBeenCalled()
  })
})
