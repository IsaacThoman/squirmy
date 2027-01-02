import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import multipart from '@fastify/multipart'
import {
  API_PREFIX,
  ConnectInfo,
  HostBackupEntry,
  HostBackupList,
  HostConfig,
  HostLogList,
  HostPickFolderResponse,
  HostRelayRegisterResponse,
  HostStatus,
  HostUpdateCheckResult,
  Ok,
} from '@squirmy/contracts'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import { getConfig, resetConfig } from '../../config.js'
import { requireAdmin } from '../../lib/auth.js'
import { AppError } from '../../lib/errors.js'
import { discoverLanIpv4, isLoopbackIp, registerHostRoutes, validateBackupName } from './host.js'

const SUPERVISOR_TOKEN = 'test-tray-control-token-abcdef123456'

type RecordedRequest = {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: Buffer
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  return Buffer.concat(chunks)
}

function writeJson(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function createTestHostApp(role: 'admin' | 'member' = 'admin'): Promise<FastifyInstance> {
  const app = Fastify({ logger: false })
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message, details: error.details } })
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: { code: 'invalid_request', message: 'The request is not valid', details: error.issues } })
    }
    return reply.code(500).send({ error: { code: 'internal_error', message: (error as Error).message } })
  })
  await app.register(multipart, { limits: { fileSize: 64 * 1024 * 1024 } })
  app.decorateRequest('user', null)
  app.decorateRequest('authSessionId', null)
  app.decorateRequest('viaCookie', false)
  app.addHook('onRequest', async (request) => {
    request.user = {
      id: '00000000-0000-4000-8000-000000000001',
      username: 'root',
      usernameKey: 'root',
      displayName: null,
      email: null,
      emailKey: null,
      role,
      canUpload: true,
      canAcquire: true,
      explicitRestricted: false,
      settings: {},
      disabledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  })
  await app.register(async (scoped) => {
    scoped.addHook('onRequest', async (request) => {
      requireAdmin(request)
    })
    registerHostRoutes(scoped)
  }, { prefix: API_PREFIX })
  return app
}

