import { desktopBridge, isDesktopRuntime, type SquirmyDesktopApi } from '@/lib/desktop'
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
  if (!isDesktopRuntime() && pageOrigin.startsWith('https:') && parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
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
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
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
export function createExternalFetch(baseUrl: string, baseFetch?: typeof fetch, transportUrl?: string): FetchLike {
  const bridge = desktopBridge()
  const mediaFetch = createExternalMediaFetch(baseUrl, baseFetch ?? (bridge ? desktopFetch(baseUrl, bridge, transportUrl) : undefined))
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

/** Check both full artwork URLs and opaque server IDs with query suffixes. */
export function hasQueryCredentials(url: string): boolean {
  if (!/[?&]/.test(url)) return false
  // Read parameter names even after a second question mark in a server-provided path.
  const params = new URLSearchParams(url.replace(/\?/g, '&'))
  for (const key of params.keys()) {
    if (/^(?:api_?key|access_?token|x-(?:plex|emby)-token|token|p|sig)$/i.test(key)) return true
  }
  return params.has('t') && params.has('s')
}

export function externalServerLabel(kind: ExternalKind): string {
  return { subsonic: 'OpenSubsonic', jellyfin: 'Jellyfin', plex: 'Plex', emby: 'Emby' }[kind]
}

/** Login and Plex discovery still address the canonical host. Identity and opaque
 * IDs must stay stable even when the loopback port changes after a restart. */
export function externalMediaUrl(url: string, base: string, transport: string) {
  if (!url) return ''
  if (!url.startsWith(base + '/')) throw new Error('Invalid server path')
  return transport + url.slice(base.length)
}

function desktopFetch(base: string, bridge: SquirmyDesktopApi, resolved?: string): typeof fetch {
  let transport: Promise<string> | undefined
  return async (input, init) => {
    transport ??= resolved ? Promise.resolve(resolved) : bridge.servers.resolveTransportUrl(base, { external: true })
    return fetch(externalMediaUrl(String(input), base, await transport), init)
  }
}
