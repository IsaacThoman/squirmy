/**
 * Catalog of 120+ curated mix presets (moods, activities, genres, decades, and discovery lenses)
 * plus dynamic genre preset synthesis for any genre in a server's library.
 *
 * Each preset is a lightweight descriptor backed by a `CustomMixConfig` recipe (and an optional
 * fallback recipe when sonic analysis is sparse) so presets cost nothing until a listener opens
 * one, and any preset can be forked into a custom mix.
 */
import {
  CustomMixConfig,
  type MixFilters,
  type MixOrder,
  type MixPresetCategory,
  type MixSource,
} from '@squirmy/contracts'
import { createHash } from 'node:crypto'
import { matchKey } from '../../lib/text.js'
import { genreLabel } from './mixes.js'

export type Daypart = 'morning' | 'afternoon' | 'evening' | 'night'

export type MixPresetDefinition = {
  slug: string
  name: string
  category: Exclude<MixPresetCategory, 'daily'>
  description: string
  /** Search terms and aliases (matched without needing the word "mix"). */
  keywords: readonly string[]
  /** Genre hints used for eligibility checks, artwork sampling, and recipe matching. */
  genres?: readonly string[]
  /** Inclusive release year window, for decade/era presets. */
  decade?: { from: number; to: number }
  /** Sonic bounds used for eligibility hints and filtering. */
  sonic?: {
    energyMin?: number
    energyMax?: number
    bpmMin?: number
    bpmMax?: number
    danceabilityMin?: number
    danceabilityMax?: number
  }
  /** Parts of the day when this preset fits best. */
  dayparts?: readonly Daypart[]
  /** Allow `(instrumental)` tracks in this preset (ambient, classical, focus, sleep, etc.). */
  allowInstrumental?: boolean
  /** Primary recipe materialized on open. */
  config: CustomMixConfig
  /** Relaxed recipe used to backfill if the primary recipe yields too few tracks. */
  fallbackConfig?: CustomMixConfig
  /** Dynamic genre preset synthesized from a server/library genre not in the curated list. */
  dynamicGenre?: string
}

export const DISCOVER_CATEGORIES: readonly { category: MixPresetCategory; title: string }[] = [
  { category: 'daily', title: 'Made for you' },
  { category: 'mood', title: 'Moods & vibes' },
  { category: 'activity', title: 'Activities & moments' },
  { category: 'genre', title: 'Genres' },
  { category: 'decade', title: 'Decades & eras' },
  { category: 'discovery', title: 'Discovery & library' },
]