function multipartUpload(fieldName: string, filename: string, content: Buffer): { payload: Buffer; contentType: string } {
  const boundary = '----SquirmyTestBoundary987654'
  const header = Buffer.from(
    `--${boundary}\r\n`
    + `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n`
    + 'Content-Type: application/gzip\r\n\r\n',
  )
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`)
  return {
    payload: Buffer.concat([header, content, footer]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  }
}

describe('admin host supervisor proxy', () => {
  const savedEnv = { ...process.env }
  let supervisorUrl = ''
  let supervisorServer: ReturnType<typeof createServer>
  const recorded: RecordedRequest[] = []
  let mockConfig: Record<string, unknown> = {}
  let mockRelayEnabled = true
  let mockFingerprint = 'sha256:initial-fp'
  let mockPickCancelled = false
  let restoredPayload: Buffer | null = null

  function makeMockSnapshot() {
    return {
      state: 'running',
      appVersion: '1.2.3',
      activeRuntimeVersion: '1.2.3-runtime',
      serverPort: 4747,
      localUrl: 'http://localhost:4747',
      lanUrl: 'http://192.168.1.42:4747',
      lanAddresses: [
        { interface: 'en0', ip: '192.168.1.42', preferred: true },
        { interface: 'en1', ip: '10.0.0.12', preferred: false },
      ],
      publicUrl: mockRelayEnabled ? 'https://demo.relay.example.com' : '',
      bindLan: true,
      lanDiscovery: true,
      postgresRunning: true,
      postgresPort: 54329,
      externalDb: false,
      relayEnabled: mockRelayEnabled,
      relayStatus: {
        state: mockRelayEnabled ? 'connected' : 'disconnected',
        slug: 'demo',
        publicUrl: 'https://demo.relay.example.com',
        relayUrl: 'https://relay.example.com',
        connectedAt: mockRelayEnabled ? '2026-12-08T01:00:00Z' : '0001-01-01T00:00:00Z',
        activeConns: mockRelayEnabled ? 2 : 0,
        bytesIn: 4096,
        bytesOut: 8192,
      },
      relayFingerprint: mockFingerprint,
      startAtLogin: true,
      preventSleep: false,
      startedAt: '2026-12-08T00:00:00Z',
      diskUsage: {
        databaseBytes: 1000,
        artworkBytes: 2000,
        transcodesBytes: 3000,
        backupsBytes: 4000,
        totalBytes: 10000,
      },
    }
  }

  function resetMockState() {
    recorded.length = 0
    mockRelayEnabled = true
    mockFingerprint = 'sha256:initial-fp'
    mockPickCancelled = false
    restoredPayload = null
    mockConfig = {
      onboarded: true,
      musicFolders: [{ path: '/Music', managed: true }],
      serverPort: 4747,
      bindLan: true,
      lanDiscovery: true,
      startAtLogin: true,
      preventSleep: false,
      pgPort: 54329,
      updateManifest: 'https://example.test/manifest.json',
      logLevel: 'info',
      relay: {
        enabled: true,
        url: 'https://relay.example.com',
        slug: 'demo',
        publicUrl: 'https://demo.relay.example.com',
      },
    }
  }

  beforeAll(async () => {
    resetMockState()
    supervisorServer = createServer(async (req, res) => {
      const body = await readBody(req)
      const url = req.url ?? '/'
      const method = req.method ?? 'GET'
      recorded.push({ method, url, headers: req.headers, body })

      if (req.headers['x-tray-token'] !== SUPERVISOR_TOKEN) {
        writeJson(res, 401, { error: { code: 'unauthorized', message: 'Missing or invalid control token' } })
        return
      }
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        const origin = req.headers.origin
        if (origin && origin !== supervisorUrl) {
          writeJson(res, 403, { error: { code: 'csrf_rejected', message: 'Cross-origin state-changing request rejected' } })
          return
        }
      }

      const parsedUrl = new URL(url, supervisorUrl)
      const pathname = parsedUrl.pathname

      if (method === 'GET' && pathname === '/api/status') {
        writeJson(res, 200, makeMockSnapshot())
        return
      }
      if (method === 'GET' && pathname === '/api/config') {
        writeJson(res, 200, mockConfig)
        return
      }
      if (method === 'PUT' && pathname === '/api/config') {
        mockConfig = JSON.parse(body.toString('utf8')) as Record<string, unknown>
        writeJson(res, 200, mockConfig)
        return
      }
      if (method === 'POST' && pathname === '/api/server/restart') {
        writeJson(res, 202, { ok: true })
        return
      }
      if (method === 'POST' && pathname === '/api/relay/register') {
        const reqJson = JSON.parse(body.toString('utf8')) as { slug?: string }
        const slug = reqJson.slug || 'claimed-slug'
        writeJson(res, 200, {
          registration: { slug, publicUrl: `https://${slug}.relay.example.com`, baseDomain: 'relay.example.com' },
          status: makeMockSnapshot(),
        })
        return
      }
      if (method === 'POST' && pathname === '/api/relay/toggle') {
        const reqJson = JSON.parse(body.toString('utf8')) as { enabled: boolean }
        mockRelayEnabled = reqJson.enabled
        writeJson(res, 200, makeMockSnapshot())
        return
      }
      if (method === 'POST' && pathname === '/api/relay/reconnect') {
        writeJson(res, 200, { ok: true })
        return
      }
      if (method === 'POST' && pathname === '/api/relay/rotate-key') {
        mockFingerprint = 'sha256:rotated-fp'
        writeJson(res, 200, { fingerprint: mockFingerprint, status: makeMockSnapshot() })
        return
      }
      if (method === 'GET' && pathname === '/api/backups') {
        writeJson(res, 200, {
          items: [
            { name: 'squirmy-backup-20261208-010000.tar.gz', path: '/data/backups/squirmy-backup-20261208-010000.tar.gz', size: 12345, createdAt: '2026-12-08T01:00:00Z' },
          ],
        })
        return
      }
      if (method === 'POST' && pathname === '/api/backup') {
        writeJson(res, 200, {
          entry: { name: 'squirmy-backup-20261208-020000.tar.gz', path: '/data/backups/squirmy-backup-20261208-020000.tar.gz', size: 54321, createdAt: '2026-12-08T02:00:00Z' },
          metadata: { formatVersion: 1 },
          downloadUrl: '/api/backups/squirmy-backup-20261208-020000.tar.gz',
        })
        return
      }
      if (method === 'GET' && pathname.startsWith('/api/backups/')) {
        const name = decodeURIComponent(pathname.slice('/api/backups/'.length))
        res.writeHead(200, {
          'content-type': 'application/gzip',
          'content-disposition': `attachment; filename="${name}"`,
        })
        res.end(Buffer.from('fake-backup-archive-bytes'))
        return
      }
      if (method === 'DELETE' && pathname.startsWith('/api/backups/')) {
        res.writeHead(204)
        res.end()
        return
      }
      if (method === 'POST' && pathname === '/api/restore') {
        restoredPayload = body
        writeJson(res, 200, { ok: true, metadata: { formatVersion: 1 }, status: makeMockSnapshot() })
        return
      }
      if (method === 'POST' && pathname === '/api/updates/check') {
        writeJson(res, 200, {
          currentVersion: '1.2.3',
          latestVersion: '1.3.0',
          updateAvailable: true,
          changelog: 'Bug fixes',
          releasedAt: '2026-12-08T00:00:00Z',
          platform: 'darwin-arm64',
          assetAvailable: true,
          signatureValid: true,
        })
        return
      }
      if (method === 'POST' && pathname === '/api/updates/install') {
        writeJson(res, 200, { ok: true, status: makeMockSnapshot() })
        return
      }
      if (method === 'GET' && pathname === '/api/logs') {
        const source = parsedUrl.searchParams.get('source') || 'all'
        const all = [
          { seq: 1, timestamp: '2026-12-08T01:00:00Z', source: 'tray', message: 'Tray started' },
          { seq: 2, timestamp: '2026-12-08T01:00:01Z', source: 'server', message: 'Listening on 4747' },
        ]
        const filtered = source === 'all' ? all : all.filter((e) => e.source === source)
        writeJson(res, 200, { items: filtered })
        return
      }
      if (method === 'GET' && pathname === '/api/diagnostics') {
        res.writeHead(200, {
          'content-type': 'application/gzip',
          'content-disposition': 'attachment; filename="squirmy-diagnostics-20261208.tar.gz"',
        })
        res.end(Buffer.from('fake-diagnostics-archive'))
        return
      }
      if (method === 'POST' && pathname === '/api/dialog/folder') {
        if (mockPickCancelled) {
          writeJson(res, 200, { cancelled: true, path: '' })
        } else {
          writeJson(res, 200, { cancelled: false, path: '/Users/test/Music' })
        }
        return
      }
      if (method === 'POST' && (pathname === '/api/open/data' || pathname === '/api/open/logs')) {
        writeJson(res, 200, { ok: true })
        return
      }

      writeJson(res, 404, { error: { code: 'not_found', message: 'Unknown supervisor route' } })
    })

    await new Promise<void>((resolve) => supervisorServer.listen(0, '127.0.0.1', () => resolve()))
    const address = supervisorServer.address() as AddressInfo
    supervisorUrl = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => supervisorServer.close(() => resolve()))
    process.env = savedEnv
    resetConfig()
  })

  afterEach(() => {
    process.env = { ...savedEnv }
    resetConfig()
    resetMockState()
  })

  function setBaseEnv(extra: Record<string, string | undefined> = {}) {
    process.env = {
      ...savedEnv,
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://localhost:54329/postgres',
      PORT: '4747',
      HOST: '0.0.0.0',
      SQUIRMY_LAN_DISCOVERY: 'false',
      PUBLIC_URL: '',
      SQUIRMY_SUPERVISOR_URL: '',
      SQUIRMY_SUPERVISOR_TOKEN: '',
      ...extra,
    }
    resetConfig()
  }

  it('validates loopback helper, backup names, LAN discovery, and supervisor URL config', () => {
    expect(isLoopbackIp('127.0.0.1')).toBe(true)
    expect(isLoopbackIp('::1')).toBe(true)
    expect(isLoopbackIp('::ffff:127.0.0.1')).toBe(true)
    expect(isLoopbackIp('192.168.1.5')).toBe(false)
    expect(isLoopbackIp(undefined)).toBe(false)

    expect(validateBackupName('squirmy-backup-2026.tar.gz')).toBe('squirmy-backup-2026.tar.gz')
    expect(() => validateBackupName('../etc/passwd')).toThrow(AppError)
    expect(() => validateBackupName('sub/backup.tar.gz')).toThrow(AppError)
    expect(() => validateBackupName('not-a-tarball.zip')).toThrow(AppError)

    const ips = discoverLanIpv4({
      lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' }],
      docker0: [{ address: '172.17.0.1', netmask: '255.255.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '172.17.0.1/16' }],
      en0: [{ address: '192.168.1.88', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '192.168.1.88/24' }],
      utun0: [{ address: '169.254.1.2', netmask: '255.255.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '169.254.1.2/16' }],
    })
    expect(ips).toEqual(['192.168.1.88', '172.17.0.1'])

    setBaseEnv({ SQUIRMY_SUPERVISOR_URL: 'https://evil.example.com' })
    expect(() => getConfig()).toThrow()
    setBaseEnv({ SQUIRMY_SUPERVISOR_URL: 'http://192.168.1.2:9000' })
    expect(() => getConfig()).toThrow()
    setBaseEnv({ SQUIRMY_SUPERVISOR_URL: supervisorUrl, SQUIRMY_SUPERVISOR_TOKEN: SUPERVISOR_TOKEN })
    expect(getConfig().SQUIRMY_SUPERVISOR_URL).toBe(supervisorUrl)
  })

  it('serves /admin/connect when unsupervised and rejects /admin/host/* with 409 host_not_supervised', async () => {
    setBaseEnv({
      PUBLIC_URL: 'https://music.example.com/',
      SQUIRMY_LAN_DISCOVERY: '1',
    })
    const app = await createTestHostApp('admin')
    try {
      const connectRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/connect` })
      expect(connectRes.statusCode).toBe(200)
      const info = ConnectInfo.parse(connectRes.json())
      expect(info.supervised).toBe(false)
      expect(info.needsAddress).toBe(false)
      const lan = discoverLanIpv4()[0]
      expect(info.endpoints.find(e => e.kind === 'lan')?.url).toBe(lan ? `http://${lan}:4747` : undefined)
      expect(info.bonjourEnabled).toBe(true)
      expect(info.relayEnabled).toBe(false)
      expect(info.relayStatus).toBeNull()
      expect(info.endpoints.some((e) => e.kind === 'local' && e.url === 'http://localhost:4747' && e.qrSvg.startsWith('data:image/svg+xml;base64,'))).toBe(true)
      expect(info.endpoints.some((e) => e.kind === 'public' && e.url === 'https://music.example.com' && e.qrSvg.startsWith('data:image/svg+xml;base64,'))).toBe(true)

      for (const req of [
        { method: 'GET' as const, url: `${API_PREFIX}/admin/host/status` },
        { method: 'GET' as const, url: `${API_PREFIX}/admin/host/config` },
        { method: 'PATCH' as const, url: `${API_PREFIX}/admin/host/config`, payload: { bindLan: false } },
        { method: 'POST' as const, url: `${API_PREFIX}/admin/host/restart` },
        { method: 'GET' as const, url: `${API_PREFIX}/admin/host/backups` },
        { method: 'DELETE' as const, url: `${API_PREFIX}/admin/host/backups/squirmy-backup-20261208-010000.tar.gz` },
        { method: 'GET' as const, url: `${API_PREFIX}/admin/host/logs` },
      ]) {
        const res = await app.inject(req)
        expect(res.statusCode).toBe(409)
        expect(res.json().error.code).toBe('host_not_supervised')
      }
    } finally {
      await app.close()
    }
  })

  describe('in a container', () => {
    async function connect(env: Record<string, string>, request: { host: string; address?: string; headers?: Record<string, string> }) {
      setBaseEnv({ SQUIRMY_CONTAINER: 'true', ...env })
      const app = await createTestHostApp('admin')
      try {
        const res = await app.inject({
          method: 'GET',
          url: `${API_PREFIX}/admin/connect`,
          query: request.address === undefined ? {} : { address: request.address },
          headers: { host: request.host, ...request.headers },
        })
        expect(res.statusCode).toBe(200)
        const info = ConnectInfo.parse(res.json())
        return { needsAddress: info.needsAddress, urls: info.endpoints.map(endpoint => `${endpoint.kind} ${endpoint.url}`) }
      } finally {
        await app.close()
      }
    }

    it('never offers the container’s own address', async () => {
      const own = discoverLanIpv4()
      const { urls, needsAddress } = await connect({}, { host: 'localhost:8080', address: 'http://localhost:8080' })
      expect(needsAddress).toBe(true)
      // The mapped port the admin has open, not the port inside the container.
      expect(urls).toEqual(['local http://localhost:8080'])
      expect(own.some(ip => urls.join().includes(ip))).toBe(false)
    })

    it('uses PUBLIC_URL first, unless only this machine can open it', async () => {
      const open = { host: '192.168.1.20:4747', address: 'http://192.168.1.20:4747' }
      expect(await connect({ PUBLIC_URL: 'https://music.example.com/' }, open)).toEqual({ needsAddress: false, urls: ['public https://music.example.com'] })
      expect(await connect({ PUBLIC_URL: 'http://localhost:4747' }, open)).toEqual({ needsAddress: false, urls: ['lan http://192.168.1.20:4747'] })
    })

    it('uses the address the page is open at, else the request’s own', async () => {
      // A proxy that is not trusted: the server sees http and an inner name, the browser knows better.
      expect((await connect({}, { host: 'app:4747', address: 'https://music.example.com' })).urls).toEqual(['public https://music.example.com'])
      expect((await connect({}, { host: '192.168.1.20:4747' })).urls).toEqual(['lan http://192.168.1.20:4747'])
      // The desktop client's page has a reserved name of its own.
      expect((await connect({}, { host: 'nas.local:4747', address: 'https://desktop.squirmy.invalid' })).urls).toEqual(['lan http://nas.local:4747'])
    })

    it('uses a typed address and asks again for one that cannot work', async () => {
      expect(await connect({}, { host: 'localhost:4747', address: '192.168.1.20:4747/admin' }))
        .toEqual({ needsAddress: false, urls: ['local http://localhost:4747', 'lan http://192.168.1.20:4747'] })
      for (const address of ['http://127.0.0.1:4747', 'http://[::1]:4747', 'http://0.0.0.0:4747', 'javascript:alert(1)', 'not an address', '']) {
        expect(await connect({}, { host: 'localhost:4747', address }), address).toEqual({ needsAddress: true, urls: ['local http://localhost:4747'] })
      }
    })

    it('does not believe forwarded headers', async () => {
      const headers = { 'x-forwarded-host': 'evil.example.com', 'x-forwarded-proto': 'https' }
      expect((await connect({}, { host: 'localhost:4747', headers })).needsAddress).toBe(true)
    })
  })

  it('requires admin role for /admin/connect and /admin/host/*', async () => {
    setBaseEnv({ SQUIRMY_SUPERVISOR_URL: supervisorUrl, SQUIRMY_SUPERVISOR_TOKEN: SUPERVISOR_TOKEN })
    const app = await createTestHostApp('member')
    try {
      expect((await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/connect` })).statusCode).toBe(403)
      expect((await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/status` })).statusCode).toBe(403)
      expect((await app.inject({ method: 'DELETE', url: `${API_PREFIX}/admin/host/backups/squirmy-backup-20261208-010000.tar.gz` })).statusCode).toBe(403)
    } finally {
      await app.close()
    }
  })

  it('proxies connect, status, config merge, relay, backups, restore, updates, logs, and diagnostics when supervised', async () => {
    setBaseEnv({ SQUIRMY_SUPERVISOR_URL: supervisorUrl, SQUIRMY_SUPERVISOR_TOKEN: SUPERVISOR_TOKEN })
    const app = await createTestHostApp('admin')
    try {
      // Connect info enriched with supervisor + relay status
      const connectRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/connect` })
      expect(connectRes.statusCode).toBe(200)
      const connect = ConnectInfo.parse(connectRes.json())
      expect(connect.supervised).toBe(true)
      expect(connect.relayEnabled).toBe(true)
      expect(connect.relaySlug).toBe('demo')
      expect(connect.relayPublicUrl).toBe('https://demo.relay.example.com')
      expect(connect.relayFingerprint).toBe('sha256:initial-fp')
      expect(connect.relayStatus?.state).toBe('connected')
      expect(connect.endpoints.map((e) => e.kind)).toEqual(['local', 'lan', 'public'])
      for (const ep of connect.endpoints) {
        expect(ep.qrSvg.startsWith('data:image/svg+xml;base64,')).toBe(true)
      }

      // Host status maps Go Snapshot fields cleanly + computes isLocalClient from request.ip
      const localStatusRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/status`, remoteAddress: '127.0.0.1' })
      expect(localStatusRes.statusCode).toBe(200)
      const localStatus = HostStatus.parse(localStatusRes.json())
      expect(localStatus.isLocalClient).toBe(true)
      expect(localStatus.activeVersion).toBe('1.2.3-runtime')
      expect(localStatus.pgPort).toBe(54329)
      expect(localStatus.usingExternalDb).toBe(false)
      expect(localStatus.lanUrls).toEqual(['http://192.168.1.42:4747', 'http://10.0.0.12:4747'])
      expect(localStatus.diskUsage.assetsBytes).toBe(2000)

      const remoteStatusRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/status`, remoteAddress: '192.168.1.99' })
      expect(HostStatus.parse(remoteStatusRes.json()).isLocalClient).toBe(false)

      // Host config GET + PATCH preserves unmanaged Go fields (onboarded, musicFolders, relay)
      const cfgRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/config` })
      expect(HostConfig.parse(cfgRes.json()).serverPort).toBe(4747)

      const patchRes = await app.inject({
        method: 'PATCH',
        url: `${API_PREFIX}/admin/host/config`,
        payload: { preventSleep: true, logLevel: 'debug' },
      })
      expect(patchRes.statusCode).toBe(200)
      const patched = HostConfig.parse(patchRes.json())
      expect(patched.preventSleep).toBe(true)
      expect(patched.logLevel).toBe('debug')
      expect(mockConfig.onboarded).toBe(true)
      expect(mockConfig.musicFolders).toEqual([{ path: '/Music', managed: true }])

      // Restart
      const restartRes = await app.inject({ method: 'POST', url: `${API_PREFIX}/admin/host/restart` })
      expect(Ok.parse(restartRes.json())).toEqual({ ok: true })

      // Relay register, toggle, reconnect, rotate-key
      const regRes = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/relay/register`,
        payload: { relayUrl: 'https://relay.example.com', slug: 'my-tunes' },
      })
      expect(regRes.statusCode).toBe(200)
      expect(HostRelayRegisterResponse.parse(regRes.json())).toEqual({
        slug: 'my-tunes',
        publicUrl: 'https://my-tunes.relay.example.com',
        baseDomain: 'relay.example.com',
      })

      const toggleOff = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/relay/toggle`,
        payload: { enabled: false },
      })
      expect(HostStatus.parse(toggleOff.json()).relayEnabled).toBe(false)

      const reconnectRes = await app.inject({ method: 'POST', url: `${API_PREFIX}/admin/host/relay/reconnect` })
      expect(Ok.parse(reconnectRes.json())).toEqual({ ok: true })

      const rotateRes = await app.inject({ method: 'POST', url: `${API_PREFIX}/admin/host/relay/rotate-key` })
      expect(HostStatus.parse(rotateRes.json()).relayFingerprint).toBe('sha256:rotated-fp')

      // Backups list, create, download, path traversal rejection, and multipart restore
      const backupsRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/backups` })
      expect(HostBackupList.parse(backupsRes.json()).items).toHaveLength(1)

      const createBackupRes = await app.inject({ method: 'POST', url: `${API_PREFIX}/admin/host/backups` })
      expect(HostBackupEntry.parse(createBackupRes.json()).name).toBe('squirmy-backup-20261208-020000.tar.gz')

      const dlRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/backups/squirmy-backup-20261208-010000.tar.gz` })
      expect(dlRes.statusCode).toBe(200)
      expect(dlRes.headers['content-type']).toBe('application/gzip')
      expect(dlRes.headers['content-disposition']).toContain('squirmy-backup-20261208-010000.tar.gz')
      expect(dlRes.rawPayload.toString('utf8')).toBe('fake-backup-archive-bytes')

      const badNameRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/backups/..%2Fsecret.tar.gz` })
      expect(badNameRes.statusCode).toBe(400)
      expect(badNameRes.json().error.code).toBe('invalid_backup_name')

      const deleteBackupRes = await app.inject({ method: 'DELETE', url: `${API_PREFIX}/admin/host/backups/squirmy-backup-20261208-010000.tar.gz` })
      expect(deleteBackupRes.statusCode).toBe(200)
      expect(Ok.parse(deleteBackupRes.json())).toEqual({ ok: true })
      expect(recorded.some((call) => call.method === 'DELETE' && call.url === '/api/backups/squirmy-backup-20261208-010000.tar.gz')).toBe(true)

      const badDeleteRes = await app.inject({ method: 'DELETE', url: `${API_PREFIX}/admin/host/backups/..%2Fsecret.tar.gz` })
      expect(badDeleteRes.statusCode).toBe(400)
      expect(badDeleteRes.json().error.code).toBe('invalid_backup_name')

      const archive = Buffer.from('gzip-archive-contents-123')
      const mp = multipartUpload('file', 'restore.tar.gz', archive)
      const restoreRes = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/restore`,
        headers: { 'content-type': mp.contentType },
        payload: mp.payload,
      })
      expect(restoreRes.statusCode).toBe(200)
      expect(Ok.parse(restoreRes.json())).toEqual({ ok: true })
      expect(restoredPayload?.toString('utf8')).toBe('gzip-archive-contents-123')

      // Updates check & install
      const checkRes = await app.inject({ method: 'POST', url: `${API_PREFIX}/admin/host/updates/check` })
      const updateInfo = HostUpdateCheckResult.parse(checkRes.json())
      expect(updateInfo.updateAvailable).toBe(true)
      expect(updateInfo.latestVersion).toBe('1.3.0')

      const installRes = await app.inject({ method: 'POST', url: `${API_PREFIX}/admin/host/updates/install`, payload: { version: '1.3.0' } })
      expect(Ok.parse(installRes.json())).toEqual({ ok: true })

      // Logs map Go's `message` field to `line`
      const logsRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/logs?source=server&limit=50` })
      const logs = HostLogList.parse(logsRes.json())
      expect(logs.items).toEqual([
        { timestamp: '2026-12-08T01:00:01Z', source: 'server', line: 'Listening on 4747' },
      ])

      // Diagnostics stream
      const diagRes = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/diagnostics` })
      expect(diagRes.statusCode).toBe(200)
      expect(diagRes.headers['content-type']).toBe('application/gzip')
      expect(diagRes.rawPayload.toString('utf8')).toBe('fake-diagnostics-archive')

      // Every request to the supervisor carried the token and Origin header
      expect(recorded.length).toBeGreaterThan(10)
      for (const call of recorded) {
        expect(call.headers['x-tray-token']).toBe(SUPERVISOR_TOKEN)
        expect(call.headers.origin).toBe(supervisorUrl)
      }
    } finally {
      await app.close()
    }
  })

  it('enforces 403 local_only on pick-folder, open-folder and restore for non-loopback clients', async () => {
    setBaseEnv({ SQUIRMY_SUPERVISOR_URL: supervisorUrl, SQUIRMY_SUPERVISOR_TOKEN: SUPERVISOR_TOKEN })
    const app = await createTestHostApp('admin')
    try {
      // Remote IP rejected before calling supervisor
      const remotePick = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/pick-folder`,
        remoteAddress: '192.168.1.55',
        payload: {},
      })
      expect(remotePick.statusCode).toBe(403)
      expect(remotePick.json().error.code).toBe('local_only')

      const remoteOpen = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/open-folder`,
        remoteAddress: '10.0.0.4',
        payload: { kind: 'data' },
      })
      expect(remoteOpen.statusCode).toBe(403)
      expect(remoteOpen.json().error.code).toBe('local_only')

      const mp = multipartUpload('file', 'restore.tar.gz', Buffer.from('archive'))
      const remoteRestore = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/restore`,
        remoteAddress: '203.0.113.9',
        headers: { 'content-type': mp.contentType },
        payload: mp.payload,
      })
      expect(remoteRestore.statusCode).toBe(403)
      expect(remoteRestore.json().error.code).toBe('local_only')
      expect(restoredPayload).toBeNull()
      expect(recorded).toHaveLength(0)

      // Loopback IP succeeds (both selected and cancelled)
      const localPick = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/pick-folder`,
        remoteAddress: '127.0.0.1',
        payload: { title: 'Pick music folder' },
      })
      expect(localPick.statusCode).toBe(200)
      expect(HostPickFolderResponse.parse(localPick.json())).toEqual({ cancelled: false, path: '/Users/test/Music' })

      mockPickCancelled = true
      const cancelledPick = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/pick-folder`,
        remoteAddress: '::1',
        payload: {},
      })
      expect(HostPickFolderResponse.parse(cancelledPick.json())).toEqual({ cancelled: true, path: null })

      const openData = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/open-folder`,
        remoteAddress: '::ffff:127.0.0.1',
        payload: { kind: 'data' },
      })
      expect(Ok.parse(openData.json())).toEqual({ ok: true })

      const openLogs = await app.inject({
        method: 'POST',
        url: `${API_PREFIX}/admin/host/open-folder`,
        remoteAddress: '127.0.0.1',
        payload: { kind: 'logs' },
      })
      expect(Ok.parse(openLogs.json())).toEqual({ ok: true })
    } finally {
      await app.close()
    }
  })

  it('returns 502 supervisor_unavailable when the configured supervisor cannot be reached', async () => {
    // Bind and immediately close a port so connections are refused cleanly.
    const dead = createServer()
    await new Promise<void>((resolve) => dead.listen(0, '127.0.0.1', () => resolve()))
    const deadPort = (dead.address() as AddressInfo).port
    await new Promise<void>((resolve) => dead.close(() => resolve()))

    setBaseEnv({ SQUIRMY_SUPERVISOR_URL: `http://127.0.0.1:${deadPort}`, SQUIRMY_SUPERVISOR_TOKEN: SUPERVISOR_TOKEN })
    const app = await createTestHostApp('admin')
    try {
      const res = await app.inject({ method: 'GET', url: `${API_PREFIX}/admin/host/status` })
      expect(res.statusCode).toBe(502)
      expect(res.json().error.code).toBe('supervisor_unavailable')
    } finally {
      await app.close()
    }
  })
})
