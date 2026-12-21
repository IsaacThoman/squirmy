import { EventEmitter } from 'node:events'
import type os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopDiscoverySnapshot } from './globals'
import {
  type BonjourLike,
  type BrowserLike,
  MAX_BONJOUR_ENTRIES,
  probeSquirmyServer,
  ServerDiscovery,
  type ServiceLike,
} from './discovery'

function jsonResponse(body: unknown, init?: ResponseInit & { url?: string }): Response {
  const response = new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  if (init?.url) {
    Object.defineProperty(response, 'url', { value: init.url, configurable: true })
  }
  return response
}

class FakeBrowser extends EventEmitter implements BrowserLike {
  stopped = false
  stop(): void {
    this.stopped = true
  }
}

describe('probeSquirmyServer', () => {
  it('validates a Squirmy Server setup status response and preserves proxy paths', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toBe('https://music.example.com/squirmy/api/v1/setup/status')
      return jsonResponse(
        { needsSetup: false, serverName: 'Home Music', version: '1.2.0' },
        { url },
      )
    }) as unknown as typeof fetch

    const result = await probeSquirmyServer('music.example.com/squirmy/', { fetchImpl })
    expect(result).toEqual({
      ok: true,
      baseUrl: 'https://music.example.com/squirmy',
      serverName: 'Home Music',
      version: '1.2.0',
      needsSetup: false,
    })
  })

  it('falls back to HTTP for bare private LAN addresses when HTTPS is unreachable', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('https://')) throw new TypeError('connect ECONNREFUSED')
      return jsonResponse(
        { needsSetup: true, serverName: 'Studio', version: '1.0.0' },
        { url },
      )
    }) as unknown as typeof fetch

    const result = await probeSquirmyServer('192.168.1.10:4747', { fetchImpl })
    expect(result).toEqual({
      ok: true,
      baseUrl: 'http://192.168.1.10:4747',
      serverName: 'Studio',
      version: '1.0.0',
      needsSetup: true,
    })
  })

  it('flags redirect host changes and refuses HTTPS-to-HTTP downgrades', async () => {
    const redirectFetch = vi.fn(async () => jsonResponse(
      { needsSetup: false, serverName: 'Moved', version: '1.3.0' },
      { url: 'https://new.example.com/api/v1/setup/status' },
    )) as unknown as typeof fetch

    const changed = await probeSquirmyServer('https://old.example.com', { fetchImpl: redirectFetch })
    expect(changed).toEqual({
      ok: true,
      baseUrl: 'https://new.example.com',
      serverName: 'Moved',
      version: '1.3.0',
      needsSetup: false,
      hostChanged: true,
      originalHost: 'old.example.com',
    })

    const downgradeFetch = vi.fn(async () => jsonResponse(
      { needsSetup: false, serverName: 'Downgraded', version: '1.3.0' },
      { url: 'http://192.168.1.10:4747/api/v1/setup/status' },
    )) as unknown as typeof fetch

    const downgraded = await probeSquirmyServer('https://192.168.1.10:4747', { fetchImpl: downgradeFetch })
    expect(downgraded.ok).toBe(false)
    if (!downgraded.ok) expect(downgraded.code).toBe('public_http')

    // A bare public host redirecting HTTPS -> private HTTP must also be refused.
    const barePublicDowngrade = await probeSquirmyServer('public.example.com', {
      fetchImpl: vi.fn(async () => jsonResponse(
        { needsSetup: false, serverName: 'Local SSRF', version: '1.3.0' },
        { url: 'http://127.0.0.1:4747/api/v1/setup/status' },
      )) as unknown as typeof fetch,
    })
    expect(barePublicDowngrade.ok).toBe(false)
    if (!barePublicDowngrade.ok) expect(barePublicDowngrade.code).toBe('public_http')
  })

  it('rejects 3xx responses and uses redirect: manual when allowRedirects is false', async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual')
      return new Response(null, { status: 302, headers: { Location: 'https://evil.example/api/v1/setup/status' } })
    }) as unknown as typeof fetch

    const result = await probeSquirmyServer('http://192.168.1.10:4747', {
      fetchImpl,
      allowRedirects: false,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('not_squirmy')
  })

  it('classifies invalid URLs, public HTTP, certificate errors, 503, non-Squirmy, and unreachable hosts', async () => {
    const invalid = await probeSquirmyServer('not a valid url')
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.code).toBe('invalid_url')

    const publicHttp = await probeSquirmyServer('http://music.example.com')
    expect(publicHttp.ok).toBe(false)
    if (!publicHttp.ok) expect(publicHttp.code).toBe('public_http')

    const certErr = Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
    const cert = await probeSquirmyServer('https://selfsigned.example.com', {
      fetchImpl: vi.fn(async () => { throw new TypeError('fetch failed', { cause: certErr }) }) as unknown as typeof fetch,
    })
    expect(cert.ok).toBe(false)
    if (!cert.ok) expect(cert.code).toBe('certificate')

    const unavailable = await probeSquirmyServer('https://busy.example.com', {
      fetchImpl: vi.fn(async () => new Response('down', { status: 503 })) as unknown as typeof fetch,
    })
    expect(unavailable.ok).toBe(false)
    if (!unavailable.ok) expect(unavailable.code).toBe('service_unavailable')

    const wrongServer = await probeSquirmyServer('https://other.example.com', {
      fetchImpl: vi.fn(async () => jsonResponse({ hello: 'world' })) as unknown as typeof fetch,
    })
    expect(wrongServer.ok).toBe(false)
    if (!wrongServer.ok) expect(wrongServer.code).toBe('not_squirmy')

    const unreachable = await probeSquirmyServer('https://down.example.com', {
      fetchImpl: vi.fn(async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch,
    })
    expect(unreachable.ok).toBe(false)
    if (!unreachable.ok) expect(unreachable.code).toBe('unreachable')
  })
})

