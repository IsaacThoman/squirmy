import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { app, safeStorage } from 'electron'
import { serializeByFile, writeFileAtomic } from './atomic-file'
import type { DesktopSavedServer, DesktopServerKind, DesktopStoredSession } from './globals'
import { normalizeServerUrl } from './security'

const VALID_SERVER_KINDS = new Set<DesktopServerKind>(['squirmy', 'subsonic', 'jellyfin', 'plex', 'emby'])

interface EncryptedSessionsEnvelope {
  version: 1
  encrypted: string
}

interface StoredServersFile {
  version: 1
  activeServerUrl: string | null
  servers: DesktopSavedServer[]
}

type SessionMap = Record<string, DesktopStoredSession>

function sessionsPath(): string {
  return path.join(app.getPath('userData'), 'sessions.json')
}

function serversPath(): string {
  return path.join(app.getPath('userData'), 'servers.json')
}

function canonicalSessionServerUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const normalized = normalizeServerUrl(raw)
  return normalized.ok ? normalized.canonical : null
}

function canonicalSavedServerUrl(raw: unknown, kind: DesktopServerKind): string | null {
  if (typeof raw !== 'string') return null
  const normalized = normalizeServerUrl(raw, { allowPublicHttp: kind !== 'squirmy' })
  return normalized.ok ? normalized.canonical : null
}

function validateSession(value: unknown): DesktopStoredSession | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<DesktopStoredSession>
  const serverUrl = canonicalSessionServerUrl(candidate.serverUrl)
  if (!serverUrl) return null
  if (typeof candidate.token !== 'string' || candidate.token.trim().length < 8) return null
  if (typeof candidate.savedAt !== 'string' || !Number.isFinite(Date.parse(candidate.savedAt))) return null
  return {
    serverUrl,
    token: candidate.token,
    ...(typeof candidate.userId === 'string' && candidate.userId ? { userId: candidate.userId } : {}),
    ...(typeof candidate.username === 'string' && candidate.username ? { username: candidate.username } : {}),
    savedAt: candidate.savedAt,
  }
}

function validateSessionMap(raw: unknown): SessionMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: SessionMap = {}
  for (const value of Object.values(raw as Record<string, unknown>)) {
    const valid = validateSession(value)
    if (valid) result[valid.serverUrl] = valid
  }
  return result
}

async function loadEncryptedSessions(file: string): Promise<{ sessions: SessionMap; shouldReEncrypt: boolean }> {
  if (!safeStorage.isEncryptionAvailable()) return { sessions: {}, shouldReEncrypt: false }
  const envelope = JSON.parse(await readFile(file, 'utf8')) as Partial<EncryptedSessionsEnvelope>
  if (envelope.version !== 1 || typeof envelope.encrypted !== 'string') {
    return { sessions: {}, shouldReEncrypt: false }
  }
  const decrypted = await safeStorage.decryptStringAsync(Buffer.from(envelope.encrypted, 'base64'))
  return {
    sessions: validateSessionMap(JSON.parse(decrypted.result) as unknown),
    shouldReEncrypt: Boolean(decrypted.shouldReEncrypt),
  }
}

async function storeEncryptedSessions(file: string, sessions: SessionMap): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure credential storage is unavailable.')
  }
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(sessions))
  const envelope: EncryptedSessionsEnvelope = {
    version: 1,
    encrypted: encrypted.toString('base64'),
  }
  await writeFileAtomic(file, `${JSON.stringify(envelope)}\n`, 0o600)
}

let cachedSessions: { path: string; value: SessionMap } | null = null
let pendingSessionLoad: { path: string; generation: number; promise: Promise<SessionMap> } | null = null
let sessionGeneration = 0

