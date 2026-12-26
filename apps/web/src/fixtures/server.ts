import { defaultAudioFormats } from '@squirmy/contracts/runtime'
import type { AccountSecurity, AppPassword, AuthSession, DeviceInfo, HistoryImport, JobQueueStats, PublicShare, ServerSettings, ShareLink, User, UserSettings } from '@squirmy/contracts'

const at = (iso: string) => `2026-11-${iso}:00.000Z`

export const currentUser: User = {
  id: '00000000-0000-4000-8600-000000000001',
  username: 'alex',
  displayName: 'Alex Rivera',
  role: 'admin',
  canUpload: true,
  canAcquire: true,
  createdAt: at('02T09:12'),
  disabled: false,
  explicitRestricted: false,
  allowsExplicit: true,
  blockedArtistIds: [],
}

export const users: User[] = [
  currentUser,
  { ...currentUser, id: '00000000-0000-4000-8600-000000000002', username: 'sam', displayName: 'Sam Okafor', role: 'member', canAcquire: false, createdAt: at('05T18:40') },
  { ...currentUser, id: '00000000-0000-4000-8600-000000000003', username: 'robin', displayName: null, role: 'member', canUpload: false, canAcquire: false, createdAt: at('11T12:03'), explicitRestricted: true, allowsExplicit: false },
  { ...currentUser, id: '00000000-0000-4000-8600-000000000004', username: 'kit', displayName: 'Kit', role: 'member', canUpload: false, canAcquire: false, createdAt: at('12T08:55'), disabled: true },
  { ...currentUser, id: '00000000-0000-4000-8600-000000000005', username: 'juno', displayName: null, role: 'pending', canUpload: false, canAcquire: false, createdAt: at('19T21:14') },
]

export const appPasswords: AppPassword[] = [
  { id: '00000000-0000-4000-8700-000000000101', name: 'Car stereo', createdAt: at('03T20:11'), lastUsedAt: at('19T17:45') },
  { id: '00000000-0000-4000-8700-000000000102', name: 'Desktop player', createdAt: at('08T09:30'), lastUsedAt: null },
]

/** A finished history import, as Settings → Listening history lists it. */
export const historyImport: HistoryImport = {
  id: '00000000-0000-4000-8900-000000000001', source: 'lastfm', status: 'completed', createdAt: '2026-11-20T18:00:00.000Z',
  processed: 1200, matched: 1100, unmatched: 90, duplicates: 10, ignored: 0, error: null,
}

export const shareLinks: ShareLink[] = [
  {
    id: '00000000-0000-4000-8700-000000000201', kind: 'album', targetId: '00000000-0000-4000-8000-000000000301', title: 'Blue Hour', subtitle: 'Mira Vale', artwork: null,
    createdAt: at('20T18:02'), expiresAt: at('27T18:02'), expired: false, openCount: 4, lastOpenedAt: at('21T09:15'),
  },
  {
    id: '00000000-0000-4000-8700-000000000202', kind: 'playlist', targetId: '00000000-0000-4000-8000-000000000302', title: 'Late drive', subtitle: null, artwork: null,
    createdAt: at('12T22:40'), expiresAt: null, expired: false, openCount: 0, lastOpenedAt: null,
  },
  {
    id: '00000000-0000-4000-8700-000000000203', kind: 'track', targetId: '00000000-0000-4000-8000-000000000303', title: 'Night Swimming', subtitle: 'Mira Vale', artwork: null,
    createdAt: at('02T08:00'), expiresAt: at('03T08:00'), expired: true, openCount: 12, lastOpenedAt: at('02T23:59'),
  },
]

export const publicShare: PublicShare = {
  kind: 'album', title: 'Blue Hour', artistCredit: 'Mira Vale', year: 2024, artwork: null, durationMs: 401_000, playback: 'previews', expiresAt: at('27T18:02'), serverName: 'Squirmy',
  tracks: [
    { id: '00000000-0000-4000-8000-000000000401', title: 'Night Swimming', artistCredit: 'Mira Vale', albumTitle: null, artwork: null, durationMs: 214_000, disc: 1, position: 1, explicit: null, available: true },
    { id: '00000000-0000-4000-8000-000000000402', title: 'Glass City', artistCredit: 'Mira Vale', albumTitle: null, artwork: null, durationMs: 187_000, disc: 1, position: 2, explicit: false, available: false },
  ],
}

export const userSettings: UserSettings = {
  normalization: 'auto',
  normalizationTarget: -18,
  dolbyAtmos: 'auto',
  audioFormats: defaultAudioFormats(),
  qualityWifi: 'original',
  qualityCellular: 'high',
  adaptiveQuality: true,
  downloadQuality: 'original',
  downloadOnWifiOnly: true,
  scrobbleListenBrainz: true,
  scrobbleLastFm: false,
  libraryIncludesServerMusic: false,
  shareActivity: false,
  shareNowPlaying: false,
  showRatings: false,
  allowExplicit: true,
  mostPlayedWindow: '90d',
  likedMilkdropPresets: [],
}

