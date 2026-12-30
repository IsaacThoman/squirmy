import { ApiError, applyUndo, createInitialSession, diffQueue, queueChanged, queueLengths, reduceSession, splitSession, undoStepFor, type AnySessionCommand, type ApiClient, type Session, type UndoStep } from '@squirmy/client-core'
import type { SquirmySocket } from '@squirmy/client-core/socket'
import { applyDolbyAtmosMode, DEFAULT_ORGANIZE_TEMPLATE, dolbyAtmosFromFormats, ORGANIZE_TEMPLATE_TOKENS } from '@squirmy/contracts/runtime'
import type { AcquireResponse, AcquisitionPolicy, AlbumAcquirableFormats, AlbumPage, AlbumSummary, CommandEnvelope, ConnectInfo, DeviceInfo, HostBackupEntry, HostBackupList, HostConfig, HostLogList, HostPickFolderResponse, HostRelayRegisterResponse, HostStatus, HostUpdateCheckResult, Import, LibraryItemPage, LibraryRoot, LibraryStats, OrganizeTemplateInfo, PairingDeviceKind, PlaylistSummary, DuplicatePage, HealthPage, HistoryImport, HistoryImports, Listening, HistoryImportSource, QualityPage, RemoveDuplicate, TagEdit, TagEditResult, TagEditor, CreateCustomMixRequest, CustomMixConfig, CustomMixRunList, MixDetail, MixDiscoverResponse, MixPage, MixPreview, MixSnapshotRequest, MixSummary, UpdateCustomMixRequest, ScrobblingStatus, SearchResponse, SearchResultKind, SearchResults, SessionHello, SetupStatus, TrackSummariesRequest, TrackVersions, UpdateHostConfigRequest, UpdateUserSettings, UploadAlbum, UploadFile, User, WantItem } from '@squirmy/contracts'
import { vi } from 'vitest'
import type { Services } from '@/api/services'
import {
  albumDetail, allTracks, artistDetail, customMix, genres, home, libraryAlbums, mixDetail, mixes, libraryArtists, libraryTracks, likedTracks, lyricsFor, playlistDetail, playlistSummaries,
  searchFixtures, searchPage, similarMixDetail, wantlist,
} from '@/fixtures/catalog'
import { accountSecurity, appPasswords, authSessions, currentUser, historyImport, jobs, publicShare, serverSettings, shareLinks, userSettings, users } from '@/fixtures/server'

type Listener = (...args: never[]) => void

type Ack = (error: Error | null, reply?: unknown) => void

class ManagerStub {
  private readonly listeners = new Map<string, Set<Listener>>()

  on(event: string, listener: Listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)!.add(listener)
    return this
  }

  off(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  /** As socket.io's manager does when the server pings. */
  serverEmit(event: string) {
    for (const listener of [...(this.listeners.get(event) ?? [])]) (listener as () => void)()
  }
}

/**
 * Enough of a socket.io socket for the realtime provider and the session client: events can
 * be fired at it with `serverEmit`, and it answers the session protocol with the real
 * reducer, as the server would for one device.
 */
export class FakeSocket {
  connected = false
  active = false
  session = createInitialSession()
  version = 1
  queueVersion = 1
  /** Undo just the requested edit, including when another device has changed the queue since. */
  private readonly undoable = new Map<string, UndoStep>()
  private devices: DeviceInfo[] = []
  private deviceId: string | undefined
  private readonly listeners = new Map<string, Set<Listener>>()
  /** The manager: its `ping` is what the provider counts as hearing from the server. */
  readonly io = new ManagerStub()

  timeout() {
    return { emit: (event: string, payload: unknown, ack: Ack) => queueMicrotask(() => this.answer(event, payload, ack)) }
  }

  /** Every session command the app sent, in order, for tests that check what a button asked. */
  commands: AnySessionCommand[] = []

  /** Engine reports; nothing to answer. */
  emit() {
    return this
  }

  private answer(event: string, payload: unknown, ack: Ack) {
    if (event === 'session:hello') {
      const { device, canPlay } = payload as SessionHello
      this.deviceId = device.id
      this.devices = [{ ...device, canPlay, isActive: false, isCurrent: true, lastSeenAt: Date.now() }]
      return ack(null, { serverTime: Date.now(), snapshot: this.snapshot(), devices: this.devices, supportsGuestRemotes: true })
    }
    if (event === 'time:sync') return ack(null, { clientTime: payload, serverTime: Date.now() })
    if (event === 'session:sync') return ack(null, { ok: true, snapshot: this.snapshot() })
    const { command, commandId } = payload as CommandEnvelope
    this.commands.push(command)
    if (command.type === 'undo') {
      const step = this.undoable.get(command.commandId)
      const next = step ? applyUndo(this.session, step, Date.now(), commandId) : 'nothing_to_undo'
      if (typeof next === 'string') return ack(null, { ok: false, error: next })
      this.undoable.delete(command.commandId)
      ack(null, { ok: true, version: this.version + 1 })
      return this.commit(next)
    }
    const now = Date.now()
    const next = reduceSession(this.session, { command, now, commandId, deviceId: this.deviceId })
    const step = next !== this.session && undoStepFor(command, commandId, this.session, next, now)
    if (step) this.undoable.set(commandId, step)
    ack(null, { ok: true, version: this.version + (next === this.session ? 0 : 1) })
    this.commit(next)
  }

