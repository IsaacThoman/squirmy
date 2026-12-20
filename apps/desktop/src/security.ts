export const DESKTOP_ORIGIN = 'https://desktop.squirmy.invalid'

export const RENDERER_CSP =
  "default-src 'self'; "
  + "script-src 'self'; "
  + "style-src 'self' 'unsafe-inline'; "
  + "img-src 'self' data: blob: https: http://127.0.0.1:* http://localhost:* http://[::1]:*; "
  + "media-src 'self' blob: https: http://127.0.0.1:* http://localhost:* http://[::1]:*; "
  + "connect-src 'self' https: wss: http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:* http://[::1]:* ws://[::1]:*; "
  + "worker-src 'self' blob:; "
  + "font-src 'self' data:; "
  + "object-src 'none'; "
  + "base-uri 'none'; "
  + "frame-src 'none'; "
  + "form-action 'self' https:"

const SCHEME_WITH_AUTHORITY = /^([a-z][a-z0-9+.-]*):\/\//i
const NON_AUTHORITY_SCHEME = /^([a-z][a-z0-9+.-]*):(?!\d+(?:\/|$))/i
const AUTHORITY_PATTERN = /^(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.?)(?::(\d{1,5}))?$/i
const PROTOCOL_ENTITY_HOSTS = new Set(['album', 'artist', 'playlist', 'track', 'mix'])
const PROTOCOL_SIMPLE_HOSTS = new Set(['settings', 'pair', 'connect'])

export type NormalizedServerUrl =
  | {
      ok: true
      candidates: string[]
      canonical: string
      explicitScheme: boolean
      host: string
      isPrivate: boolean
      isLoopback: boolean
    }
  | {
      ok: false
      code: 'invalid_url' | 'public_http'
      host?: string
      message: string
    }

function stripHostWrapper(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (!Number.isInteger(value) || value < 0 || value > 255) return null
    octets.push(value)
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!]
}

function embeddedIpv4(host: string): [number, number, number, number] | null {
  const match = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host)
  if (match) return parseIpv4Octets(match[1]!)
  const hexMatch = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (!hexMatch) return null
  const high = parseInt(hexMatch[1]!, 16)
  const low = parseInt(hexMatch[2]!, 16)
  return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff]
}

export function isLoopbackHost(hostname: string): boolean {
  const host = stripHostWrapper(hostname)
  if (!host) return false
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true
  const ipv4 = parseIpv4Octets(host) ?? embeddedIpv4(host)
  return ipv4 !== null && ipv4[0] === 127
}

/** Exact loopback hostnames allowed directly by RENDERER_CSP without going through the loopback proxy. */
export function isCspLoopbackHost(hostname: string): boolean {
  const host = stripHostWrapper(hostname)
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}

export function isPrivateOrLocalHost(hostname: string): boolean {
  const host = stripHostWrapper(hostname)
  if (!host) return false
  if (isLoopbackHost(host)) return true

  if (
    host.endsWith('.local')
    || host.endsWith('.lan')
    || host.endsWith('.home')
    || host.endsWith('.home.arpa')
    || host.endsWith('.internal')
  ) {
    return true
  }

  // Unique local (fc00::/7) and link-local (fe80::/10) IPv6 ranges.
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) {
    return true
  }

  const ipv4 = parseIpv4Octets(host) ?? embeddedIpv4(host)
  if (!ipv4) return false
  const [a, b] = ipv4
  return (
    a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
    || (a === 100 && b >= 64 && b <= 127)
  )
}

