import { afterEach, expect, it, vi } from 'vitest'
import { createExternalFetch, normalizeExternalUrl } from '@/auth/external-url'
import { installBridge, saved } from '@/test/desktop'
import { serverArtUrl } from './artwork'
import {
  clearDesktopRuntimeToken, configureDesktopSession, desktopDeviceName, desktopOs, desktopUnauthorized,
  isDesktopMiniWindow, isDesktopRuntime, openExternalUrl, runtimeServerUrl, runtimeSessionToken, runtimeTransportUrl,
} from './desktop'
import { downloadTrackFile } from './file-download'
import { webDevice } from './device'
import { offlineAccount } from './offline-downloads'
import { startSso, takeDesktopSso } from './sso'

const serverUrl = saved.baseUrl
const transportUrl = 'http://127.0.0.1:2345/music'
const onUnauthorized = vi.fn()
afterEach(() => {
  delete window.squirmyDesktop
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('keeps same-origin defaults without the preload bridge', () => {
  configureDesktopSession({ serverUrl, transportUrl, token: 'secret', onUnauthorized })
  expect(isDesktopRuntime()).toBe(false)
  expect(runtimeServerUrl()).toBe('')
  expect(runtimeTransportUrl()).toBe('')
  expect(runtimeSessionToken()).toBeNull()
  expect(webDevice().kind).toBe('web')
  expect(offlineAccount('id')).toBe('id')
})

it.each([['win32', 'Windows'], ['darwin', 'macOS'], ['linux', 'Linux']] as const)('identifies the %s desktop device', (os, label) => {
  installBridge(os)
  expect(desktopOs()).toBe(os)
  expect(isDesktopMiniWindow()).toBe(false)
  expect(desktopDeviceName()).toBe('Squirmy on ' + label)
  expect(webDevice()).toMatchObject({ name: desktopDeviceName(), kind: 'desktop' })
})

it('keeps canonical addresses separate from transport, scopes offline storage and clears credentials', async () => {
  const { bridge } = installBridge()
  configureDesktopSession({ serverUrl, transportUrl, token: 'secret', onUnauthorized })
  expect(runtimeServerUrl()).toBe(serverUrl)
  expect(runtimeTransportUrl()).toBe(transportUrl)
  expect(runtimeSessionToken()).toBe('secret')
  expect(serverArtUrl({ id: 'abc', thumbhash: null, color: null }, 600)).toContain(transportUrl + '/api/v1/art/abc/')
  expect(offlineAccount('id')).toContain(encodeURIComponent(serverUrl))
  await openExternalUrl(serverUrl)
  expect(bridge.openExternal).toHaveBeenCalledWith(serverUrl)
  desktopUnauthorized()
  clearDesktopRuntimeToken()
  desktopUnauthorized()
  expect(onUnauthorized).toHaveBeenCalledOnce()
  expect(runtimeSessionToken()).toBeNull()
  expect(runtimeServerUrl()).toBe(serverUrl)
})

it('uses a server-bound single-use PKCE verifier', async () => {
  const { bridge } = installBridge()
  await startSso('/library', serverUrl)
  const url = new URL(vi.mocked(bridge.openExternal).mock.calls[0][0])
  expect(url.pathname).toBe('/music/api/v1/auth/sso/start')
  expect(url.searchParams.get('client')).toBe('native')
  expect(url.searchParams.get('redirect')).toBe('squirmy://auth/sso')
  expect(takeDesktopSso('https://elsewhere.test')).toBeNull()
  const saved = takeDesktopSso(serverUrl)!
  const actual = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(saved.verifier))
  expect(Buffer.from(actual).toString('base64url')).toBe(url.searchParams.get('challenge'))
  expect(saved.next).toBe('/library')
  expect(takeDesktopSso(serverUrl)).toBeNull()
})

it('resolves LAN external login through the proxy with the address and credentials isolated', async () => {
  const { bridge } = installBridge()
  const base = 'http://192.168.1.10:8096/music'
  expect(normalizeExternalUrl(base, 'emby', 'https://desktop.squirmy.invalid').ok).toBe(true)
  vi.mocked(bridge.servers.resolveTransportUrl).mockResolvedValue(transportUrl)
  const fetch = vi.fn(async () => new Response('ok'))
  vi.stubGlobal('fetch', fetch)
  const request = createExternalFetch(base)
  const init = { method: 'GET', headers: {}, credentials: 'omit' as const }
  await request(base + '/ping', init)
  expect(bridge.servers.resolveTransportUrl).toHaveBeenCalledWith(base, { external: true })
  expect(fetch).toHaveBeenCalledWith(transportUrl + '/ping', expect.objectContaining({ credentials: 'omit', redirect: 'error' }))
  await expect(request('http://example.test/ping', init)).rejects.toThrow('Blocked')
  expect(fetch).toHaveBeenCalledOnce()
})

it('downloads through the authenticated transport and passes only a blob URL to the native save dialog', async () => {
  installBridge()
  configureDesktopSession({ serverUrl, transportUrl, token: 'secret', onUnauthorized })
  const fetch = vi.fn(async () => new Response('audio', { headers: { 'Content-Type': 'audio/flac' } }))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:audio', revokeObjectURL: vi.fn() }))
  const clicked: string[][] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push([this.href, this.download])
  })
  await downloadTrackFile({ id: 'track', title: 'Daylight', artistCredit: 'Amber', album: null })
  expect(fetch).toHaveBeenCalledWith(transportUrl + '/api/v1/tracks/track/download', {
    credentials: 'omit', redirect: 'error', headers: { Authorization: 'Bearer secret' },
  })
  expect(clicked).toEqual([['blob:audio', 'Amber - Daylight.flac']])
  clearDesktopRuntimeToken()
  await expect(downloadTrackFile({ id: 'track', album: null })).rejects.toThrow('Your session ended')
  expect(fetch).toHaveBeenCalledOnce()
})
