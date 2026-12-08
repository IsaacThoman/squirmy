import {
  CustomMixConfig, MixFilters, MixSchedule,
  type CreateCustomMixRequest, type MixOrder, type MixScheduleCadence, type MixSource, type MixSourceKind,
} from '@squirmy/contracts'

export type MixTemplateId =
  | 'discover-weekly'
  | 'release-radar'
  | 'trending-mix'
  | 'library-blend'
  | 'rediscover'
  | 'late-night'
  | 'fresh-on-server'
  | 'blank'

export type MixTemplate = {
  id: MixTemplateId
  name: string
  tagline: string
  description: string
  config: CustomMixConfig
  schedule: MixSchedule
}

export function defaultMixFilters(): MixFilters {
  return MixFilters.parse({})
}

export function defaultMixSchedule(timezone = 'UTC'): MixSchedule {
  return MixSchedule.parse({ timezone })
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
  return CustomMixConfig.parse({
    sources: [defaultMixSource('library', 100)],
  })
}

export const MIX_SOURCE_INFO: Record<MixSourceKind, { label: string; description: string }> = {
  discover: { label: 'Discover', description: 'Recommended songs from artists similar to what you play' },
  library: { label: 'Library', description: 'Songs from your library or everything on this server' },
  releases: { label: 'Release radar', description: 'Recent releases from artists you listen to or saved' },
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

const makeTemplate = (
  id: MixTemplateId,
  name: string,
  tagline: string,
  description: string,
  config: Parameters<typeof CustomMixConfig.parse>[0],
  schedule: Parameters<typeof MixSchedule.parse>[0],
): MixTemplate => ({
  id,
  name,
  tagline,
  description,
  config: CustomMixConfig.parse(config),
  schedule: MixSchedule.parse(schedule),
})

/** Built-in starter templates for creating a custom mix. */
export const MIX_TEMPLATES: readonly MixTemplate[] = [
  makeTemplate(
    'discover-weekly',
    'Discover Weekly',
    'Fresh picks every Monday',
    'New artists similar to your taste mixed with deep cuts from your library.',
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
    'release-radar',
    'Release Radar',
    'New drops every Friday',
    'Recent albums, EPs and singles from artists you listen to or saved.',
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
    'trending-mix',
    'Trending Mix',
    'Charts blended with your taste',
    'Currently trending chart tracks paired with personalized recommendations.',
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
    'library-blend',
    'Library Blend',
    'Daily rotation of your music',
    'A balanced daily mix of favorites, unheard cuts and tracks to revisit.',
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
    'Rediscover',
    'Favorites you haven’t heard lately',
    'Songs you played heavily in the past that have been quiet for a couple months.',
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
    'late-night',
    'Late Night Focus',
    'Low-energy, off your taste profile',
    'Calm, lower-energy songs that won’t skew your recommendations.',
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
    'fresh-on-server',
    'Fresh on This Server',
    'Latest additions to the collection',
    'Music added to the server over the last two months, newest first.',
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
    'Start from scratch',
    'Build your own recipe',
    'Pick your own mix sources, genres, era, sonic feel and refresh schedule.',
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
    description: template.id === 'blank' ? null : template.description,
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
