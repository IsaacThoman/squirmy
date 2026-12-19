import type {
  CreateCustomMixRequest, CustomMixConfig, MixFilters, MixOrder, MixSchedule, MixScheduleCadence, MixSource, MixSourceKind,
} from '@squirmy/contracts'

export type MixTemplateId =
  | 'new-to-you'
  | 'new-releases'
  | 'trending'
  | 'daily-library'
  | 'rediscover'
  | 'wind-down'
  | 'new-on-server'
  | 'blank'

export type MixTemplate = {
  id: MixTemplateId
  name: string
  description: string
  config: CustomMixConfig
  schedule: MixSchedule
}

export function defaultMixFilters(): MixFilters {
  return {
    includeGenres: [],
    excludeGenres: [],
    likedOnly: false,
    unplayedOnly: false,
    excludeSkipped: true,
    availability: 'playable',
    losslessOnly: false,
  }
}

export function defaultMixSchedule(timezone = 'UTC'): MixSchedule {
  return {
    cadence: 'weekly',
    daysOfWeek: [1],
    dayOfMonth: 1,
    hour: 6,
    timezone,
    paused: false,
  }
}

export function defaultMixSource(kind: MixSourceKind, weight = 50): MixSource {
  switch (kind) {
    case 'discover':
      return { kind: 'discover', weight, familiarity: 'balanced' }
    case 'library':
      return { kind: 'library', weight, scope: 'library', focus: 'all' }
    case 'releases':
      return { kind: 'releases', weight, windowDays: 60, includeSingles: true }
    case 'trending':
      return { kind: 'trending', weight, scope: 'global', genre: null }
    case 'history':
      return { kind: 'history', weight, mode: 'rediscover', lookbackDays: 180, notPlayedInDays: 60 }
    case 'seeds':
      return { kind: 'seeds', weight, artists: [], albums: [], tracks: [], genres: [], mode: 'balanced' }
    case 'recentlyAdded':
      return { kind: 'recentlyAdded', weight, windowDays: 90 }
  }
}

export function defaultCustomMixConfig(): CustomMixConfig {
  return {
    sources: [defaultMixSource('library', 100)],
    filters: defaultMixFilters(),
    trackCount: 30,
    order: 'flow',
    maxPerArtist: 2,
    maxPerAlbum: 1,
    cooldownRuns: 3,
    excludeFromTaste: false,
  }
}

export const MIX_SOURCE_INFO: Record<MixSourceKind, { label: string; description: string }> = {
  discover: { label: 'Discover', description: 'Recommended songs from artists similar to what you play' },
  library: { label: 'Library', description: 'Songs from your library or everything on this server' },
  releases: { label: 'New releases', description: 'Recent releases from artists you play or saved' },
  trending: { label: 'Trending', description: 'Popular chart tracks globally or in a genre' },
  history: { label: 'Listening history', description: 'Old favorites to rediscover or songs you play most' },
  seeds: { label: 'Artists, albums & genres', description: 'Songs matching or sounding like seeds you pick' },
  recentlyAdded: { label: 'New on this server', description: 'Albums and songs recently added to the server' },
}

export const MIX_SOURCE_KINDS: readonly MixSourceKind[] = [
  'discover',
  'library',
  'releases',
  'trending',
  'history',
  'seeds',
  'recentlyAdded',
]

export const MIX_ORDER_OPTIONS: readonly { value: MixOrder; label: string; hint: string }[] = [
  { value: 'flow', label: 'Smooth flow', hint: 'Ordered by tempo, key and energy for seamless transitions' },
  { value: 'shuffle', label: 'Shuffled', hint: 'Weighted mix across all sources' },
  { value: 'newest', label: 'Newest releases', hint: 'Most recent release dates first' },
  { value: 'mostPlayed', label: 'Most played', hint: 'Your highest play counts first' },
  { value: 'leastPlayed', label: 'Least played', hint: 'Unplayed and lightly played songs first' },
  { value: 'recentlyAdded', label: 'Recently added', hint: 'Newest files on the server first' },
]

