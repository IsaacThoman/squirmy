import os from 'node:os'
import Bonjour, { type Browser, type Service } from 'bonjour-service'
import type {
  DesktopDiscoveredServer,
  DesktopDiscoverySnapshot,
  DesktopProbeResult,
} from './globals'
import { isLoopbackHost, isPrivateOrLocalHost, normalizeServerUrl } from './security'

export const LOCAL_SQUIRMY_URL = 'http://127.0.0.1:4747'
export const PROBE_TIMEOUT_MS = 5_000
export const SEARCHING_WINDOW_MS = 5_000
export const MAX_BONJOUR_ENTRIES = 32
const PREFERRED_GRACE_MS = 1_500
const SETUP_STATUS_SUFFIX = '/api/v1/setup/status'

const TLS_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REVOKED',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_CERT_AUTHORITY_INVALID',
  'ERR_CERT_COMMON_NAME_INVALID',
  'ERR_CERT_DATE_INVALID',
])

const PERMISSION_ERROR_CODES = new Set(['EACCES', 'EPERM'])

export interface ValidatedSetupStatus {
  needsSetup: boolean
  serverName: string
  version: string
}

export interface BonjourLike {
  find(options: { type: string; protocol?: 'tcp' | 'udp' }): BrowserLike
  destroy(callback?: () => void): void
  server?: { mdns?: { on?(event: string, listener: (error: unknown) => void): unknown } }
}

export interface BrowserLike {
  on(event: 'up' | 'down' | 'srv-update' | 'txt-update', listener: (service: ServiceLike) => void): unknown
  stop(): void
  update?(): void
}

export interface ServiceLike {
  name: string
  host?: string
  port?: number
  addresses?: string[]
  referer?: { address?: string; family?: string }
  fqdn?: string
}

export interface ServerDiscoveryDependencies {
  fetchImpl?: typeof fetch
  createBonjour?: (onError: (error: unknown) => void) => BonjourLike
  getNetworkInterfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>
  getHostname?: () => string
  searchingWindowMs?: number
  probeTimeoutMs?: number
  localUrl?: string
  onChanged?: (snapshot: DesktopDiscoverySnapshot) => void
}

export function validateSetupStatusPayload(value: unknown): ValidatedSetupStatus | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (
    typeof record.needsSetup !== 'boolean'
    || typeof record.serverName !== 'string'
    || typeof record.version !== 'string'
  ) {
    return null
  }
  return {
    needsSetup: record.needsSetup,
    serverName: record.serverName.trim() || 'Squirmy Server',
    version: record.version.trim(),
  }
}

function isCertificateError(error: unknown): boolean {
  const queue: unknown[] = [error]
  const seen = new Set<unknown>()
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current || seen.has(current)) continue
    seen.add(current)
    if (typeof current === 'object') {
      const record = current as { code?: unknown; message?: unknown; cause?: unknown }
      if (typeof record.code === 'string' && TLS_ERROR_CODES.has(record.code)) return true
      if (typeof record.message === 'string') {
        const lower = record.message.toLowerCase()
        if (
          lower.includes('certificate')
          || lower.includes('self-signed')
          || lower.includes('self signed')
          || lower.includes('unable to verify')
          || lower.includes('err_cert_')
        ) {
          return true
        }
      }
      if (record.cause !== undefined) queue.push(record.cause)
    }
  }
  return false
}

function isPermissionDeniedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as { code?: unknown; message?: unknown }
  if (typeof record.code === 'string' && PERMISSION_ERROR_CODES.has(record.code)) return true
  if (typeof record.message === 'string') {
    const lower = record.message.toLowerCase()
    if (lower.includes('permission denied') || lower.includes('operation not permitted')) return true
  }
  return false
}

