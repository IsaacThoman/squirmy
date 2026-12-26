import { z } from 'zod'
import { NewAccounts } from './auth.js'
import { AudioTier } from './catalog.js'
import { Id } from './common.js'
import { FileDownloads, NormalizationMode, NormalizationTarget, StreamQuality } from './playback.js'
import {
  DEFAULT_AUDIO_FORMATS, DEFAULT_MOST_PLAYED_WINDOW, DEFAULT_PENDING_MESSAGE, MAX_LIKED_MILKDROP_PRESETS,
  MAX_PARAMETRIC_FILTERS, MILKDROP_PRESET_ID_MAX_LENGTH, MOST_PLAYED_WINDOWS,
  applyDolbyAtmosMode, changeEqualizerProfiles, defaultAudioFormats, dolbyAtmosFromFormats,
  isDefaultStereoFormats, isParametricEqualizerProfile, mostPlayedWindowDays, normalizeAudioFormats,
  normalizeLikedMilkdropPresets, type EqualizerProfileChange,
} from './runtime.js'
import { SharePlayback } from './share.js'
export {
  DEFAULT_AUDIO_FORMATS, DEFAULT_MOST_PLAYED_WINDOW, MAX_LIKED_MILKDROP_PRESETS, MAX_PARAMETRIC_FILTERS,
  MILKDROP_PRESET_ID_MAX_LENGTH, MOST_PLAYED_WINDOWS,
  applyDolbyAtmosMode, changeEqualizerProfiles, defaultAudioFormats, dolbyAtmosFromFormats,
  isDefaultStereoFormats, isParametricEqualizerProfile, mostPlayedWindowDays, normalizeAudioFormats,
  normalizeLikedMilkdropPresets, type EqualizerProfileChange,
}

/** Lookback window for the user's built-in Most played mix (`90d` by default). */
export const MostPlayedWindow = z.enum(MOST_PLAYED_WINDOWS)
export type MostPlayedWindow = z.infer<typeof MostPlayedWindow>

/** Whether Dolby Atmos copies play automatically on devices that decode them natively. */
export const DolbyAtmosMode = z.enum(['auto', 'off'])
export type DolbyAtmosMode = z.infer<typeof DolbyAtmosMode>

/** One entry in the user's prioritized audio format list. */
export const AudioFormatRule = z.object({
  tier: AudioTier,
  acquireOnDemand: z.boolean(),
})
export type AudioFormatRule = z.infer<typeof AudioFormatRule>

const ALL_AUDIO_TIERS = AudioTier.options

/** Strict validation for `PATCH /api/v1/me/settings`: every `AudioTier` appears exactly once. */
export const AudioFormatPreferences = z.array(AudioFormatRule)
  .length(ALL_AUDIO_TIERS.length, `Must include all ${ALL_AUDIO_TIERS.length} audio formats`)
  .refine(
    (rules) => new Set(rules.map((rule) => rule.tier)).size === ALL_AUDIO_TIERS.length,
    'Each audio format must appear exactly once',
  )
export type AudioFormatPreferences = z.infer<typeof AudioFormatPreferences>

/** Forgiving read schema for stored `UserSettings.audioFormats`: normalizes and dedupes safely. */
const StoredAudioFormats = z.preprocess(
  (value) => (value === undefined ? undefined : normalizeAudioFormats(value)),
  z.array(AudioFormatRule),
)

// Preserve exact preset IDs (some Butterchurn preset keys have trailing spaces).
const MilkdropPresetId = z.string().min(1).max(MILKDROP_PRESET_ID_MAX_LENGTH).refine(
  (value) => value.trim().length > 0,
  'Preset id cannot be blank',
)

/** Forgiving read schema for stored `UserSettings.likedMilkdropPresets`: deduplicates and drops invalid entries. */
const StoredLikedMilkdropPresets = z.preprocess(
  (value) => (value === undefined ? undefined : normalizeLikedMilkdropPresets(value)),
  z.array(z.string().min(1).max(MILKDROP_PRESET_ID_MAX_LENGTH)),
)

