import { isIP } from 'node:net'

/** The origin of an http(s) address as typed or sent by a browser; a missing scheme means http. */
export function parseAddress(raw: string | undefined): URL | null {
  const text = raw?.trim()
  if (!text) return null
  const url = URL.parse(text.includes('://') ? text : `http://${text}`)
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null
  return new URL(url.origin)
}

function hostName(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

/** Whether the address only means "this machine" (`localhost`, 127.0.0.0/8, `::1`). */
export function isLoopbackAddress(url: URL): boolean {
  const host = hostName(url)
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host.startsWith('::ffff:7f')
    || (isIP(host) === 4 && host.startsWith('127.'))
}

/** Whether another device could open the address. It is judged by its form only; nothing is contacted. */
export function isShareableAddress(url: URL): boolean {
  const host = hostName(url)
  if (isLoopbackAddress(url) || host === '0.0.0.0' || host === '::') return false
  // The desktop client's page lives on a reserved name, and Docker's names exist only on its host.
  return !host.endsWith('.invalid') && !host.endsWith('.docker.internal')
}

/** Whether the address belongs to a home or office network rather than the internet. */
export function isLanAddress(url: URL): boolean {
  const host = hostName(url)
  switch (isIP(host)) {
    case 4:
      return /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
    case 6:
      return /^(f[cd]|fe[89ab])/.test(host)
    default:
      return !host.includes('.') || /\.(local|lan|internal|home\.arpa)$/.test(host)
  }
}