/** Deterministic UUIDv5-shaped id for one user's preset mix, stable before and after generation. */
export function presetMixId(userId: string, slug: string): string {
  const bytes = createHash('sha256').update(`squirmy:preset-mix:${userId.toLowerCase()}:${slug.toLowerCase()}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Deterministic placeholder UUID for an unmaterialized artist mix card in Search. */
export function artistSearchMixId(userId: string, artistId: string): string {
  const bytes = createHash('sha256').update(`squirmy:artist-search-mix:${userId.toLowerCase()}:${artistId.toLowerCase()}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Stable URL-safe slug segment for a genre name ("Drum & Bass" → "drum-and-bass"). */
export function genreSlugPart(name: string): string {
  return matchKey(name).replace(/\s+/g, '-')
}

function makeConfig(
  sources: MixSource[],
  filters: Partial<MixFilters> = {},
  options: {
    trackCount?: number
    order?: MixOrder
    maxPerArtist?: number
    maxPerAlbum?: number
    excludeFromTaste?: boolean
  } = {},
): CustomMixConfig {
  return CustomMixConfig.parse({
    sources,
    filters,
    trackCount: options.trackCount ?? 35,
    order: options.order ?? 'flow',
    maxPerArtist: options.maxPerArtist ?? 4,
    maxPerAlbum: options.maxPerAlbum ?? 3,
    cooldownRuns: 0,
    excludeFromTaste: options.excludeFromTaste ?? false,
  })
}

type MoodSpec = {
  id: string
  name: string
  description: string
  keywords: string[]
  genres?: string[]
  sonic?: MixPresetDefinition['sonic']
  dayparts?: Daypart[]
  excludeFromTaste?: boolean
  allowInstrumental?: boolean
}

function moodPreset(spec: MoodSpec): MixPresetDefinition {
  const sources: MixSource[] = spec.genres?.length
    ? [
        { kind: 'seeds', weight: 50, artists: [], albums: [], tracks: [], genres: spec.genres.slice(0, 10), mode: 'sonic' },
        { kind: 'discover', weight: 25, familiarity: 'balanced' },
        { kind: 'library', weight: 25, scope: 'server', focus: 'all' },
      ]
    : [
        { kind: 'library', weight: 55, scope: 'server', focus: 'all' },
        { kind: 'discover', weight: 45, familiarity: 'balanced' },
      ]
  const sonicFilters: Partial<MixFilters> = spec.sonic ? { ...spec.sonic } : {}
  const genreFilters: Partial<MixFilters> = spec.genres?.length ? { includeGenres: spec.genres } : {}
  const config = makeConfig(sources, { ...sonicFilters }, { excludeFromTaste: spec.excludeFromTaste })
  const fallbackSources: MixSource[] = spec.genres?.length
    ? [
        { kind: 'seeds', weight: 65, artists: [], albums: [], tracks: [], genres: spec.genres.slice(0, 10), mode: 'balanced' },
        { kind: 'discover', weight: 35, familiarity: 'balanced' },
      ]
    : sources
  const fallbackConfig = spec.sonic
    ? makeConfig(fallbackSources, genreFilters, { maxPerArtist: 6, maxPerAlbum: 4, excludeFromTaste: spec.excludeFromTaste })
    : undefined
  return {
    slug: `mood:${spec.id}`,
    name: spec.name,
    category: 'mood',
    description: spec.description,
    keywords: spec.keywords,
    genres: spec.genres,
    sonic: spec.sonic,
    dayparts: spec.dayparts,
    allowInstrumental: spec.allowInstrumental,
    config,
    fallbackConfig,
  }
}

function activityPreset(spec: MoodSpec): MixPresetDefinition {
  const base = moodPreset(spec)
  return { ...base, slug: `activity:${spec.id}`, category: 'activity' }
}

type GenreSpec = {
  id: string
  name: string
  genres: string[]
  keywords?: string[]
  description?: string
  allowInstrumental?: boolean
}

function genrePreset(spec: GenreSpec): MixPresetDefinition {
  const label = spec.name.endsWith(' Mix') ? spec.name.slice(0, -4) : spec.name
  const sources: MixSource[] = [
    { kind: 'seeds', weight: 55, artists: [], albums: [], tracks: [], genres: spec.genres.slice(0, 10), mode: 'balanced' },
    { kind: 'discover', weight: 25, familiarity: 'balanced' },
    { kind: 'library', weight: 20, scope: 'server', focus: 'all' },
  ]
  return {
    slug: `genre:${spec.id}`,
    name: spec.name.endsWith(' Mix') ? spec.name : `${spec.name} Mix`,
    category: 'genre',
    description: spec.description ?? `${label} favorites and songs in the same lane`,
    keywords: [...new Set([label.toLowerCase(), ...spec.genres, ...(spec.keywords ?? [])])],
    genres: spec.genres,
    allowInstrumental: spec.allowInstrumental,
    config: makeConfig(sources, { includeGenres: spec.genres }),
    fallbackConfig: makeConfig([
      { kind: 'seeds', weight: 65, artists: [], albums: [], tracks: [], genres: spec.genres.slice(0, 10), mode: 'balanced' },
      { kind: 'discover', weight: 35, familiarity: 'balanced' },
    ], { includeGenres: spec.genres }, { maxPerArtist: 8, maxPerAlbum: 6 }),
  }
}

function decadePreset(id: string, name: string, from: number, to: number, description: string, keywords: string[]): MixPresetDefinition {
  const sources: MixSource[] = [
    { kind: 'library', weight: 55, scope: 'server', focus: 'all' },
    { kind: 'discover', weight: 45, familiarity: 'balanced' },
  ]
  return {
    slug: `decade:${id}`,
    name,
    category: 'decade',
    description,
    keywords,
    decade: { from, to },
    config: makeConfig(sources, { yearFrom: from, yearTo: to }),
  }
}

// ---------------------------------------------------------------------------
// 30 Moods & Vibes
// ---------------------------------------------------------------------------
const MOOD_PRESETS: MixPresetDefinition[] = [
  moodPreset({
    id: 'chill', name: 'Chill Mix', description: 'Laid-back tracks with mellow energy',
    keywords: ['chill', 'chillout', 'relaxed', 'relaxing', 'calm', 'laid back', 'easy'],
    genres: ['chillwave', 'downtempo', 'lo-fi', 'ambient', 'dream pop', 'indie folk', 'soul'],
    sonic: { energyMax: 0.5, bpmMax: 115 }, dayparts: ['evening', 'night'],
  }),
  moodPreset({
    id: 'upbeat', name: 'Upbeat Mix', description: 'Bright, high-energy songs to keep momentum up',
    keywords: ['upbeat', 'happy', 'cheerful', 'bright', 'bouncy', 'positive'],
    genres: ['pop', 'indie pop', 'dance', 'disco', 'funk', 'synthpop'],
    sonic: { energyMin: 0.65, danceabilityMin: 0.55 }, dayparts: ['morning', 'afternoon'],
  }),
  moodPreset({
    id: 'melancholy', name: 'Melancholy Mix', description: 'Wistful, tender songs for quiet reflection',
    keywords: ['melancholy', 'melancholic', 'sad', 'blue', 'somber', 'heartbreak', 'emotional'],
    genres: ['indie folk', 'slowcore', 'sadcore', 'singer-songwriter', 'shoegaze', 'ambient', 'alternative'],
    sonic: { energyMax: 0.48, bpmMax: 112 }, dayparts: ['evening', 'night'],
  }),
  moodPreset({
    id: 'energetic', name: 'High Energy Mix', description: 'Driving tempos and bold arrangements',
    keywords: ['energetic', 'high energy', 'hype', 'pumped', 'adrenaline', 'fast'],
    genres: ['rock', 'electronic', 'punk', 'metal', 'drum and bass', 'techno', 'hip hop'],
    sonic: { energyMin: 0.72, bpmMin: 118 }, dayparts: ['morning', 'afternoon'],
  }),
  moodPreset({
    id: 'mellow', name: 'Mellow Mix', description: 'Soft textures and unhurried grooves',
    keywords: ['mellow', 'soft', 'gentle', 'smooth', 'soothing'],
    genres: ['folk', 'acoustic', 'soul', 'jazz', 'soft rock', 'bossa nova', 'indie folk'],
    sonic: { energyMax: 0.45 }, dayparts: ['afternoon', 'evening'],
  }),
  moodPreset({
    id: 'dreamy', name: 'Dreamy Mix', description: 'Hazy guitars, reverb, and floating melodies',
    keywords: ['dreamy', 'hazy', 'shoegaze', 'floaty', 'reverb', 'cloud'],
    genres: ['dream pop', 'shoegaze', 'chillwave', 'ambient pop', 'psychedelic', 'indie'],
    sonic: { energyMax: 0.62 }, dayparts: ['evening', 'night'],
  }),
  moodPreset({
    id: 'dark-moody', name: 'Dark & Moody Mix', description: 'Shadowy atmospheres and low-lit grooves',
    keywords: ['dark', 'moody', 'brooding', 'noir', 'goth', 'shadowy', 'gloomy'],
    genres: ['post-punk', 'darkwave', 'trip-hop', 'industrial', 'gothic rock', 'goth', 'dark ambient'],
    sonic: { energyMin: 0.3, energyMax: 0.75 }, dayparts: ['night'],
  }),
  moodPreset({
    id: 'feel-good', name: 'Feel Good Mix', description: 'Warm, sunlit favorites that lift the room',
    keywords: ['feel good', 'feelgood', 'joyful', 'sunny', 'good vibes', 'smile'],
    genres: ['pop', 'soul', 'funk', 'disco', 'motown', 'indie pop', 'reggae'],
    sonic: { energyMin: 0.55, danceabilityMin: 0.55 }, dayparts: ['morning', 'afternoon'],
  }),
  moodPreset({
    id: 'peaceful', name: 'Peaceful Mix', description: 'Still, hushed instrumentals and soft vocals',
    keywords: ['peaceful', 'serene', 'tranquil', 'quiet', 'zen', 'still'],
    genres: ['ambient', 'classical', 'piano', 'acoustic', 'new age', 'folk'],
    sonic: { energyMax: 0.35, bpmMax: 100 }, dayparts: ['morning', 'night'], allowInstrumental: true,
  }),
  moodPreset({
    id: 'intense', name: 'Intense Mix', description: 'Heavy, cathartic tracks turned all the way up',
    keywords: ['intense', 'heavy', 'aggressive', 'loud', 'cathartic', 'rage'],
    genres: ['metal', 'hardcore', 'punk', 'industrial', 'noise rock', 'post-hardcore', 'hard rock'],
    sonic: { energyMin: 0.78 }, dayparts: ['afternoon', 'evening'],
  }),
  moodPreset({
    id: 'warm-cozy', name: 'Warm & Cozy Mix', description: 'Fireside acoustic, soul, and intimate folk',
    keywords: ['warm', 'cozy', 'cosy', 'autumn', 'fall', 'winter', 'comfort', 'comforting'],
    genres: ['folk', 'indie folk', 'acoustic', 'singer-songwriter', 'soul', 'americana', 'jazz'],
    sonic: { energyMax: 0.52 }, dayparts: ['evening', 'night'],
  }),
  moodPreset({
    id: 'atmospheric', name: 'Atmospheric Mix', description: 'Wide-screen soundscapes and spacious textures',
    keywords: ['atmospheric', 'spacious', 'soundscape', 'ambient', 'immersive'],
    genres: ['ambient', 'post-rock', 'electronic', 'shoegaze', 'downtempo', 'idm'],
    sonic: { energyMax: 0.65 }, dayparts: ['evening', 'night'], allowInstrumental: true,
  }),
  moodPreset({
    id: 'nostalgic', name: 'Nostalgic Mix', description: 'Throwback melodies and familiar warmth',
    keywords: ['nostalgic', 'nostalgia', 'throwback', 'memories', 'retro', 'vintage'],
    genres: ['classic rock', 'synthwave', 'new wave', 'soul', 'indie rock', 'pop'],
    dayparts: ['evening'],
  }),
  moodPreset({
    id: 'acoustic-vibe', name: 'Acoustic Mix', description: 'Unplugged guitars, strings, and stripped-back vocals',
    keywords: ['acoustic', 'unplugged', 'stripped', 'strings', 'guitar'],
    genres: ['acoustic', 'folk', 'singer-songwriter', 'indie folk', 'country', 'bluegrass'],
    sonic: { energyMax: 0.55 }, dayparts: ['morning', 'afternoon'],
  }),
  moodPreset({
    id: 'ethereal', name: 'Ethereal Mix', description: 'Shimmering, otherworldly melodies',
    keywords: ['ethereal', 'celestial', 'shimmering', 'angelic', 'otherworldly'],
    genres: ['dream pop', 'ambient', 'shoegaze', 'ethereal wave', 'art pop', 'electronic'],
    sonic: { energyMax: 0.58 }, dayparts: ['night'],
  }),
  moodPreset({
    id: 'raw-gritty', name: 'Raw & Gritty Mix', description: 'Fuzz, distortion, and unfiltered edge',
    keywords: ['raw', 'gritty', 'fuzzy', 'lo-fi rock', 'dirty', 'rough'],
    genres: ['garage rock', 'punk', 'grunge', 'blues rock', 'post-punk', 'noise rock'],
    sonic: { energyMin: 0.65 }, dayparts: ['afternoon', 'evening'],
  }),
  moodPreset({
    id: 'lush', name: 'Lush Mix', description: 'Rich strings, synths, and layered harmonies',
    keywords: ['lush', 'orchestral', 'rich', 'baroque', 'layered', 'velvet'],
    genres: ['chamber pop', 'baroque pop', 'dream pop', 'neo-soul', 'art pop', 'soul'],
    sonic: { energyMin: 0.25, energyMax: 0.68 }, dayparts: ['evening'],
  }),
  moodPreset({
    id: 'hypnotic', name: 'Hypnotic Mix', description: 'Locked-in rhythms and trance-inducing loops',
    keywords: ['hypnotic', 'repetitive', 'motorik', 'trance', 'groove', 'mesmerizing'],
    genres: ['techno', 'minimal', 'krautrock', 'house', 'psychedelic', 'idm', 'dub'],
    sonic: { bpmMin: 108, bpmMax: 142, danceabilityMin: 0.55 }, dayparts: ['night'],
  }),
  moodPreset({
    id: 'uplifting', name: 'Uplifting Mix', description: 'Soaring hooks and hopeful choruses',
    keywords: ['uplifting', 'inspiring', 'hopeful', 'soaring', 'anthemic'],
    genres: ['indie pop', 'pop', 'synthpop', 'gospel', 'soul', 'electronic', 'alternative'],
    sonic: { energyMin: 0.6 }, dayparts: ['morning', 'afternoon'],
  }),
  moodPreset({
    id: 'bittersweet', name: 'Bittersweet Mix', description: 'Bright hooks wrapped around aching lyrics',
    keywords: ['bittersweet', 'poignant', 'yearning', 'longing', 'wistful'],
    genres: ['indie rock', 'indie pop', 'dream pop', 'new wave', 'emo', 'shoegaze'],
    sonic: { energyMin: 0.35, energyMax: 0.7 }, dayparts: ['evening'],
  }),
  moodPreset({
    id: 'groovy', name: 'Groovy Mix', description: 'Pocket basslines and irresistible rhythm',
    keywords: ['groovy', 'groove', 'funky', 'danceable', 'bounce', 'pocket'],
    genres: ['funk', 'disco', 'soul', 'r&b', 'house', 'nu-disco', 'afrobeat'],
    sonic: { danceabilityMin: 0.65 }, dayparts: ['afternoon', 'evening'],
  }),
  moodPreset({
    id: 'cinematic', name: 'Cinematic Mix', description: 'Sweeping scores and dramatic storytelling',
    keywords: ['cinematic', 'epic', 'dramatic', 'film', 'movie', 'score'],
    genres: ['soundtrack', 'score', 'post-rock', 'classical', 'ambient', 'orchestral'],
    dayparts: ['evening', 'night'], allowInstrumental: true,
  }),
  moodPreset({
    id: 'minimal', name: 'Minimal Mix', description: 'Clean, sparse arrangements with room to breathe',
    keywords: ['minimal', 'minimalist', 'sparse', 'clean', 'stripped'],
    genres: ['minimal', 'ambient', 'microhouse', 'modern classical', 'electronic', 'piano'],
    sonic: { energyMax: 0.55 }, dayparts: ['afternoon', 'night'], allowInstrumental: true,
  }),
  moodPreset({
    id: 'sunlit', name: 'Sunlit Mix', description: 'Breezy, golden-hour songs for bright skies',
    keywords: ['sunlit', 'summer', 'beach', 'breezy', 'golden hour', 'sunshine'],
    genres: ['surf', 'indie pop', 'reggae', 'bossa nova', 'tropical', 'pop', 'funk'],
    sonic: { energyMin: 0.45, energyMax: 0.8 }, dayparts: ['morning', 'afternoon'],
  }),
  moodPreset({
    id: 'stormy', name: 'Stormy Mix', description: 'Thunderous riffs and overcast intensity',
    keywords: ['stormy', 'thunder', 'overcast', 'tempest', 'heavy'],
    genres: ['post-rock', 'grunge', 'metal', 'alternative rock', 'shoegaze', 'darkwave'],
    sonic: { energyMin: 0.55 }, dayparts: ['evening', 'night'],
  }),
  moodPreset({
    id: 'intimate', name: 'Intimate Mix', description: 'Close-mic vocals and quiet late-hour confessionals',
    keywords: ['intimate', 'close', 'romantic', 'sensual', 'tender', 'bedroom'],
    genres: ['r&b', 'neo-soul', 'singer-songwriter', 'bedroom pop', 'jazz', 'soul'],
    sonic: { energyMax: 0.48 }, dayparts: ['evening', 'night'],
  }),
  moodPreset({
    id: 'euphoric', name: 'Euphoric Mix', description: 'Peak-time builds and hands-in-the-air releases',
    keywords: ['euphoric', 'ecstatic', 'rave', 'festival', 'anthems'],
    genres: ['house', 'trance', 'electronic', 'synthpop', 'dance', 'drum and bass'],
    sonic: { energyMin: 0.72, danceabilityMin: 0.6 }, dayparts: ['evening', 'night'],
  }),
  moodPreset({
    id: 'introspective', name: 'Introspective Mix', description: 'Thoughtful songwriting and unhurried pacing',
    keywords: ['introspective', 'thoughtful', 'deep', 'contemplative', 'lyrical'],
    genres: ['folk', 'indie folk', 'art rock', 'jazz', 'singer-songwriter', 'alternative'],
    sonic: { energyMax: 0.58 }, dayparts: ['evening', 'night'],
  }),
  moodPreset({
    id: 'playful', name: 'Playful Mix', description: 'Quirky hooks, bright bounce, and fun turns',
    keywords: ['playful', 'fun', 'quirky', 'whimsical', 'lighthearted'],
    genres: ['indie pop', 'pop', 'funk', 'ska', 'disco', 'electro pop'],
    sonic: { energyMin: 0.55, danceabilityMin: 0.55 }, dayparts: ['morning', 'afternoon'],
  }),
  moodPreset({
    id: 'reflective', name: 'Reflective Mix', description: 'Unhurried tracks for looking back and taking stock',
    keywords: ['reflective', 'pensive', 'twilight', 'dusk', 'calm'],
    genres: ['ambient', 'post-rock', 'folk', 'jazz', 'classical', 'indie'],
    sonic: { energyMax: 0.45 }, dayparts: ['evening', 'night'],
  }),
]

// ---------------------------------------------------------------------------
// 22 Activities & Moments
// ---------------------------------------------------------------------------
const ACTIVITY_PRESETS: MixPresetDefinition[] = [
  activityPreset({
    id: 'focus', name: 'Focus & Study', description: 'Steady, low-distraction tracks to stay locked in',
    keywords: ['focus', 'study', 'studying', 'concentrate', 'concentration', 'work'],
    genres: ['ambient', 'lo-fi', 'classical', 'electronic', 'post-rock', 'instrumental', 'jazz'],
    sonic: { energyMax: 0.55, bpmMin: 65, bpmMax: 120 }, dayparts: ['morning', 'afternoon'], allowInstrumental: true,
  }),
  activityPreset({
    id: 'deep-work', name: 'Deep Work', description: 'Minimal, flowing instrumentals for long sessions',
    keywords: ['deep work', 'productivity', 'flow state', 'office', 'desk'],
    genres: ['ambient', 'minimal', 'idm', 'modern classical', 'electronic', 'downtempo'],
    sonic: { energyMax: 0.5 }, dayparts: ['morning', 'afternoon'], allowInstrumental: true,
  }),
  activityPreset({
    id: 'workout', name: 'Workout Mix', description: 'High-tempo tracks to power through every set',
    keywords: ['workout', 'gym', 'exercise', 'training', 'lifting', 'fitness', 'cardio'],
    genres: ['hip hop', 'electronic', 'rock', 'metal', 'drum and bass', 'house', 'pop'],
    sonic: { energyMin: 0.72, bpmMin: 120 }, dayparts: ['morning', 'afternoon'],
  }),
  activityPreset({
    id: 'running', name: 'Running Pace', description: 'Steady, brisk cadences built for miles on the road',
    keywords: ['running', 'run', 'jog', 'jogging', 'pace', 'sprint', 'marathon'],
    genres: ['electronic', 'indie rock', 'pop', 'drum and bass', 'dance', 'punk'],
    sonic: { energyMin: 0.68, bpmMin: 135, bpmMax: 185 }, dayparts: ['morning', 'afternoon'],
  }),
  activityPreset({
    id: 'commute', name: 'Commute Mix', description: 'Easy-flowing favorites and fresh picks for the way there',
    keywords: ['commute', 'transit', 'train', 'subway', 'bus', 'walk', 'walking'],
    genres: ['indie', 'pop', 'alternative', 'hip hop', 'electronic', 'rock'],
    sonic: { energyMin: 0.45, energyMax: 0.8 }, dayparts: ['morning', 'evening'],
  }),
  activityPreset({
    id: 'road-trip', name: 'Road Trip', description: 'Sing-along anthems and wide-open highway grooves',
    keywords: ['road trip', 'roadtrip', 'driving', 'drive', 'car', 'highway'],
    genres: ['rock', 'classic rock', 'indie rock', 'pop', 'country', 'americana', 'alternative'],
    sonic: { energyMin: 0.5 }, dayparts: ['morning', 'afternoon'],
  }),
  activityPreset({
    id: 'cooking-dinner', name: 'Cooking & Dinner', description: 'Warm soul, jazz, and groove for the kitchen',
    keywords: ['cooking', 'dinner', 'kitchen', 'hosting', 'feast', 'brunch'],
    genres: ['soul', 'jazz', 'funk', 'bossa nova', 'indie folk', 'r&b', 'disco'],
    sonic: { energyMin: 0.3, energyMax: 0.68, danceabilityMin: 0.45 }, dayparts: ['evening'],
  }),
  activityPreset({
    id: 'morning-coffee', name: 'Morning Coffee', description: 'Gentle acoustic, indie, and warm grooves to wake up to',
    keywords: ['morning', 'coffee', 'wake up', 'breakfast', 'sunrise', 'early'],
    genres: ['folk', 'indie folk', 'acoustic', 'jazz', 'soul', 'indie pop', 'bossa nova'],
    sonic: { energyMin: 0.2, energyMax: 0.58 }, dayparts: ['morning'],
  }),
  activityPreset({
    id: 'afternoon-boost', name: 'Afternoon Boost', description: 'Crisp, upbeat rhythms to beat the midday slump',
    keywords: ['afternoon', 'midday', 'boost', 'pick me up', 'energy'],
    genres: ['pop', 'funk', 'indie rock', 'electronic', 'house', 'hip hop'],
    sonic: { energyMin: 0.62, danceabilityMin: 0.5 }, dayparts: ['afternoon'],
  }),
  activityPreset({
    id: 'evening-unwind', name: 'Evening Unwind', description: 'Unhurried tracks as the day slows down',
    keywords: ['evening', 'unwind', 'sunset', 'after work', 'decompress'],
    genres: ['soul', 'jazz', 'downtempo', 'dream pop', 'indie folk', 'r&b'],
    sonic: { energyMax: 0.55 }, dayparts: ['evening'],
  }),
  activityPreset({
    id: 'wind-down', name: 'Wind Down', description: 'Quieter songs that don’t shape your recommendations',
    keywords: ['wind down', 'bedtime', 'rest', 'quiet time', 'decompress'],
    genres: ['ambient', 'acoustic', 'classical', 'folk', 'downtempo', 'jazz'],
    sonic: { energyMax: 0.42 }, dayparts: ['night'], excludeFromTaste: true, allowInstrumental: true,
  }),
  activityPreset({
    id: 'sleep-ambient', name: 'Sleep & Ambient', description: 'Soft, drift-away soundscapes kept out of your taste profile',
    keywords: ['sleep', 'sleeping', 'slumber', 'lullaby', 'drift', 'nighttime'],
    genres: ['ambient', 'drone', 'new age', 'piano', 'classical', 'sleep'],
    sonic: { energyMax: 0.28, bpmMax: 90 }, dayparts: ['night'], excludeFromTaste: true, allowInstrumental: true,
  }),
  activityPreset({
    id: 'coding', name: 'Coding Flow', description: 'Electronic pulses and crisp textures for building',
    keywords: ['coding', 'programming', 'hacking', 'dev', 'synth', 'cyber'],
    genres: ['electronic', 'synthwave', 'idm', 'ambient', 'lo-fi', 'techno', 'downtempo'],
    sonic: { energyMin: 0.3, energyMax: 0.72 }, dayparts: ['morning', 'afternoon', 'night'], allowInstrumental: true,
  }),
  activityPreset({
    id: 'reading', name: 'Reading Room', description: 'Quiet, lyric-light acoustic, jazz, and classical',
    keywords: ['reading', 'book', 'library', 'quiet', 'tea'],
    genres: ['classical', 'piano', 'ambient', 'jazz', 'acoustic', 'instrumental'],
    sonic: { energyMax: 0.38 }, dayparts: ['afternoon', 'evening', 'night'], allowInstrumental: true,
  }),
  activityPreset({
    id: 'party', name: 'Party Mix', description: 'Dancefloor favorites and big-room energy',
    keywords: ['party', 'dance', 'club', 'weekend', 'friday', 'saturday', 'turn up'],
    genres: ['dance', 'pop', 'house', 'hip hop', 'disco', 'funk', 'electronic'],
    sonic: { energyMin: 0.7, danceabilityMin: 0.65 }, dayparts: ['evening', 'night'],
  }),
  activityPreset({
    id: 'pre-game', name: 'Pre-Game', description: 'High-spirit tracks to get the night moving',
    keywords: ['pregame', 'pre-game', 'getting ready', 'night out', 'hype'],
    genres: ['hip hop', 'pop', 'house', 'r&b', 'dance', 'electronic'],
    sonic: { energyMin: 0.66, danceabilityMin: 0.6 }, dayparts: ['evening'],
  }),
  activityPreset({
    id: 'sunday-morning', name: 'Sunday Morning', description: 'Slow coffee, warm records, and zero rush',
    keywords: ['sunday', 'sunday morning', 'weekend morning', 'lazy', 'slow'],
    genres: ['folk', 'soul', 'jazz', 'singer-songwriter', 'indie folk', 'soft rock'],
    sonic: { energyMax: 0.48 }, dayparts: ['morning'],
  }),
  activityPreset({
    id: 'rainy-day', name: 'Rainy Day', description: 'Cozy, overcast tracks made for gray skies',
    keywords: ['rainy', 'rain', 'rainy day', 'cloudy', 'drizzle', 'gray'],
    genres: ['indie folk', 'jazz', 'lo-fi', 'ambient', 'dream pop', 'shoegaze', 'acoustic'],
    sonic: { energyMax: 0.5 }, dayparts: ['afternoon', 'evening'],
  }),
  activityPreset({
    id: 'late-night', name: 'Late Night', description: 'Midnight synths, velvet R&B, and low-lit beats',
    keywords: ['late night', 'midnight', 'night', 'nocturnal', '3am', '2am'],
    genres: ['r&b', 'trip-hop', 'downtempo', 'dream pop', 'ambient', 'electronic', 'jazz'],
    sonic: { energyMax: 0.58 }, dayparts: ['night'],
  }),
  activityPreset({
    id: 'after-hours', name: 'After Hours', description: 'Deep electronic grooves for the small hours',
    keywords: ['after hours', 'afterhours', 'late club', 'deep house', 'night drive'],
    genres: ['deep house', 'house', 'techno', 'minimal', 'synthwave', 'downtempo'],
    sonic: { energyMin: 0.45, energyMax: 0.78, danceabilityMin: 0.55 }, dayparts: ['night'],
  }),
  activityPreset({
    id: 'creative-flow', name: 'Creative Flow', description: 'Imaginative, genre-bending tracks to spark ideas',
    keywords: ['creative', 'art', 'writing', 'design', 'brainstorm', 'inspiration'],
    genres: ['art pop', 'electronic', 'jazz', 'psychedelic', 'indie', 'idm', 'post-rock'],
    sonic: { energyMin: 0.35, energyMax: 0.72 }, dayparts: ['morning', 'afternoon'],
  }),
  activityPreset({
    id: 'yoga-stretch', name: 'Yoga & Stretch', description: 'Breath-paced ambient, acoustic, and gentle movement',
    keywords: ['yoga', 'stretch', 'meditation', 'mindfulness', 'breathe', 'pilates'],
    genres: ['ambient', 'new age', 'acoustic', 'downtempo', 'world', 'classical'],
    sonic: { energyMax: 0.38, bpmMax: 105 }, dayparts: ['morning', 'evening'], allowInstrumental: true,
  }),
]

// ---------------------------------------------------------------------------
// 46 Curated Genres (plus dynamic presets for every other genre on the server)
// ---------------------------------------------------------------------------
const GENRE_PRESETS: MixPresetDefinition[] = [
  genrePreset({ id: 'indie-rock', name: 'Indie Rock', genres: ['indie rock', 'indie'], keywords: ['indie'] }),
  genrePreset({ id: 'indie-folk', name: 'Indie Folk', genres: ['indie folk', 'folk'] }),
  genrePreset({ id: 'indie-pop', name: 'Indie Pop', genres: ['indie pop', 'twee pop', 'bedroom pop'] }),
  genrePreset({ id: 'alternative-rock', name: 'Alternative Rock', genres: ['alternative rock', 'alternative', 'alt-rock'], keywords: ['alt rock', 'alt'] }),
  genrePreset({ id: 'classic-rock', name: 'Classic Rock', genres: ['classic rock', 'rock', 'arena rock'] }),
  genrePreset({ id: 'hard-rock', name: 'Hard Rock', genres: ['hard rock', 'stoner rock'] }),
  genrePreset({ id: 'punk-rock', name: 'Punk Rock', genres: ['punk rock', 'punk', 'pop punk'], keywords: ['punk'] }),
  genrePreset({ id: 'post-punk', name: 'Post-Punk', genres: ['post-punk', 'post punk', 'gothic rock'] }),
  genrePreset({ id: 'metal', name: 'Metal', genres: ['metal', 'heavy metal', 'thrash metal', 'death metal', 'black metal', 'doom metal'] }),
  genrePreset({ id: 'pop', name: 'Pop', genres: ['pop', 'dance pop', 'electropop'] }),
  genrePreset({ id: 'synthpop', name: 'Synthpop', genres: ['synthpop', 'synth-pop', 'electropop'], keywords: ['synth pop'] }),
  genrePreset({ id: 'dream-pop', name: 'Dream Pop', genres: ['dream pop', 'dreampop'] }),
  genrePreset({ id: 'shoegaze', name: 'Shoegaze', genres: ['shoegaze', 'nu-gaze'] }),
  genrePreset({ id: 'hip-hop', name: 'Hip-Hop', genres: ['hip hop', 'hip-hop', 'rap'], keywords: ['hiphop', 'rap'] }),
  genrePreset({ id: 'trap', name: 'Trap', genres: ['trap', 'southern hip hop'] }),
  genrePreset({ id: 'r-and-b', name: 'R&B', genres: ['r&b', 'rnb', 'contemporary r&b', 'neo-soul'], keywords: ['rnb', 'r and b', 'rhythm and blues'] }),
  genrePreset({ id: 'soul', name: 'Soul', genres: ['soul', 'neo-soul', 'motown', 'r&b'] }),
  genrePreset({ id: 'funk', name: 'Funk', genres: ['funk', 'p-funk', 'boogie'] }),
  genrePreset({ id: 'jazz', name: 'Jazz', genres: ['jazz', 'bebop', 'hard bop', 'cool jazz', 'fusion', 'spiritual jazz'], allowInstrumental: true }),
  genrePreset({ id: 'classical', name: 'Classical', genres: ['classical', 'orchestral', 'chamber', 'baroque', 'romantic', 'contemporary classical'], allowInstrumental: true }),
  genrePreset({ id: 'electronic', name: 'Electronic', genres: ['electronic', 'electronica', 'edm', 'electro'], keywords: ['edm'], allowInstrumental: true }),
  genrePreset({ id: 'house', name: 'House', genres: ['house', 'deep house', 'tech house', 'french house', 'progressive house'], allowInstrumental: true }),
  genrePreset({ id: 'techno', name: 'Techno', genres: ['techno', 'minimal techno', 'detroit techno', 'dub techno'], allowInstrumental: true }),
  genrePreset({ id: 'ambient', name: 'Ambient', genres: ['ambient', 'dark ambient', 'drone'], allowInstrumental: true }),
  genrePreset({ id: 'drum-and-bass', name: 'Drum & Bass', genres: ['drum and bass', 'drum & bass', 'jungle', 'liquid funk'], keywords: ['dnb', 'd&b', 'jungle'], allowInstrumental: true }),
  genrePreset({ id: 'lo-fi', name: 'Lo-Fi', genres: ['lo-fi', 'lofi', 'lo-fi hip hop', 'chillhop'], keywords: ['lofi', 'lo fi', 'chillhop'], allowInstrumental: true }),
  genrePreset({ id: 'folk', name: 'Folk', genres: ['folk', 'contemporary folk', 'singer-songwriter', 'acoustic'] }),
  genrePreset({ id: 'country', name: 'Country', genres: ['country', 'alt-country', 'outlaw country', 'country rock'] }),
  genrePreset({ id: 'americana', name: 'Americana', genres: ['americana', 'roots rock', 'alt-country', 'bluegrass'] }),
  genrePreset({ id: 'blues', name: 'Blues', genres: ['blues', 'electric blues', 'delta blues', 'blues rock'] }),
  genrePreset({ id: 'reggae', name: 'Reggae', genres: ['reggae', 'roots reggae', 'rocksteady', 'dancehall'] }),
  genrePreset({ id: 'dub', name: 'Dub', genres: ['dub', 'dub techno', 'reggae'] }),
  genrePreset({ id: 'disco', name: 'Disco', genres: ['disco', 'nu-disco', 'italo-disco'] }),
  genrePreset({ id: 'new-wave', name: 'New Wave', genres: ['new wave', 'synthpop', 'post-punk'] }),
  genrePreset({ id: 'grunge', name: 'Grunge', genres: ['grunge', 'alternative rock'] }),
  genrePreset({ id: 'emo', name: 'Emo', genres: ['emo', 'midwest emo', 'screamo', 'post-hardcore'] }),
  genrePreset({ id: 'hardcore', name: 'Hardcore', genres: ['hardcore', 'hardcore punk', 'post-hardcore', 'metalcore'] }),
  genrePreset({ id: 'progressive-rock', name: 'Progressive Rock', genres: ['progressive rock', 'prog rock', 'art rock'], keywords: ['prog', 'prog rock'] }),
  genrePreset({ id: 'psychedelic', name: 'Psychedelic', genres: ['psychedelic', 'psychedelic rock', 'psychedelic pop', 'neo-psychedelia'], keywords: ['psych', 'psych rock'] }),
  genrePreset({ id: 'garage-rock', name: 'Garage Rock', genres: ['garage rock', 'garage', 'garage punk'] }),
  genrePreset({ id: 'synthwave', name: 'Synthwave', genres: ['synthwave', 'retrowave', 'outrun', 'vaporwave'], keywords: ['retrowave'] }),
  genrePreset({ id: 'trip-hop', name: 'Trip-Hop', genres: ['trip-hop', 'trip hop', 'downtempo'] }),
  genrePreset({ id: 'idm', name: 'IDM', genres: ['idm', 'intelligent dance music', 'glitch', 'ambient techno', 'breakbeat'], allowInstrumental: true }),
  genrePreset({ id: 'post-rock', name: 'Post-Rock', genres: ['post-rock', 'post rock', 'math rock'], allowInstrumental: true }),
  genrePreset({ id: 'latin', name: 'Latin', genres: ['latin', 'salsa', 'bossa nova', 'reggaeton', 'cumbia', 'mpb', 'bachata'] }),
  genrePreset({ id: 'soundtrack', name: 'Soundtracks & Scores', genres: ['soundtrack', 'score', 'film score', 'video game music'], keywords: ['ost', 'movie soundtrack', 'vgm'], allowInstrumental: true }),
]

// ---------------------------------------------------------------------------
// 10 Decades & Eras
// ---------------------------------------------------------------------------
const DECADE_PRESETS: MixPresetDefinition[] = [
  decadePreset('1950s', '1950s Mix', 1950, 1959, 'Mid-century jazz, blues, rock and roll, and pop', ['50s', '1950s', 'fifties']),
  decadePreset('1960s', '1960s Mix', 1960, 1969, 'Sixties soul, folk, psych, and classic albums', ['60s', '1960s', 'sixties']),
  decadePreset('1970s', '1970s Mix', 1970, 1979, 'Seventies rock, funk, disco, punk, and grooves', ['70s', '1970s', 'seventies']),
  decadePreset('1980s', '1980s Mix', 1980, 1989, 'Eighties new wave, synthpop, post-punk, and anthems', ['80s', '1980s', 'eighties']),
  decadePreset('1990s', '1990s Mix', 1990, 1999, 'Nineties alternative, hip-hop, R&B, and electronic', ['90s', '1990s', 'nineties']),
  decadePreset('2000s', '2000s Mix', 2000, 2009, '2000s indie, hip-hop, pop, and dance classics', ['00s', '2000s', 'aughts', 'noughties']),
  decadePreset('2010s', '2010s Mix', 2010, 2019, '2010s favorites from across your music', ['10s', '2010s', 'twenty tens']),
  decadePreset('2020s', '2020s Mix', 2020, 2029, 'Modern cuts from the 2020s', ['20s', '2020s', 'twenty twenties', 'modern']),
  decadePreset('classic-oldies', 'Classic Oldies', 1950, 1979, 'Timeless cuts from the 50s through the 70s', ['oldies', 'vintage', 'classics', 'retro']),
  decadePreset('modern-classics', 'Modern Classics', 2000, 2019, 'Standout records from the 2000s and 2010s', ['modern classics', 'throwback']),
]

// ---------------------------------------------------------------------------
// 12 Discovery & Library Lenses
// ---------------------------------------------------------------------------
const DISCOVERY_PRESETS: MixPresetDefinition[] = [
  {
    slug: 'discovery:new-to-you',
    name: 'New to You',
    category: 'discovery',
    description: 'Artists you haven’t played yet, close to the ones you do',
    keywords: ['new to you', 'discover', 'discovery', 'fresh', 'new artists', 'explore'],
    config: makeConfig([
      { kind: 'discover', weight: 70, familiarity: 'new' },
      { kind: 'library', weight: 30, scope: 'server', focus: 'unheard' },
    ], { notPlayedInDays: 90 }),
  },
  {
    slug: 'discovery:deep-cuts',
    name: 'Deep Cuts',
    category: 'discovery',
    description: 'Lightly played tracks from artists you already love',
    keywords: ['deep cuts', 'b-sides', 'hidden gems', 'album tracks', 'underrated'],
    config: makeConfig([
      { kind: 'library', weight: 75, scope: 'library', focus: 'deepCuts' },
      { kind: 'library', weight: 25, scope: 'server', focus: 'deepCuts' },
    ]),
  },
  {
    slug: 'discovery:unheard-library',
    name: 'Unheard Library',
    category: 'discovery',
    description: 'Music sitting in your library that you’ve never played',
    keywords: ['unheard', 'unplayed', 'never played', 'backlog', 'dusty'],
    config: makeConfig([
      { kind: 'library', weight: 70, scope: 'library', focus: 'unheard' },
      { kind: 'library', weight: 30, scope: 'server', focus: 'unheard' },
    ], { unplayedOnly: true }),
  },
  {
    slug: 'discovery:forgotten-favorites',
    name: 'Forgotten Favorites',
    category: 'discovery',
    description: 'Songs you played on repeat a while back and haven’t since',
    keywords: ['forgotten', 'rediscover', 'old favorites', 'time capsule', 'throwback'],
    config: makeConfig([
      { kind: 'history', weight: 100, mode: 'rediscover', lookbackDays: 730, notPlayedInDays: 60 },
    ]),
  },
  {
    slug: 'discovery:fresh-releases',
    name: 'Fresh Releases',
    category: 'discovery',
    description: 'Recent albums and singles from artists you follow and play',
    keywords: ['fresh releases', 'new releases', 'release radar', 'latest', 'new music'],
    config: makeConfig([
      { kind: 'releases', weight: 100, windowDays: 60, includeSingles: true },
    ], {}, { order: 'newest', maxPerAlbum: 2 }),
  },
  {
    slug: 'discovery:new-on-server',
    name: 'New on This Server',
    category: 'discovery',
    description: 'Recently added music on this server, newest first',
    keywords: ['new on this server', 'recently added', 'latest additions', 'just added'],
    config: makeConfig([
      { kind: 'recentlyAdded', weight: 100, windowDays: 90 },
    ], { availability: 'owned' }, { order: 'recentlyAdded', maxPerArtist: 3, maxPerAlbum: 2 }),
  },
  {
    slug: 'discovery:trending',
    name: 'Trending Mix',
    category: 'discovery',
    description: 'Charting tracks leaned toward what you listen to',
    keywords: ['trending', 'charts', 'popular', 'hits', 'top charts'],
    config: makeConfig([
      { kind: 'trending', weight: 60, scope: 'global' },
      { kind: 'discover', weight: 40, familiarity: 'balanced' },
    ]),
  },
  {
    slug: 'discovery:lossless-showcase',
    name: 'Lossless Showcase',
    category: 'discovery',
    description: 'High-fidelity FLAC and lossless cuts from your collection',
    keywords: ['lossless', 'flac', 'hi-res', 'hifi', 'audiophile', 'high fidelity'],
    config: makeConfig([
      { kind: 'library', weight: 60, scope: 'library', focus: 'favorites' },
      { kind: 'library', weight: 40, scope: 'server', focus: 'all' },
    ], { losslessOnly: true, availability: 'owned' }),
  },
  {
    slug: 'discovery:short-and-sweet',
    name: 'Short & Sweet',
    category: 'discovery',
    description: 'Punchy songs under three minutes',
    keywords: ['short', 'quick', 'punchy', 'short songs', 'under 3 minutes'],
    config: makeConfig([
      { kind: 'library', weight: 60, scope: 'server', focus: 'all' },
      { kind: 'discover', weight: 40, familiarity: 'balanced' },
    ], { durationMaxSec: 185 }),
  },
  {
    slug: 'discovery:long-journeys',
    name: 'Long Journeys',
    category: 'discovery',
    description: 'Expansive tracks over six minutes long',
    keywords: ['long', 'epics', 'extended', 'long songs', 'odyssey', 'jam'],
    config: makeConfig([
      { kind: 'library', weight: 60, scope: 'server', focus: 'all' },
      { kind: 'discover', weight: 40, familiarity: 'balanced' },
    ], { durationMinSec: 360 }, { trackCount: 25 }),
  },
  {
    slug: 'discovery:liked-essentials',
    name: 'Liked Essentials',
    category: 'discovery',
    description: 'A smooth-flowing shuffle through songs you hearted',
    keywords: ['liked', 'favorites', 'favourites', 'hearted', 'essentials', 'loved'],
    config: makeConfig([
      { kind: 'library', weight: 100, scope: 'library', focus: 'favorites' },
    ], { likedOnly: true }),
  },
  {
    slug: 'discovery:recent-favorites',
    name: 'On Repeat',
    category: 'discovery',
    description: 'The songs you’ve been coming back to lately',
    keywords: ['on repeat', 'recent favorites', 'heavy rotation', 'lately', 'obsessions'],
    config: makeConfig([
      { kind: 'history', weight: 100, mode: 'recentFavorites', lookbackDays: 45 },
    ], {}, { order: 'flow', trackCount: 30 }),
  },
]

export const CURATED_PRESETS: readonly MixPresetDefinition[] = [
  ...MOOD_PRESETS,
  ...ACTIVITY_PRESETS,
  ...GENRE_PRESETS,
  ...DECADE_PRESETS,
  ...DISCOVERY_PRESETS,
]

const CURATED_BY_SLUG = new Map(CURATED_PRESETS.map((preset) => [preset.slug, preset]))

/** Curated genre keys (normalized) so dynamic genre discovery never duplicates a curated genre preset. */
export const CURATED_GENRE_SLUGS = new Set(
  GENRE_PRESETS.flatMap((preset) => [
    preset.slug.slice('genre:'.length),
    genreSlugPart(preset.name.replace(/ Mix$/, '')),
    ...(preset.genres?.slice(0, 1).map(genreSlugPart) ?? []),
  ]),
)

/** Synthesizes a preset definition for any genre present on the server (`genre:<slug>`). */
export function dynamicGenrePreset(genreName: string): MixPresetDefinition {
  const clean = genreName.trim()
  const label = genreLabel(clean)
  const slugPart = genreSlugPart(clean)
  const lower = clean.toLowerCase()
  const sources: MixSource[] = [
    { kind: 'seeds', weight: 55, artists: [], albums: [], tracks: [], genres: [lower], mode: 'balanced' },
    { kind: 'discover', weight: 25, familiarity: 'balanced' },
    { kind: 'library', weight: 20, scope: 'server', focus: 'all' },
  ]
  return {
    slug: `genre:${slugPart}`,
    name: `${label} Mix`,
    category: 'genre',
    description: `${label} favorites and songs in the same lane`,
    keywords: [lower, label.toLowerCase()],
    genres: [lower],
    dynamicGenre: clean,
    config: makeConfig(sources, { includeGenres: [lower] }),
    fallbackConfig: makeConfig([
      { kind: 'seeds', weight: 65, artists: [], albums: [], tracks: [], genres: [lower], mode: 'balanced' },
      { kind: 'discover', weight: 35, familiarity: 'balanced' },
    ], { includeGenres: [lower] }, { maxPerArtist: 8, maxPerAlbum: 6 }),
  }
}

const CURATED_GENRE_BY_NAME = (() => {
  const map = new Map<string, MixPresetDefinition>()
  for (const preset of GENRE_PRESETS) {
    map.set(preset.slug.slice('genre:'.length), preset)
    map.set(genreSlugPart(preset.name.replace(/ Mix$/, '')), preset)
    for (const g of preset.genres ?? []) {
      const part = genreSlugPart(g)
      if (part && !map.has(part)) map.set(part, preset)
    }
  }
  return map
})()

/** Maps any raw genre tag to its curated genre preset when one exists, else a dynamic genre preset. */
export function findGenrePresetForName(genreName: string): MixPresetDefinition | null {
  const clean = genreName.trim()
  if (!clean) return null
  const part = genreSlugPart(clean)
  if (!part) return null
  return CURATED_GENRE_BY_NAME.get(part) ?? dynamicGenrePreset(clean)
}

/** Looks up a curated preset by exact slug, or parses a `genre:<part>` dynamic preset slug. */
export function findPresetDefinition(slug: string, genreDisplayName?: string): MixPresetDefinition | null {
  const normalized = slug.trim().toLowerCase()
  const curated = CURATED_BY_SLUG.get(normalized)
  if (curated) return curated
  if (normalized.startsWith('genre:')) {
    const part = normalized.slice('genre:'.length)
    if (!part || !/^[a-z0-9-]+$/.test(part)) return null
    const rawGenre = genreDisplayName ?? part.replace(/-/g, ' ')
    return dynamicGenrePreset(rawGenre)
  }
  return null
}

/**
 * Deduplicates `scope: 'library'` + `scope: 'server'` sources sharing the same `focus` when the
 * listener's library already includes server music (`collectionCounts(userId)` is true), merging
 * their weights so presets like Deep Cuts and Unheard Library do not run the same query twice.
 */
export function deduplicateMixSources(sources: readonly MixSource[], includesServer: boolean): MixSource[] {
  if (!includesServer || sources.length < 2) return [...sources]
  const result: MixSource[] = []
  const byFocus = new Map<string, number>()
  for (const source of sources) {
    if (source.kind !== 'library') {
      result.push(source)
      continue
    }
    const existingIdx = byFocus.get(source.focus)
    if (existingIdx !== undefined) {
      const existing = result[existingIdx] as Extract<MixSource, { kind: 'library' }>
      result[existingIdx] = {
        ...existing,
        // Keep `scope: 'library'` when either source asked for it (it is a superset of `server`).
        scope: existing.scope === 'library' || source.scope === 'library' ? 'library' : 'server',
        weight: existing.weight + source.weight,
      }
      continue
    }
    byFocus.set(source.focus, result.length)
    result.push(source)
  }
  return result
}