/** Strict validation for `PATCH /api/v1/me/settings`: valid preset IDs, deduplicated in order. */
export const LikedMilkdropPresets = z.array(MilkdropPresetId)
  .max(MAX_LIKED_MILKDROP_PRESETS)
  .transform((ids) => [...new Set(ids)])
export type LikedMilkdropPresets = z.infer<typeof LikedMilkdropPresets>

export const ParametricFilterType = z.enum(['peaking', 'lowshelf', 'highshelf'])
export type ParametricFilterType = z.infer<typeof ParametricFilterType>

/** One biquad section of a parametric equalizer profile (e.g. AutoEq or Equalizer APO). */
export const ParametricFilter = z.object({
  type: ParametricFilterType,
  frequencyHz: z.number().min(10).max(24_000),
  gainDb: z.number().min(-24).max(24),
  q: z.number().min(0.1).max(20),
  /** Omitted or true applies the filter; false keeps its parameters while bypassing it. */
  enabled: z.boolean().optional(),
})
export type ParametricFilter = z.infer<typeof ParametricFilter>

const EqualizerProfileName = z.string().trim().min(1).max(60).regex(/^[^\p{Cc}\p{Cs}]+$/u)
const EqualizerProfileSource = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cs}]+$/u)

/** Ten bands from 31 Hz to 16 kHz. A null preamp follows the largest boost. */
export const GraphicEqualizerProfileInput = z.object({
  name: EqualizerProfileName,
  bandsDb: z.array(z.number().min(-12).max(12)).length(10),
  preampDb: z.number().min(-12).max(6).nullable(),
})
export type GraphicEqualizerProfileInput = z.infer<typeof GraphicEqualizerProfileInput>

/** Arbitrary peaking and shelf filters for headphone correction (AutoEq) or custom parametric EQ. */
export const ParametricEqualizerProfileInput = z.object({
  name: EqualizerProfileName,
  mode: z.literal('parametric'),
  filters: z.array(ParametricFilter).max(MAX_PARAMETRIC_FILTERS),
  preampDb: z.number().min(-24).max(12).nullable(),
  /** Optional provenance label, e.g. measurement source for an AutoEq preset. */
  source: EqualizerProfileSource.nullable().optional(),
})
export type ParametricEqualizerProfileInput = z.infer<typeof ParametricEqualizerProfileInput>

export const EqualizerProfileInput = z.union([GraphicEqualizerProfileInput, ParametricEqualizerProfileInput])
export type EqualizerProfileInput = z.infer<typeof EqualizerProfileInput>

export const GraphicEqualizerProfile = GraphicEqualizerProfileInput.extend({ id: Id })
export type GraphicEqualizerProfile = z.infer<typeof GraphicEqualizerProfile>

export const ParametricEqualizerProfile = ParametricEqualizerProfileInput.extend({ id: Id })
export type ParametricEqualizerProfile = z.infer<typeof ParametricEqualizerProfile>

export const EqualizerProfile = z.union([GraphicEqualizerProfile, ParametricEqualizerProfile])
export type EqualizerProfile = z.infer<typeof EqualizerProfile>