async function readSessionMap(): Promise<SessionMap> {
  if (!safeStorage.isEncryptionAvailable()) return {}
  const file = sessionsPath()
  if (cachedSessions && cachedSessions.path === file) {
    return { ...cachedSessions.value }
  }
  if (pendingSessionLoad && pendingSessionLoad.path === file && pendingSessionLoad.generation === sessionGeneration) {
    const loaded = await pendingSessionLoad.promise
    return safeStorage.isEncryptionAvailable() ? { ...loaded } : {}
  }
  const generation = sessionGeneration
  const promise = (async () => {
    try {
      const { sessions, shouldReEncrypt } = await loadEncryptedSessions(file)
      if (generation === sessionGeneration) {
        cachedSessions = { path: file, value: sessions }
        if (shouldReEncrypt && Object.keys(sessions).length > 0) {
          void serializeByFile(file, async () => {
            if (generation !== sessionGeneration) return
            await storeEncryptedSessions(file, sessions)
          }).catch(() => undefined)
        }
      }
      return sessions
    } catch {
      if (generation === sessionGeneration) {
        cachedSessions = { path: file, value: {} }
      }
      return {}
    }
  })()
  const entry = { path: file, generation, promise }
  pendingSessionLoad = entry
  void promise.finally(() => {
    if (pendingSessionLoad === entry) pendingSessionLoad = null
  })
  return { ...(await promise) }
}

function sortSavedServers(servers: readonly DesktopSavedServer[]): DesktopSavedServer[] {
  return [...servers].sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt))
}

function validateOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`Invalid server ${field}.`)
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function validateSavedServer(value: unknown): DesktopSavedServer | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<DesktopSavedServer>
  if (!VALID_SERVER_KINDS.has(candidate.kind as DesktopServerKind)) return null
  const kind = candidate.kind as DesktopServerKind
  const baseUrl = canonicalSavedServerUrl(candidate.baseUrl, kind)
  if (!baseUrl) return null
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return null
  const lastUsedAt = typeof candidate.lastUsedAt === 'string' && Number.isFinite(Date.parse(candidate.lastUsedAt))
    ? candidate.lastUsedAt
    : new Date(0).toISOString()
  return {
    id: `${kind}:${baseUrl}`,
    kind,
    baseUrl,
    name: candidate.name.trim(),
    ...(typeof candidate.username === 'string' && candidate.username.trim() ? { username: candidate.username.trim() } : {}),
    ...(typeof candidate.libraryId === 'string' && candidate.libraryId.trim() ? { libraryId: candidate.libraryId.trim() } : {}),
    ...(typeof candidate.libraryName === 'string' && candidate.libraryName.trim() ? { libraryName: candidate.libraryName.trim() } : {}),
    lastUsedAt,
  }
}

function canonicalActiveServerUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const normalized = normalizeServerUrl(raw, { allowPublicHttp: true })
  return normalized.ok ? normalized.canonical : null
}

async function readServersFile(): Promise<StoredServersFile> {
  try {
    const raw = JSON.parse(await readFile(serversPath(), 'utf8')) as Partial<StoredServersFile>
    const active = canonicalActiveServerUrl(raw.activeServerUrl)
    const seen = new Map<string, DesktopSavedServer>()
    if (Array.isArray(raw.servers)) {
      for (const item of raw.servers) {
        const valid = validateSavedServer(item)
        if (!valid) continue
        const existing = seen.get(valid.id)
        if (!existing || Date.parse(valid.lastUsedAt) > Date.parse(existing.lastUsedAt)) {
          seen.set(valid.id, valid)
        }
      }
    }
    return {
      version: 1,
      activeServerUrl: active,
      servers: sortSavedServers([...seen.values()]),
    }
  } catch {
    return { version: 1, activeServerUrl: null, servers: [] }
  }
}

async function writeServersFile(data: StoredServersFile): Promise<void> {
  await writeFileAtomic(serversPath(), `${JSON.stringify(data, null, 2)}\n`, 0o600)
}

export async function getActiveServerUrl(): Promise<string | null> {
  const data = await readServersFile()
  return data.activeServerUrl
}

export async function setActiveServerUrl(serverUrl: string | null): Promise<void> {
  const file = serversPath()
  await serializeByFile(file, async () => {
    const data = await readServersFile()
    if (serverUrl === null) {
      await writeServersFile({ ...data, activeServerUrl: null })
      return
    }
    const normalized = normalizeServerUrl(serverUrl, { allowPublicHttp: true })
    if (!normalized.ok) {
      throw new Error(normalized.message)
    }
    await writeServersFile({ ...data, activeServerUrl: normalized.canonical })
  })
}

export async function listSavedServers(): Promise<DesktopSavedServer[]> {
  const data = await readServersFile()
  return data.servers
}