  /** A change the server makes on its own, such as a fetch that failed (`setEntryState`), told to the device. */
  serverApply(command: AnySessionCommand) {
    this.commit(reduceSession(this.session, { command, now: Date.now(), commandId: `server-${this.version}` }))
  }

  /** Replaces the session as the server would, for changes no command makes (pausing on a failure in a row). */
  serverSet(edit: (session: Session) => Session) {
    this.commit(edit(this.session))
  }

  private snapshot() {
    const { state, queue } = splitSession(this.session)
    return { version: this.version, queueVersion: this.queueVersion, state, queue, scope: { type: 'shared' as const } }
  }

  private commit(next: Session) {
    const previous = this.session
    if (next === previous) return
    this.session = next
    this.version += 1
    const { state, queue } = splitSession(next)
    if (queueChanged(previous, next)) {
      this.queueVersion += 1
      const ops = diffQueue(splitSession(previous).queue, queue)
      if (ops) {
        const baseQueueVersion = this.queueVersion - 1
        this.serverEmit('session:queueOps', { version: this.version, queueVersion: this.queueVersion, baseQueueVersion, scope: { type: 'shared' }, lengths: queueLengths(queue), ops })
      } else {
        this.serverEmit('session:queue', { version: this.version, queueVersion: this.queueVersion, queue })
      }
    }
    this.serverEmit('session:state', { version: this.version, state })
  }

  on(event: string, listener: Listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)!.add(listener)
    return this
  }

  off(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  connect() {
    this.active = true
    this.connected = true
    this.serverEmit('connect')
    return this
  }

  disconnect() {
    this.active = false
    if (this.connected) {
      this.connected = false
      this.serverEmit('disconnect', 'io client disconnect')
    }
    return this
  }

  /** Delivers an event as if the server (or socket.io itself) sent it. */
  serverEmit(event: string, ...args: unknown[]) {
    for (const listener of [...(this.listeners.get(event) ?? [])]) (listener as (...values: unknown[]) => void)(...args)
  }
}

type SearchParams = { q: string; limit?: number; type?: SearchResultKind; offset?: number }
const list = <T>(items: T[]) => ({ items, nextCursor: null as string | null })
const ok = { ok: true as const }
const notFound = () => new ApiError(404, 'not_found', 'Not found')
const found = <T>(value: T | null | undefined): T => {
  if (value == null) throw notFound()
  return value
}
const wants: WantItem[] = [
  ...wantlist.albums.map(album => ({ type: 'album' as const, album, wantedAt: '2026-11-18T10:00:00.000Z', fulfilledAt: null })),
  ...wantlist.tracks.map(track => ({ type: 'track' as const, track, wantedAt: '2026-11-18T10:00:00.000Z', fulfilledAt: null })),
]
const scrobbling: ScrobblingStatus = {
  services: [
    { target: 'listenbrainz', available: true, connected: true, account: 'alex', enabled: true, needsAttention: false, lastError: null, connectedAt: '2026-11-02T09:12:00.000Z', pending: 2, failed: 0 },
    { target: 'lastfm', available: false, connected: false, account: null, enabled: false, needsAttention: false, lastError: null, connectedAt: null, pending: 0, failed: 0 },
  ],
}

export const templateInfo: OrganizeTemplateInfo = {
  defaultTemplate: DEFAULT_ORGANIZE_TEMPLATE,
  tokens: ORGANIZE_TEMPLATE_TOKENS.map(token => ({ token, description: token === 'album' ? 'The album title' : `The ${token}` })),
}

export const root: LibraryRoot = {
  id: '00000000-0000-4000-8900-000000000001', name: 'Music', path: '/srv/music', mode: 'read_only', enabled: true, watch: true, template: null, scanning: false,
  available: true, fileCount: 120, cachedFileCount: 0, lastScanStartedAt: '2026-11-20T10:00:00.000Z', lastScanFinishedAt: '2026-11-20T10:02:00.000Z',
  lastScanStats: { filesSeen: 120, filesAdded: 120, filesChanged: 0, filesMissing: 0, errors: 0 },
}

export const upload: Import = {
  id: '00000000-0000-4000-8a00-000000000001', kind: 'upload', status: 'completed', step: null, label: 'Blue Hour', userId: currentUser.id, acquisitionJobId: null,
  targetRootId: root.id, timedOut: false, reviewFolder: null, error: null,
  counts: {
    filesReceived: 5, bytesReceived: 2e7, filesRejected: 0, filesExtracted: 0, archivesRejected: 0, audioFiles: 5, duplicatesSkipped: 0, unreadable: 0,
    albumsIdentified: 1, albumsFiled: 1, filesFiled: 5, filesLeftForReview: 0,
  },
  createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:02:00.000Z', completedAt: '2026-11-20T10:02:00.000Z',
}