/** Per-user preferences, stored on the user row. */
export const UserSettings = z.object({
  /** Changed one profile at a time through /me/equalizer-profiles. */
  equalizerProfiles: z.array(EqualizerProfile).optional(),
  normalization: NormalizationMode.default('auto'),
  normalizationTarget: NormalizationTarget.default(-18),
  dolbyAtmos: DolbyAtmosMode.default('auto'),
  audioFormats: StoredAudioFormats.default(() => defaultAudioFormats()),
  qualityWifi: StreamQuality.default('original'),
  qualityCellular: StreamQuality.default('high'),
  adaptiveQuality: z.boolean().default(true),
  downloadQuality: StreamQuality.default('original'),
  downloadOnWifiOnly: z.boolean().default(true),
  scrobbleListenBrainz: z.boolean().default(false),
  syncListenBrainzHearts: z.boolean().optional(),
  syncLastFmHearts: z.boolean().optional(),
  scrobbleLastFm: z.boolean().default(false),
  /**
   * Whether the user's library holds all of the server's music (its collection: scanned,
   * uploaded and inbox files), as well as what they saved. Off by default: a library is what
   * the user hearted, with their own uploads hearted for them. The server's music is listed
   * by `/collection/*` either way.
   */
  libraryIncludesServerMusic: z.boolean().default(false),
  shareNowPlaying: z.boolean().default(false),
  shareActivity: z.boolean().default(false),
  /**
   * Whether the apps offer 1 to 5 star ratings of songs beside the heart. Off by default: the
   * heart is the one way to keep something, and ratings are for people who also want to grade
   * it (Subsonic apps set the same ratings).
   */
  showRatings: z.boolean().default(false),
  /**
   * Whether explicit songs play for the user. On by default. Off, explicit songs are gray
   * and never play: queues, radio and autoplay leave them out, search and Home hide them,
   * and a known clean version plays instead where there is one. An admin can turn it off
   * for the user and keep it off (`User.explicitRestricted`); the stored value is then the
   * user's own choice, which applies again once the restriction is lifted.
   */
  allowExplicit: z.boolean().default(true),
  /** Lookback window for the user's built-in Most played mix (`90d` by default). */
  mostPlayedWindow: MostPlayedWindow.default(DEFAULT_MOST_PLAYED_WINDOW),
  /** MilkDrop visualizer preset IDs the user has liked, synced across devices. */
  likedMilkdropPresets: StoredLikedMilkdropPresets.default([]),
})
export type UserSettings = z.infer<typeof UserSettings>

/**
 * Parses stored user settings, synthesizing `audioFormats` from legacy `dolbyAtmos`
 * rows that have no explicit `audioFormats`, and keeping `dolbyAtmos` aligned with `audioFormats`.
 */
export function parseUserSettings(raw: unknown): UserSettings {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>
    const hasStoredFormats = Array.isArray(record.audioFormats)
      && record.audioFormats.some((item) => AudioFormatRule.safeParse(item).success)
    if (!hasStoredFormats && record.dolbyAtmos === 'auto') {
      return UserSettings.parse({ ...record, audioFormats: defaultAudioFormats(true), dolbyAtmos: 'auto' })
    }
    if (!hasStoredFormats && record.dolbyAtmos === 'off') {
      return UserSettings.parse({ ...record, audioFormats: applyDolbyAtmosMode(DEFAULT_AUDIO_FORMATS, 'off'), dolbyAtmos: 'off' })
    }
    if (hasStoredFormats) {
      const normalized = normalizeAudioFormats(record.audioFormats)
      return UserSettings.parse({ ...record, audioFormats: normalized, dolbyAtmos: dolbyAtmosFromFormats(normalized) })
    }
  }
  return UserSettings.parse(raw)
}

/** `PATCH /api/v1/me/settings`. Keys left out keep their value; there are no defaults here. */
export const UpdateUserSettings = z.object({
  normalization: NormalizationMode,
  normalizationTarget: NormalizationTarget,
  dolbyAtmos: DolbyAtmosMode,
  audioFormats: AudioFormatPreferences,
  qualityWifi: StreamQuality,
  qualityCellular: StreamQuality,
  adaptiveQuality: z.boolean(),
  downloadQuality: StreamQuality,
  downloadOnWifiOnly: z.boolean(),
  scrobbleListenBrainz: z.boolean(),
  syncListenBrainzHearts: z.boolean(),
  syncLastFmHearts: z.boolean(),
  scrobbleLastFm: z.boolean(),
  libraryIncludesServerMusic: z.boolean(),
  shareNowPlaying: z.boolean(),
  shareActivity: z.boolean(),
  showRatings: z.boolean(),
  /** Turning it on while an admin restricts the user is 403 `explicit_restricted`. */
  allowExplicit: z.boolean(),
  mostPlayedWindow: MostPlayedWindow,
  likedMilkdropPresets: LikedMilkdropPresets,
}).partial()
export type UpdateUserSettings = z.infer<typeof UpdateUserSettings>