export async function saveServer(
  server: Omit<DesktopSavedServer, 'id' | 'lastUsedAt'>,
): Promise<DesktopSavedServer[]> {
  if (!server || typeof server !== 'object') {
    throw new Error('Invalid server entry.')
  }
  const candidate = server as Partial<Omit<DesktopSavedServer, 'id' | 'lastUsedAt'>>
  if (typeof candidate.kind !== 'string' || !VALID_SERVER_KINDS.has(candidate.kind as DesktopServerKind)) {
    throw new Error('Unsupported server kind.')
  }
  const kind = candidate.kind as DesktopServerKind
  if (typeof candidate.baseUrl !== 'string') {
    throw new Error('Invalid server address.')
  }
  const baseUrl = canonicalSavedServerUrl(candidate.baseUrl, kind)
  if (!baseUrl) {
    throw new Error('Invalid server address.')
  }
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) {
    throw new Error('Server name is required.')
  }
  const username = validateOptionalString(candidate.username, 'username')
  const libraryId = validateOptionalString(candidate.libraryId, 'libraryId')
  const libraryName = validateOptionalString(candidate.libraryName, 'libraryName')

  const entry: DesktopSavedServer = {
    id: `${kind}:${baseUrl}`,
    kind,
    baseUrl,
    name: candidate.name.trim(),
    ...(username ? { username } : {}),
    ...(libraryId ? { libraryId } : {}),
    ...(libraryName ? { libraryName } : {}),
    lastUsedAt: new Date().toISOString(),
  }
  return serializeByFile(serversPath(), async () => {
    const data = await readServersFile()
    const filtered = data.servers.filter((existing) => existing.id !== entry.id)
    const servers = sortSavedServers([entry, ...filtered])
    await writeServersFile({ ...data, servers })
    return servers
  })
}

export async function removeSavedServer(id: string): Promise<DesktopSavedServer[]> {
  return serializeByFile(serversPath(), async () => {
    const data = await readServersFile()
    const servers = data.servers.filter((existing) => existing.id !== id)
    await writeServersFile({ ...data, servers })
    return servers
  })
}

export async function loadStoredSession(serverUrl?: string): Promise<DesktopStoredSession | null> {
  if (!safeStorage.isEncryptionAvailable()) return null
  const targetUrl = serverUrl !== undefined
    ? canonicalSessionServerUrl(serverUrl)
    : await getActiveServerUrl()
  if (!targetUrl) return null
  const sessions = await readSessionMap()
  return sessions[targetUrl] ?? null
}

export async function loadAllStoredSessions(): Promise<DesktopStoredSession[]> {
  if (!safeStorage.isEncryptionAvailable()) return []
  const sessions = await readSessionMap()
  return Object.values(sessions)
}

export async function storeSession(session: DesktopStoredSession): Promise<void> {
  const valid = validateSession(session)
  if (!valid) {
    throw new Error('Invalid desktop session.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure credential storage is unavailable.')
  }
  const file = sessionsPath()
  await serializeByFile(file, async () => {
    const existing = await readSessionMap()
    const next: SessionMap = { ...existing, [valid.serverUrl]: valid }
    sessionGeneration += 1
    await storeEncryptedSessions(file, next)
    cachedSessions = { path: file, value: next }
  })
}

export async function clearStoredSession(serverUrl?: string): Promise<void> {
  const file = sessionsPath()
  await serializeByFile(file, async () => {
    if (serverUrl === undefined) {
      sessionGeneration += 1
      cachedSessions = { path: file, value: {} }
      await rm(file, { force: true }).catch(() => undefined)
      return
    }
    const targetUrl = canonicalSessionServerUrl(serverUrl)
    if (!targetUrl) return
    const existing = await readSessionMap()
    if (!(targetUrl in existing)) return
    const next: SessionMap = { ...existing }
    delete next[targetUrl]
    sessionGeneration += 1
    if (Object.keys(next).length === 0) {
      cachedSessions = { path: file, value: {} }
      await rm(file, { force: true }).catch(() => undefined)
      return
    }
    await storeEncryptedSessions(file, next)
    cachedSessions = { path: file, value: next }
  })
}
