import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActionError } from '@/api/errors'
import { downloadTrackFile, trackDownloadUrl } from './file-download'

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
})