/** An http or https address: `new URL` on anything else throws, or fetches nothing. */
const HttpUrl = z.url({ protocol: /^https?$/ })

/**
 * Operator settings, stored in `server_settings`. Secrets are write-only: reads return
 * `…Set` booleans instead of the value.
 */
export const ServerSettings = z.object({
  serverName: z.string().default('Squirmy'),
  deezerEnabled: z.boolean().default(true),
  musicBrainzEnabled: z.boolean().default(true),
  // A value stored before it was validated must not break every lookup.
  musicBrainzBaseUrl: HttpUrl.default('https://musicbrainz.org').catch('https://musicbrainz.org'),
  coverArtArchiveEnabled: z.boolean().default(true),
  wikidataEnabled: z.boolean().default(true),
  lrclibEnabled: z.boolean().default(true),
  listenBrainzTokenSet: z.boolean().default(false),
  acoustIdKeySet: z.boolean().default(false),
  fanartKeySet: z.boolean().default(false),
  lastFmKeySet: z.boolean().default(false),
  /** Matches at or above this score are accepted without review. */
  matchAutoAcceptScore: z.number().min(0).max(1).default(0.9),
  /** Days a vanished file is kept before it is unlinked from the library. */
  fileHealthIntervalDays: z.number().int().min(0).max(365).default(7),
  missingFileGraceDays: z.number().int().min(0).max(365).default(14),
  transcodeCacheMaxBytes: z.number().int().min(0).default(10 * 1024 ** 3),
  /** Who may sign up, and whether an admin approves them first. See `NewAccounts`. */
  newAccounts: NewAccounts.default('approval'),
  /** Shown to a `pending` account while it waits for an admin. */
  pendingMessage: z.string().max(2000).default(DEFAULT_PENDING_MESSAGE),
  /** Whether people can delete their own accounts (`DELETE /me`). Admins can always delete accounts. */
  accountDeletionEnabled: z.boolean().default(true),
  /** Managed root imports are filed into. Null means the only managed root, when there is exactly one. */
  importRootId: Id.nullable().default(null),
  /**
   * Folder the server watches for music to import. Items dropped here are moved into the
   * library. It may not be inside a library root. Null falls back to SQUIRMY_INBOX_PATH.
   */
  inboxPath: z.string().nullable().default(null),
  /** Largest single file an import accepts, archives included. */
  importMaxFileBytes: z.number().int().min(1).default(4 * 1024 ** 3),
  /** Largest import, counting what its archives extract to. */
  importMaxBytes: z.number().int().min(1).default(64 * 1024 ** 3),
  /**
   * Uploads one member may have receiving or processing at once; more are refused with
   * 429 `too_many_imports`. Admins are not limited.
   */
  importMaxActivePerUser: z.number().int().min(1).default(3),
  /**
   * Whether people can keep a wantlist of music the server does not have. Off by default:
   * with a provider that can fetch anything it is noise. Turning it off keeps the stored
   * wants, so turning it back on restores them.
   */
  wantlistEnabled: z.boolean().default(false),
  /**
   * Whether files are analysed for tempo, key, energy and timbre (the sonic analysis radio
   * uses). It runs in the background at the lowest priority. Off stops new analysis and
   * keeps what was measured; tempo, key and mood tags are read either way.
   */
  sonicAnalysisEnabled: z.boolean().default(true),
  /** OpenID Connect single sign-on. Works only with an issuer, a client id, and PUBLIC_URL for the callback. */
  ssoEnabled: z.boolean().default(false),
  /** Shown as "Sign in with …". */
  ssoName: z.string().trim().min(1).max(40).default('Single sign-on').catch('Single sign-on'),
  ssoIssuerUrl: HttpUrl.nullable().default(null).catch(null),
  ssoClientId: z.string().nullable().default(null),
  ssoClientSecretSet: z.boolean().default(false),
  ssoScopes: z.string().default('openid profile email'),
  /** The claim a new account's username comes from. */
  ssoUsernameClaim: z.string().default('preferred_username'),
  /** The claim listing the person's groups; a dotted path reaches into nested claims. */
  ssoGroupsClaim: z.string().default('groups'),
  /** Groups allowed to sign in, separated by commas or spaces. Empty lets in everyone the provider accepts. */
  ssoAllowedGroups: z.string().default(''),
  /** Password sign-in off: single sign-on and passkeys only. SQUIRMY_ADMIN_PASSWORD_LOGIN lets admins back in. */
  passwordLoginDisabled: z.boolean().default(false),
  /** Where the provider sends people back, to register with it. Null without PUBLIC_URL. Read only. */
  ssoCallbackUrl: z.string().nullable().default(null),
  /**
   * Whether members can make public links to albums, playlists and songs. Off, every link
   * answers 404 but is kept, so turning it back on brings them back.
   */
  sharingEnabled: z.boolean().default(true),
  /** What a share page plays to people without an account. See `SharePlayback`. */
  sharePlayback: SharePlayback.default('previews'),
  /** Who may download original audio files to disk from the web app. See `FileDownloads`. */
  fileDownloads: FileDownloads.default('off'),
})
export type ServerSettings = z.infer<typeof ServerSettings>

