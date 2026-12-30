import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import {
  API_PREFIX,
  ConnectInfo,
  HostBackupDownload,
  HostBackupDownloadRequest,
  HostBackupEntry,
  HostBackupList,
  HostConfig,
  HostLogList,
  HostLogsQuery,
  HostOpenFolderRequest,
  HostPickFolderRequest,
  HostPickFolderResponse,
  HostRelayRegisterRequest,
  HostRelayRegisterResponse,
  HostRelayStatus,
  HostRelayToggleRequest,
  HostStatus,
  HostUpdateCheckResult,
  HostUpdateInstallRequest,
  UpdateHostConfigRequest,
  type ConnectEndpoint,
  type Ok,
} from '@squirmy/contracts'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { renderSVG } from 'uqr'
import { z } from 'zod'
import { getConfig, type Config } from '../../config.js'
import { requireUser } from '../../lib/auth.js'
import { AppError, badRequest, forbidden } from '../../lib/errors.js'
import { reauthenticate } from '../auth/reauth.js'
import { limiter } from '../auth/routes.js'
import { deleteBackup, downloadToken, isDownloadToken, listBackups, openBackup, startBackup } from './backup/create.js'
import { recentLogs } from './logs.js'

const DEFAULT_TIMEOUT_MS = 30_000
const LONG_TIMEOUT_MS = 300_000
const GO_ZERO_TIME = '0001-01-01T00:00:00Z'

const BackupNameParams = z.object({ name: z.string() })
const DownloadQuery = z.object({ token: z.string().max(200).optional() })

type SupervisorFetchOptions = {
  method?: string
  json?: unknown
  body?: RequestInit['body']
  contentType?: string
  accept?: string
  duplex?: 'half'
  timeoutMs?: number
}

type SupervisorErrorBody = {
  error?: {
    code?: unknown
    message?: unknown
  }
}

export function isSupervised(config: Config = getConfig()): boolean {
  return Boolean(config.SQUIRMY_SUPERVISOR_URL && config.SQUIRMY_SUPERVISOR_TOKEN)
}

export function isLoopbackIp(ip: string | undefined): boolean {
  if (!ip) return false
  const normalized = ip.trim().toLowerCase()
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === '::ffff:127.0.0.1'
}

function requireSupervised(config: Config = getConfig()): { baseUrl: string; token: string } {
  if (!isSupervised(config)) {
    throw new AppError(409, 'host_not_supervised', 'This server is not managed by the desktop app.')
  }
  return {
    baseUrl: config.SQUIRMY_SUPERVISOR_URL!.replace(/\/+$/, ''),
    token: config.SQUIRMY_SUPERVISOR_TOKEN!,
  }
}

function requireLocalClient(request: FastifyRequest): void {
  if (!isLoopbackIp(request.ip)) {
    throw forbidden('This action is only available from the computer running Squirmy.', 'local_only')
  }
}

function qrCodeDataUrl(text: string): string {
  const svg = renderSVG(text, { ecc: 'M', border: 2, pixelSize: 8 })
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
}

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function optionalIsoTime(value: unknown): string | undefined {
  const text = nonEmptyString(value)
  if (!text || text === GO_ZERO_TIME || text.startsWith('0001-01-01T')) return undefined
  return text
}

function isLoopbackBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase()
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1'
}

function scoreLanInterface(name: string, ip: string): number {
  const octets = ip.split('.').map(Number)
  const first = octets[0] ?? 0
  const second = octets[1] ?? 0
  let score = 0
  if (first === 192 && second === 168) score += 50
  else if (first === 10) score += 40
  else if (first === 172 && second >= 16 && second <= 31) score += 30

  const lower = name.toLowerCase()
  if (/^(en|eth|wl|wi-?fi|ethernet)/.test(lower)) score += 20
  if (/^(docker|br-|veth|utun|tun|tap|tailscale|wg|vmnet|vboxnet|virbr|lo)/.test(lower)) score -= 100
  return score
}

