import http from 'node:http'
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { LanProxyManager } from './lan-proxy'
import { DESKTOP_ORIGIN } from './security'

async function startUpstreamServer(): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((req, res) => {
    if (req.url === '/stream') {
      res.writeHead(206, {
        'Content-Type': 'audio/flac',
        'Content-Range': 'bytes 0-3/10',
        'Accept-Ranges': 'bytes',
        'Set-Cookie': 'session=leaked; Path=/',
        'X-Echo-Auth': String(req.headers.authorization ?? ''),
        'X-Echo-Cookie': String(req.headers.cookie ?? ''),
        'X-Echo-Range': String(req.headers.range ?? ''),
        'Access-Control-Allow-Origin': 'https://wrong.example',
      })
      res.end(Buffer.from('fLaC'))
      return
    }
    if (req.url === '/stream?start=20000') {
      res.writeHead(200, {
        'Content-Type': 'audio/mp4',
        'X-Squirmy-Start-Frame': '880640',
        'Access-Control-Expose-Headers': 'X-Squirmy-Start-Frame, X-Private',
      })
      res.end()
      return
    }
    if (req.url === '/drop-midstream') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': '100' })
      res.write('partial')
      setTimeout(() => req.socket.destroy(), 10)
      return
    }
    if (req.url === '/upload' && req.method === 'POST') {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ received: Buffer.concat(chunks).toString('utf8') }))
      })
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ path: req.url }))
  })

  server.on('upgrade', (req, socket) => {
    if (req.url === '/crash-after-upgrade') {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
      setTimeout(() => {
        if ('resetAndDestroy' in socket && typeof socket.resetAndDestroy === 'function') {
          socket.resetAndDestroy()
        } else {
          socket.destroy()
        }
      }, 15)
      return
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `X-Upgrade-Path: ${req.url}\r\n`
      + `X-Upgrade-Cookie: ${String(req.headers.cookie ?? '')}\r\n\r\n`,
    )
    socket.on('data', (chunk) => socket.write(chunk))
    socket.on('end', () => socket.end())
  })

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') reject(new Error('bad address'))
      else resolve(address.port)
    })
  })
  return { server, port }
}

function sendRawHttp(port: number, payload: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(payload)
    })
    let data = ''
    socket.on('data', (chunk) => { data += chunk.toString('utf8') })
    socket.on('close', () => resolve(data))
  })
}

