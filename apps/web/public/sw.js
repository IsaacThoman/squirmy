/* The build prepends the revision and paths for this version's entire offline shell. */
const shellCache = 'squirmy-shell-' + BUILD_REVISION
const artworkCache = 'squirmy-artwork-v1'
const maxArtworks = 250
const shellPaths = new Set(SHELL_PATHS)

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shellCache)
    // Fingerprinted build assets can reuse what the page just loaded. The HTML and public
    // files can change at the same URL and must come from the current deployment.
    await cache.addAll(SHELL_PATHS.map(path => new Request(path, { cache: path.startsWith('/assets/') ? 'default' : 'reload' })))
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith('squirmy-shell-') && name !== shellCache).map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('Range')) return
  const path = url.pathname
  if (/^\/(?:api|socket\.io|stream|rest)(?:\/|$)/.test(path)) return

  if ((request.destination === 'image' || request.mode === 'navigate') && /^\/art\/[\w-]+\/\d+\.webp$/.test(path)) {
    // This alias only serves public, immutable renditions. API requests pass through above.
    const artwork = (async () => {
      const cache = await caches.open(artworkCache)
      const cached = await cache.match(path)
      if (cached) return { response: cached }
      const response = await fetch('/api/v1' + path, { credentials: 'omit' })
      if (response.ok && response.headers.get('content-type')?.startsWith('image/')) {
        const copy = response.clone()
        const save = (async () => {
          const keys = await cache.keys()
          await Promise.all(keys.slice(0, Math.max(0, keys.length - maxArtworks + 1)).map(key => cache.delete(key)))
          await cache.put(path, copy)
        })()
        return { response, save }
      }
      return { response }
    })()
    // Let the browser receive the artwork while the worker writes its copy for offline use.
    event.respondWith(artwork.then(({ response }) => response))
    event.waitUntil(artwork.then(({ save }) => save).catch(() => {}))
  } else if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(shellCache)
      return await cache.match('/index.html') ?? Response.error()
    }))
  } else if (shellPaths.has(path)) {
    event.respondWith(caches.open(shellCache).then(async cache => await cache.match(path) ?? fetch(request)))
  }
})