export const MIX_CADENCE_OPTIONS: readonly { value: MixScheduleCadence; label: string }[] = [
  { value: 'manual', label: 'Manual only' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
]

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

type PartialMixSource =
  | { kind: 'discover'; weight: number; familiarity?: 'new' | 'balanced' | 'familiar' }
  | { kind: 'library'; weight: number; scope?: 'library' | 'server'; focus?: 'all' | 'favorites' | 'deepCuts' | 'unheard' }
  | { kind: 'releases'; weight: number; windowDays?: number; includeSingles?: boolean }
  | { kind: 'trending'; weight: number; scope?: 'global' | 'genre'; genre?: string | null }
  | { kind: 'history'; weight: number; mode?: 'rediscover' | 'mostPlayed' | 'recentFavorites'; lookbackDays?: number; notPlayedInDays?: number | null }
  | { kind: 'seeds'; weight: number; artists?: string[]; albums?: string[]; tracks?: string[]; genres?: string[]; mode?: 'balanced' | 'sonic' | 'strict' }
  | { kind: 'recentlyAdded'; weight: number; windowDays?: number }

function normalizeSource(source: PartialMixSource): MixSource {
  return { ...defaultMixSource(source.kind, source.weight), ...source } as MixSource
}

const makeTemplate = (
  id: MixTemplateId,
  name: string,
  description: string,
  config: Omit<Partial<CustomMixConfig>, 'sources' | 'filters'> & { sources: readonly PartialMixSource[]; filters?: Partial<MixFilters> },
  schedule: Partial<MixSchedule>,
): MixTemplate => ({
  id,
  name,
  description,
  config: {
    ...defaultCustomMixConfig(),
    ...config,
    sources: config.sources.map(normalizeSource),
    filters: { ...defaultMixFilters(), ...config.filters },
  },
  schedule: { ...defaultMixSchedule(), ...schedule },
})

/** Built-in starter templates for creating a custom mix. */
export const MIX_TEMPLATES: readonly MixTemplate[] = [
  makeTemplate(
    'new-to-you',
    'New to you',
    'Artists you haven’t played yet, close to the ones you do',
    {
      sources: [
        { kind: 'discover', weight: 70, familiarity: 'new' },
        { kind: 'library', weight: 30, scope: 'library', focus: 'deepCuts' },
      ],
      filters: { notPlayedInDays: 90 },
      trackCount: 30,
      order: 'flow',
      maxPerArtist: 2,
      maxPerAlbum: 1,
      cooldownRuns: 4,
    },
    { cadence: 'weekly', daysOfWeek: [1], hour: 6 },
  ),
  makeTemplate(
    'new-releases',
    'New releases',
    'Recent albums and singles from artists you play',
    {
      sources: [{ kind: 'releases', weight: 100, windowDays: 45, includeSingles: true }],
      trackCount: 30,
      order: 'newest',
      maxPerArtist: 2,
      maxPerAlbum: 2,
      cooldownRuns: 2,
    },
    { cadence: 'weekly', daysOfWeek: [5], hour: 6 },
  ),
  makeTemplate(
    'trending',
    'Trending',
    'What’s charting now, leaning toward your taste',
    {
      sources: [
        { kind: 'trending', weight: 60, scope: 'global' },
        { kind: 'discover', weight: 40, familiarity: 'balanced' },
      ],
      trackCount: 30,
      order: 'flow',
      maxPerArtist: 2,
      maxPerAlbum: 1,
      cooldownRuns: 3,
    },
    { cadence: 'weekly', daysOfWeek: [1], hour: 6 },
  ),
  makeTemplate(
    'daily-library',
    'Your library, daily',
    'Favorites, deep cuts and old plays from your library',
    {
      sources: [
        { kind: 'library', weight: 45, scope: 'library', focus: 'favorites' },
        { kind: 'library', weight: 35, scope: 'library', focus: 'deepCuts' },
        { kind: 'history', weight: 20, mode: 'rediscover', lookbackDays: 365, notPlayedInDays: 60 },
      ],
      trackCount: 40,
      order: 'flow',
      maxPerArtist: 2,
      maxPerAlbum: 1,
      cooldownRuns: 3,
    },
    { cadence: 'daily', hour: 6 },
  ),
  makeTemplate(
    'rediscover',
    'Old favorites',
    'Songs you played a lot a while ago and haven’t since',
    {
      sources: [{ kind: 'history', weight: 100, mode: 'rediscover', lookbackDays: 365, notPlayedInDays: 60 }],
      trackCount: 30,
      order: 'flow',
      maxPerArtist: 2,
      maxPerAlbum: 1,
      cooldownRuns: 4,
    },
    { cadence: 'weekly', daysOfWeek: [0], hour: 8 },
  ),
  makeTemplate(
    'wind-down',
    'Wind down',
    'Quieter songs that don’t change your recommendations',
    {
      sources: [
        { kind: 'library', weight: 60, scope: 'library', focus: 'all' },
        { kind: 'discover', weight: 40, familiarity: 'balanced' },
      ],
      filters: { energyMax: 0.5 },
      trackCount: 35,
      order: 'flow',
      maxPerArtist: 2,
      maxPerAlbum: 1,
      cooldownRuns: 3,
      excludeFromTaste: true,
    },
    { cadence: 'weekly', daysOfWeek: [1], hour: 21 },
  ),
  makeTemplate(
    'new-on-server',
    'New on this server',
    'Music added in the last two months, newest first',
    {
      sources: [{ kind: 'recentlyAdded', weight: 100, windowDays: 60 }],
      filters: { availability: 'owned' },
      trackCount: 40,
      order: 'recentlyAdded',
      maxPerArtist: 3,
      maxPerAlbum: 2,
      cooldownRuns: 0,
    },
    { cadence: 'weekly', daysOfWeek: [5], hour: 7 },
  ),
  makeTemplate(
    'blank',
    'From scratch',
    'Choose the sources yourself',
    {
      sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
      trackCount: 30,
      order: 'flow',
      maxPerArtist: 2,
      maxPerAlbum: 1,
      cooldownRuns: 2,
    },
    { cadence: 'manual' },
  ),
]

/** Builds a CreateCustomMixRequest from a template, using the client's local timezone. */
export function requestFromTemplate(template: MixTemplate, timezone = 'UTC'): CreateCustomMixRequest {
  return {
    name: template.id === 'blank' ? '' : template.name,
    description: null,
    config: JSON.parse(JSON.stringify(template.config)) as CustomMixConfig,
    schedule: { ...template.schedule, daysOfWeek: [...template.schedule.daysOfWeek], timezone },
  }
}

/** Normalized integer percentages summing to 100, matching the order of `sources`. */
export function sourcePercentages(sources: readonly Pick<MixSource, 'weight'>[]): number[] {
  if (sources.length === 0) return []
  const total = sources.reduce((sum, s) => sum + Math.max(1, s.weight), 0)
  const raw = sources.map((s) => (Math.max(1, s.weight) / total) * 100)
  const floors = raw.map((v) => Math.floor(v))
  let remainder = 100 - floors.reduce((sum, v) => sum + v, 0)
  const order = raw
    .map((v, index) => ({ index, frac: v - floors[index]! }))
    .sort((a, b) => b.frac - a.frac)
  for (const item of order) {
    if (remainder <= 0) break
    floors[item.index]! += 1
    remainder -= 1
  }
  return floors
}

function formatHour(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  if (h === 0) return '12:00 AM'
  if (h < 12) return `${h}:00 AM`
  if (h === 12) return '12:00 PM'
  return `${h - 12}:00 PM`
}

/** Short human-readable summary of a custom mix schedule. */
export function formatMixSchedule(schedule: MixSchedule | null | undefined): string {
  if (!schedule || schedule.cadence === 'manual') return 'Manual refresh'
  const time = formatHour(schedule.hour)
  let base: string
  if (schedule.cadence === 'daily') {
    base = `Daily at ${time}`
  } else if (schedule.cadence === 'weekly') {
    const days = [...new Set(schedule.daysOfWeek)].sort((a, b) => a - b)
    const label = days.length === 0
      ? 'Mon'
      : days.length === 7
        ? 'day'
        : days.map((d) => WEEKDAY_SHORT[d] ?? '').filter(Boolean).join(', ')
    base = days.length === 7 ? `Daily at ${time}` : `Every ${label} at ${time}`
  } else {
    const d = schedule.dayOfMonth
    const suffix = d === 1 || d === 21 ? 'st' : d === 2 || d === 22 ? 'nd' : d === 3 || d === 23 ? 'rd' : 'th'
    base = `Monthly on the ${d}${suffix} at ${time}`
  }
  return schedule.paused ? `Paused · ${base}` : base
}

const WEEKDAY_PLURAL = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'] as const

/**
 * When a mix refreshes, in a few words for a page's meta line: "Refreshes Mondays",
 * "Refreshes daily". Null for a mix refreshed only by hand.
 */
export function mixRefreshPhrase(schedule: MixSchedule | null | undefined): string | null {
  if (!schedule || schedule.cadence === 'manual') return null
  if (schedule.paused) return 'Refresh paused'
  if (schedule.cadence === 'daily') return 'Refreshes daily'
  if (schedule.cadence === 'monthly') return 'Refreshes monthly'
  // Weeks read from Monday: "Saturdays and Sundays", not the other way round.
  const days = [...new Set(schedule.daysOfWeek)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
  if (days.length === 7) return 'Refreshes daily'
  if (!days.length) return 'Refreshes weekly'
  const names = days.map(day => WEEKDAY_PLURAL[day])
  return `Refreshes ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`
}

/** What one source draws from, as a noun phrase that reads inside a sentence. */
function sourcePhrase(source: MixSource): string {
  switch (source.kind) {
    case 'discover':
      return source.familiarity === 'new' ? 'new artists' : source.familiarity === 'familiar' ? 'artists you know' : 'similar artists'
    case 'library':
      if (source.scope === 'server') return source.focus === 'unheard' ? 'songs on this server you haven’t played' : 'songs from this server'
      return source.focus === 'favorites' ? 'your favorites' : source.focus === 'deepCuts' ? 'deep cuts' : source.focus === 'unheard' ? 'songs you haven’t played' : 'your library'
    case 'releases':
      return 'new releases'
    case 'trending':
      return source.scope === 'genre' && source.genre ? `trending ${source.genre}` : 'what’s trending'
    case 'history':
      return source.mode === 'mostPlayed' ? 'your most played' : source.mode === 'recentFavorites' ? 'recent favorites' : 'old favorites'
    case 'seeds': {
      const picked = source.artists.length + source.albums.length + source.tracks.length + source.genres.length
      return source.mode === 'strict' ? 'your picks' : picked ? 'songs like your picks' : 'your picks'
    }
    case 'recentlyAdded':
      return 'recent additions'
  }
}

/**
 * A mix's sources in one plain sentence, biggest share first: "New artists and deep cuts",
 * "Mostly new artists, plus deep cuts". Weights are only spelled out when one source clearly
 * leads, so the sentence never turns into a list of percentages.
 */
export function describeMixSources(sources: readonly MixSource[]): string {
  const percents = sourcePercentages(sources)
  const ranked = sources
    .map((source, index) => ({ phrase: sourcePhrase(source), percent: percents[index] ?? 0 }))
    .sort((a, b) => b.percent - a.percent)
  // The same phrase twice (two library sources both "your library") reads once, its shares added.
  const merged: { phrase: string; percent: number }[] = []
  for (const item of ranked) {
    const same = merged.find(other => other.phrase === item.phrase)
    if (same) same.percent += item.percent
    else merged.push({ ...item })
  }
  const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
  const [first, ...rest] = merged
  if (!first) return ''
  const sentence = rest.length && first.percent >= 60
    ? `Mostly ${first.phrase}, plus ${list(rest.map(item => item.phrase))}`
    : list(merged.map(item => item.phrase))
  return sentence.charAt(0).toUpperCase() + sentence.slice(1)
}

// ---------------------------------------------------------------------------
// Seed-first studio helpers (shared by mobile and web mix creators)
// ---------------------------------------------------------------------------

/** How far a seed-led mix reaches beyond the user's own library. */
export type MixDiscoveryBalance = 'library' | 'balanced' | 'discover'

/** One-tap filter shortcuts that map bidirectionally to `CustomMixConfig`. */
export type MixVibeId = 'lowEnergy' | 'upbeat' | 'deepCuts' | 'lossless' | 'private'

export type MixVibeOption = {
  id: MixVibeId
  label: string
}

export const MIX_VIBE_OPTIONS: readonly MixVibeOption[] = [
  { id: 'lowEnergy', label: 'Low energy' },
  { id: 'upbeat', label: 'Upbeat' },
  { id: 'deepCuts', label: 'Deep cuts' },
  { id: 'lossless', label: 'Lossless' },
  { id: 'private', label: 'Private' },
]

export type EraDecadeId = '70s' | '80s' | '90s' | '00s' | '10s' | '20s'

export type EraDecade = {
  id: EraDecadeId
  label: string
  from: number
  to: number
}

export const MIX_ERA_DECADES: readonly EraDecade[] = [
  { id: '70s', label: '70s', from: 1970, to: 1979 },
  { id: '80s', label: '80s', from: 1980, to: 1989 },
  { id: '90s', label: '90s', from: 1990, to: 1999 },
  { id: '00s', label: '00s', from: 2000, to: 2009 },
  { id: '10s', label: '10s', from: 2010, to: 2019 },
  { id: '20s', label: '20s', from: 2020, to: 2029 },
]

export type MixSeedSelection = {
  artists?: readonly string[]
  albums?: readonly string[]
  tracks?: readonly string[]
  genres?: readonly string[]
}

/** Suggests a clean mix name from picked seed names ("Beach House & Alvvays Mix"). */
export function seedMixName(names: readonly string[]): string {
  const clean = names.map(name => name.trim()).filter(Boolean)
  if (clean.length === 0) return ''
  if (clean.length === 1) return `${clean[0]} Mix`
  if (clean.length === 2) return `${clean[0]} & ${clean[1]} Mix`
  return `${clean[0]}, ${clean[1]} & More`
}

/** Builds a new seed-first mix request (60% seeds + 40% balanced discover, weekly Mondays). */
export function requestFromSeeds(
  seeds: MixSeedSelection,
  names: readonly string[],
  timezone = 'UTC',
): CreateCustomMixRequest {
  const artists = [...new Set(seeds.artists ?? [])].slice(0, 10)
  const albums = [...new Set(seeds.albums ?? [])].slice(0, 10)
  const tracks = [...new Set(seeds.tracks ?? [])].slice(0, 10)
  const genres = [...new Set(seeds.genres ?? [])].slice(0, 10)
  return {
    name: seedMixName(names),
    description: null,
    config: {
      sources: [
        { kind: 'seeds', weight: 60, artists, albums, tracks, genres, mode: 'balanced' },
        { kind: 'discover', weight: 40, familiarity: 'balanced' },
      ],
      filters: defaultMixFilters(),
      trackCount: 30,
      order: 'flow',
      maxPerArtist: 2,
      maxPerAlbum: 1,
      cooldownRuns: 3,
      excludeFromTaste: false,
    },
    schedule: { ...defaultMixSchedule(timezone), cadence: 'weekly', daysOfWeek: [1], hour: 6 },
  }
}

/**
 * True when `sources` fits the simplified Seed View: a leading `seeds` source on its own, or
 * paired with a single `library` or `discover` source. Any richer blend stays in Blend View.
 */
export function isSeedSimpleSources(sources: readonly MixSource[]): boolean {
  if (sources.length === 0 || sources.length > 2) return false
  if (sources[0]?.kind !== 'seeds') return false
  if (sources.length === 1) return true
  const second = sources[1]
  return second?.kind === 'library' || second?.kind === 'discover'
}

/** Which Discovery Balance segment a seed-simple source list corresponds to, or null. */
export function discoveryBalanceOf(sources: readonly MixSource[]): MixDiscoveryBalance | null {
  if (!isSeedSimpleSources(sources)) return null
  const first = sources[0]
  if (!first || first.kind !== 'seeds') return null
  const second = sources[1]
  if (!second) return first.mode === 'strict' ? 'library' : 'balanced'
  if (second.kind === 'library') return 'library'
  if (second.kind === 'discover' && second.familiarity === 'new') return 'discover'
  return 'balanced'
}

/** Rebuilds a seed-led source list for `balance`, preserving every picked seed. */
export function sourcesForDiscoveryBalance(sources: readonly MixSource[], balance: MixDiscoveryBalance): MixSource[] {
  const existing = sources.find((source): source is Extract<MixSource, { kind: 'seeds' }> => source.kind === 'seeds')
  const baseSeeds = existing
    ? {
      artists: [...existing.artists],
      albums: [...existing.albums],
      tracks: [...existing.tracks],
      genres: [...existing.genres],
    }
    : { artists: [], albums: [], tracks: [], genres: [] }
  if (balance === 'library') {
    return [
      { kind: 'seeds', weight: 60, ...baseSeeds, mode: 'strict' },
      { kind: 'library', weight: 40, scope: 'library', focus: 'all' },
    ]
  }
  if (balance === 'discover') {
    return [
      { kind: 'seeds', weight: 45, ...baseSeeds, mode: 'sonic' },
      { kind: 'discover', weight: 55, familiarity: 'new' },
    ]
  }
  return [
    { kind: 'seeds', weight: 60, ...baseSeeds, mode: 'balanced' },
    { kind: 'discover', weight: 40, familiarity: 'balanced' },
  ]
}

/**
 * Shifts weight across the divider between `dividerIndex` and `dividerIndex + 1`, keeping every
 * source at least `minWeight` percent and preserving a 100% total across all sources.
 */
export function adjustAdjacentSourceWeights(
  sources: readonly Pick<MixSource, 'weight'>[],
  dividerIndex: number,
  deltaPercent: number,
  minWeight = 5,
): number[] {
  const percents = sourcePercentages(sources)
  if (dividerIndex < 0 || dividerIndex >= percents.length - 1 || deltaPercent === 0) return percents
  const left = percents[dividerIndex]!
  const right = percents[dividerIndex + 1]!
  const floor = Math.min(minWeight, Math.floor((left + right) / 2))
  const nextLeft = Math.max(floor, Math.min(left + right - floor, Math.round(left + deltaPercent)))
  const nextRight = left + right - nextLeft
  const result = [...percents]
  result[dividerIndex] = nextLeft
  result[dividerIndex + 1] = nextRight
  return result
}

/** Which one-tap vibe chips are active for a mix's current filters and taste flag. */
export function activeMixVibes(config: Pick<CustomMixConfig, 'filters' | 'excludeFromTaste'>): Record<MixVibeId, boolean> {
  const { filters, excludeFromTaste } = config
  return {
    lowEnergy: filters.energyMax != null && filters.energyMax <= 0.5 && (filters.energyMin == null || filters.energyMin < 0.5),
    upbeat: filters.energyMin != null && filters.energyMin >= 0.6 && (filters.energyMax == null || filters.energyMax > 0.6),
    deepCuts: filters.unplayedOnly || (filters.notPlayedInDays != null && filters.notPlayedInDays >= 60),
    lossless: filters.losslessOnly,
    private: excludeFromTaste,
  }
}

/** Returns the minimal filter and taste patches that toggle `vibe` on or off. */
export function toggleMixVibe(
  config: Pick<CustomMixConfig, 'filters' | 'excludeFromTaste'>,
  vibe: MixVibeId,
): { filters?: Partial<MixFilters>; excludeFromTaste?: boolean } {
  const active = activeMixVibes(config)
  switch (vibe) {
    case 'lowEnergy':
      return active.lowEnergy
        ? { filters: { energyMax: null } }
        : { filters: { energyMin: null, energyMax: 0.5 } }
    case 'upbeat':
      return active.upbeat
        ? { filters: { energyMin: null, danceabilityMin: null } }
        : { filters: { energyMin: 0.65, energyMax: null, danceabilityMin: 0.55 } }
    case 'deepCuts':
      return active.deepCuts
        ? { filters: { unplayedOnly: false, notPlayedInDays: null } }
        : { filters: { notPlayedInDays: 90 } }
    case 'lossless':
      return { filters: { losslessOnly: !active.lossless } }
    case 'private':
      return { excludeFromTaste: !active.private }
  }
}

/** Decades covered by the current year range (empty when no year filter is set). */
export function selectedEraDecades(filters: Pick<MixFilters, 'yearFrom' | 'yearTo'>): EraDecadeId[] {
  if (filters.yearFrom == null && filters.yearTo == null) return []
  const from = filters.yearFrom ?? 1900
  const to = filters.yearTo ?? 2100
  return MIX_ERA_DECADES
    .filter(decade => decade.to >= from && decade.from <= to)
    .map(decade => decade.id)
}

/** Toggles a decade chip, setting `yearFrom`/`yearTo` to the contiguous span of selected decades. */
export function toggleEraDecade(
  filters: Pick<MixFilters, 'yearFrom' | 'yearTo'>,
  decadeId: EraDecadeId,
): { yearFrom: number | null; yearTo: number | null } {
  const current = new Set(selectedEraDecades(filters))
  if (current.has(decadeId)) current.delete(decadeId)
  else current.add(decadeId)
  if (current.size === 0) return { yearFrom: null, yearTo: null }
  const picked = MIX_ERA_DECADES.filter(decade => current.has(decade.id))
  const first = picked[0]!
  const last = picked[picked.length - 1]!
  return { yearFrom: first.from, yearTo: last.to }
}

/** Short blueprint caption for template cards ("Discover · Weekly", "Calm · Private"). */
export function templateCaption(template: MixTemplate): string {
  switch (template.id) {
    case 'new-to-you':
      return 'Discover · Weekly'
    case 'new-releases':
      return 'Last 45d · Fridays'
    case 'trending':
      return 'Charts · Weekly'
    case 'daily-library':
      return '40 songs · Daily'
    case 'rediscover':
      return 'Unplayed 60d+ · Sun'
    case 'wind-down':
      return 'Low energy · Private'
    case 'new-on-server':
      return 'Added 60d · Owned'
    case 'blank':
      return 'Custom sources'
  }
}