export const serverSettings: ServerSettings = {
  serverName: 'Squirmy',
  deezerEnabled: true,
  musicBrainzEnabled: true,
  musicBrainzBaseUrl: 'https://musicbrainz.org',
  coverArtArchiveEnabled: true,
  wikidataEnabled: true,
  lrclibEnabled: true,
  listenBrainzTokenSet: true,
  acoustIdKeySet: false,
  fanartKeySet: false,
  lastFmKeySet: false,
  matchAutoAcceptScore: 0.9,
  fileHealthIntervalDays: 7,
  missingFileGraceDays: 14,
  transcodeCacheMaxBytes: 10 * 1024 ** 3,
  newAccounts: 'approval',
  pendingMessage: 'Message Ana on Signal and she’ll let you in.',
  accountDeletionEnabled: true,
  importRootId: null,
  inboxPath: null,
  importMaxFileBytes: 4 * 1024 ** 3,
  importMaxBytes: 64 * 1024 ** 3,
  importMaxActivePerUser: 3,
  wantlistEnabled: false,
  sonicAnalysisEnabled: true,
  ssoEnabled: false,
  ssoName: 'Single sign-on',
  ssoIssuerUrl: null,
  ssoClientId: null,
  ssoClientSecretSet: false,
  ssoScopes: 'openid profile email',
  ssoUsernameClaim: 'preferred_username',
  ssoGroupsClaim: 'groups',
  ssoAllowedGroups: '',
  passwordLoginDisabled: false,
  ssoCallbackUrl: 'https://music.example.com/api/v1/auth/sso/callback',
  sharingEnabled: true,
  sharePlayback: 'previews',
  fileDownloads: 'off',
}

export const jobs: JobQueueStats[] = [
  { name: 'library.scan', queued: 0, active: 1, failed: 0 },
  { name: 'library.probe', queued: 5502, active: 4, failed: 2 },
  { name: 'library.ingest', queued: 31, active: 1, failed: 0 },
  { name: 'library.analyze', queued: 1840, active: 2, failed: 0 },
  { name: 'matching.match-album', queued: 12, active: 1, failed: 1 },
  { name: 'enrichment.album', queued: 0, active: 0, failed: 0 },
]

export const thisDeviceId = 'web-this-browser'

export const devices: DeviceInfo[] = [
  { id: thisDeviceId, name: 'This browser', kind: 'web', canPlay: true, isActive: true, isCurrent: true, lastSeenAt: Date.now() },
  { id: 'phone', name: 'Alex’s iPhone', kind: 'ios', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() },
  { id: 'living-room', name: 'Living Room', kind: 'other', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() },
  // Quiet for hours: the list says how long, which tells two devices of one name apart.
  { id: 'studio-mac', name: 'Studio Mac', kind: 'desktop', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: Date.now() - 3 * 3_600_000 },
  // Playing its own queue: listed apart, never a place to move playback to.
  { id: 'kitchen', name: 'Kitchen', kind: 'web', canPlay: false, isActive: false, isCurrent: false, lastSeenAt: Date.now(), detached: { playing: false, trackId: '00000000-0000-4000-8300-000000000001', albumId: null } },
]

export const accountSecurity: AccountSecurity = {
  hasPassword: true,
  twoFactor: { enabled: false, enabledAt: null, recoveryCodesRemaining: 0 },
  passkeys: [
    { id: '00000000-0000-4000-8900-000000000001', name: 'MacBook', backedUp: true, createdAt: at('14T10:00'), lastUsedAt: at('26T09:30') },
  ],
  ssoIdentities: [],
}

export const authSessions: AuthSession[] = [
  {
    id: '00000000-0000-4000-8800-000000000001', current: true, clientKind: 'web', deviceName: 'Firefox on macOS', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5) Gecko/20100101 Firefox/140.0',
    method: 'password', createdAt: at('20T08:00'), lastSeenAt: at('27T21:30'), expiresAt: '2027-05-26T21:30:00.000Z',
  },
  {
    id: '00000000-0000-4000-8800-000000000002', current: false, clientKind: 'ios', deviceName: 'Alex’s iPhone', userAgent: 'Squirmy/1.0 CFNetwork',
    method: 'two_factor', createdAt: at('12T19:45'), lastSeenAt: at('27T18:05'), expiresAt: '2027-05-26T18:05:00.000Z',
  },
  {
    id: '00000000-0000-4000-8800-000000000003', current: false, clientKind: 'web', deviceName: null, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
    method: null, createdAt: at('03T10:20'), lastSeenAt: at('09T14:00'), expiresAt: '2027-05-08T14:00:00.000Z',
  },
]