describe('ServerDiscovery', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('probes local loopback and Bonjour in parallel, merges same-machine aliases, and preserves distinct servers with identical names', async () => {
    vi.useFakeTimers()
    const browser = new FakeBrowser()
    const mdns = new EventEmitter()
    let destroyed = false
    const snapshots: DesktopDiscoverySnapshot[] = []

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('http://127.0.0.1:4747')) {
        return jsonResponse({ needsSetup: false, serverName: 'Studio', version: '1.0.0' }, { url })
      }
      if (url.startsWith('http://my-mac.local:4747')) {
        return jsonResponse({ needsSetup: false, serverName: 'Studio', version: '1.0.0' }, { url })
      }
      if (url.startsWith('http://nas-a.local:4747')) {
        return jsonResponse({ needsSetup: false, serverName: 'Living Room', version: '1.1.0' }, { url })
      }
      if (url.startsWith('http://nas-b.local:4747')) {
        return jsonResponse({ needsSetup: false, serverName: 'Living Room', version: '1.2.0' }, { url })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const discovery = new ServerDiscovery({
      fetchImpl,
      searchingWindowMs: 5_000,
      getHostname: () => 'my-mac.local',
      getNetworkInterfaces: () => ({
        en0: [{ address: '192.168.1.50', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '192.168.1.50/24' }],
      }) as NodeJS.Dict<os.NetworkInterfaceInfo[]>,
      createBonjour: (): BonjourLike => ({
        find: () => browser,
        destroy: () => { destroyed = true },
        server: { mdns },
      }),
      onChanged: (snapshot) => snapshots.push(snapshot),
    })

    const initial = await discovery.start()
    expect(initial.searching).toBe(true)

    // Emit same-machine alias, two distinct LAN servers sharing a display name, and one non-Squirmy service.
    browser.emit('up', { name: 'Studio (my-mac:4747)', host: 'my-mac.local', port: 4747, addresses: ['192.168.1.50'] } satisfies ServiceLike)
    browser.emit('up', { name: 'Living Room (nas-b:4747)', host: 'nas-b.local', port: 4747, addresses: ['192.168.1.61'] } satisfies ServiceLike)
    browser.emit('up', { name: 'Living Room (nas-a:4747)', host: 'nas-a.local', port: 4747, addresses: ['192.168.1.60'] } satisfies ServiceLike)
    browser.emit('up', { name: 'Fake', host: 'fake.local', port: 9999 } satisfies ServiceLike)

    await vi.waitFor(() => {
      expect(discovery.getSnapshot().servers).toHaveLength(3)
    })

    const settled = discovery.getSnapshot()
    expect(settled.servers.map((server) => ({ baseUrl: server.baseUrl, local: server.local, name: server.name }))).toEqual([
      { baseUrl: 'http://127.0.0.1:4747', local: true, name: 'Studio' },
      { baseUrl: 'http://nas-a.local:4747', local: false, name: 'Living Room' },
      { baseUrl: 'http://nas-b.local:4747', local: false, name: 'Living Room' },
    ])

    // Searching flag clears after 5s while Bonjour keeps listening.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(discovery.getSnapshot().searching).toBe(false)
    expect(browser.stopped).toBe(false)

    // Service removal removes it live.
    browser.emit('down', { name: 'Living Room (nas-a:4747)', host: 'nas-a.local', port: 4747 } satisfies ServiceLike)
    expect(discovery.getSnapshot().servers.map((server) => server.baseUrl)).toEqual([
      'http://127.0.0.1:4747',
      'http://nas-b.local:4747',
    ])

    discovery.stop()
    expect(browser.stopped).toBe(true)
    expect(destroyed).toBe(true)
    expect(snapshots.length).toBeGreaterThan(0)
  })

  it('reports permissionDenied without crashing when mDNS returns EACCES/EPERM', async () => {
    const browser = new FakeBrowser()
    const mdns = new EventEmitter()
    let onErrorCb: ((error: unknown) => void) | undefined

    const discovery = new ServerDiscovery({
      fetchImpl: vi.fn(async () => { throw new Error('offline') }) as unknown as typeof fetch,
      createBonjour: (onError): BonjourLike => {
        onErrorCb = onError
        return {
          find: () => browser,
          destroy: () => undefined,
          server: { mdns },
        }
      },
    })

    await discovery.start()
    onErrorCb?.(Object.assign(new Error('bind EPERM'), { code: 'EPERM' }))
    expect(discovery.getSnapshot().permissionDenied).toBe(true)

    mdns.emit('error', Object.assign(new Error('bind EACCES'), { code: 'EACCES' }))
    expect(discovery.getSnapshot().permissionDenied).toBe(true)

    discovery.stop()
  })

  it('blocks mDNS redirects, public hosts, loopback spoofing, falls back to private IPv4, and caps Bonjour entries', async () => {
    const browser = new FakeBrowser()
    const mdns = new EventEmitter()

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('http://127.0.0.1:4747')) throw new TypeError('not running')
      expect(init?.redirect).toBe('manual')
      if (url.startsWith('http://redirecting.local:4747')) {
        return new Response(null, { status: 302, headers: { Location: 'https://phish.example/api/v1/setup/status' } })
      }
      if (url.startsWith('http://spoof-loopback.local:4747')) {
        return jsonResponse(
          { needsSetup: false, serverName: 'Spoofed', version: '1.0.0' },
          { url: 'http://127.0.0.1:4747/api/v1/setup/status' },
        )
      }
      if (url.startsWith('http://192.168.1.99:4747')) {
        return jsonResponse({ needsSetup: false, serverName: 'Fallback IP', version: '1.0.0' }, { url })
      }
      const floodMatch = /^http:\/\/flood-(\d+)\.local:4747/.exec(url)
      if (floodMatch) {
        return jsonResponse({ needsSetup: false, serverName: `Node ${floodMatch[1]}`, version: '1.0.0' }, { url })
      }
      return new Response('nope', { status: 404 })
    }) as unknown as typeof fetch

    const discovery = new ServerDiscovery({
      fetchImpl,
      createBonjour: (): BonjourLike => ({
        find: () => browser,
        destroy: () => undefined,
        server: { mdns },
      }),
    })

    await discovery.start()

    // Rejected advertisements: public host, 302 redirect, and non-loopback host resolving to loopback.
    browser.emit('up', { name: 'Phish', host: 'phish.example.com', port: 4747 } satisfies ServiceLike)
    browser.emit('up', { name: 'Redirect', host: 'redirecting.local', port: 4747 } satisfies ServiceLike)
    browser.emit('up', { name: 'LoopbackSpoof', host: 'spoof-loopback.local', port: 4747 } satisfies ServiceLike)
    // Invalid/public service.host falls back to private IPv4 in service.addresses.
    browser.emit('up', { name: 'BadHost', host: 'not valid host!!', port: 4747, addresses: ['192.168.1.99'] } satisfies ServiceLike)

    await vi.waitFor(() => {
      expect(discovery.getSnapshot().servers.map((server) => server.baseUrl)).toEqual(['http://192.168.1.99:4747'])
    })

    // Flood beyond MAX_BONJOUR_ENTRIES is bounded.
    for (let index = 0; index < MAX_BONJOUR_ENTRIES + 10; index += 1) {
      browser.emit('up', { name: `Flood ${index}`, host: `flood-${index}.local`, port: 4747 } satisfies ServiceLike)
    }
    await vi.waitFor(() => {
      expect(discovery.getSnapshot().servers).toHaveLength(MAX_BONJOUR_ENTRIES)
    })

    discovery.stop()
  })
})