/** One album the fixture admin uploaded, and its two songs. */
export const uploadAlbum: UploadAlbum = {
  album: libraryAlbums[0]!,
  uploader: { id: currentUser.id, username: currentUser.username, displayName: currentUser.displayName },
  fileCount: 2, bytes: 20 * 1024 ** 2, uploadedAt: '2026-11-20T10:02:00.000Z',
}
export const uploadFiles: UploadFile[] = libraryTracks.slice(0, 2).map((track, index) => ({
  fileId: `00000000-0000-4000-8b00-00000000000${index + 1}`, track, title: track.title, uploader: uploadAlbum.uploader,
  codec: 'flac', bytes: 10 * 1024 ** 2, durationMs: track.durationMs, uploadedAt: uploadAlbum.uploadedAt,
}))

const policy: AcquisitionPolicy = { subsonicOnDemand: false, subsonicStreamWaitSeconds: 30, preferLossless: true, fetchDolbyAtmos: false, maxFileBytes: 5e8, storageQuotaBytes: 0, keepSavedMusic: true, cachePinsEnabled: false, timeoutSeconds: 900, targetRootId: null, deliveryBaseUrl: null }

const stats: LibraryStats = { artists: 9, albums: 12, tracks: 118, files: 120, bytes: 4e8, durationMs: 3e7, matched: 100, unmatched: 8, inReview: 12, pending: 0, missing: 0, remote: 0 }

export type FakeOptions = { status?: Partial<SetupStatus>; user?: User | null }

