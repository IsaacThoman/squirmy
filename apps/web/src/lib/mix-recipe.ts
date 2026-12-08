import { defaultCustomMixConfig, defaultMixSchedule, defaultMixSource } from '@squirmy/client-core'
import { CUSTOM_MIX_DESCRIPTION_MAX_LENGTH, CUSTOM_MIX_NAME_MAX_LENGTH, type CreateCustomMixRequest, type MixDetail, type MixFilters, type MixSource, type MixSourceKind } from '@squirmy/contracts'
import { CalendarPlus, Compass, History, Library, Radar, Sprout, TrendingUp, type LucideIcon } from 'lucide-react'

/** The device's time zone, for the schedule; UTC where the browser does not say. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * A recipe like a mix made for the user, for Customize as mix: a Similar songs mix starts from
 * its seed; a daily mix from the artists it leans on most, with recommendations beside them.
 */
export function recipeFromMix(mix: MixDetail, timezone = browserTimeZone()): CreateCustomMixRequest {
  const base = defaultCustomMixConfig()
  const seeds = defaultMixSource('seeds', 70)
  if (seeds.kind !== 'seeds') throw new Error('unreachable')
  let sources: MixSource[]
  if (mix.seed) {
    const key = mix.seed.type === 'artist' ? 'artists' : mix.seed.type === 'album' ? 'albums' : 'tracks'
    sources = [{ ...seeds, weight: 100, [key]: [mix.seed.id] }]
  } else {
    const counts = new Map<string, number>()
    for (const track of mix.tracks) for (const artist of track.artists) counts.set(artist.id, (counts.get(artist.id) ?? 0) + 1)
    const artists = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id)
    sources = artists.length ? [{ ...seeds, artists }, defaultMixSource('discover', 30)] : [defaultMixSource('discover', 100)]
  }
  return {
    name: mix.name.slice(0, CUSTOM_MIX_NAME_MAX_LENGTH),
    description: mix.description ? mix.description.slice(0, CUSTOM_MIX_DESCRIPTION_MAX_LENGTH) : null,
    config: { ...base, sources },
    schedule: defaultMixSchedule(timezone),
  }
}

export const SOURCE_ICONS: Record<MixSourceKind, LucideIcon> = {
  discover: Compass,
  library: Library,
  releases: Radar,
  trending: TrendingUp,
  history: History,
  seeds: Sprout,
  recentlyAdded: CalendarPlus,
}

/**
 * Each source's color, by its place in the recipe: on its card and its share of the bar. Mid
 * tones, so each reads on a light page and a dark one; the words beside them say which is which.
 */
export const SOURCE_COLORS = ['var(--theme-primary)', '#3B9AD9', '#E0A33A', '#3FAE84', '#8C7BE3', '#D9675B'] as const

export const sourceColor = (index: number) => SOURCE_COLORS[index % SOURCE_COLORS.length]

/** What a source still needs before the recipe can run, if anything. */
export function sourceProblem(source: MixSource, includeGenres: readonly string[]): string | undefined {
  if (source.kind === 'seeds' && !source.artists.length && !source.albums.length && !source.tracks.length && !source.genres.length) {
    return 'Pick at least one artist, album, song or genre.'
  }
  if (source.kind === 'trending' && source.scope === 'genre' && !source.genre?.trim() && !includeGenres.length) {
    return 'Name a genre, or include one under Filters.'
  }
  return undefined
}

/** How many filters narrow the mix, for the Filters tab's badge. */
export function activeFilterCount(filters: MixFilters): number {
  return [
    filters.includeGenres.length > 0,
    filters.excludeGenres.length > 0,
    filters.yearFrom != null || filters.yearTo != null,
    filters.likedOnly,
    filters.unplayedOnly,
    filters.notPlayedInDays != null,
    filters.minRating != null,
    !filters.excludeSkipped,
    filters.availability === 'owned',
    filters.losslessOnly,
    filters.durationMinSec != null || filters.durationMaxSec != null,
    filters.bpmMin != null || filters.bpmMax != null,
    filters.energyMin != null || filters.energyMax != null,
    filters.danceabilityMin != null || filters.danceabilityMax != null,
  ].filter(Boolean).length
}