function reachedRoot(candidate: string, responseUrl: string | undefined): string {
  if (!responseUrl || !/^https?:\/\//i.test(responseUrl)) return candidate
  const cleaned = responseUrl.replace(/[?#].*$/, '')
  if (!cleaned.endsWith(SETUP_STATUS_SUFFIX)) return candidate
  return cleaned.slice(0, -SETUP_STATUS_SUFFIX.length).replace(/\/+$/, '')
}

async function fetchWithDeadline(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  allowRedirects: boolean,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onOuterAbort = () => controller.abort()
  if (outerSignal?.aborted) controller.abort()
  else outerSignal?.addEventListener('abort', onOuterAbort, { once: true })
  try {
    return await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Squirmy-Client': 'squirmy-desktop',
      },
      credentials: 'omit',
      redirect: allowRedirects ? 'follow' : 'manual',
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
    outerSignal?.removeEventListener('abort', onOuterAbort)
  }
}

async function probeCandidate(
  candidate: string,
  explicitHttps: boolean,
  allowRedirects: boolean,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<DesktopProbeResult> {
  const candidateUrl = new URL(candidate)
  const host = candidateUrl.hostname.replace(/^\[|\]$/g, '')
  let response: Response
  try {
    response = await fetchWithDeadline(
      `${candidate}${SETUP_STATUS_SUFFIX}`,
      fetchImpl,
      timeoutMs,
      allowRedirects,
      signal,
    )
  } catch (error) {
    if (isCertificateError(error)) {
      return {
        ok: false,
        code: 'certificate',
        host,
        message: 'Couldn’t verify this server’s certificate. Check the address or contact its owner.',
      }
    }
    return {
      ok: false,
      code: 'unreachable',
      host,
      message: `Can’t reach ${host}. Check the address and make sure the server is running.`,
    }
  }

  if (!allowRedirects && (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400))) {
    return {
      ok: false,
      code: 'not_squirmy',
      host,
      message: 'This address didn’t return a Squirmy Server.',
    }
  }

  if (response.status >= 500) {
    return {
      ok: false,
      code: 'service_unavailable',
      host,
      message: 'The server isn’t ready. Try again in a moment.',
    }
  }

  if (!response.ok) {
    return {
      ok: false,
      code: 'not_squirmy',
      host,
      message: 'This address didn’t return a Squirmy Server.',
    }
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    return {
      ok: false,
      code: 'not_squirmy',
      host,
      message: 'This address didn’t return a Squirmy Server.',
    }
  }

  const status = validateSetupStatusPayload(body)
  if (!status) {
    return {
      ok: false,
      code: 'not_squirmy',
      host,
      message: 'This address didn’t return a Squirmy Server.',
    }
  }

  const finalBaseUrl = reachedRoot(candidate, response.url)
  let finalParsed: URL
  try {
    finalParsed = new URL(finalBaseUrl)
  } catch {
    return {
      ok: false,
      code: 'not_squirmy',
      host,
      message: 'This address didn’t return a Squirmy Server.',
    }
  }

  // Block HTTPS-to-HTTP downgrades for explicit HTTPS or any public candidate/target, and block any redirect onto public HTTP.
  if (
    finalParsed.protocol === 'http:'
    && (
      explicitHttps
      || !isPrivateOrLocalHost(candidateUrl.hostname)
      || !isPrivateOrLocalHost(finalParsed.hostname)
    )
  ) {
    return {
      ok: false,
      code: 'public_http',
      host: finalParsed.hostname.replace(/^\[|\]$/g, ''),
      message: 'Use an HTTPS address for a server outside your network.',
    }
  }

  const finalHost = finalParsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const originalHost = host.toLowerCase()
  const hostChanged = finalHost !== originalHost

  return {
    ok: true,
    baseUrl: finalBaseUrl,
    serverName: status.serverName,
    version: status.version,
    needsSetup: status.needsSetup,
    ...(hostChanged ? { hostChanged: true, originalHost } : {}),
  }
}

function failurePriority(code: Extract<DesktopProbeResult, { ok: false }>['code']): number {
  switch (code) {
    case 'certificate': return 5
    case 'public_http': return 4
    case 'service_unavailable': return 3
    case 'not_squirmy': return 2
    case 'unreachable': return 1
    case 'invalid_url': return 0
  }
}

async function preferredAttempt(
  attempts: readonly Promise<DesktopProbeResult>[],
  graceMs: number,
): Promise<DesktopProbeResult> {
  return new Promise((resolve) => {
    const results: (DesktopProbeResult | undefined)[] = new Array(attempts.length)
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false

    const finish = (value: DesktopProbeResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }

    const settle = (graceElapsed: boolean) => {
      for (let index = 0; index < attempts.length; index += 1) {
        const result = results[index]
        if (!result) {
          if (graceElapsed) continue
          const laterOk = results.some((candidate, candidateIndex) => candidateIndex > index && candidate?.ok)
          if (laterOk && !timer) {
            timer = setTimeout(() => settle(true), graceMs)
          }
          return
        }
        if (result.ok) {
          finish(result)
          return
        }
      }

      if (results.every((entry) => entry !== undefined)) {
        const failures = results.filter((entry): entry is Extract<DesktopProbeResult, { ok: false }> => Boolean(entry && !entry.ok))
        failures.sort((a, b) => failurePriority(b.code) - failurePriority(a.code))
        finish(failures[0]!)
      }
    }

    attempts.forEach((attempt, index) => {
      void attempt.then((result) => {
        results[index] = result
        settle(false)
      })
    })
  })
}

export async function probeSquirmyServer(
  rawUrl: string,
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal; allowRedirects?: boolean },
): Promise<DesktopProbeResult> {
  const normalized = normalizeServerUrl(rawUrl)
  if (!normalized.ok) {
    return {
      ok: false,
      code: normalized.code,
      ...(normalized.host ? { host: normalized.host } : {}),
      message: normalized.message,
    }
  }

  const fetchImpl = options?.fetchImpl ?? fetch
  const timeoutMs = options?.timeoutMs ?? PROBE_TIMEOUT_MS
  const allowRedirects = options?.allowRedirects ?? true
  const controller = new AbortController()
  const onOuterAbort = () => controller.abort()
  if (options?.signal?.aborted) controller.abort()
  else options?.signal?.addEventListener('abort', onOuterAbort, { once: true })

  try {
    const explicitHttps = normalized.explicitScheme && normalized.canonical.startsWith('https://')
    const attempts = normalized.candidates.map((candidate) => (
      probeCandidate(candidate, explicitHttps, allowRedirects, fetchImpl, timeoutMs, controller.signal)
    ))
    return await preferredAttempt(attempts, PREFERRED_GRACE_MS)
  } finally {
    controller.abort()
    options?.signal?.removeEventListener('abort', onOuterAbort)
  }
}

function defaultCreateBonjour(onError: (error: unknown) => void): BonjourLike {
  const BonjourConstructor = typeof Bonjour === 'function'
    ? Bonjour
    : (Bonjour as unknown as { Bonjour: typeof Bonjour }).Bonjour
  return new BonjourConstructor({}, onError) as unknown as BonjourLike
}

function serviceKey(service: ServiceLike): string {
  return service.fqdn || `${service.name}:${service.host ?? ''}:${service.port ?? ''}`
}

function tryNormalizePrivateHttp(host: string | undefined, port: number): string | null {
  const trimmed = host?.replace(/\.$/, '').trim()
  if (!trimmed) return null
  const formattedHost = trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed
  const normalized = normalizeServerUrl(`http://${formattedHost}:${port}`)
  if (!normalized.ok || !normalized.isPrivate) return null
  return normalized.canonical
}

function candidateBaseUrlFromService(service: ServiceLike): string | null {
  const port = service.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null

  const fromHost = tryNormalizePrivateHttp(service.host, port)
  if (fromHost) return fromHost

  const addresses = service.addresses ?? []
  for (const address of addresses) {
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) {
      const candidate = tryNormalizePrivateHttp(address, port)
      if (candidate) return candidate
    }
  }
  for (const address of addresses) {
    const candidate = tryNormalizePrivateHttp(address, port)
    if (candidate) return candidate
  }
  return tryNormalizePrivateHttp(service.referer?.address, port)
}

