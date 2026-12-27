import { z } from 'zod'
import { TrackSummary } from './catalog.js'
import { Id, IsoDateTime } from './common.js'
import {
  CUSTOM_MIX_DESCRIPTION_MAX_LENGTH, CUSTOM_MIX_LIMIT, CUSTOM_MIX_MAX_SOURCES,
  CUSTOM_MIX_MAX_TRACKS, CUSTOM_MIX_MIN_TRACKS, CUSTOM_MIX_NAME_MAX_LENGTH, CUSTOM_MIX_RUN_HISTORY,
} from './runtime.js'
export {
  CUSTOM_MIX_DESCRIPTION_MAX_LENGTH, CUSTOM_MIX_LIMIT, CUSTOM_MIX_MAX_SOURCES,
  CUSTOM_MIX_MAX_TRACKS, CUSTOM_MIX_MIN_TRACKS, CUSTOM_MIX_NAME_MAX_LENGTH, CUSTOM_MIX_RUN_HISTORY,
}

// ---------------------------------------------------------------------------
// Mix sources (the weighted ingredients blended into a custom mix)
// ---------------------------------------------------------------------------

const sourceWeight = z.number().int().min(1).max(100)

/** Recommendations from artists similar to your listening and genre taste. */
export const MixDiscoverSource = z.object({
  kind: z.literal('discover'),
  weight: sourceWeight,
  /** `new`: artists you haven't played; `balanced`: mix of new & familiar; `familiar`: artists you already play. */
  familiarity: z.enum(['new', 'balanced', 'familiar']).default('balanced'),
})
export type MixDiscoverSource = z.infer<typeof MixDiscoverSource>

/** Songs from your library or the whole server collection. */
export const MixLibrarySource = z.object({
  kind: z.literal('library'),
  weight: sourceWeight,
  scope: z.enum(['library', 'server']).default('library'),
  /** `favorites`: liked or heavily played; `deepCuts`: lightly played tracks by artists you like; `unheard`: never played. */
  focus: z.enum(['all', 'favorites', 'deepCuts', 'unheard']).default('all'),
})
export type MixLibrarySource = z.infer<typeof MixLibrarySource>

/** Recent releases from artists in your library or recent listening. */
export const MixReleasesSource = z.object({
  kind: z.literal('releases'),
  weight: sourceWeight,
  windowDays: z.number().int().min(7).max(365).default(60),
  includeSingles: z.boolean().default(true),
})
export type MixReleasesSource = z.infer<typeof MixReleasesSource>

/** Popular chart tracks (Deezer charts when enabled, else server/catalog popularity). */
export const MixTrendingSource = z.object({
  kind: z.literal('trending'),
  weight: sourceWeight,
  /** `global`: overall charts; `genre`: charts filtered to `genre` (or the mix's genre filter). */
  scope: z.enum(['global', 'genre']).default('global'),
  genre: z.string().trim().min(1).max(80).nullable().optional(),
})
export type MixTrendingSource = z.infer<typeof MixTrendingSource>

/** Tracks drawn from the user's listening history. */
export const MixHistorySource = z.object({
  kind: z.literal('history'),
  weight: sourceWeight,
  mode: z.enum(['rediscover', 'mostPlayed', 'recentFavorites']).default('rediscover'),
  lookbackDays: z.number().int().min(7).max(1095).default(180),
  notPlayedInDays: z.number().int().min(0).max(365).nullable().optional(),
})
export type MixHistorySource = z.infer<typeof MixHistorySource>

/** Tracks seeded from chosen artists, albums, tracks or genres. */
export const MixSeedsSource = z.object({
  kind: z.literal('seeds'),
  weight: sourceWeight,
  artists: z.array(Id).max(10).default([]),
  albums: z.array(Id).max(10).default([]),
  tracks: z.array(Id).max(10).default([]),
  genres: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
  /** `balanced`: radio similarity; `sonic`: sound-first; `strict`: directly matching seeds only. */
  mode: z.enum(['balanced', 'sonic', 'strict']).default('balanced'),
})
export type MixSeedsSource = z.infer<typeof MixSeedsSource>

/** Music recently added to the server's collection. */
export const MixRecentlyAddedSource = z.object({
  kind: z.literal('recentlyAdded'),
  weight: sourceWeight,
  windowDays: z.number().int().min(7).max(365).default(90),
})
export type MixRecentlyAddedSource = z.infer<typeof MixRecentlyAddedSource>

