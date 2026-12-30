import { z } from 'zod'

export const RelayState = z.enum(['disconnected', 'connecting', 'connected', 'error'])
export type RelayState = z.infer<typeof RelayState>

/** Live runtime state and traffic counters of the desktop supervisor's relay client. */
export const HostRelayStatus = z.object({
  state: RelayState,
  slug: z.string().nullable().optional(),
  publicUrl: z.string().nullable().optional(),
  relayUrl: z.string().nullable().optional(),
  connectedAt: z.string().nullable().optional(),
  lastError: z.string().nullable().optional(),
  activeConns: z.number().int().default(0),
  bytesIn: z.number().int().default(0),
  bytesOut: z.number().int().default(0),
})
export type HostRelayStatus = z.infer<typeof HostRelayStatus>

/** One reachable address for connecting a client app, with an SVG data URL QR code. */
export const ConnectEndpoint = z.object({
  kind: z.enum(['local', 'lan', 'public']),
  label: z.string(),
  description: z.string(),
  url: z.string(),
  qrSvg: z.string(),
})
export type ConnectEndpoint = z.infer<typeof ConnectEndpoint>

/** `GET /admin/connect`: connection endpoints, Bonjour state, and relay status when supervised. */
export const ConnectInfo = z.object({
  endpoints: z.array(ConnectEndpoint),
  bonjourEnabled: z.boolean(),
  supervised: z.boolean(),
  relayEnabled: z.boolean(),
  relayUrl: z.string().nullable(),
  relaySlug: z.string().nullable(),
  relayPublicUrl: z.string().nullable(),
  relayFingerprint: z.string().nullable(),
  relayStatus: HostRelayStatus.nullable(),
})
export type ConnectInfo = z.infer<typeof ConnectInfo>

export const HostDiskUsage = z.object({
  databaseBytes: z.number(),
  assetsBytes: z.number(),
  transcodesBytes: z.number(),
  backupsBytes: z.number(),
  totalBytes: z.number(),
})
export type HostDiskUsage = z.infer<typeof HostDiskUsage>

/** `GET /admin/host/status`: runtime status of the desktop tray supervisor. */
export const HostStatus = z.object({
  state: z.string(),
  lastError: z.string().optional(),
  appVersion: z.string(),
  activeVersion: z.string().optional(),
  serverPort: z.number().int(),
  pgPort: z.number().int(),
  usingExternalDb: z.boolean(),
  bindLan: z.boolean(),
  lanDiscovery: z.boolean(),
  localUrl: z.string(),
  lanUrls: z.array(z.string()),
  lanUrl: z.string().optional(),
  publicUrl: z.string().optional(),
  relayEnabled: z.boolean(),
  relayStatus: HostRelayStatus,
  relayFingerprint: z.string().optional(),
  startAtLogin: z.boolean(),
  preventSleep: z.boolean(),
  startedAt: z.string().nullable().optional(),
  diskUsage: HostDiskUsage,
  isLocalClient: z.boolean(),
})
export type HostStatus = z.infer<typeof HostStatus>

/** `GET /admin/host/config`: persisted desktop supervisor configuration. */
export const HostConfig = z.object({
  serverPort: z.number().int(),
  bindLan: z.boolean(),
  lanDiscovery: z.boolean(),
  startAtLogin: z.boolean(),
  preventSleep: z.boolean(),
  databaseUrl: z.string().optional(),
  publicUrl: z.string().optional(),
  updateManifest: z.string().optional(),
  logLevel: z.string().optional(),
  relay: z.object({
    enabled: z.boolean(),
    url: z.string(),
    slug: z.string(),
    publicUrl: z.string(),
  }),
})
export type HostConfig = z.infer<typeof HostConfig>

/** `PATCH /admin/host/config`: partial update merged onto the desktop supervisor config. */
export const UpdateHostConfigRequest = z.object({
  serverPort: z.number().int().min(1).max(65535),
  bindLan: z.boolean(),
  lanDiscovery: z.boolean(),
  startAtLogin: z.boolean(),
  preventSleep: z.boolean(),
  databaseUrl: z.string(),
  publicUrl: z.string(),
  logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']),
}).partial()
export type UpdateHostConfigRequest = z.infer<typeof UpdateHostConfigRequest>