function localMachineInfo(
  getNetworkInterfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>,
  getHostname: () => string,
): { addresses: Set<string>; hosts: Set<string> } {
  const addresses = new Set<string>(['127.0.0.1', '::1'])
  try {
    const interfaces = getNetworkInterfaces()
    for (const entries of Object.values(interfaces)) {
      if (!entries) continue
      for (const entry of entries) {
        if (entry.address) addresses.add(entry.address.toLowerCase())
      }
    }
  } catch {
    // Ignore interface lookup errors on restricted systems.
  }

  const hosts = new Set<string>(['localhost', 'localhost.local'])
  try {
    const full = getHostname().trim().toLowerCase().replace(/\.$/, '')
    if (full) {
      hosts.add(full)
      const short = full.split('.')[0]!
      if (short) {
        hosts.add(short)
        hosts.add(`${short}.local`)
      }
    }
  } catch {
    // Ignore hostname lookup errors.
  }
  return { addresses, hosts }
}

function portOf(baseUrl: string): number {
  const parsed = new URL(baseUrl)
  if (parsed.port) return Number(parsed.port)
  return parsed.protocol === 'https:' ? 443 : 80
}

interface VerifiedEntry {
  server: DesktopDiscoveredServer
  serviceKey: string
  addresses: string[]
  port: number
}

export class ServerDiscovery {
  private readonly fetchImpl: typeof fetch
  private readonly createBonjour: (onError: (error: unknown) => void) => BonjourLike
  private readonly getNetworkInterfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>
  private readonly getHostname: () => string
  private readonly searchingWindowMs: number
  private readonly probeTimeoutMs: number
  private readonly localUrl: string
  private readonly onChanged?: (snapshot: DesktopDiscoverySnapshot) => void

