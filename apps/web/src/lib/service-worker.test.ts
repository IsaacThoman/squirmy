import { describe, expect, it, vi } from 'vitest'
import { registerServiceWorker } from './service-worker'

describe('service worker registration', () => {
  it('registers the root worker only for production', async () => {
    const register = vi.fn(async () => ({ scope: '/' })) as unknown as ServiceWorkerContainer['register']
    const workers = { register } as ServiceWorkerContainer
    await expect(registerServiceWorker(false, workers)).resolves.toBeUndefined()
    expect(register).not.toHaveBeenCalled()
    await expect(registerServiceWorker(true, workers)).resolves.toEqual({ scope: '/' })
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js')
  })

  it('allows the app to start when service workers are unsupported or denied', async () => {
    await expect(registerServiceWorker(true)).resolves.toBeUndefined()
    const register = vi.fn().mockRejectedValue(new DOMException('Storage denied', 'SecurityError'))
    await expect(registerServiceWorker(true, { register } as unknown as ServiceWorkerContainer)).resolves.toBeUndefined()
  })
})
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const origin = 'https://squirmy.test'

function worker(
  shells: Record<string, Record<string, Response>>,
  artwork: Record<string, Response> = {},
  network?: (input: unknown) => Promise<Response>,
) {
  const storage: Record<string, Record<string, Response>> = { ...shells, 'squirmy-artwork-v1': artwork }
  const pathOf = (key: string | Request) => new URL(typeof key === 'string' ? key : key.url, origin).pathname
  const open = async (name: string) => ({
    match: async (key: string | Request) => storage[name]?.[pathOf(key)],
    put: async (key: string | Request, value: Response) => {
      storage[name] ??= {}
      storage[name]![pathOf(key)] = value
    },
    keys: async () => Object.keys(storage[name] ?? {}).map(path => new Request(origin + path)),
  })
  const fetch = vi.fn(network ?? (async (_path: unknown) => { throw new TypeError('Offline') }))
  const handlers = new Map<string, (event: unknown) => void>()
  const pending: Promise<unknown>[] = []
  runInNewContext(readFileSync('public/sw.js', 'utf8'), {
    BUILD_REVISION: 'old',
    SHELL_PATHS: ['/index.html', '/assets/old.js'],
    URL, Request, Response, fetch,
    caches: {
      open,
      keys: async () => Object.keys(storage),
      match: async (path: string, { cacheName }: { cacheName: string }) => (await open(cacheName)).match(path),
    },
    self: {
      location: { origin },
      addEventListener: (event: string, handler: (event: unknown) => void) => handlers.set(event, handler),
    },
  })
  return {
    fetch,
    flush: () => Promise.all(pending),
    request(path: string, destination = 'script') {
      let response: Promise<Response> | undefined
      handlers.get('fetch')!({
        request: { url: origin + path, method: 'GET', headers: new Headers(), destination },
        respondWith: (work: Promise<Response>) => { response = work },
        waitUntil: (work: Promise<unknown>) => { pending.push(work) },
      })
      return response
    },
  }
}

describe('offline worker fetches', () => {
  it('serves the exact chunk from a waiting worker’s precache', async () => {
    const newChunk = new Response('new chunk')
    const old = worker({
      'squirmy-shell-old': { '/assets/old.js': new Response('old chunk') },
      'squirmy-shell-new': { '/assets/new.js': newChunk },
    })
    await expect(old.request('/assets/new.js')).resolves.toBe(newChunk)
    expect(old.fetch).not.toHaveBeenCalled()
    await expect(old.request('/assets/uncached.js')).rejects.toThrow('Offline')
  })

  it('lazily caches fingerprinted /assets/ chunks on first fetch and serves subsequent requests from cache', async () => {
    const lazy = worker({ 'squirmy-shell-old': {} }, {}, async () => new Response('lazy chunk', { status: 200 }))
    const first = await lazy.request('/assets/lazy-chunk.js')
    await lazy.flush()
    expect(await first?.text()).toBe('lazy chunk')
    expect(lazy.fetch).toHaveBeenCalledTimes(1)

    const second = await lazy.request('/assets/lazy-chunk.js')
    expect(await second?.text()).toBe('lazy chunk')
    expect(lazy.fetch).toHaveBeenCalledTimes(1)
  })

  it('uses a cached rendition for the same artwork when the smaller one cannot load offline', async () => {
    const cover = new Response('cover')
    const old = worker({}, { '/art/sample/600.webp': cover, '/art/sample-other/1200.webp': new Response('different cover') })
    await expect(old.request('/art/sample/96.webp', 'image')).resolves.toBe(cover)
    await expect(old.request('/art/sample/300.webp', 'image')).resolves.toBe(cover)
    expect(old.fetch).toHaveBeenCalledWith('/api/v1/art/sample/96.webp', { credentials: 'omit' })
    await expect(old.request('/art/missing/96.webp', 'image')).rejects.toThrow('Offline')
  })
})