describe('LanProxyManager', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
  })

  it('passes only direct HTTPS and exact CSP loopback hosts through without starting a proxy', async () => {
    const manager = new LanProxyManager({ allowedOrigins: [DESKTOP_ORIGIN] })
    cleanups.push(() => manager.close())

    await expect(manager.resolveTransportUrl('https://music.example.com/squirmy')).resolves.toBe('https://music.example.com/squirmy')
    await expect(manager.resolveTransportUrl('http://127.0.0.1:4747')).resolves.toBe('http://127.0.0.1:4747')
    await expect(manager.resolveTransportUrl('http://localhost:4747/sub')).resolves.toBe('http://localhost:4747/sub')
    await expect(manager.resolveTransportUrl('http://[::1]:4747')).resolves.toBe('http://[::1]:4747')

    // Non-127.0.0.1 loopback like 127.0.0.2 is not in RENDERER_CSP, so it must be proxied.
    const nonCspLoopback = await manager.resolveTransportUrl('http://127.0.0.2:4747')
    expect(nonCspLoopback).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('proxies HTTP range streams, uploads, CORS preflights, WebSocket upgrades, strips cookies, and blocks rebinding/CSWSH', async () => {
    const upstream = await startUpstreamServer()
    cleanups.push(() => new Promise<void>((resolve) => {
      upstream.server.closeAllConnections?.()
      upstream.server.close(() => resolve())
    }))

    const manager = new LanProxyManager({ allowedOrigins: [DESKTOP_ORIGIN] })
    cleanups.push(() => manager.close())

    // Concurrent resolveTransportUrl calls deduplicate to the same proxy port.
    const [proxied, proxiedConcurrent] = await Promise.all([
      manager.resolveTransportUrl(`http://127.0.0.1:${upstream.port}/prefix`, { external: true }),
      manager.resolveTransportUrl(`http://127.0.0.1:${upstream.port}/other`, { external: true }),
    ])
    expect(proxied).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/prefix$/)
    expect(new URL(proxiedConcurrent).origin).toBe(new URL(proxied).origin)

    const proxyOrigin = new URL(proxied).origin
    const proxyPort = Number(new URL(proxied).port)

    // OPTIONS preflight omits Access-Control-Allow-Credentials.
    const preflight = await fetch(`${proxyOrigin}/stream`, {
      method: 'OPTIONS',
      headers: {
        Origin: DESKTOP_ORIGIN,
        'Access-Control-Request-Headers': 'Authorization, Range',
      },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(DESKTOP_ORIGIN)
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull()
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization')

    // Range streaming works, strips Cookie & Set-Cookie, and omits Allow-Credentials.
    const streamResponse = await fetch(`${proxyOrigin}/stream`, {
      headers: {
        Origin: DESKTOP_ORIGIN,
        Authorization: 'Bearer secret-token',
        Cookie: 'tossed=1',
        Range: 'bytes=0-3',
      },
    })
    expect(streamResponse.status).toBe(206)
    expect(streamResponse.headers.get('content-range')).toBe('bytes 0-3/10')
    expect(streamResponse.headers.get('x-echo-auth')).toBe('Bearer secret-token')
    expect(streamResponse.headers.get('x-echo-cookie')).toBe('')
    expect(streamResponse.headers.get('set-cookie')).toBeNull()
    expect(streamResponse.headers.get('x-echo-range')).toBe('bytes=0-3')
    expect(streamResponse.headers.get('access-control-allow-origin')).toBe(DESKTOP_ORIGIN)
    expect(streamResponse.headers.get('access-control-allow-credentials')).toBeNull()
    expect(await streamResponse.text()).toBe('fLaC')

    // The renderer needs the actual first frame to place a partial fMP4 stream on the timeline.
    const seek = await fetch(`${proxyOrigin}/stream?start=20000`, { headers: { Origin: DESKTOP_ORIGIN } })
    expect(seek.headers.get('x-squirmy-start-frame')).toBe('880640')
    const exposed = seek.headers.get('access-control-expose-headers')?.toLowerCase().split(/,\s*/)
    expect(exposed).toContain('x-squirmy-start-frame')
    expect(exposed).not.toContain('x-private')

    // Request body streaming works for uploads.
    const uploadResponse = await fetch(`${proxyOrigin}/upload`, {
      method: 'POST',
      headers: { Origin: DESKTOP_ORIGIN, 'Content-Type': 'text/plain' },
      body: 'streamed-payload',
    })
    expect(await uploadResponse.json()).toEqual({ received: 'streamed-payload' })

    // Untrusted Origin is rejected with 403.
    const rejectedOrigin = await fetch(`${proxyOrigin}/stream`, {
      headers: { Origin: 'https://evil.example' },
    })
    expect(rejectedOrigin.status).toBe(403)

    // DNS rebinding via forged Host header is rejected with 403.
    const rebindHttp = await sendRawHttp(
      proxyPort,
      'GET /stream HTTP/1.1\r\n'
      + `Host: rebind.attacker.example:${proxyPort}\r\n`
      + 'Connection: close\r\n\r\n',
    )
    expect(rebindHttp).toContain('403 Forbidden')

    // Absolute-form proxy request URL is rejected with 403.
    const absoluteForm = await sendRawHttp(
      proxyPort,
      'GET http://evil.example/stream HTTP/1.1\r\n'
      + `Host: 127.0.0.1:${proxyPort}\r\n`
      + 'Connection: close\r\n\r\n',
    )
    expect(absoluteForm).toContain('403 Forbidden')

    // WebSocket upgrade with missing Origin (CSWSH) is rejected with 403.
    const missingOriginUpgrade = await sendRawHttp(
      proxyPort,
      'GET /socket.io/?EIO=4 HTTP/1.1\r\n'
      + `Host: 127.0.0.1:${proxyPort}\r\n`
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n\r\n',
    )
    expect(missingOriginUpgrade).toContain('403 Forbidden')

    // WebSocket upgrade with forged Host header is rejected with 403.
    const badHostUpgrade = await sendRawHttp(
      proxyPort,
      'GET /socket.io/?EIO=4 HTTP/1.1\r\n'
      + `Host: evil.example:${proxyPort}\r\n`
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Origin: ${DESKTOP_ORIGIN}\r\n\r\n`,
    )
    expect(badHostUpgrade).toContain('403 Forbidden')

    // WebSocket upgrade from untrusted origin is rejected with 403.
    const badUpgrade = await sendRawHttp(
      proxyPort,
      'GET /socket.io/?EIO=4 HTTP/1.1\r\n'
      + `Host: 127.0.0.1:${proxyPort}\r\n`
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + 'Origin: https://evil.example\r\n\r\n',
    )
    expect(badUpgrade).toContain('403 Forbidden')

    // WebSocket upgrade from trusted origin tunnels bidirectionally and strips Cookie headers.
    const goodUpgrade = await new Promise<string>((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port: proxyPort }, () => {
        socket.write(
          'GET /socket.io/?EIO=4 HTTP/1.1\r\n'
          + `Host: 127.0.0.1:${proxyPort}\r\n`
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + 'Cookie: leaked=1\r\n'
          + `Origin: ${DESKTOP_ORIGIN}\r\n\r\n`,
        )
      })
      let buffer = ''
      let sentPing = false
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        if (!sentPing && buffer.includes('101 Switching Protocols')) {
          sentPing = true
          socket.write('ping-frame')
        } else if (buffer.includes('ping-frame')) {
          socket.end()
        }
      })
      socket.on('close', () => resolve(buffer))
    })
    expect(goodUpgrade).toContain('101 Switching Protocols')
    expect(goodUpgrade).toContain('X-Upgrade-Path: /socket.io/?EIO=4')
    expect(goodUpgrade).toContain('X-Upgrade-Cookie: \r\n')
    expect(goodUpgrade).toContain('ping-frame')

    // Post-upgrade upstream disconnect does not write HTTP 502 bytes into the WebSocket stream.
    const crashUpgrade = await sendRawHttp(
      proxyPort,
      'GET /crash-after-upgrade HTTP/1.1\r\n'
      + `Host: 127.0.0.1:${proxyPort}\r\n`
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Origin: ${DESKTOP_ORIGIN}\r\n\r\n`,
    )
    expect(crashUpgrade).toContain('101 Switching Protocols')
    expect(crashUpgrade).not.toContain('502 Bad Gateway')

    // Mid-stream HTTP upstream drop destroys response instead of appending 'Bad Gateway'.
    const dropped = await sendRawHttp(
      proxyPort,
      'GET /drop-midstream HTTP/1.1\r\n'
      + `Host: 127.0.0.1:${proxyPort}\r\n`
      + `Origin: ${DESKTOP_ORIGIN}\r\n`
      + 'Connection: close\r\n\r\n',
    )
    expect(dropped).toContain('partial')
    expect(dropped).not.toContain('Bad Gateway')
  })

  it('preserves proxies with live upgraded sockets during LRU eviction and closes all proxies on shutdown', async () => {
    const upstreams = await Promise.all(Array.from({ length: 5 }, () => startUpstreamServer()))
    cleanups.push(async () => {
      for (const upstream of upstreams) {
        upstream.server.closeAllConnections?.()
        await new Promise<void>((resolve) => upstream.server.close(() => resolve()))
      }
    })

    const manager = new LanProxyManager({ allowedOrigins: [DESKTOP_ORIGIN] })
    cleanups.push(() => manager.close())

    const firstUrl = await manager.resolveTransportUrl(`http://127.0.0.1:${upstreams[0]!.port}`, { external: true })
    const firstPort = Number(new URL(firstUrl).port)

    // Hold a live upgraded socket on the oldest proxy so it must not be evicted.
    const heldSocket = await new Promise<net.Socket>((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port: firstPort }, () => {
        socket.write(
          'GET /socket.io/?EIO=4 HTTP/1.1\r\n'
          + `Host: 127.0.0.1:${firstPort}\r\n`
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + `Origin: ${DESKTOP_ORIGIN}\r\n\r\n`,
        )
      })
      let data = ''
      socket.on('error', reject)
      socket.on('data', (chunk) => {
        data += chunk.toString('utf8')
        if (data.includes('101 Switching Protocols')) resolve(socket)
      })
    })
    cleanups.push(async () => { heldSocket.destroy() })

    const secondUrl = await manager.resolveTransportUrl(`http://127.0.0.1:${upstreams[1]!.port}`, { external: true })
    await manager.resolveTransportUrl(`http://127.0.0.1:${upstreams[2]!.port}`, { external: true })
    await manager.resolveTransportUrl(`http://127.0.0.1:${upstreams[3]!.port}`, { external: true })
    await manager.resolveTransportUrl(`http://127.0.0.1:${upstreams[4]!.port}`, { external: true })

    // Oldest proxy stays alive because it holds an active socket; idle second proxy gets evicted.
    const firstPing = await fetch(`${firstUrl}/ping`, { headers: { Origin: DESKTOP_ORIGIN } })
    expect(firstPing.status).toBe(200)
    await expect(fetch(`${secondUrl}/ping`, { headers: { Origin: DESKTOP_ORIGIN } })).rejects.toThrow()

    await manager.close()
    await expect(fetch(`${firstUrl}/ping`, { headers: { Origin: DESKTOP_ORIGIN } })).rejects.toThrow()
  })
})