  private bonjour: BonjourLike | null = null
  private browser: BrowserLike | null = null
  private searchTimer: ReturnType<typeof setTimeout> | undefined
  private probeController: AbortController | null = null
  private searching = false
  private permissionDenied = false
  private running = false
  private entries = new Map<string, VerifiedEntry>()
  private pendingBonjourKeys = new Set<string>()
  private generation = 0

  constructor(deps: ServerDiscoveryDependencies = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.createBonjour = deps.createBonjour ?? defaultCreateBonjour
    this.getNetworkInterfaces = deps.getNetworkInterfaces ?? (() => os.networkInterfaces())
    this.getHostname = deps.getHostname ?? (() => os.hostname())
    this.searchingWindowMs = deps.searchingWindowMs ?? SEARCHING_WINDOW_MS
    this.probeTimeoutMs = deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS
    this.localUrl = deps.localUrl ?? LOCAL_SQUIRMY_URL
    this.onChanged = deps.onChanged
  }

  getSnapshot(): DesktopDiscoverySnapshot {
    const machine = localMachineInfo(this.getNetworkInterfaces, this.getHostname)
    const localPorts = new Set<number>()
    for (const entry of this.entries.values()) {
      if (entry.server.local) localPorts.add(entry.port)
    }

    const byBaseUrl = new Map<string, DesktopDiscoveredServer>()
    for (const entry of this.entries.values()) {
      const host = new URL(entry.server.baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase()
      const isSameMachineAlias = !entry.server.local
        && localPorts.has(entry.port)
        && (
          isLoopbackHost(host)
          || machine.hosts.has(host)
          || machine.addresses.has(host)
          || entry.addresses.some((address) => machine.addresses.has(address.toLowerCase()))
        )
      if (isSameMachineAlias) continue

      const existing = byBaseUrl.get(entry.server.baseUrl)
      if (!existing || (!existing.local && entry.server.local)) {
        byBaseUrl.set(entry.server.baseUrl, entry.server)
      }
    }

    const servers = [...byBaseUrl.values()].sort((a, b) => {
      if (a.local !== b.local) return a.local ? -1 : 1
      const nameCompare = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      if (nameCompare !== 0) return nameCompare
      return a.baseUrl.localeCompare(b.baseUrl)
    })

    return {
      searching: this.searching,
      permissionDenied: this.permissionDenied,
      servers,
    }
  }

  async start(): Promise<DesktopDiscoverySnapshot> {
    if (this.running) return this.refresh()
    this.running = true
    this.permissionDenied = false
    this.entries.clear()
    this.pendingBonjourKeys.clear()
    this.generation += 1
    this.beginSearchWindow()
    this.startBonjour()
    void this.probeLocal(this.generation)
    const snapshot = this.getSnapshot()
    this.emit(snapshot)
    return snapshot
  }

  async refresh(): Promise<DesktopDiscoverySnapshot> {
    if (!this.running) return this.start()
    this.permissionDenied = false
    this.generation += 1
    const generation = this.generation
    this.probeController?.abort()
    this.probeController = new AbortController()
    this.beginSearchWindow()

    // Re-probe local loopback and restart Bonjour browse so newly granted Local Network access works.
    this.stopBonjour()
    this.entries.clear()
    this.pendingBonjourKeys.clear()
    this.startBonjour()
    void this.probeLocal(generation)

    const snapshot = this.getSnapshot()
    this.emit(snapshot)
    return snapshot
  }

  stop(): void {
    this.running = false
    this.generation += 1
    clearTimeout(this.searchTimer)
    this.searchTimer = undefined
    this.searching = false
    this.probeController?.abort()
    this.probeController = null
    this.stopBonjour()
    this.entries.clear()
    this.pendingBonjourKeys.clear()
  }

  private bonjourEntryCount(): number {
    let count = 0
    for (const key of this.entries.keys()) {
      if (key !== '__local__') count += 1
    }
    return count
  }

  private beginSearchWindow(): void {
    clearTimeout(this.searchTimer)
    this.searching = true
    if (!this.probeController || this.probeController.signal.aborted) {
      this.probeController = new AbortController()
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = undefined
      if (!this.running) return
      this.searching = false
      this.emit(this.getSnapshot())
    }, this.searchingWindowMs)
    this.searchTimer.unref?.()
  }

