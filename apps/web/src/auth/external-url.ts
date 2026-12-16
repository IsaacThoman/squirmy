import type { ExternalKind, FetchLike } from '@squirmy/client-core'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export type NormalizedUrl = { ok: true; url: string } | { ok: false; error: string }

/**
 * Validates and normalizes a user-entered external music server address.
 * Preserves reverse proxy base paths, strips a trailing `/rest` once for Subsonic,
 * rejects embedded credentials, and warns about mixed content on HTTPS origins.
 */
export function normalizeExternalUrl(
  raw: string,
  kind: ExternalKind,
  pageOrigin = typeof window !== 'undefined' ? window.location.origin : '',
): NormalizedUrl {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: 'Enter the server address.' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: 'Enter a full http:// or https:// address.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Server address must start with http:// or https://.' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Enter credentials in the sign-in fields, not in the address.' }
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Remove query parameters and fragments from the server address.' }
  }
  if (pageOrigin.startsWith('https:') && parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: 'This page uses HTTPS, so your music server must also use https://.' }
  }
  let pathname = parsed.pathname.replace(/\/+$/, '')
  if (kind === 'subsonic') pathname = pathname.replace(/\/rest$/i, '')
  return { ok: true, url: `${parsed.origin}${pathname}` }
}

/**
 * Direct CORS fetch bound to one external server origin, returning the full Response for audio
 * downloads and file saves. Never sends browser cookies, refuses cross-origin requests or
 * redirects, and never downgrades HTTPS to HTTP.
 */
export function createExternalMediaFetch(
  baseUrl: string,
  baseFetch?: typeof fetch,
): (url: string, init?: RequestInit) => Promise<Response> {
  const expected = new URL(baseUrl)
  const expectedHttps = expected.protocol === 'https:'
  return async (url, init) => {
    const target = new URL(url)
    if (target.origin !== expected.origin || (expectedHttps && target.protocol !== 'https:')) {
      throw new Error('Blocked request outside the configured server origin.')
    }
    const doFetch = baseFetch ?? globalThis.fetch
    const response = await doFetch(url, {
      ...init,
      credentials: 'omit',
      // A 307 or 308 can forward the sign-in body. Refuse it before the browser
      // sends another request, even if the caller supplied a redirect policy.
      redirect: 'error',
    })
    if (response.redirected && response.url) {
      const landed = new URL(response.url)
      if (landed.origin !== expected.origin || (expectedHttps && landed.protocol !== 'https:')) {
        throw new Error('Blocked redirect outside the configured server origin.')
      }
    }
    return response
  }
}

/**
 * Direct CORS `FetchLike` bound to one external server origin for `@squirmy/client-core`.
 */
export function createExternalFetch(baseUrl: string, baseFetch?: typeof fetch): FetchLike {
  const mediaFetch = createExternalMediaFetch(baseUrl, baseFetch)
  return async (url, init) => {
    const response = await mediaFetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: init.signal as AbortSignal | undefined,
    })
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      text: () => response.text(),
    }
  }
}

/** True when a URL carries auth credentials in its query string (Subsonic salted token or API key). */
export function hasQueryCredentials(url: string): boolean {
  try {
    const params = new URL(url, 'https://invalid.local').searchParams
    for (const key of params.keys()) {
      const lower = key.toLowerCase()
      if (lower === 'apikey' || lower === 'p') return true
    }
    return params.has('t') && params.has('s')
  } catch {
    return false
  }
}

export function externalServerLabel(kind: ExternalKind): string {
  return kind === 'subsonic' ? 'OpenSubsonic' : 'Jellyfin'
}