/**
 * `PATCH /admin/settings`. Keys left out keep their value, so nothing here has a default.
 * A secret set to null or an empty string is removed.
 */
export const UpdateServerSettings = z.object({
  serverName: z.string(),
  deezerEnabled: z.boolean(),
  musicBrainzEnabled: z.boolean(),
  musicBrainzBaseUrl: HttpUrl,
  coverArtArchiveEnabled: z.boolean(),
  wikidataEnabled: z.boolean(),
  lrclibEnabled: z.boolean(),
  matchAutoAcceptScore: z.number().min(0).max(1),
  fileHealthIntervalDays: z.number().int().min(0).max(365),
  missingFileGraceDays: z.number().int().min(0).max(365),
  transcodeCacheMaxBytes: z.number().int().min(0),
  newAccounts: NewAccounts,
  pendingMessage: z.string().trim().max(2000),
  accountDeletionEnabled: z.boolean(),
  importRootId: Id.nullable(),
  inboxPath: z.string().nullable(),
  importMaxFileBytes: z.number().int().min(1),
  importMaxBytes: z.number().int().min(1),
  importMaxActivePerUser: z.number().int().min(1),
  wantlistEnabled: z.boolean(),
  sonicAnalysisEnabled: z.boolean(),
  ssoEnabled: z.boolean(),
  ssoName: z.string().trim().min(1).max(40),
  ssoIssuerUrl: HttpUrl.nullable(),
  ssoClientId: z.string().trim().min(1).max(200).nullable(),
  ssoScopes: z.string().trim().max(200).refine((scopes) => scopes.split(/\s+/).includes('openid'), 'Include the openid scope'),
  ssoUsernameClaim: z.string().trim().min(1).max(100),
  ssoGroupsClaim: z.string().trim().min(1).max(100),
  ssoAllowedGroups: z.string().max(2000),
  passwordLoginDisabled: z.boolean(),
  ssoClientSecret: z.string().nullable(),
  sharingEnabled: z.boolean(),
  sharePlayback: SharePlayback,
  fileDownloads: FileDownloads,
  listenBrainzToken: z.string().nullable(),
  acoustIdKey: z.string().nullable(),
  fanartKey: z.string().nullable(),
  lastFmKey: z.string().nullable(),
  lastFmSecret: z.string().nullable(),
}).partial()
export type UpdateServerSettings = z.infer<typeof UpdateServerSettings>
