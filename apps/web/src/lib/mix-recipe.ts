import { defaultCustomMixConfig, defaultMixSchedule, defaultMixSource } from '@squirmy/client-core'
import { CUSTOM_MIX_NAME_MAX_LENGTH } from '@squirmy/contracts/runtime'
import type { CreateCustomMixRequest, MixDetail, MixSource, MixSourceKind, MixSummary } from '@squirmy/contracts'
import type { SelectOption } from '@/components/ui/select'
import { CalendarPlus, Compass, History, Library, Radar, Sprout, TrendingUp, type LucideIcon } from 'lucide-react'

/** The device's time zone, for the schedule; UTC where the browser does not say. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** Route for opening any mix (daily, custom, lazy preset, or synthesized artist mix). */
export function mixPath(mix: Pick<MixSummary, 'id' | 'presetSlug' | 'seed' | 'trackCount'>): string {
  if (mix.presetSlug) return `/mix/preset/${encodeURIComponent(mix.presetSlug)}`
  if (mix.seed?.type === 'artist' && mix.trackCount === 0) return `/similar/artist/${mix.seed.id}`
  return `/mix/${mix.id}`
}

/**
 * A recipe like a mix made for the user, for Customize as mix: a preset carries its own recipe;
 * a Similar songs mix starts from its seed; a daily mix from the artists it leans on most, with
 * recommendations beside them.
 */
export function recipeFromMix(mix: MixDetail, timezone = browserTimeZone()): CreateCustomMixRequest {
  if (mix.config) {
    return {
      name: mix.name.slice(0, CUSTOM_MIX_NAME_MAX_LENGTH),
      description: mix.description || null,
      config: JSON.parse(JSON.stringify(mix.config)),
      schedule: defaultMixSchedule(timezone),
    }
  }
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
    // A mix made for the user is described by its leading artists, which a recipe's next refresh changes.
    description: null,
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

/** What a source still needs before the recipe can run, if anything. */
export function sourceProblem(source: MixSource, includeGenres: readonly string[]): string | undefined {
  if (source.kind === 'seeds' && !source.artists.length && !source.albums.length && !source.tracks.length && !source.genres.length) {
    return 'Pick at least one artist, album, song or genre.'
  }
  if (source.kind === 'trending' && source.scope === 'genre' && !source.genre?.trim() && !includeGenres.length) {
    return 'Name a genre, or pick one under More options.'
  }
  return undefined
}

/** "30 days", "2 months", "1 year". */
export const spanOfDays = (count: number) => (count % 365 === 0 ? (count === 365 ? '1 year' : `${count / 365} years`) : count % 30 === 0 && count >= 60 ? `${count / 30} months` : `${count} days`)
/** A choice of spans of days, the current one among them even when it is not one of `values`. */
export const dayOptions = (values: readonly number[], current: number): SelectOption<string>[] =>
  [...new Set([...values, current])].sort((a, b) => a - b).map(value => ({ value: String(value), label: spanOfDays(value) }))