export function normalizeServerUrl(
  raw: string,
  options?: { allowPublicHttp?: boolean },
): NormalizedServerUrl {
  const invalid: NormalizedServerUrl = {
    ok: false,
    code: 'invalid_url',
    message: 'Enter a server address such as music.example.com.',
  }
  const trimmed = raw.trim()
  if (!trimmed) return invalid

  let explicitScheme: 'http' | 'https' | null = null
  let rest = trimmed

  const schemeMatch = SCHEME_WITH_AUTHORITY.exec(rest)
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase()
    if (scheme !== 'http' && scheme !== 'https') return invalid
    explicitScheme = scheme
    rest = rest.slice(schemeMatch[0].length)
  } else if (!rest.startsWith('[') && NON_AUTHORITY_SCHEME.test(rest)) {
    return invalid
  }

  rest = rest.replace(/[?#].*$/, '')
  if (!rest) return invalid

  const slashIndex = rest.indexOf('/')
  const authority = slashIndex < 0 ? rest : rest.slice(0, slashIndex)
  if (!authority || authority.includes('@') || /\s/.test(authority)) return invalid

  const authorityMatch = AUTHORITY_PATTERN.exec(authority)
  if (!authorityMatch) return invalid

  const rawHost = authorityMatch[1]!
  const rawPort = authorityMatch[2]
  if (rawPort !== undefined) {
    const port = Number(rawPort)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return invalid
  }

  const cleanedPath = slashIndex < 0
    ? ''
    : rest
        .slice(slashIndex)
        .replace(/\/+$/, '')
        .replace(/\/api\/v1$/i, '')
        .replace(/\/+$/, '')

  const normalizedHost = rawHost.toLowerCase().replace(/\.$/, '')
  const authorityWithPort = `${normalizedHost}${rawPort !== undefined ? `:${rawPort}` : ''}`

  // Let WHATWG URL reject malformed IPv6 brackets, invalid numeric hosts, or illegal path characters.
  let parsed: URL
  try {
    parsed = new URL(`${explicitScheme ?? 'https'}://${authorityWithPort}${cleanedPath}`)
  } catch {
    return invalid
  }
  if (parsed.username || parsed.password || !parsed.hostname) return invalid

  const displayHost = parsed.hostname
  const isPrivate = isPrivateOrLocalHost(displayHost)
  const isLoopback = isLoopbackHost(displayHost)

  if (explicitScheme === 'http' && !isPrivate && !options?.allowPublicHttp) {
    return {
      ok: false,
      code: 'public_http',
      host: stripHostWrapper(displayHost),
      message: 'Use an HTTPS address for a server outside your network.',
    }
  }

  const formatForScheme = (scheme: 'http' | 'https'): string => {
    const candidate = new URL(`${scheme}://${authorityWithPort}${cleanedPath}`)
    const pathname = candidate.pathname === '/' ? '' : candidate.pathname.replace(/\/+$/, '')
    return `${candidate.origin}${pathname}`
  }

  const candidates = explicitScheme
    ? [formatForScheme(explicitScheme)]
    : isPrivate
      ? [formatForScheme('https'), formatForScheme('http')]
      : [formatForScheme('https')]

  return {
    ok: true,
    candidates,
    canonical: candidates[0]!,
    explicitScheme: explicitScheme !== null,
    host: stripHostWrapper(displayHost),
    isPrivate,
    isLoopback,
  }
}

export function rendererCsp(): string {
  return RENDERER_CSP
}

export function rendererAssetHeaders(pathname: string): Record<string, string> {
  if (pathname === '/' || pathname === '/index.html' || pathname === '/mini.html') {
    return { 'Cache-Control': 'no-cache' }
  }
  if (pathname.startsWith('/assets/')) {
    return { 'Cache-Control': 'public, max-age=31536000, immutable' }
  }
  return {}
}

export function desktopDevelopmentRequestHeaders(
  headers: Record<string, string>,
  developmentOrigin: string,
): Record<string, string> {
  const originKey = Object.keys(headers).find((key) => key.toLowerCase() === 'origin')
  if (!originKey || headers[originKey] !== new URL(developmentOrigin).origin) return headers
  return { ...headers, [originKey]: DESKTOP_ORIGIN }
}

export function desktopDevelopmentResponseHeaders(
  headers: Record<string, string[]>,
  developmentOrigin: string,
): Record<string, string[]> {
  const originKey = Object.keys(headers).find((key) => key.toLowerCase() === 'access-control-allow-origin')
  if (!originKey || !headers[originKey]?.includes(DESKTOP_ORIGIN)) return headers
  return {
    ...headers,
    [originKey]: headers[originKey].map((value) => (
      value === DESKTOP_ORIGIN ? new URL(developmentOrigin).origin : value
    )),
  }
}

export function isTrustedRendererUrl(value: string, developmentOrigin?: string): boolean {
  try {
    const origin = new URL(value).origin
    return origin === DESKTOP_ORIGIN || Boolean(developmentOrigin && origin === new URL(developmentOrigin).origin)
  } catch {
    return false
  }
}

export function desktopPermissionAllowed(
  rendererUrl: string,
  permission: string,
  mediaTypes?: readonly string[],
  developmentOrigin?: string,
): boolean {
  if (!isTrustedRendererUrl(rendererUrl, developmentOrigin)) return false
  if (permission === 'clipboard-sanitized-write') return true
  if (permission === 'speaker-selection') return true
  return permission === 'media' && (!mediaTypes || mediaTypes.every((type) => type === 'audio'))
}

export function validatedExternalUrl(value: string, allowLocalOrPrivate: boolean): string {
  const url = new URL(value)
  if (url.username || url.password) {
    throw new Error('Squirmy cannot open URLs containing embedded credentials.')
  }
  if (url.protocol === 'https:') return url.toString()
  if (url.protocol === 'http:' && allowLocalOrPrivate && isPrivateOrLocalHost(url.hostname)) {
    return url.toString()
  }
  throw new Error('Squirmy can only open secure web addresses.')
}

export function validatedProtocolUrl(value: string): string {
  const url = new URL(value)
  if (url.protocol !== 'squirmy:' || url.username || url.password) {
    throw new Error('Invalid Squirmy callback URL.')
  }
  const rawWithoutQuery = value.split(/[?#]/, 1)[0] ?? ''
  const afterScheme = rawWithoutQuery.replace(/^squirmy:\/\//i, '')
  const rawSlash = afterScheme.indexOf('/')
  if (rawSlash >= 0) {
    let decodedRawPath: string
    try {
      decodedRawPath = decodeURIComponent(afterScheme.slice(rawSlash))
    } catch {
      throw new Error('Invalid Squirmy callback URL.')
    }
    if (decodedRawPath.split('/').some((part) => part === '.' || part === '..' || part.includes('\\') || part.includes('\0'))) {
      throw new Error('Invalid Squirmy callback URL.')
    }
  }
  const host = url.host.toLowerCase()
  if (host === 'auth') {
    if (url.pathname !== '/sso') throw new Error('Invalid Squirmy callback URL.')
    return url.toString()
  }
  if (PROTOCOL_SIMPLE_HOSTS.has(host)) {
    if (url.pathname !== '' && url.pathname !== '/') throw new Error('Invalid Squirmy callback URL.')
    return url.toString()
  }
  if (PROTOCOL_ENTITY_HOSTS.has(host)) {
    const segments = url.pathname.split('/').filter(Boolean)
    if (
      segments.length !== 1
      || segments[0] === '.'
      || segments[0] === '..'
      || segments[0]!.includes('\\')
      || segments[0]!.includes('\0')
    ) {
      throw new Error('Invalid Squirmy callback URL.')
    }
    return url.toString()
  }
  throw new Error('Invalid Squirmy callback URL.')
}

export function rendererAssetPath(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const segments = decoded.split('/').filter(Boolean)
  if (segments.some((part) => part === '.' || part === '..' || part.includes('\\') || part.includes('\0'))) {
    return null
  }
  return segments.join('/')
}
