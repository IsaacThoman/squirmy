import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import type { Duplex } from 'node:stream'
import { isCspLoopbackHost, normalizeServerUrl } from './security'

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'origin',
  'referer',
  'cookie',
])

const STRIPPED_RESPONSE_HEADERS = new Set([
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-expose-headers',
  'access-control-max-age',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'set-cookie',
])

const EXPOSED_RESPONSE_HEADERS = [
  'Content-Length',
  'Content-Range',
  'Accept-Ranges',
  'Content-Disposition',
  'ETag',
  'Content-Type',
  'X-Squirmy-Server-Version',
  'X-Squirmy-Start-Frame',
].join(', ')

interface ActiveProxy {
  targetOrigin: string
  port: number
  server: http.Server
  sockets: Set<Duplex>
}

export interface LanProxyOptions {
  allowedOrigins: readonly string[]
}

function defaultPort(protocol: string): number {
  return protocol === 'https:' ? 443 : 80
}

function rejectUpgrade(socket: Duplex, statusLine: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    socket.destroy()
  }
}

const MAX_ACTIVE_PROXIES = 4

export class LanProxyManager {
  private readonly allowedOrigins: Set<string>
  private readonly fallbackOrigin: string
  private readonly proxies = new Map<string, ActiveProxy>()
  private readonly pending = new Map<string, Promise<ActiveProxy>>()
  private closeGeneration = 0

  constructor(options: LanProxyOptions) {
    const origins = options.allowedOrigins.map((origin) => new URL(origin).origin)
    if (origins.length === 0) throw new Error('LanProxyManager requires at least one allowed origin.')
    this.allowedOrigins = new Set(origins)
    this.fallbackOrigin = origins[0]!
  }

  async resolveTransportUrl(
    baseUrl: string,
    options?: { external?: boolean },
  ): Promise<string> {
    const external = Boolean(options?.external)
    const normalized = normalizeServerUrl(baseUrl, { allowPublicHttp: external })
    if (!normalized.ok) {
      throw new Error(normalized.message)
    }

    const target = new URL(normalized.canonical)
    const basePath = target.pathname === '/' ? '' : target.pathname.replace(/\/+$/, '')

    // Only bypass the proxy for HTTPS Squirmy servers and the exact loopback hosts allowed by RENDERER_CSP.
    if (!external && (target.protocol === 'https:' || isCspLoopbackHost(target.hostname))) {
      return normalized.canonical
    }

    const proxy = await this.ensureProxy(target)
    return `http://127.0.0.1:${proxy.port}${basePath}`
  }

  async close(): Promise<void> {
    this.closeGeneration += 1
    const closing = [...this.proxies.values()]
    this.proxies.clear()
    await Promise.all(closing.map((entry) => this.closeProxy(entry)))
  }

  private async closeProxy(entry: ActiveProxy): Promise<void> {
    for (const socket of entry.sockets) {
      if (!socket.destroyed) socket.destroy()
    }
    entry.sockets.clear()
    await new Promise<void>((resolve) => {
      entry.server.closeAllConnections?.()
      entry.server.close(() => resolve())
    })
  }

  private touchProxy(entry: ActiveProxy): void {
    if (this.proxies.get(entry.targetOrigin) !== entry) return
    this.proxies.delete(entry.targetOrigin)
    this.proxies.set(entry.targetOrigin, entry)
  }

  private isAllowedHttpOrigin(origin: string | undefined): boolean {
    if (!origin) return true
    return this.allowedOrigins.has(origin)
  }

  private isAllowedUpgradeOrigin(origin: string | undefined): boolean {
    return typeof origin === 'string' && this.allowedOrigins.has(origin)
  }

  private isValidLoopbackRequest(entry: ActiveProxy, req: IncomingMessage): boolean {
    const expectedHost = `127.0.0.1:${entry.port}`
    if (req.headers.host !== expectedHost) return false
    if (typeof req.url !== 'string' || !req.url.startsWith('/')) return false
    return true
  }