export const HostRelayRegisterRequest = z.object({
  /** There is no default relay: the operator of a relay can read the traffic it carries. */
  relayUrl: z.string().url(),
  slug: z.string().optional(),
  token: z.string().optional(),
})
export type HostRelayRegisterRequest = z.infer<typeof HostRelayRegisterRequest>

export const HostRelayRegisterResponse = z.object({
  slug: z.string(),
  publicUrl: z.string(),
  baseDomain: z.string(),
})
export type HostRelayRegisterResponse = z.infer<typeof HostRelayRegisterResponse>

export const HostRelayToggleRequest = z.object({
  enabled: z.boolean(),
})
export type HostRelayToggleRequest = z.infer<typeof HostRelayToggleRequest>

export const HostBackupEntry = z.object({
  name: z.string(),
  size: z.number(),
  createdAt: z.string(),
})
export type HostBackupEntry = z.infer<typeof HostBackupEntry>

export const HostBackupList = z.object({
  items: z.array(HostBackupEntry),
  /** A backup is being made. It joins `items` when it is done. */
  creating: z.boolean(),
  /** Why the last backup failed, until the next one starts. */
  error: z.string().nullable(),
  /** False when `SQUIRMY_SECRET` is set by hand: archives then have no copy of the key. */
  includesSecret: z.boolean(),
})
export type HostBackupList = z.infer<typeof HostBackupList>

/** `POST /admin/host/backups/:name/download`. The password, or for an account without one a recent sign-in. */
export const HostBackupDownloadRequest = z.object({ currentPassword: z.string().min(1).max(200).optional() })
export type HostBackupDownloadRequest = z.infer<typeof HostBackupDownloadRequest>

/** A path the same session can download the archive from for five minutes. */
export const HostBackupDownload = z.object({ url: z.string() })
export type HostBackupDownload = z.infer<typeof HostBackupDownload>

export const HostUpdateCheckResult = z.object({
  currentVersion: z.string(),
  latestVersion: z.string(),
  updateAvailable: z.boolean(),
  changelog: z.string().optional(),
  releasedAt: z.string().optional(),
  platform: z.string(),
  assetAvailable: z.boolean(),
  signatureValid: z.boolean(),
})
export type HostUpdateCheckResult = z.infer<typeof HostUpdateCheckResult>

export const HostUpdateInstallRequest = z.object({
  version: z.string().optional(),
})
export type HostUpdateInstallRequest = z.infer<typeof HostUpdateInstallRequest>

export const HostLogSource = z.enum(['all', 'tray', 'server', 'postgres', 'relay'])
export type HostLogSource = z.infer<typeof HostLogSource>

export const HostLogEntry = z.object({
  timestamp: z.string(),
  source: z.string(),
  line: z.string(),
})
export type HostLogEntry = z.infer<typeof HostLogEntry>

export const HostLogsQuery = z.object({
  source: HostLogSource.optional(),
  limit: z.coerce.number().int().min(1).max(2000).optional(),
})
export type HostLogsQuery = z.infer<typeof HostLogsQuery>

export const HostLogList = z.object({
  items: z.array(HostLogEntry),
})
export type HostLogList = z.infer<typeof HostLogList>

export const HostPickFolderRequest = z.object({
  title: z.string().max(120).optional(),
})
export type HostPickFolderRequest = z.infer<typeof HostPickFolderRequest>

export const HostPickFolderResponse = z.object({
  path: z.string().nullable(),
  cancelled: z.boolean(),
})
export type HostPickFolderResponse = z.infer<typeof HostPickFolderResponse>

export const HostOpenFolderRequest = z.object({
  kind: z.enum(['data', 'logs']),
})
export type HostOpenFolderRequest = z.infer<typeof HostOpenFolderRequest>