export const MixSource = z.discriminatedUnion('kind', [
  MixDiscoverSource,
  MixLibrarySource,
  MixReleasesSource,
  MixTrendingSource,
  MixHistorySource,
  MixSeedsSource,
  MixRecentlyAddedSource,
])
export type MixSource = z.infer<typeof MixSource>
export type MixSourceKind = MixSource['kind']

// ---------------------------------------------------------------------------
// Filters (applied across candidates from all sources)
// ---------------------------------------------------------------------------

const genreList = z.array(z.string().trim().min(1).max(80)).max(20).default([])

export const MixFilters = z.object({
  includeGenres: genreList,
  excludeGenres: genreList,
  yearFrom: z.number().int().min(1900).max(2100).nullable().optional(),
  yearTo: z.number().int().min(1900).max(2100).nullable().optional(),
  likedOnly: z.boolean().default(false),
  minRating: z.number().int().min(1).max(5).nullable().optional(),
  unplayedOnly: z.boolean().default(false),
  notPlayedInDays: z.number().int().min(1).max(3650).nullable().optional(),
  excludeSkipped: z.boolean().default(true),
  /** `playable`: owned plus on-demand (for requesters); `owned`: files on this server only. */
  availability: z.enum(['playable', 'owned']).default('playable'),
  losslessOnly: z.boolean().default(false),
  durationMinSec: z.number().int().min(1).max(7200).nullable().optional(),
  durationMaxSec: z.number().int().min(1).max(7200).nullable().optional(),
  bpmMin: z.number().min(30).max(260).nullable().optional(),
  bpmMax: z.number().min(30).max(260).nullable().optional(),
  energyMin: z.number().min(0).max(1).nullable().optional(),
  energyMax: z.number().min(0).max(1).nullable().optional(),
  danceabilityMin: z.number().min(0).max(1).nullable().optional(),
  danceabilityMax: z.number().min(0).max(1).nullable().optional(),
}).refine((f) => f.yearFrom == null || f.yearTo == null || f.yearFrom <= f.yearTo, {
  message: 'Start year must be on or before end year',
  path: ['yearTo'],
}).refine((f) => f.durationMinSec == null || f.durationMaxSec == null || f.durationMinSec <= f.durationMaxSec, {
  message: 'Minimum length must be no longer than maximum length',
  path: ['durationMaxSec'],
}).refine((f) => f.bpmMin == null || f.bpmMax == null || f.bpmMin <= f.bpmMax, {
  message: 'Minimum BPM must be no higher than maximum BPM',
  path: ['bpmMax'],
}).refine((f) => f.energyMin == null || f.energyMax == null || f.energyMin <= f.energyMax, {
  message: 'Minimum energy must be no higher than maximum energy',
  path: ['energyMax'],
}).refine((f) => f.danceabilityMin == null || f.danceabilityMax == null || f.danceabilityMin <= f.danceabilityMax, {
  message: 'Minimum danceability must be no higher than maximum danceability',
  path: ['danceabilityMax'],
})
export type MixFilters = z.infer<typeof MixFilters>

// ---------------------------------------------------------------------------
// Ordering, schedule and full custom mix config
// ---------------------------------------------------------------------------

/**
 * How a custom mix's tracks are ordered:
 * - `flow`: smooth tempo, key and energy transitions (`smoothOrder`)
 * - `shuffle`: weighted interleave across sources
 * - `newest`: release date descending
 * - `mostPlayed` / `leastPlayed`: owner's completed plays
 * - `recentlyAdded`: newest server files first
 */
export const MixOrder = z.enum(['flow', 'shuffle', 'newest', 'mostPlayed', 'leastPlayed', 'recentlyAdded'])
export type MixOrder = z.infer<typeof MixOrder>

export const MixScheduleCadence = z.enum(['manual', 'daily', 'weekly', 'monthly'])
export type MixScheduleCadence = z.infer<typeof MixScheduleCadence>

/** When a custom mix automatically rebuilds itself. */
export const MixSchedule = z.object({
  cadence: MixScheduleCadence.default('weekly'),
  /** 0 = Sunday .. 6 = Saturday. Used when `cadence` is `weekly`. */
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).default([1]),
  /** 1..28. Used when `cadence` is `monthly`. */
  dayOfMonth: z.number().int().min(1).max(28).default(1),
  /** Local hour (0..23) in `timezone`. */
  hour: z.number().int().min(0).max(23).default(6),
  /** IANA time zone name ("America/New_York", "UTC"). */
  timezone: z.string().trim().min(1).max(64).default('UTC'),
  paused: z.boolean().default(false),
})
export type MixSchedule = z.infer<typeof MixSchedule>

