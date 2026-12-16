import { describe, expect, it, vi } from 'vitest'
import { createExternalFetch, createExternalMediaFetch, externalServerLabel, hasQueryCredentials, normalizeExternalUrl } from './external-url'

describe('normalizeExternalUrl', () => {
  it('normalizes trailing slashes and a single trailing /rest for Subsonic while preserving proxy paths', () => {
    expect(normalizeExternalUrl(' https://navidrome.example.com/ ', 'subsonic', 'https://app.example.com')).toEqual({
      ok: true,
      url: 'https://navidrome.example.com',
    })
    expect(normalizeExternalUrl('https://music.example.com/subsonic/rest/', 'subsonic', 'https://app.example.com')).toEqual({
      ok: true,
      url: 'https://music.example.com/subsonic',
    })
    expect(normalizeExternalUrl('https://jellyfin.example.com/jellyfin/rest/', 'jellyfin', 'https://app.example.com')).toEqual({
      ok: true,
      url: 'https://jellyfin.example.com/jellyfin/rest',
    })
  })

  it('rejects empty, malformed, non-HTTP, credentialed, and query/hash URLs', () => {
    expect(normalizeExternalUrl('', 'subsonic')).toMatchObject({ ok: false })
    expect(normalizeExternalUrl('not-a-url', 'subsonic')).toMatchObject({ ok: false })
    expect(normalizeExternalUrl('javascript:alert(1)', 'subsonic')).toMatchObject({ ok: false })
    expect(normalizeExternalUrl('https://user:pass@music.example.com', 'subsonic')).toMatchObject({ ok: false })
    expect(normalizeExternalUrl('https://music.example.com?apiKey=secret', 'subsonic')).toMatchObject({ ok: false })
    expect(normalizeExternalUrl('https://music.example.com#section', 'jellyfin')).toMatchObject({ ok: false })
  })

  it('blocks mixed-content HTTP servers on HTTPS pages except loopback hosts', () => {
    expect(normalizeExternalUrl('http://192.168.1.50:4533', 'subsonic', 'https://app.example.com')).toMatchObject({
      ok: false,
      error: expect.stringContaining('https://'),
    })
    expect(normalizeExternalUrl('http://localhost:4533', 'subsonic', 'https://app.example.com')).toEqual({
      ok: true,
      url: 'http://localhost:4533',
    })
    expect(normalizeExternalUrl('http://127.0.0.1:8096', 'jellyfin', 'https://app.example.com')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8096',
    })
    expect(normalizeExternalUrl('http://192.168.1.50:4533', 'subsonic', 'http://localhost:5173')).toEqual({
      ok: true,
      url: 'http://192.168.1.50:4533',
    })
  })
})

describe('createExternalFetch and createExternalMediaFetch', () => {
  it('omits credentials and allows same-origin requests', async () => {
    const baseFetch = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'audio/flac' } }))
    const apiFetch = createExternalFetch('https://music.example.com/subsonic', baseFetch)
    const response = await apiFetch('https://music.example.com/subsonic/rest/ping', { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit' })
    expect(response.ok).toBe(true)
    expect(await response.text()).toBe('{"ok":true}')
    expect(baseFetch).toHaveBeenCalledWith(
      'https://music.example.com/subsonic/rest/ping',
      expect.objectContaining({ credentials: 'omit', method: 'GET', cache: 'no-store', referrerPolicy: 'no-referrer' }),
    )

    const mediaFetch = createExternalMediaFetch('https://music.example.com/subsonic', baseFetch)
    const mediaResponse = await mediaFetch('https://music.example.com/subsonic/rest/download?id=1')
    expect(mediaResponse.headers.get('content-type')).toBe('audio/flac')
    expect(await mediaResponse.text()).toBe('{"ok":true}')
  })

  it('blocks cross-origin requests, HTTPS downgrades, and cross-origin redirects', async () => {
    const baseFetch = vi.fn(async () => new Response('ok', { status: 200 }))
    const apiFetch = createExternalFetch('https://music.example.com', baseFetch)

    await expect(apiFetch('https://evil.example.com/steal', { method: 'GET', headers: {}, credentials: 'omit' })).rejects.toThrow('outside the configured server origin')
    await expect(apiFetch('http://music.example.com/rest/ping', { method: 'GET', headers: {}, credentials: 'omit' })).rejects.toThrow('outside the configured server origin')
    expect(baseFetch).not.toHaveBeenCalled()

    const redirected = new Response('ok', { status: 200 })
    Object.defineProperty(redirected, 'redirected', { value: true })
    Object.defineProperty(redirected, 'url', { value: 'https://evil.example.com/capture' })
    const redirectFetch = createExternalFetch('https://music.example.com', vi.fn(async () => redirected))
    await expect(redirectFetch('https://music.example.com/rest/ping', { method: 'GET', headers: {}, credentials: 'omit' })).rejects.toThrow('Blocked redirect')
  })
})

describe('hasQueryCredentials and labels', () => {
  it('detects query-credentialed Subsonic URLs while allowing token-free URLs', () => {
    expect(hasQueryCredentials('https://music.example.com/rest/getCoverArt?id=1&t=abc&s=salt')).toBe(true)
    expect(hasQueryCredentials('https://music.example.com/rest/getCoverArt?id=1&apiKey=secret')).toBe(true)
    expect(hasQueryCredentials('https://music.example.com/rest/getCoverArt?id=1&p=enc:1234')).toBe(true)
    expect(hasQueryCredentials('https://jellyfin.example.com/Items/42/Images/Primary?maxWidth=600')).toBe(false)
    expect(hasQueryCredentials('/art/abc/300')).toBe(false)
  })

  it('formats human labels for external server kinds', () => {
    expect(externalServerLabel('subsonic')).toBe('OpenSubsonic')
    expect(externalServerLabel('jellyfin')).toBe('Jellyfin')
    expect(externalServerLabel('plex')).toBe('Plex')
    expect(externalServerLabel('emby')).toBe('Emby')
  })

  it.each(['X-Plex-Token', 'x-plex-token', 'X%2DPlex%2DToken', 'api_key', 'X-Emby-Token'])('keeps %s out of media controls', key => {
    expect(hasQueryCredentials(`https://music.example.com/picture?width=300&${key}=secret`)).toBe(true)
  })
})