/** An API answering from the fixtures, signed in as the fixture admin unless told otherwise. Every method is a mock. */
export function fakeServices({ status, user = currentUser }: FakeOptions = {}) {
  const socket = new FakeSocket()
  const playlistMatches = (q: string) => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return playlistSummaries.filter(playlist => words.every(word => playlist.name.toLowerCase().includes(word)))
      .map(playlist => ({ ...playlist, ownerId: currentUser.id }))
  }

  const api = {
    sessions: {
      jamLink: vi.fn(async () => ({ url: 'https://music.example.org/jam/abcdefghijklmnopqrstuv', qrCodeDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' })),
    },
    auth: {
      setupStatus: vi.fn(async () => ({ needsSetup: false, version: '0.0.0', serverName: 'Squirmy', newAccounts: 'approval' as const, pendingMessage: 'An admin will let you in soon.', wantlistEnabled: true, sharingEnabled: true, cachePinsEnabled: false, fileDownloads: 'off' as const, passkeysAvailable: false, ssoName: null, passwordLoginEnabled: true, supervised: false, ...status })),
      me: vi.fn(async () => {
        if (user) return user
        throw new ApiError(401, 'unauthorized', 'Sign in to continue')
      }),
      login: vi.fn(async () => ({ user: currentUser, token: 'token' })),
      signup: vi.fn(async () => ({ user: currentUser, token: 'token' })),
      deletion: vi.fn(async () => ({ confirm: 'password' as 'password' | 'username', twoFactor: false, blocked: null as 'disabled' | 'last_admin' | null })),
      deleteAccount: vi.fn(async () => ({ ok: true as const })),
      setup: vi.fn(async () => ({ user: currentUser, token: 'token' })),
      logout: vi.fn(async () => ({ ok: true as const })),
      changePassword: vi.fn(async () => ({ ok: true as const })),
      appPasswords: vi.fn(async () => list(appPasswords)),
      createAppPassword: vi.fn(async ({ name }: { name: string }) => ({ ...appPasswords[0], name, secret: 'sq-secret' })),
      deleteAppPassword: vi.fn(async () => ({ ok: true as const })),
      lookupTvPairing: vi.fn(async (_body: { code: string }) => ({ id: users[0]!.id, deviceName: 'Living Room Apple TV', ipAddress: '192.168.1.20', deviceKind: 'tv' as PairingDeviceKind })),
      approveTvPairing: vi.fn(async (_body: { code: string; id: string }) => ({ ok: true as const })),
      loginTwoFactor: vi.fn(async () => ({ user: currentUser, token: 'token' })),
      sessions: vi.fn(async () => list(authSessions)),
      revokeSession: vi.fn(async () => ({ ok: true as const })),
      revokeOtherSessions: vi.fn(async () => ({ ok: true as const })),
      security: vi.fn(async () => accountSecurity),
      startTwoFactor: vi.fn(async () => ({ secret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Squirmy:alex?secret=JBSWY3DPEHPK3PXP', qrCode: 'data:image/svg+xml;base64,PHN2Zy8+' })),
      enableTwoFactor: vi.fn(async () => ({ recoveryCodes: ['abcde-fghjk', 'mnpqr-stuvw'] })),
      disableTwoFactor: vi.fn(async () => ({ ok: true as const })),
      regenerateRecoveryCodes: vi.fn(async () => ({ recoveryCodes: ['abcde-fghjk', 'mnpqr-stuvw'] })),
      startPasskey: vi.fn(async () => ({ challenge: 'passkey-challenge', options: { challenge: 'abc' } })),
      addPasskey: vi.fn(async () => accountSecurity.passkeys[0]),
      renamePasskey: vi.fn(async () => accountSecurity.passkeys[0]),
      deletePasskey: vi.fn(async () => ({ ok: true as const })),
      passkeyLoginOptions: vi.fn(async () => ({ challenge: 'login-challenge', options: { challenge: 'abc' } })),
      loginWithPasskey: vi.fn(async () => ({ user: currentUser, token: 'token' })),
      linkSso: vi.fn(async () => ({ url: 'https://sso.example.com/authorize' })),
      unlinkSso: vi.fn(async () => ({ ok: true as const })),
      ssoExchange: vi.fn(async () => ({ user: currentUser, token: 'token' })),
    },
    admin: {
      duplicates: vi.fn(async (): Promise<DuplicatePage> => list([])),
      removeDuplicate: vi.fn(async (_id: string, _body: RemoveDuplicate) => ({ ok: true as const })),
      lowQuality: vi.fn(async (): Promise<QualityPage> => list([])),
      fileHealth: vi.fn(async (): Promise<HealthPage> => list([])),
      recheckFile: vi.fn(async (_id: string) => ({ ok: true as const })),
      albumTags: vi.fn(async (_id: string): Promise<TagEditor> => ({ tracks: [], covers: [] })),
      tagCovers: vi.fn(async (): Promise<TagEditor['covers']> => []),
      editAlbumTags: vi.fn(async (_id: string, _edit: TagEdit): Promise<TagEditResult> => ({ written: [], errors: [] })),
      users: vi.fn(async () => list(users)),
      createUser: vi.fn(async () => users[1]),
      updateUser: vi.fn(async (id: string, patch: Partial<User>) => ({ ...users.find(candidate => candidate.id === id)!, ...patch })),
      deleteUser: vi.fn(async () => ({ ok: true as const })),
      userSecurity: vi.fn(async () => ({ twoFactorEnabled: true, sessions: authSessions.map(session => ({ ...session, current: false })), passkeys: accountSecurity.passkeys })),
      revokeUserSession: vi.fn(async () => ({ ok: true as const })),
      revokeUserSessions: vi.fn(async () => ({ ok: true as const })),
      resetTwoFactor: vi.fn(async () => ({ ok: true as const })),
      testSso: vi.fn(async () => ({ ok: true, issuer: 'https://sso.example.com', message: 'Found https://sso.example.com.' })),
      approveUser: vi.fn(async (userId: string) => ({ ...users.find(user => user.id === userId)!, role: 'member' as const })),
      deleteInvite: vi.fn(async () => ({ ok: true as const })),
      settings: vi.fn(async () => serverSettings),
      updateSettings: vi.fn(async (patch: object) => ({ ...serverSettings, ...patch })),
      jobs: vi.fn(async () => jobs),
      directories: vi.fn(async ({ path }: { path?: string } = {}) => ({
        path: path ?? '/home/alex', parent: '/home', directories: [{ name: 'Music', path: `${path ?? '/home/alex'}/Music` }],
      })),
      acquisitionUsage: vi.fn(async () => ({
        cachedFiles: 0, cachedBytes: 0, pinnedFiles: 0, pinnedBytes: 0, lossyFiles: 0, lossyBytes: 0, lossyPinnedFiles: 0, lossyPinnedBytes: 0, limitBytes: 0,
      })),
      connect: vi.fn(async (): Promise<ConnectInfo> => ({
        endpoints: [
          { kind: 'local', label: 'This computer', description: 'Local loopback address', url: 'http://localhost:4000', qrSvg: 'data:image/svg+xml;base64,PHN2Zy8+' },
          { kind: 'lan', label: 'Local network', description: 'Devices on your Wi-Fi', url: 'http://192.168.1.42:4000', qrSvg: 'data:image/svg+xml;base64,PHN2Zy8+' },
        ],
        bonjourEnabled: true,
        supervised: Boolean(status?.supervised),
        relayEnabled: false,
        relayUrl: 'https://relay.example.com',
        relaySlug: null,
        relayPublicUrl: null,
        relayFingerprint: 'SHA256:test-fingerprint-ed25519',
        relayStatus: { state: 'disconnected', activeConns: 0, bytesIn: 0, bytesOut: 0 },
      })),
      hostStatus: vi.fn(async (): Promise<HostStatus> => ({
        state: 'running',
        appVersion: '0.9.0',
        activeVersion: '0.9.0',
        serverPort: 4000,
        pgPort: 54329,
        usingExternalDb: false,
        bindLan: true,
        lanDiscovery: true,
        localUrl: 'http://localhost:4000',
        lanUrls: ['http://192.168.1.42:4000'],
        lanUrl: 'http://192.168.1.42:4000',
        publicUrl: undefined,
        relayEnabled: false,
        relayStatus: { state: 'disconnected', activeConns: 0, bytesIn: 0, bytesOut: 0 },
        relayFingerprint: 'SHA256:test-fingerprint-ed25519',
        startAtLogin: true,
        preventSleep: false,
        startedAt: '2026-11-20T10:00:00.000Z',
        diskUsage: {
          databaseBytes: 64 * 1024 ** 2,
          assetsBytes: 128 * 1024 ** 2,
          transcodesBytes: 256 * 1024 ** 2,
          backupsBytes: 512 * 1024 ** 2,
          totalBytes: 960 * 1024 ** 2,
        },
        isLocalClient: true,
      })),
      hostConfig: vi.fn(async (): Promise<HostConfig> => ({
        serverPort: 4000,
        bindLan: true,
        lanDiscovery: true,
        startAtLogin: true,
        preventSleep: false,
        databaseUrl: '',
        publicUrl: '',
        logLevel: 'info',
        relay: { enabled: false, url: 'https://relay.example.com', slug: '', publicUrl: '' },
      })),
      updateHostConfig: vi.fn(async (patch: UpdateHostConfigRequest): Promise<HostConfig> => ({
        serverPort: 4000,
        bindLan: true,
        lanDiscovery: true,
        startAtLogin: true,
        preventSleep: false,
        databaseUrl: '',
        publicUrl: '',
        logLevel: 'info',
        relay: { enabled: false, url: 'https://relay.example.com', slug: '', publicUrl: '' },
        ...patch,
      })),
      restartHost: vi.fn(async () => ok),
      hostRelayRegister: vi.fn(async (): Promise<HostRelayRegisterResponse> => ({
        slug: 'my-music',
        publicUrl: 'https://my-music.relay.example.com',
        baseDomain: 'relay.example.com',
      })),
      hostRelayToggle: vi.fn(async ({ enabled }: { enabled: boolean }): Promise<HostStatus> => ({
        state: 'running',
        appVersion: '0.9.0',
        activeVersion: '0.9.0',
        serverPort: 4000,
        pgPort: 54329,
        usingExternalDb: false,
        bindLan: true,
        lanDiscovery: true,
        localUrl: 'http://localhost:4000',
        lanUrls: ['http://192.168.1.42:4000'],
        relayEnabled: enabled,
        relayStatus: { state: enabled ? 'connected' : 'disconnected', activeConns: 0, bytesIn: 0, bytesOut: 0 },
        startAtLogin: true,
        preventSleep: false,
        diskUsage: { databaseBytes: 0, assetsBytes: 0, transcodesBytes: 0, backupsBytes: 0, totalBytes: 0 },
        isLocalClient: true,
      })),
      hostRelayReconnect: vi.fn(async () => ok),
      hostRelayRotateKey: vi.fn(async (): Promise<HostStatus> => ({
        state: 'running',
        appVersion: '0.9.0',
        activeVersion: '0.9.0',
        serverPort: 4000,
        pgPort: 54329,
        usingExternalDb: false,
        bindLan: true,
        lanDiscovery: true,
        localUrl: 'http://localhost:4000',
        lanUrls: [],
        relayEnabled: false,
        relayStatus: { state: 'disconnected', activeConns: 0, bytesIn: 0, bytesOut: 0 },
        relayFingerprint: 'SHA256:rotated-fingerprint-ed25519',
        startAtLogin: true,
        preventSleep: false,
        diskUsage: { databaseBytes: 0, assetsBytes: 0, transcodesBytes: 0, backupsBytes: 0, totalBytes: 0 },
        isLocalClient: true,
      })),
      hostBackups: vi.fn(async (): Promise<HostBackupList> => ({
        items: [
          { name: 'squirmy-backup-2026-11-20.tar.gz', size: 120 * 1024 ** 2, createdAt: '2026-11-20T10:00:00.000Z' },
        ],
      })),
      hostCreateBackup: vi.fn(async (): Promise<HostBackupEntry> => ({
        name: 'squirmy-backup-2026-12-08.tar.gz',
        size: 135 * 1024 ** 2,
        createdAt: '2026-12-08T08:00:00.000Z',
      })),
      hostDeleteBackup: vi.fn(async () => ok),
      hostRestoreBackup: vi.fn(async () => ok),
      hostCheckUpdates: vi.fn(async (): Promise<HostUpdateCheckResult> => ({
        currentVersion: '0.9.0',
        latestVersion: '0.9.0',
        updateAvailable: false,
        platform: 'darwin-arm64',
        assetAvailable: true,
        signatureValid: true,
      })),
      hostInstallUpdate: vi.fn(async () => ok),
      hostLogs: vi.fn(async (): Promise<HostLogList> => ({
        items: [
          { timestamp: '2026-12-08T07:40:00Z', source: 'tray', line: 'Supervisor started' },
          { timestamp: '2026-12-08T07:40:01Z', source: 'server', line: 'Listening on http://0.0.0.0:4000' },
          { timestamp: '2026-12-08T07:40:02Z', source: 'postgres', line: 'database system is ready to accept connections' },
          { timestamp: '2026-12-08T07:40:03Z', source: 'relay', line: 'Tunnel connected' },
        ],
      })),
      hostPickFolder: vi.fn(async (): Promise<HostPickFolderResponse> => ({ path: '/Users/alex/Music', cancelled: false })),
      hostOpenFolder: vi.fn(async () => ok),
    },
    library: {
      roots: vi.fn(async () => list([root])),
      createRoot: vi.fn(async (request: { name: string; path: string }) => ({ ...root, ...request })),
      updateRoot: vi.fn(async (_id: string, patch: object) => ({ ...root, ...patch })),
      deleteRoot: vi.fn(async () => ({ ok: true as const })),
      scanRoot: vi.fn(async () => ({ queued: true })),
      stats: vi.fn(async () => stats),
    },
    matching: {
      reviews: vi.fn(async () => list([])),
    },
    organize: {
      template: vi.fn(async () => templateInfo),
      batches: vi.fn(async () => list([])),
    },
    catalogIndex: {
      status: vi.fn(async () => ({
        ready: false, dumpDate: null, importedAt: null, counts: { artists: 0, albums: 0, recordings: 0 }, sizeBytes: 0, active: null, latest: null,
      })),
    },
    catalog: {
      home: vi.fn(async () => home),
      // All, as the server lists it before anything is played: the newest first, which here is fixture order.
      items: vi.fn(async (): Promise<LibraryItemPage> => list([
        { kind: 'liked' as const, playedAt: null, pinned: false },
        ...playlistSummaries.map(playlist => ({ kind: 'playlist' as const, playlist: { ...playlist, ownerId: currentUser.id }, playedAt: null, pinned: false })),
        ...libraryAlbums.map(album => ({ kind: 'album' as const, album, playedAt: null, pinned: false })),
        ...libraryArtists.map(artist => ({ kind: 'artist' as const, artist, playedAt: null, pinned: false })),
      ])),
      albums: vi.fn(async () => list(libraryAlbums)),
      artists: vi.fn(async () => list(libraryArtists)),
      tracks: vi.fn(async () => list(libraryTracks)),
      collectionAlbums: vi.fn(async () => list(libraryAlbums)),
      collectionArtists: vi.fn(async () => list(libraryArtists)),
      collectionTracks: vi.fn(async () => list(libraryTracks)),
      genres: vi.fn(async () => list(genres.map(genre => ({ name: genre.name, albumCount: 1 })))),
      genreRecommendations: vi.fn(async (): Promise<{ albums: AlbumSummary[] }> => ({ albums: [] })),
      album: vi.fn(async (id: string) => found(albumDetail(id))),
      artist: vi.fn(async (id: string) => found(artistDetail(id))),
      artistSongs: vi.fn(async (_id: string, _kind: 'top' | 'liked' | 'most-listened'): Promise<MixDetail> => ({ ...mixes[0], tracks: likedTracks })),
      artistReleases: vi.fn(async (id: string, { section }: { section: string; cursor?: string }): Promise<AlbumPage> => list(found(artistDetail(id)).sections.find(item => item.key === section)?.items ?? [])),
      track: vi.fn(async (id: string) => found(allTracks.find(track => track.id === id))),
      lyrics: vi.fn(async (id: string) => found(lyricsFor(id))),
      trackSummaries: vi.fn(async ({ tracks }: TrackSummariesRequest) => {
        const found = tracks.flatMap(({ id }) => allTracks.filter(track => track.id === id).slice(0, 1))
        return { tracks: found, requestedIds: found.map(track => track.id) }
      }),
      // One copy of every song: Track info shows no versions unless a test gives some.
      trackVersions: vi.fn(async (id: string): Promise<TrackVersions> => ({ trackId: id, versions: [], versionId: null, albumVersionId: null })),
      pickVersion: vi.fn(async () => ok),
      clearVersion: vi.fn(async () => ok),
    },
    streaming: {
      // No audio in tests: a failure that may pass, which the session client retries. A test of a
      // refused track makes it a 404.
      playback: vi.fn(async (): Promise<never> => {
        throw new Error('No audio in tests')
      }),
    },
    userdata: {
      settings: vi.fn(async () => userSettings),
      updateSettings: vi.fn(async (patch: UpdateUserSettings) => {
        const audioFormats = patch.audioFormats ?? (patch.dolbyAtmos ? applyDolbyAtmosMode(userSettings.audioFormats, patch.dolbyAtmos) : userSettings.audioFormats)
        const dolbyAtmos = patch.audioFormats ? dolbyAtmosFromFormats(patch.audioFormats) : (patch.dolbyAtmos ?? userSettings.dolbyAtmos)
        return { ...userSettings, ...patch, audioFormats, dolbyAtmos }
      }),
      likes: vi.fn(async (type: string = 'track') => list(type === 'mix' ? [] : likedTracks)),
      like: vi.fn(async () => ok),
      unlike: vi.fn(async (): Promise<{ ok: true; savedAt: string | null }> => ({ ok: true, savedAt: null })),
      playlists: vi.fn(async () => list(playlistSummaries.map(playlist => ({ ...playlist, ownerId: currentUser.id })))),
      playlist: vi.fn(async (id: string) => ({ ...found(playlistDetail(id)), ownerId: currentUser.id })),
      createPlaylist: vi.fn(async ({ name }: { name: string }): Promise<PlaylistSummary> => ({ ...playlistSummaries[0], id: '00000000-0000-4000-8400-0000000000ff', name, trackCount: 0 })),
      rate: vi.fn(async () => ok),
      wants: vi.fn(async () => list(wants)),
      want: vi.fn(async () => ok),
      unwant: vi.fn(async () => ok),
      cachePins: vi.fn(async () => ({ albumIds: [] as string[], trackIds: [] as string[], playlistIds: [] as string[] })),
      pinCache: vi.fn(async () => ok),
      unpinCache: vi.fn(async () => ok),
      pin: vi.fn(async () => ok),
      unpin: vi.fn(async () => ok),
      blockedArtists: vi.fn(async () => list([])),
      blockArtist: vi.fn(async () => ok),
      unblockArtist: vi.fn(async () => ok),
      blockTrack: vi.fn(async () => ok),
      unblockTrack: vi.fn(async () => ok),
      listening: vi.fn(async (): Promise<Listening> => ({
        plays: 9, msPlayed: 40 * 60_000, unit: 'day',
        timeline: [{ date: '2026-12-28', plays: 0, msPlayed: 0 }, { date: '2026-12-29', plays: 5, msPlayed: 25 * 60_000 }, { date: '2026-12-30', plays: 4, msPlayed: 15 * 60_000 }],
        artists: libraryArtists.slice(0, 2).map((artist, index) => ({ key: artist.id, name: artist.name, plays: 5 - index, artist })),
        albums: libraryAlbums.slice(0, 2).map((album, index) => ({ key: album.id, name: album.title, credit: album.artistCredit, plays: 5 - index, album })),
        tracks: [
          ...libraryTracks.slice(0, 1).map(track => ({ key: track.id, name: track.title, credit: track.artistCredit, plays: 5, track })),
          { key: 'text:lost', name: 'Lost Song', credit: 'Lost Band', plays: 1, track: null },
        ],
      })),
      historyImports: vi.fn(async (): Promise<HistoryImports> => ({ items: [historyImport] })),
      importHistory: vi.fn(async (source: HistoryImportSource): Promise<HistoryImport> => ({ ...historyImport, id: '00000000-0000-4000-8900-000000000002', source, status: 'queued', processed: 0, matched: 0, unmatched: 0 })),
    },
    search: {
      find: vi.fn(async (params: SearchParams): Promise<SearchResponse> => {
        const { library, catalog } = searchFixtures(params.q)
        return {
          library: params.type === 'playlist'
            ? { ...searchPage(library, params), playlists: playlistMatches(params.q) }
            : searchPage(library, params),
          catalog: searchPage(catalog, params),
          catalogStatus: 'ready',
        }
      }),
      library: vi.fn(async (params: SearchParams & { genre?: string }): Promise<SearchResults> => searchPage(searchFixtures(params.q).library, params)),
    },
    scrobble: {
      status: vi.fn(async () => scrobbling),
    },
    imports: {
      options: vi.fn(async () => ({ unavailable: null, maxFileBytes: 4 * 1024 ** 3, maxBytes: 64 * 1024 ** 3 })),
      list: vi.fn(async () => list([upload])),
      get: vi.fn(async (id: string) => (id === upload.id ? upload : found(null))),
      albums: vi.fn(async () => list([{ album: libraryAlbums[0], files: 5, filed: true }])),
      cancel: vi.fn(async () => ({ ...upload, status: 'failed', error: 'Cancelled' })),
    },
    uploads: {
      list: vi.fn(async () => list([uploadAlbum])),
      album: vi.fn(async () => list(uploadFiles)),
      deleteAlbum: vi.fn(async () => ({ deletedFiles: 2, deletedBytes: 20 * 1024 ** 2, keptFiles: 0 })),
      deleteFile: vi.fn(async () => ({ deletedFiles: 1, deletedBytes: 10 * 1024 ** 2, keptFiles: 0 })),
      adminList: vi.fn(async () => list([uploadAlbum, { ...uploadAlbum, uploader: null }])),
      adminAlbum: vi.fn(async () => list(uploadFiles)),
      adminDeleteAlbum: vi.fn(async () => ({ deletedFiles: 2, deletedBytes: 20 * 1024 ** 2, keptFiles: 0 })),
      adminDeleteFile: vi.fn(async () => ({ deletedFiles: 1, deletedBytes: 10 * 1024 ** 2, keptFiles: 0 })),
    },
    share: {
      list: vi.fn(async () => list(shareLinks)),
      create: vi.fn(async () => ({ ...shareLinks[0], url: '/s/fixture-token' })),
      revoke: vi.fn(async () => ({ ok: true as const })),
      adminList: vi.fn(async () => list(shareLinks.map(link => ({ ...link, createdBy: { id: users[1].id, username: users[1].username } })))),
      adminRevoke: vi.fn(async () => ({ ok: true as const })),
      page: vi.fn(async () => publicShare),
      trackPlayback: vi.fn(async () => ({ url: '/api/v1/share/stream?key=k', expiresAt: '2026-11-27T21:00:00.000Z', mime: 'audio/mpeg', preview: true, durationMs: 30_000 })),
    },
    radio: {
      // The user has no custom mixes unless a test gives some.
      mixes: vi.fn(async (): Promise<MixPage> => list<MixSummary>([])),
      discoverMixes: vi.fn(async (): Promise<MixDiscoverResponse> => ({
        sections: [],
        totalCount: 0,
      })),
      presetMix: vi.fn(async (slug: string): Promise<MixDetail> => ({ ...mixes[0], presetSlug: slug, tracks: likedTracks })),
      createMix: vi.fn(async (request: CreateCustomMixRequest): Promise<MixDetail> => ({
        ...customMix, id: '00000000-0000-4000-8600-0000000000ff', name: request.name, description: request.description ?? '', config: request.config, schedule: request.schedule,
      })),
      previewMix: vi.fn(async (_config: CustomMixConfig, _options?: { signal?: AbortSignal }): Promise<MixPreview> => ({
        trackCount: customMix.tracks.length, durationMs: customMix.durationMs, tracks: customMix.tracks,
      })),
      updateMix: vi.fn(async (id: string, request: UpdateCustomMixRequest): Promise<MixDetail> => ({ ...found(mixDetail(id)), ...request, description: request.description ?? '' } as MixDetail)),
      deleteMix: vi.fn(async () => ok),
      refreshMix: vi.fn(async (id: string): Promise<MixDetail> => ({ ...found(mixDetail(id)), generatedAt: new Date().toISOString(), lastRunError: null })),
      snapshotMix: vi.fn(async (_id: string, request: MixSnapshotRequest = {}): Promise<PlaylistSummary> => ({ ...playlistSummaries[0], id: '00000000-0000-4000-8400-0000000000fe', name: request.name ?? customMix.name })),
      mixRuns: vi.fn(async (): Promise<CustomMixRunList> => ({ items: [] })),
      restoreMixRun: vi.fn(async (id: string): Promise<MixDetail> => found(mixDetail(id))),
      mix: vi.fn(async (id: string) => found(mixDetail(id))),
      trackMix: vi.fn(async (id: string) => found(similarMixDetail('track', id))),
      albumMix: vi.fn(async (id: string) => found(similarMixDetail('album', id))),
      artistMix: vi.fn(async (id: string) => found(similarMixDetail('artist', id))),
    },
    acquisition: {
      providers: vi.fn(async () => list([])),
      catalog: vi.fn(async () => ({ items: [] })),
      policy: vi.fn(async () => policy),
      clearCache: vi.fn(async () => ({
        deletedFiles: 0, deletedBytes: 0,
        usage: { cachedFiles: 0, cachedBytes: 0, pinnedFiles: 0, pinnedBytes: 0, lossyFiles: 0, lossyBytes: 0, lossyPinnedFiles: 0, lossyPinnedBytes: 0, limitBytes: 0 },
      })),
      jobs: vi.fn(async () => list([])),
      serverSettings: vi.fn(async () => ({
        enabled: false, includeCachedFiles: true, passthroughEnabled: false,
        passthroughTimeoutSeconds: 60, passthroughMaxHops: 1, maxConcurrent: 4,
        allowPrivateDelivery: false, providerUrl: null,
      })),
      updateServerSettings: vi.fn(async (patch: Record<string, unknown>) => ({
        enabled: false, includeCachedFiles: true, passthroughEnabled: false,
        passthroughTimeoutSeconds: 60, passthroughMaxHops: 1, maxConcurrent: 4,
        allowPrivateDelivery: false, providerUrl: null, ...patch,
      })),
      peerKeys: vi.fn(async () => list([])),
      createPeerKey: vi.fn(async ({ name }: { name: string }) => ({
        id: '00000000-0000-4000-8000-000000000099', name, createdAt: '2026-11-27T20:00:00.000Z', lastUsedAt: null, secret: 'sqp_fixture-secret',
      })),
      deletePeerKey: vi.fn(async () => ({ ok: true as const })),
      albumFormats: vi.fn(async (albumId: string): Promise<AlbumAcquirableFormats> => ({ albumId, items: [] })),
      acquireAlbum: vi.fn(async (): Promise<AcquireResponse> => ({ items: [] })),
    },
  }
  const services: Services = { api: api as unknown as ApiClient, createSocket: () => socket as unknown as SquirmySocket }
  return { services, api, socket }
}