  private async ensureProxy(target: URL): Promise<ActiveProxy> {
    const existing = this.proxies.get(target.origin)
    if (existing) {
      this.touchProxy(existing)
      return existing
    }

    const inFlight = this.pending.get(target.origin)
    if (inFlight) return inFlight

    const startGeneration = this.closeGeneration
    const creation = (async (): Promise<ActiveProxy> => {
      const sockets = new Set<Duplex>()
      let entry: ActiveProxy | null = null

      const server = http.createServer((req, res) => {
        if (!entry) {
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Service Unavailable')
          return
        }
        this.touchProxy(entry)
        this.handleHttpRequest(target, entry, req, res)
      })
      server.on('upgrade', (req, socket, head) => {
        if (!entry) {
          rejectUpgrade(socket, '503 Service Unavailable')
          return
        }
        this.touchProxy(entry)
        this.handleUpgrade(target, entry, req, socket, head)
      })

      const port = await new Promise<number>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          const address = server.address()
          if (!address || typeof address === 'string') {
            reject(new Error('Failed to bind local loopback proxy.'))
            return
          }
          resolve(address.port)
        })
      })

      entry = { targetOrigin: target.origin, port, server, sockets }

      if (this.closeGeneration !== startGeneration) {
        await this.closeProxy(entry)
        throw new Error('Loopback proxy was closed while starting.')
      }

      this.proxies.set(target.origin, entry)
      await this.evictIdleProxies(target.origin)
      return entry
    })()

    this.pending.set(target.origin, creation)
    try {
      return await creation
    } finally {
      if (this.pending.get(target.origin) === creation) {
        this.pending.delete(target.origin)
      }
    }
  }

  private async evictIdleProxies(keepOrigin: string): Promise<void> {
    if (this.proxies.size <= MAX_ACTIVE_PROXIES) return
    const candidates: ActiveProxy[] = []
    for (const [origin, entry] of this.proxies) {
      if (this.proxies.size - candidates.length <= MAX_ACTIVE_PROXIES) break
      if (origin === keepOrigin) continue
      // Never evict a proxy with live WebSocket/upgraded connections.
      if (entry.sockets.size > 0) continue
      candidates.push(entry)
    }
    for (const entry of candidates) {
      this.proxies.delete(entry.targetOrigin)
    }
    await Promise.all(candidates.map((entry) => this.closeProxy(entry)))
  }

  private handleHttpRequest(
    target: URL,
    entry: ActiveProxy,
    req: IncomingMessage,
    res: ServerResponse,
  ): void {
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
    if (!this.isValidLoopbackRequest(entry, req) || !this.isAllowedHttpOrigin(requestOrigin)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden')
      return
    }

    const corsOrigin = requestOrigin ?? this.fallbackOrigin

    if (req.method === 'OPTIONS') {
      const requestedHeaders = typeof req.headers['access-control-request-headers'] === 'string'
        ? req.headers['access-control-request-headers']
        : 'Authorization, Content-Type, Range, If-None-Match, X-Squirmy-Client, X-Squirmy-Request'
      res.writeHead(204, {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': requestedHeaders,
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      })
      res.end()
      return
    }

    const forwardedHeaders: http.OutgoingHttpHeaders = {}
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue
      const lower = key.toLowerCase()
      if (HOP_BY_HOP_REQUEST_HEADERS.has(lower)) continue
      forwardedHeaders[key] = value
    }
    forwardedHeaders.host = target.host

    const transport = target.protocol === 'https:' ? https : http
    const port = target.port ? Number(target.port) : defaultPort(target.protocol)
    const hostname = target.hostname.replace(/^\[|\]$/g, '')

    const proxyReq = transport.request(
      {
        protocol: target.protocol,
        hostname,
        port,
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers: forwardedHeaders,
      },
      (proxyRes) => {
        proxyRes.on('error', () => {
          if (!res.destroyed) res.destroy()
        })

        const responseHeaders: http.OutgoingHttpHeaders = {}
        for (const [key, value] of Object.entries(proxyRes.headers)) {
          if (value === undefined) continue
          if (STRIPPED_RESPONSE_HEADERS.has(key.toLowerCase())) continue
          responseHeaders[key] = value
        }
        responseHeaders['Access-Control-Allow-Origin'] = corsOrigin
        responseHeaders['Access-Control-Expose-Headers'] = EXPOSED_RESPONSE_HEADERS
        responseHeaders.Vary = 'Origin'

        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.statusMessage, responseHeaders)
        proxyRes.pipe(res)
      },
    )

    req.on('error', () => {
      proxyReq.destroy()
    })

    proxyReq.on('error', () => {
      if (res.headersSent) {
        if (!res.destroyed) res.destroy()
        return
      }
      res.writeHead(502, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': corsOrigin,
        Vary: 'Origin',
      })
      res.end('Bad Gateway')
    })

    res.on('close', () => {
      if (!res.writableEnded) proxyReq.destroy()
    })

    req.pipe(proxyReq)
  }

  private handleUpgrade(
    target: URL,
    entry: ActiveProxy,
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
    if (!this.isValidLoopbackRequest(entry, req) || !this.isAllowedUpgradeOrigin(requestOrigin)) {
      rejectUpgrade(socket, '403 Forbidden')
      return
    }

    const port = target.port ? Number(target.port) : defaultPort(target.protocol)
    const hostname = target.hostname.replace(/^\[|\]$/g, '')
    const isHttps = target.protocol === 'https:'
    const servername = net.isIP(hostname) ? undefined : hostname

    const upstream: Duplex = isHttps
      ? tls.connect({ host: hostname, port, ...(servername ? { servername } : {}) })
      : net.connect({ host: hostname, port })

    entry.sockets.add(socket)
    entry.sockets.add(upstream)
    let connected = false

    const cleanup = () => {
      entry.sockets.delete(socket)
      entry.sockets.delete(upstream)
      if (!socket.destroyed) socket.destroy()
      if (!upstream.destroyed) upstream.destroy()
    }

    upstream.on('error', () => {
      if (!connected) rejectUpgrade(socket, '502 Bad Gateway')
      cleanup()
    })
    socket.on('error', cleanup)
    socket.on('close', cleanup)
    upstream.on('close', cleanup)

    const onConnect = () => {
      connected = true
      const lines = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1`]
      let sawOrigin = false
      for (let index = 0; index < req.rawHeaders.length; index += 2) {
        const name = req.rawHeaders[index]!
        const value = req.rawHeaders[index + 1] ?? ''
        const lower = name.toLowerCase()
        if (lower === 'host' || lower === 'cookie') continue
        if (lower === 'origin') {
          sawOrigin = true
          lines.push(`Origin: ${target.origin}`)
          continue
        }
        lines.push(`${name}: ${value}`)
      }
      lines.push(`Host: ${target.host}`)
      if (!sawOrigin) lines.push(`Origin: ${target.origin}`)
      lines.push('', '')
      upstream.write(lines.join('\r\n'))
      if (head.length > 0) upstream.write(head)
      socket.pipe(upstream)
      upstream.pipe(socket)
    }

    if (isHttps) upstream.once('secureConnect', onConnect)
    else upstream.once('connect', onConnect)
  }
}