  private startBonjour(): void {
    const handleBonjourError = (error: unknown) => {
      if (!this.running) return
      if (isPermissionDeniedError(error)) {
        this.permissionDenied = true
        this.emit(this.getSnapshot())
      }
    }

    try {
      const bonjour = this.createBonjour(handleBonjourError)
      this.bonjour = bonjour
      // multicast-dns can emit 'error'/'warning' directly on its EventEmitter when multicast bind fails.
      bonjour.server?.mdns?.on?.('error', handleBonjourError)
      bonjour.server?.mdns?.on?.('warning', handleBonjourError)

      const browser = bonjour.find({ type: 'squirmy', protocol: 'tcp' })
      this.browser = browser
      const generation = this.generation
      const onServiceUp = (service: ServiceLike) => {
        void this.verifyBonjourService(service, generation)
      }
      browser.on('up', onServiceUp)
      browser.on('srv-update', onServiceUp)
      browser.on('txt-update', onServiceUp)
      browser.on('down', (service: ServiceLike) => {
        if (!this.running || generation !== this.generation) return
        const key = serviceKey(service)
        this.pendingBonjourKeys.delete(key)
        if (this.entries.delete(key)) {
          this.emit(this.getSnapshot())
        }
      })
    } catch (error) {
      handleBonjourError(error)
    }
  }

  private stopBonjour(): void {
    const browser = this.browser
    const bonjour = this.bonjour
    this.browser = null
    this.bonjour = null
    try {
      browser?.stop()
    } catch {
      // Ignore cleanup errors when stopping mDNS browser.
    }
    try {
      bonjour?.destroy()
    } catch {
      // Ignore cleanup errors when destroying mDNS socket.
    }
  }

  private async probeLocal(generation: number): Promise<void> {
    const result = await probeSquirmyServer(this.localUrl, {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.probeTimeoutMs,
      signal: this.probeController?.signal,
      allowRedirects: false,
    })
    if (!this.running || generation !== this.generation) return
    if (result.ok) {
      const port = portOf(result.baseUrl)
      this.entries.set('__local__', {
        serviceKey: '__local__',
        addresses: ['127.0.0.1', '::1'],
        port,
        server: {
          id: result.baseUrl,
          name: result.serverName,
          baseUrl: result.baseUrl,
          version: result.version,
          local: true,
          needsSetup: result.needsSetup,
        },
      })
      this.emit(this.getSnapshot())
    } else if (this.entries.delete('__local__')) {
      this.emit(this.getSnapshot())
    }
  }

  private async verifyBonjourService(service: ServiceLike, generation: number): Promise<void> {
    if (!this.running || generation !== this.generation) return
    const key = serviceKey(service)
    if (!this.entries.has(key) && (this.bonjourEntryCount() + this.pendingBonjourKeys.size) >= MAX_BONJOUR_ENTRIES) {
      return
    }
    const baseUrl = candidateBaseUrlFromService(service)
    if (!baseUrl) return

    const advertisedHost = new URL(baseUrl).hostname
    const advertisedLoopback = isLoopbackHost(advertisedHost)

    this.pendingBonjourKeys.add(key)
    let result: DesktopProbeResult
    try {
      result = await probeSquirmyServer(baseUrl, {
        fetchImpl: this.fetchImpl,
        timeoutMs: this.probeTimeoutMs,
        signal: this.probeController?.signal,
        allowRedirects: false,
      })
    } finally {
      this.pendingBonjourKeys.delete(key)
    }

    if (!this.running || generation !== this.generation) return
    if (!result.ok) {
      if (this.entries.delete(key)) this.emit(this.getSnapshot())
      return
    }

    const finalHost = new URL(result.baseUrl).hostname
    // Reject redirected hosts, public destinations, or non-loopback services claiming loopback.
    if (
      result.hostChanged
      || !isPrivateOrLocalHost(finalHost)
      || (isLoopbackHost(finalHost) && !advertisedLoopback)
    ) {
      if (this.entries.delete(key)) this.emit(this.getSnapshot())
      return
    }

    if (!this.entries.has(key) && this.bonjourEntryCount() >= MAX_BONJOUR_ENTRIES) {
      return
    }

    const addresses = [
      ...(service.addresses ?? []),
      ...(service.referer?.address ? [service.referer.address] : []),
    ]
    this.entries.set(key, {
      serviceKey: key,
      addresses,
      port: portOf(result.baseUrl),
      server: {
        id: result.baseUrl,
        name: result.serverName,
        baseUrl: result.baseUrl,
        version: result.version,
        local: isLoopbackHost(finalHost),
        needsSetup: result.needsSetup,
      },
    })
    this.emit(this.getSnapshot())
  }

  private emit(snapshot: DesktopDiscoverySnapshot): void {
    this.onChanged?.(snapshot)
  }
}

export type { Browser, Service }