/** Non-internal IPv4 LAN addresses sorted with the most likely home/office LAN IP first. */
export function discoverLanIpv4(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const candidates: Array<{ ip: string; score: number }> = []
  const seen = new Set<string>()
  for (const [name, list] of Object.entries(interfaces)) {
    if (!list) continue
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue
      const ip = info.address
      if (ip.startsWith('127.') || ip.startsWith('169.254.')) continue
      if (seen.has(ip)) continue
      seen.add(ip)
      candidates.push({ ip, score: scoreLanInterface(name, ip) })
    }
  }
  candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.ip.localeCompare(b.ip)))
  return candidates.map((entry) => entry.ip)
}

export function validateBackupName(name: string): string {
  if (
    !name
    || name.includes('/')
    || name.includes('\\')
    || name.includes('..')
    || name.includes('\0')
    || /["\r\n]/.test(name)
    || !name.endsWith('.tar.gz')
  ) {
    throw badRequest('Invalid backup filename', 'invalid_backup_name')
  }
  return name
}

/** Calls the local desktop tray supervisor API over loopback with the per-launch token. */
export async function supervisorFetch(routePath: string, options: SupervisorFetchOptions = {}): Promise<Response> {
  const { baseUrl, token } = requireSupervised()
  if (!routePath.startsWith('/')) {
    throw new AppError(500, 'invalid_supervisor_path', 'Supervisor path must start with /')
  }
  const baseOrigin = new URL(baseUrl).origin
  const target = new URL(routePath, baseUrl)
  if (target.origin !== baseOrigin) {
    throw new AppError(500, 'invalid_supervisor_path', 'Supervisor target must match configured loopback origin')
  }

  const headers: Record<string, string> = {
    'X-Tray-Token': token,
    // The tray CSRF middleware requires Origin to match its own loopback origin on state-changing requests.
    Origin: baseOrigin,
    Accept: options.accept ?? 'application/json',
  }

  let body: RequestInit['body'] = options.body
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.json)
  } else if (options.contentType) {
    headers['Content-Type'] = options.contentType
  }

  const init: RequestInit & { duplex?: 'half' } = {
    method: options.method ?? 'GET',
    headers,
    body,
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  }
  if (options.duplex) init.duplex = options.duplex

  let response: Response
  try {
    response = await fetch(target, init)
  } catch {
    throw new AppError(502, 'supervisor_unavailable', 'Could not reach the desktop supervisor.')
  }

  if (!response.ok) {
    let parsed: SupervisorErrorBody | undefined
    const text = await response.text().catch(() => '')
    if (text) {
      try {
        parsed = JSON.parse(text) as SupervisorErrorBody
      } catch {
        parsed = undefined
      }
    }
    const remoteCode = nonEmptyString(parsed?.error?.code)
    const remoteMessage = nonEmptyString(parsed?.error?.message) ?? (text.trim() || `Supervisor returned HTTP ${response.status}`)

    if (response.status === 401 || response.status === 403) {
      throw new AppError(502, 'supervisor_auth_failed', remoteMessage)
    }
    if (response.status >= 500) {
      throw new AppError(502, remoteCode ?? 'supervisor_error', remoteMessage)
    }
    throw new AppError(response.status, remoteCode ?? 'supervisor_request_failed', remoteMessage)
  }

  return response
}