/** Full recipe and playback behavior of a custom mix. */
export const CustomMixConfig = z.object({
  sources: z.array(MixSource).min(1).max(CUSTOM_MIX_MAX_SOURCES),
  filters: MixFilters.default(() => MixFilters.parse({})),
  trackCount: z.number().int().min(CUSTOM_MIX_MIN_TRACKS).max(CUSTOM_MIX_MAX_TRACKS).default(30),
  order: MixOrder.default('flow'),
  /** Maximum tracks by the same artist in one run. */
  maxPerArtist: z.number().int().min(1).max(10).default(2),
  /** Maximum tracks from the same album in one run. */
  maxPerAlbum: z.number().int().min(1).max(10).default(1),
  /** Avoid tracks used in the last N refreshes of this mix (0 disables). */
  cooldownRuns: z.number().int().min(0).max(12).default(3),
  /** When true, plays started from this mix do not influence recommendations or Home mixes. */
  excludeFromTaste: z.boolean().default(false),
})
export type CustomMixConfig = z.infer<typeof CustomMixConfig>

export const CreateCustomMixRequest = z.object({
  name: z.string().trim().min(1).max(CUSTOM_MIX_NAME_MAX_LENGTH),
  description: z.string().trim().max(CUSTOM_MIX_DESCRIPTION_MAX_LENGTH).nullable().optional(),
  config: CustomMixConfig,
  schedule: MixSchedule.default(() => MixSchedule.parse({})),
  /** Optional deterministic seed returned by `POST /mixes/preview` so saving reproduces the previewed tracks. */
  seed: z.string().trim().min(1).max(160).optional(),
})
export type CreateCustomMixRequest = z.infer<typeof CreateCustomMixRequest>

export const UpdateCustomMixRequest = z.object({
  name: z.string().trim().min(1).max(CUSTOM_MIX_NAME_MAX_LENGTH).optional(),
  description: z.string().trim().max(CUSTOM_MIX_DESCRIPTION_MAX_LENGTH).nullable().optional(),
  config: CustomMixConfig.optional(),
  schedule: MixSchedule.optional(),
  /** Optional deterministic seed returned by `POST /mixes/preview` when saving a config edit. */
  seed: z.string().trim().min(1).max(160).optional(),
})
export type UpdateCustomMixRequest = z.infer<typeof UpdateCustomMixRequest>

/** `POST /mixes/preview`: dry-run of a custom mix recipe, with sample tracks. */
export const MixPreview = z.object({
  trackCount: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  tracks: z.array(TrackSummary),
  /** Deterministic seed used for this preview; pass it to `POST /mixes` or `PATCH /mixes/:id` to lock in these tracks. */
  seed: z.string().trim().min(1).max(160).optional(),
})
export type MixPreview = z.infer<typeof MixPreview>

/** `POST /mixes/:id/snapshot`: save a mix's current tracks as a static playlist. */
export const MixSnapshotRequest = z.object({
  name: z.string().trim().min(1).max(CUSTOM_MIX_NAME_MAX_LENGTH).optional(),
})
export type MixSnapshotRequest = z.infer<typeof MixSnapshotRequest>

/** One archived run of a custom mix (`GET /mixes/:id/runs`). */
export const CustomMixRun = z.object({
  id: Id,
  createdAt: IsoDateTime,
  trackCount: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  /** Leading artists in this run, for quick identification. */
  description: z.string(),
})
export type CustomMixRun = z.infer<typeof CustomMixRun>

export const CustomMixRunList = z.object({
  items: z.array(CustomMixRun),
})
export type CustomMixRunList = z.infer<typeof CustomMixRunList>

/** Categories of browsable system mixes (`GET /mixes/discover`). */
export const MixPresetCategory = z.enum(['daily', 'mood', 'activity', 'genre', 'decade', 'discovery'])
export type MixPresetCategory = z.infer<typeof MixPresetCategory>

/** Query of `GET /mixes/discover`: optionally narrow to one category or search term. */
export const MixDiscoverQuery = z.object({
  category: MixPresetCategory.optional(),
  q: z.string().trim().max(120).optional(),
})
export type MixDiscoverQuery = z.infer<typeof MixDiscoverQuery>