async function supervisorJson<T = Record<string, unknown>>(routePath: string, options?: SupervisorFetchOptions): Promise<T> {
  const response = await supervisorFetch(routePath, options)
  try {
    return (await response.json()) as T
  } catch {
    throw new AppError(502, 'supervisor_invalid_response', 'Desktop supervisor returned invalid JSON.')
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function normalizeRelayStatus(raw: unknown): HostRelayStatus {
  const data = asRecord(raw)
  const state = data.state === 'connecting' || data.state === 'connected' || data.state === 'error'
    ? data.state
    : 'disconnected'
  return HostRelayStatus.parse({
    state,
    slug: nonEmptyString(data.slug),
    publicUrl: nonEmptyString(data.publicUrl),
    relayUrl: nonEmptyString(data.relayUrl),
    connectedAt: optionalIsoTime(data.connectedAt),
    lastError: nonEmptyString(data.lastError),
    activeConns: typeof data.activeConns === 'number' ? Math.trunc(data.activeConns) : 0,
    bytesIn: typeof data.bytesIn === 'number' ? Math.trunc(data.bytesIn) : 0,
    bytesOut: typeof data.bytesOut === 'number' ? Math.trunc(data.bytesOut) : 0,
  })
}

function normalizeHostStatus(raw: unknown, isLocalClient: boolean): HostStatus {
  const data = asRecord(raw)
  const serverPort = typeof data.serverPort === 'number' ? Math.trunc(data.serverPort) : getConfig().PORT
  const pgPort = typeof data.pgPort === 'number'
    ? Math.trunc(data.pgPort)
    : typeof data.postgresPort === 'number'
      ? Math.trunc(data.postgresPort)
      : 0

  let lanUrls: string[] = []
  if (Array.isArray(data.lanUrls)) {
    lanUrls = data.lanUrls.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
  } else if (Array.isArray(data.lanAddresses)) {
    lanUrls = data.lanAddresses
      .map((entry) => {
        if (typeof entry === 'string') return entry
        const ip = nonEmptyString(asRecord(entry).ip)
        return ip ? `http://${ip}:${serverPort}` : ''
      })
      .filter(Boolean)
  }

  const diskRaw = asRecord(data.diskUsage)
  const databaseBytes = typeof diskRaw.databaseBytes === 'number' ? diskRaw.databaseBytes : 0
  const assetsBytes = typeof diskRaw.assetsBytes === 'number'
    ? diskRaw.assetsBytes
    : typeof diskRaw.artworkBytes === 'number'
      ? diskRaw.artworkBytes
      : 0
  const transcodesBytes = typeof diskRaw.transcodesBytes === 'number' ? diskRaw.transcodesBytes : 0
  const backupsBytes = typeof diskRaw.backupsBytes === 'number' ? diskRaw.backupsBytes : 0
  const totalBytes = typeof diskRaw.totalBytes === 'number'
    ? diskRaw.totalBytes
    : databaseBytes + assetsBytes + transcodesBytes + backupsBytes

  const lanUrl = nonEmptyString(data.lanUrl) ?? lanUrls[0]

  return HostStatus.parse({
    state: nonEmptyString(data.state) ?? 'unknown',
    lastError: nonEmptyString(data.lastError),
    appVersion: typeof data.appVersion === 'string' ? data.appVersion : '',
    activeVersion: nonEmptyString(data.activeVersion) ?? nonEmptyString(data.activeRuntimeVersion),
    serverPort,
    pgPort,
    usingExternalDb: Boolean(data.usingExternalDb ?? data.externalDb ?? false),
    bindLan: Boolean(data.bindLan),
    lanDiscovery: Boolean(data.lanDiscovery),
    localUrl: nonEmptyString(data.localUrl) ?? `http://localhost:${serverPort}`,
    lanUrls,
    lanUrl,
    publicUrl: nonEmptyString(data.publicUrl),
    relayEnabled: Boolean(data.relayEnabled),
    relayStatus: normalizeRelayStatus(data.relayStatus),
    relayFingerprint: nonEmptyString(data.relayFingerprint),
    startAtLogin: Boolean(data.startAtLogin),
    preventSleep: Boolean(data.preventSleep),
    startedAt: optionalIsoTime(data.startedAt) ?? null,
    diskUsage: {
      databaseBytes,
      assetsBytes,
      transcodesBytes,
      backupsBytes,
      totalBytes,
    },
    isLocalClient,
  })
}

function normalizeHostConfig(raw: unknown): HostConfig {
  const data = asRecord(raw)
  const relayRaw = asRecord(data.relay)
  return HostConfig.parse({
    serverPort: typeof data.serverPort === 'number' ? Math.trunc(data.serverPort) : getConfig().PORT,
    bindLan: Boolean(data.bindLan),
    lanDiscovery: Boolean(data.lanDiscovery),
    startAtLogin: Boolean(data.startAtLogin),
    preventSleep: Boolean(data.preventSleep),
    databaseUrl: nonEmptyString(data.databaseUrl),
    publicUrl: nonEmptyString(data.publicUrl),
    updateManifest: nonEmptyString(data.updateManifest),
    logLevel: nonEmptyString(data.logLevel),
    relay: {
      enabled: Boolean(relayRaw.enabled),
      url: typeof relayRaw.url === 'string' ? relayRaw.url : '',
      slug: typeof relayRaw.slug === 'string' ? relayRaw.slug : '',
      publicUrl: typeof relayRaw.publicUrl === 'string' ? relayRaw.publicUrl : '',
    },
  })
}

function normalizeBackupEntry(raw: unknown): HostBackupEntry {
  const data = asRecord(raw)
  return HostBackupEntry.parse({
    name: String(data.name ?? ''),
    size: typeof data.size === 'number' ? data.size : 0,
    createdAt: String(data.createdAt ?? ''),
  })
}

function normalizeUpdateCheck(raw: unknown): HostUpdateCheckResult {
  const data = asRecord(raw)
  return HostUpdateCheckResult.parse({
    currentVersion: String(data.currentVersion ?? ''),
    latestVersion: String(data.latestVersion ?? ''),
    updateAvailable: Boolean(data.updateAvailable),
    changelog: nonEmptyString(data.changelog),
    releasedAt: optionalIsoTime(data.releasedAt),
    platform: String(data.platform ?? ''),
    assetAvailable: Boolean(data.assetAvailable),
    signatureValid: Boolean(data.signatureValid),
  })
}

function buildEndpoints(
  localUrl: string,
  lanUrl: string | undefined,
  publicUrl: string | undefined,
  relayActive: boolean,
): ConnectEndpoint[] {
  const endpoints: ConnectEndpoint[] = []
  const seen = new Set<string>()

  const push = (kind: ConnectEndpoint['kind'], label: string, description: string, url: string | undefined) => {
    if (!url) return
    const clean = trimTrailingSlash(url)
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    endpoints.push({ kind, label, description, url: clean, qrSvg: qrCodeDataUrl(clean) })
  }

  push('local', 'This computer', 'Direct loopback address on the host machine.', localUrl)
  push('lan', 'Local network', 'Use on Wi-Fi from your phone, tablet, or TV.', lanUrl)
  push(
    'public',
    'Remote access',
    relayActive ? 'Reach your server from anywhere through your relay.' : 'Public URL configured for remote access.',
    publicUrl,
  )

  return endpoints
}

/** Builds connection endpoints and QR codes for both Docker/standalone and supervised desktop installs. */
export async function buildConnectInfo(request: FastifyRequest): Promise<ConnectInfo> {
  const config = getConfig()
  const supervised = isSupervised(config)

  if (supervised) {
    const [statusRaw, configRaw] = await Promise.all([
      supervisorJson('/api/status'),
      supervisorJson('/api/config'),
    ])
    const status = normalizeHostStatus(statusRaw, isLoopbackIp(request.ip))
    const hostConfig = normalizeHostConfig(configRaw)

    const localUrl = trimTrailingSlash(status.localUrl || `http://localhost:${status.serverPort}`)
    const lanUrl = status.bindLan ? (status.lanUrl ?? status.lanUrls[0]) : undefined
    const publicUrl = status.publicUrl ?? (hostConfig.relay.publicUrl || hostConfig.publicUrl || config.PUBLIC_URL)
    const relayUrl = nonEmptyString(hostConfig.relay.url) ?? nonEmptyString(status.relayStatus.relayUrl) ?? null
    const relaySlug = nonEmptyString(hostConfig.relay.slug) ?? nonEmptyString(status.relayStatus.slug) ?? null
    const relayPublicUrl = nonEmptyString(hostConfig.relay.publicUrl) ?? nonEmptyString(status.relayStatus.publicUrl) ?? null
    const relayFingerprint = status.relayFingerprint ?? null

    return ConnectInfo.parse({
      endpoints: buildEndpoints(localUrl, lanUrl, publicUrl, status.relayEnabled),
      bonjourEnabled: status.lanDiscovery,
      supervised: true,
      relayEnabled: status.relayEnabled,
      relayUrl,
      relaySlug,
      relayPublicUrl,
      relayFingerprint,
      relayStatus: status.relayStatus,
    })
  }

  const port = config.PORT
  const localUrl = `http://localhost:${port}`
  const lanIps = isLoopbackBindHost(config.HOST) ? [] : discoverLanIpv4()
  const lanUrl = lanIps[0] ? `http://${lanIps[0]}:${port}` : undefined
  const publicUrl = config.PUBLIC_URL ? trimTrailingSlash(config.PUBLIC_URL) : undefined

  return ConnectInfo.parse({
    endpoints: buildEndpoints(localUrl, lanUrl, publicUrl, false),
    bonjourEnabled: Boolean(config.SQUIRMY_LAN_DISCOVERY),
    supervised: false,
    relayEnabled: false,
    relayUrl: null,
    relaySlug: null,
    relayPublicUrl: null,
    relayFingerprint: null,
    relayStatus: null,
  })
}

async function streamSupervisorDownload(reply: FastifyReply, routePath: string, fallbackFilename: string) {
  const response = await supervisorFetch(routePath, {
    accept: 'application/gzip, application/octet-stream, */*',
    timeoutMs: LONG_TIMEOUT_MS,
  })
  const contentType = response.headers.get('content-type') ?? 'application/gzip'
  const disposition = response.headers.get('content-disposition') ?? `attachment; filename="${fallbackFilename}"`
  reply
    .header('content-type', contentType)
    .header('content-disposition', disposition)
    .header('cache-control', 'no-store')
  if (!response.body) return reply.send(Buffer.alloc(0))
  return reply.send(Readable.fromWeb(response.body as unknown as NodeReadableStream))
}

/** Registers `/admin/connect` and `/admin/host/*` routes inside the admin scope (protected by `requireAdmin`). */
export function registerHostRoutes(app: FastifyInstance) {
  app.get('/admin/connect', async (request): Promise<ConnectInfo> => buildConnectInfo(request))

  app.get('/admin/host/status', async (request): Promise<HostStatus> => {
    const raw = await supervisorJson('/api/status')
    return normalizeHostStatus(raw, isLoopbackIp(request.ip))
  })

  app.get('/admin/host/config', async (): Promise<HostConfig> => {
    const raw = await supervisorJson('/api/config')
    return normalizeHostConfig(raw)
  })

  app.patch('/admin/host/config', async (request): Promise<HostConfig> => {
    const patch = UpdateHostConfigRequest.parse(request.body ?? {})
    // Supervisor PUT /api/config expects the complete config object; merge onto current values to preserve unmanaged fields.
    const current = await supervisorJson<Record<string, unknown>>('/api/config')
    const merged: Record<string, unknown> = { ...current }
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) merged[key] = value
    }
    const updated = await supervisorJson('/api/config', { method: 'PUT', json: merged })
    return normalizeHostConfig(updated)
  })

  app.post('/admin/host/restart', async (): Promise<Ok> => {
    await supervisorFetch('/api/server/restart', { method: 'POST' })
    return { ok: true }
  })

  app.post('/admin/host/relay/register', async (request): Promise<HostRelayRegisterResponse> => {
    const body = HostRelayRegisterRequest.parse(request.body ?? {})
    const raw = await supervisorJson<Record<string, unknown>>('/api/relay/register', { method: 'POST', json: body })
    return HostRelayRegisterResponse.parse(raw.registration ?? raw)
  })

  app.post('/admin/host/relay/toggle', async (request): Promise<HostStatus> => {
    const body = HostRelayToggleRequest.parse(request.body)
    const raw = await supervisorJson('/api/relay/toggle', { method: 'POST', json: body })
    return normalizeHostStatus(raw, isLoopbackIp(request.ip))
  })

  app.post('/admin/host/relay/reconnect', async (): Promise<Ok> => {
    await supervisorFetch('/api/relay/reconnect', { method: 'POST' })
    return { ok: true }
  })

  app.post('/admin/host/relay/rotate-key', async (request): Promise<HostStatus> => {
    const raw = await supervisorJson<Record<string, unknown>>('/api/relay/rotate-key', { method: 'POST' })
    const statusRaw = asRecord(raw.status ?? raw)
    if (!statusRaw.relayFingerprint && typeof raw.fingerprint === 'string') {
      statusRaw.relayFingerprint = raw.fingerprint
    }
    return normalizeHostStatus(statusRaw, isLoopbackIp(request.ip))
  })

  async function supervisorBackups(): Promise<HostBackupList> {
    const raw = await supervisorJson<Record<string, unknown>>('/api/backups')
    const items = Array.isArray(raw.items) ? raw.items.map(normalizeBackupEntry) : []
    return HostBackupList.parse({ items, creating: false, error: null, includesSecret: true })
  }

  // Backups: the desktop app makes its own; any other server makes them itself (backup/create.ts).
  app.get('/admin/host/backups', async (): Promise<HostBackupList> => (isSupervised() ? supervisorBackups() : listBackups()))

  app.post('/admin/host/backups', async (): Promise<HostBackupList> => {
    if (!isSupervised()) {
      startBackup()
      return listBackups()
    }
    await supervisorFetch('/api/backup', { method: 'POST', timeoutMs: LONG_TIMEOUT_MS })
    return supervisorBackups()
  })

  // An archive holds the key, every password hash and every saved credential, so a borrowed
  // session alone may not take one.
  app.post('/admin/host/backups/:name/download', {
    preHandler: limiter(app, 'backup-download-user', 10, request => requireUser(request).id),
  }, async (request): Promise<HostBackupDownload> => {
    const { name } = BackupNameParams.parse(request.params)
    const safeName = validateBackupName(name)
    const user = await reauthenticate(request, HostBackupDownloadRequest.parse(request.body ?? {}).currentPassword)
    return { url: `${API_PREFIX}/admin/host/backups/${encodeURIComponent(safeName)}?token=${downloadToken(user.id, safeName)}` }
  })

  app.get('/admin/host/backups/:name', async (request, reply) => {
    const { name } = BackupNameParams.parse(request.params)
    const safeName = validateBackupName(name)
    if (!isDownloadToken(DownloadQuery.parse(request.query).token ?? '', requireUser(request).id, safeName)) {
      throw forbidden('Confirm your password to download a backup.', 'reauth_required')
    }
    if (!isSupervised()) {
      const { size, stream } = await openBackup(safeName)
      return reply
        .header('content-type', 'application/gzip')
        .header('content-length', size)
        .header('content-disposition', `attachment; filename="${safeName}"`)
        .header('cache-control', 'no-store')
        .send(stream)
    }
    return streamSupervisorDownload(reply, `/api/backups/${encodeURIComponent(safeName)}`, safeName)
  })

  app.delete('/admin/host/backups/:name', async (request): Promise<Ok> => {
    const { name } = BackupNameParams.parse(request.params)
    const safeName = validateBackupName(name)
    if (isSupervised()) await supervisorFetch(`/api/backups/${encodeURIComponent(safeName)}`, { method: 'DELETE' })
    else await deleteBackup(safeName)
    return { ok: true }
  })

  app.post('/admin/host/restore', async (request): Promise<Ok> => {
    requireSupervised()
    // The archive's SQL runs as the embedded database's superuser, which can run
    // programs as the desktop user, so a restore is not something a remote admin
    // session may trigger.
    requireLocalClient(request)
    if (!request.isMultipart()) {
      throw badRequest('Send the backup archive as multipart/form-data', 'not_multipart')
    }
    const part = await request.file()
    if (!part) throw badRequest("Form field 'file' is required", 'missing_file')
    if (part.fieldname !== 'file') {
      part.file.resume()
      throw badRequest("Form field 'file' is required", 'missing_file')
    }
    await supervisorFetch('/api/restore', {
      method: 'POST',
      contentType: 'application/gzip',
      body: Readable.toWeb(part.file) as unknown as RequestInit['body'],
      duplex: 'half',
      timeoutMs: LONG_TIMEOUT_MS,
    })
    return { ok: true }
  })

  app.post('/admin/host/updates/check', async (): Promise<HostUpdateCheckResult> => {
    const raw = await supervisorJson('/api/updates/check', { method: 'POST', timeoutMs: 60_000 })
    return normalizeUpdateCheck(raw)
  })

  app.post('/admin/host/updates/install', async (request): Promise<Ok> => {
    const body = HostUpdateInstallRequest.parse(request.body ?? {})
    await supervisorFetch('/api/updates/install', { method: 'POST', json: body, timeoutMs: LONG_TIMEOUT_MS })
    return { ok: true }
  })

  app.get('/admin/host/logs', async (request): Promise<HostLogList> => {
    const query = HostLogsQuery.parse(request.query)
    if (!isSupervised()) {
      const { source = 'all', limit = 500 } = query
      return { items: source === 'all' || source === 'server' ? recentLogs(limit) : [] }
    }
    const params = new URLSearchParams()
    if (query.source) params.set('source', query.source)
    if (query.limit !== undefined) params.set('limit', String(query.limit))
    const suffix = params.size ? `?${params.toString()}` : ''
    const raw = await supervisorJson<Record<string, unknown>>(`/api/logs${suffix}`)
    const items = Array.isArray(raw.items)
      ? raw.items.map((entry) => {
          const record = asRecord(entry)
          return {
            timestamp: String(record.timestamp ?? ''),
            source: String(record.source ?? ''),
            line: typeof record.line === 'string' ? record.line : String(record.message ?? ''),
          }
        })
      : []
    return HostLogList.parse({ items })
  })

  app.get('/admin/host/diagnostics', async (_request, reply) =>
    streamSupervisorDownload(reply, '/api/diagnostics', 'squirmy-diagnostics.tar.gz'))

  app.post('/admin/host/pick-folder', async (request): Promise<HostPickFolderResponse> => {
    requireLocalClient(request)
    const body = HostPickFolderRequest.parse(request.body ?? {})
    const raw = await supervisorJson<Record<string, unknown>>('/api/dialog/folder', {
      method: 'POST',
      json: body,
      timeoutMs: LONG_TIMEOUT_MS,
    })
    const cancelled = Boolean(raw.cancelled)
    const chosen = nonEmptyString(raw.path)
    return HostPickFolderResponse.parse({
      cancelled,
      path: cancelled || !chosen ? null : chosen,
    })
  })

  app.post('/admin/host/open-folder', async (request): Promise<Ok> => {
    requireLocalClient(request)
    const { kind } = HostOpenFolderRequest.parse(request.body)
    await supervisorFetch(kind === 'data' ? '/api/open/data' : '/api/open/logs', { method: 'POST' })
    return { ok: true }
  })
}
