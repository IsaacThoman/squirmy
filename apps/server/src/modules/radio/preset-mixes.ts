/**
 * Lazy preset mixes (`preset_mixes`) and Mixes discovery (`GET /mixes/discover`):
 *
 * - Evaluates 120+ curated presets (moods, activities, genres, decades, discovery lenses) plus
 *   dynamic genre presets from the server's catalog using a few fast aggregate SQL queries.
 * - Materializes a preset's tracklist only on first open (`GET /mixes/preset/:slug`), caches it
 *   in `preset_mixes` for the UTC day under a deterministic per-user UUID (`presetMixId`), and
 *   prunes unopened rows after 30 days unless saved to the user's library.
 * - Powers Search mix matching (`searchMixesForQuery`): user custom mixes, daily mixes, matching
 *   presets (by name, topic, or alias keyword), and synthesized artist mixes.
 */
import {
  queryKeys,
  type ArtistSummary,
  type Artwork,
  type MixDetail,
  type MixDiscoverQuery,
  type MixDiscoverResponse,
  type MixDiscoverSection,
  type MixSummary,
} from '@squirmy/contracts'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { customMixes, mixes, presetMixes, similarMixes } from '../../database/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import { matchKey } from '../../lib/text.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { albumByBlockedArtist } from '../catalog/blocked.js'
import { tastePlay, uuidArray } from '../catalog/sql.js'
import { servable } from '../catalog/summaries.js'
import { generateCustomMixTracks } from './custom-mixes.js'
import { mixDetailOf, summaries, type PresetMixRow } from './mix-shared.js'
import { listMixes } from './mixes.js'
import {
  artistSearchMixId,
  CURATED_GENRE_SLUGS,
  CURATED_PRESETS,
  DISCOVER_CATEGORIES,
  dynamicGenrePreset,
  findPresetDefinition,
  genreSlugPart,
  presetMixId,
  type MixPresetDefinition,
} from './preset-catalog.js'
import { isRequester } from './ranking.js'

/** Fewest tracks before a preset tries its fallback recipe. */
const MIN_PRESET_TRACKS = 5
/** Presets unopened for this many days are pruned unless saved. */
const KEPT_DAYS = 30
/** Maximum dynamic server genres appended past the curated genre presets. */
const MAX_DYNAMIC_GENRES = 60
const EPOCH_ISO = new Date(0).toISOString()

const today = () => new Date().toISOString().slice(0, 10)
const dayOf = (at: Date) => at.toISOString().slice(0, 10)

type GenreStat = {
  genre: string
  lower: string
  albumCount: number
  sampleAlbumIds: string[]
}

type DecadeStat = {
  decade: number
  albumCount: number
  sampleAlbumIds: string[]
}

type LibrarySignals = {
  requester: boolean
  totalTracks: number
  analyzedTracks: number
  lowEnergyTracks: number
  highEnergyTracks: number
  danceableTracks: number
  losslessTracks: number
  likedTracks: number
  playCount: number
  recentAdditions: number
  shortTracks: number
  longTracks: number
  genres: GenreStat[]
  playedGenres: Map<string, number>
  decades: DecadeStat[]
  fallbackAlbumIds: string[]
}

/** Reads lightweight aggregate stats for eligibility and sample covers in parallel. */
async function readLibrarySignals(userId: string): Promise<LibrarySignals> {
  const requester = await isRequester(userId)
  const ownedAlbum = sql`exists (select 1 from media_files f where f.album_id = al.id and (f.missing_since is null or f.remote))`
  const albumScope = requester
    ? sql`(${ownedAlbum} or al.primary_artist_id is not null)`
    : ownedAlbum

  const [genreRows, playedGenreRows, decadeRows, countsRow, fallbackAlbums] = await Promise.all([
    db.execute<{ genre: string; albumCount: number; sampleAlbumIds: string[] }>(sql`
      with tagged as (
        select al.id, g.genre
        from albums al
        cross join unnest(coalesce(al.genres, '{}')) g(genre)
        where al.merged_into_id is null
          and ${albumScope}
          and not ${albumByBlockedArtist(sql`al.id`, sql`al.primary_artist_id`, userId)}
        union
        select al.id, g.genre
        from albums al
        join artists ar on ar.id = al.primary_artist_id
        cross join unnest(coalesce(ar.genres, '{}')) g(genre)
        where al.merged_into_id is null
          and ${albumScope}
          and not ${albumByBlockedArtist(sql`al.id`, sql`al.primary_artist_id`, userId)}
      )
      select min(genre) as genre,
        count(distinct id)::int as "albumCount",
        (array_agg(distinct id))[1:4] as "sampleAlbumIds"
      from tagged
      where length(trim(genre)) > 0
      group by lower(trim(genre))
      order by count(distinct id) desc, lower(trim(genre))
      limit 250`),
    db.execute<{ genre: string; plays: number }>(sql`
      select lower(trim(g.genre)) as genre, count(*)::int as plays
      from plays p
      join albums al on al.id = p.album_id
      cross join unnest(coalesce(al.genres, '{}')) g(genre)
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - interval '180 days'
      group by 1`),
    db.execute<{ decade: number; albumCount: number; sampleAlbumIds: string[] }>(sql`
      select (floor(al.year / 10.0) * 10)::int as decade,
        count(*)::int as "albumCount",
        (array_agg(al.id order by al.created_at desc))[1:4] as "sampleAlbumIds"
      from albums al
      where al.merged_into_id is null
        and al.year between 1950 and 2029
        and ${albumScope}
        and not ${albumByBlockedArtist(sql`al.id`, sql`al.primary_artist_id`, userId)}
      group by 1
      order by 1 desc`),
    db.execute<{
      totalTracks: number
      analyzedTracks: number
      lowEnergyTracks: number
      highEnergyTracks: number
      danceableTracks: number
      losslessTracks: number
      likedTracks: number
      playCount: number
      recentAdditions: number
      shortTracks: number
      longTracks: number
    }>(sql`
      select
        (select count(distinct recording_id)::int from media_files where recording_id is not null and (missing_since is null or remote)) as "totalTracks",
        (select count(*)::int from sonic_analyses where energy is not null) as "analyzedTracks",
        (select count(*)::int from sonic_analyses where energy is not null and energy <= 0.5) as "lowEnergyTracks",
        (select count(*)::int from sonic_analyses where energy is not null and energy >= 0.65) as "highEnergyTracks",
        (select count(*)::int from sonic_analyses where danceability is not null and danceability >= 0.55) as "danceableTracks",
        (select count(distinct recording_id)::int from media_files where recording_id is not null and (missing_since is null or remote) and lossless) as "losslessTracks",
        (select count(*)::int from likes where user_id = ${userId} and entity_type = 'track') as "likedTracks",
        (select count(*)::int from plays where user_id = ${userId} and ${tastePlay('plays')}) as "playCount",
        (select count(distinct recording_id)::int from media_files where recording_id is not null and (missing_since is null or remote) and added_at > now() - interval '90 days') as "recentAdditions",
        (select count(distinct f.recording_id)::int from media_files f join recordings r on r.id = f.recording_id where (f.missing_since is null or f.remote) and r.duration_ms > 0 and r.duration_ms <= 185000) as "shortTracks",
        (select count(distinct f.recording_id)::int from media_files f join recordings r on r.id = f.recording_id where (f.missing_since is null or f.remote) and r.duration_ms >= 360000) as "longTracks"`),
    db.execute<{ id: string }>(sql`
      select al.id from albums al
      where al.merged_into_id is null
        and al.artwork_asset_id is not null
        and ${ownedAlbum}
        and not ${albumByBlockedArtist(sql`al.id`, sql`al.primary_artist_id`, userId)}
      order by al.created_at desc
      limit 12`),
  ])

  const counts = countsRow[0] ?? {
    totalTracks: 0, analyzedTracks: 0, lowEnergyTracks: 0, highEnergyTracks: 0, danceableTracks: 0,
    losslessTracks: 0, likedTracks: 0, playCount: 0, recentAdditions: 0, shortTracks: 0, longTracks: 0,
  }
  return {
    requester,
    ...counts,
    genres: genreRows.map((row) => ({
      genre: row.genre.trim(),
      lower: row.genre.trim().toLowerCase(),
      albumCount: row.albumCount,
      sampleAlbumIds: row.sampleAlbumIds ?? [],
    })),
    playedGenres: new Map(playedGenreRows.map((row) => [row.genre, row.plays])),
    decades: decadeRows.map((row) => ({
      decade: row.decade,
      albumCount: row.albumCount,
      sampleAlbumIds: row.sampleAlbumIds ?? [],
    })),
    fallbackAlbumIds: fallbackAlbums.map((row) => row.id),
  }
}

type EvaluatedPreset = {
  preset: MixPresetDefinition
  eligible: boolean
  relevance: number
  sampleAlbumIds: string[]
}

function matchingGenreStats(genres: readonly string[] | undefined, signals: LibrarySignals): { count: number; plays: number; albums: string[] } {
  if (!genres?.length) return { count: 0, plays: 0, albums: [] }
  const needles = genres.map((g) => g.toLowerCase())
  let count = 0
  let plays = 0
  const albums: string[] = []
  const seenAlbums = new Set<string>()
  for (const stat of signals.genres) {
    if (needles.some((needle) => stat.lower === needle || stat.lower.includes(needle))) {
      count += stat.albumCount
      plays += signals.playedGenres.get(stat.lower) ?? 0
      for (const id of stat.sampleAlbumIds) {
        if (!seenAlbums.has(id)) {
          seenAlbums.add(id)
          albums.push(id)
          if (albums.length >= 4) break
        }
      }
    }
  }
  return { count, plays, albums }
}

function evaluatePreset(preset: MixPresetDefinition, signals: LibrarySignals): EvaluatedPreset {
  const hasMusic = signals.totalTracks > 0 || signals.requester
  if (!hasMusic) return { preset, eligible: false, relevance: 0, sampleAlbumIds: [] }

  if (preset.category === 'genre') {
    const match = matchingGenreStats(preset.genres, signals)
    const eligible = match.count > 0 || (signals.requester && !preset.dynamicGenre)
    const relevance = match.plays * 3 + match.count * 2 + (preset.dynamicGenre ? 0 : 1)
    return { preset, eligible, relevance, sampleAlbumIds: match.albums }
  }

  if (preset.category === 'decade' && preset.decade) {
    let count = 0
    const albums: string[] = []
    for (const stat of signals.decades) {
      if (stat.decade >= preset.decade.from && stat.decade <= preset.decade.to) {
        count += stat.albumCount
        for (const id of stat.sampleAlbumIds) {
          if (!albums.includes(id) && albums.length < 4) albums.push(id)
        }
      }
    }
    const eligible = count > 0 || signals.requester
    return { preset, eligible, relevance: count * 2, sampleAlbumIds: albums }
  }

  if (preset.category === 'discovery') {
    switch (preset.slug) {
      case 'discovery:lossless-showcase':
        return { preset, eligible: signals.losslessTracks > 0, relevance: signals.losslessTracks, sampleAlbumIds: signals.fallbackAlbumIds.slice(0, 4) }
      case 'discovery:liked-essentials':
        return { preset, eligible: signals.likedTracks > 0, relevance: signals.likedTracks * 2, sampleAlbumIds: signals.fallbackAlbumIds.slice(0, 4) }
      case 'discovery:forgotten-favorites':
      case 'discovery:recent-favorites':
      case 'discovery:deep-cuts':
        return { preset, eligible: signals.playCount > 0, relevance: signals.playCount, sampleAlbumIds: signals.fallbackAlbumIds.slice(0, 4) }
      case 'discovery:new-on-server':
        return { preset, eligible: signals.recentAdditions > 0, relevance: signals.recentAdditions, sampleAlbumIds: signals.fallbackAlbumIds.slice(0, 4) }
      case 'discovery:short-and-sweet':
        return { preset, eligible: signals.shortTracks > 0 || signals.requester, relevance: signals.shortTracks, sampleAlbumIds: signals.fallbackAlbumIds.slice(0, 4) }
      case 'discovery:long-journeys':
        return { preset, eligible: signals.longTracks > 0 || signals.requester, relevance: signals.longTracks, sampleAlbumIds: signals.fallbackAlbumIds.slice(0, 4) }
      default:
        return { preset, eligible: hasMusic, relevance: signals.totalTracks, sampleAlbumIds: signals.fallbackAlbumIds.slice(0, 4) }
    }
  }

  // Mood & Activity presets: match genres, sonic analysis, or general library availability.
  const genreMatch = matchingGenreStats(preset.genres, signals)
  const sonicReady = signals.analyzedTracks >= 5
  let sonicHits = 0
  if (sonicReady && preset.sonic) {
    if (preset.sonic.energyMax !== undefined && preset.sonic.energyMax <= 0.55) sonicHits = signals.lowEnergyTracks
    else if (preset.sonic.energyMin !== undefined && preset.sonic.energyMin >= 0.6) sonicHits = signals.highEnergyTracks
    else if (preset.sonic.danceabilityMin !== undefined) sonicHits = signals.danceableTracks
    else sonicHits = signals.analyzedTracks
  }
  const eligible = genreMatch.count > 0 || sonicHits > 0 || signals.totalTracks >= 6 || signals.requester
  const relevance = genreMatch.plays * 3 + genreMatch.count * 2 + (sonicHits > 0 ? 4 : 0)
  const sampleAlbumIds = genreMatch.albums.length > 0 ? genreMatch.albums : signals.fallbackAlbumIds.slice(0, 4)
  return { preset, eligible, relevance, sampleAlbumIds }
}

/** Builds the full preset list for a user: 120 curated presets + dynamic genres from the server. */
function allPresetsFor(signals: LibrarySignals): MixPresetDefinition[] {
  const dynamic: MixPresetDefinition[] = []
  const seenSlugs = new Set<string>(CURATED_GENRE_SLUGS)
  for (const stat of signals.genres) {
    if (dynamic.length >= MAX_DYNAMIC_GENRES) break
    const slugPart = genreSlugPart(stat.genre)
    if (!slugPart || seenSlugs.has(slugPart)) continue
    if (stat.albumCount < 1) continue
    seenSlugs.add(slugPart)
    dynamic.push(dynamicGenrePreset(stat.genre))
  }
  return [...CURATED_PRESETS, ...dynamic]
}

async function sampleArtworks(userId: string, albumIds: readonly string[]): Promise<Map<string, Artwork>> {
  const unique = [...new Set(albumIds)]
  if (unique.length === 0) return new Map()
  const rows = await db.execute<{ albumId: string; id: string; color: string | null; thumbhash: string | null }>(sql`
    select al.id as "albumId", art.id, art.color, art.thumbhash
    from albums al
    join assets art on art.id = al.artwork_asset_id and ${servable('art')}
    where al.id = any(${uuidArray(unique)})
      and not ${albumByBlockedArtist(sql`al.id`, sql`al.primary_artist_id`, userId)}`)
  return new Map(rows.map(({ albumId, ...art }) => [albumId, art]))
}

function matchesPresetText(preset: MixPresetDefinition, queryKey: string): boolean {
  if (!queryKey) return true
  if (matchKey(preset.name).includes(queryKey)) return true
  if (matchKey(preset.description).includes(queryKey)) return true
  return preset.keywords.some((kw) => matchKey(kw).includes(queryKey) || queryKey.includes(matchKey(kw)))
}

/**
 * Categorized discovery feed (`GET /mixes/discover`): all daily mixes plus all eligible lazy
 * preset mixes grouped by category, ordered by relevance to the user's listening and library.
 */
export async function discoverMixes(userId: string, query: MixDiscoverQuery = {}): Promise<MixDiscoverResponse> {
  const [daily, signals, storedPresets] = await Promise.all([
    !query.category || query.category === 'daily' ? listMixes(userId) : Promise.resolve([]),
    readLibrarySignals(userId),
    db.select().from(presetMixes).where(eq(presetMixes.userId, userId)),
  ])

  const storedSummaries = storedPresets.length > 0 ? await summaries(userId, storedPresets) : []
  const storedBySlug = new Map<string, MixSummary>()
  for (let i = 0; i < storedPresets.length; i++) {
    storedBySlug.set(storedPresets[i]!.slug, storedSummaries[i]!)
  }

  const queryKey = query.q ? matchKey(query.q) : ''
  const evaluated = allPresetsFor(signals)
    .filter((preset) => (!query.category || preset.category === query.category) && matchesPresetText(preset, queryKey))
    .map((preset) => evaluatePreset(preset, signals))
    .filter((item) => item.eligible)

  // Hydrate sample album artwork in one batched query for unmaterialized presets.
  const neededAlbums: string[] = []
  for (const item of evaluated) {
    if (!storedBySlug.has(item.preset.slug)) {
      neededAlbums.push(...item.sampleAlbumIds)
    }
  }
  const coverMap = await sampleArtworks(userId, neededAlbums)

  const toSummary = (item: EvaluatedPreset): MixSummary => {
    const existing = storedBySlug.get(item.preset.slug)
    if (existing) {
      return {
        ...existing,
        presetSlug: item.preset.slug,
        presetCategory: item.preset.category,
      }
    }
    const artworks = item.sampleAlbumIds.flatMap((id) => coverMap.get(id) ?? []).slice(0, 4)
    return {
      id: presetMixId(userId, item.preset.slug),
      name: item.preset.name,
      description: item.preset.description,
      artworks,
      trackCount: 0,
      durationMs: 0,
      generatedAt: EPOCH_ISO,
      seed: null,
      liked: false,
      custom: false,
      presetSlug: item.preset.slug,
      presetCategory: item.preset.category,
    }
  }

  const sections: MixDiscoverSection[] = []

  if (!query.category || query.category === 'daily') {
    const dailyItems = daily
      .map(({ mix }) => ({ ...mix, presetCategory: 'daily' as const }))
      .filter((mix) => !queryKey || matchKey(mix.name).includes(queryKey) || matchKey(mix.description).includes(queryKey))
    if (dailyItems.length > 0) {
      sections.push({ category: 'daily', title: 'Made for you', items: dailyItems })
    }
  }

  for (const { category, title } of DISCOVER_CATEGORIES) {
    if (category === 'daily') continue
    if (query.category && query.category !== category) continue
    const items = evaluated
      .filter((item) => item.preset.category === category)
      .sort((a, b) => b.relevance - a.relevance || a.preset.name.localeCompare(b.preset.name))
      .map(toSummary)
    if (items.length > 0) {
      sections.push({ category, title, items })
    }
  }

  const totalCount = sections.reduce((sum, section) => sum + section.items.length, 0)
  return { sections, totalCount }
}

/** Resolves a preset slug, looking up the original DB genre casing for dynamic `genre:*` slugs. */
async function resolvePresetForUser(slug: string): Promise<MixPresetDefinition | null> {
  const normalized = slug.trim().toLowerCase()
  const direct = findPresetDefinition(normalized)
  if (!direct) return null
  if (!direct.dynamicGenre) return direct
  const part = normalized.slice('genre:'.length)
  const rows = await db.execute<{ genre: string }>(sql`
    select distinct g.genre from (
      select unnest(coalesce(genres, '{}')) as genre from albums where merged_into_id is null
      union
      select unnest(coalesce(genres, '{}')) as genre from artists where merged_into_id is null
    ) g
    where length(trim(g.genre)) > 0
    limit 2000`)
  const matched = rows.find((row) => genreSlugPart(row.genre) === part)
  return matched ? dynamicGenrePreset(matched.genre) : direct
}

/** Concurrent preset builds deduplicated per `(userId, slug)`. */
const making = new Map<string, Promise<PresetMixRow>>()

function remakePreset(userId: string, preset: MixPresetDefinition, day: string): Promise<PresetMixRow> {
  const lockKey = `${userId}:${preset.slug}`
  const pending = making.get(lockKey)
  if (pending) return pending
  const run = (async () => {
    const seed = `${userId}:preset:${preset.slug}:${day}`
    let generated = await generateCustomMixTracks(userId, preset.config, { seed })
    if (generated.tracks.length < MIN_PRESET_TRACKS && preset.fallbackConfig) {
      const fallback = await generateCustomMixTracks(userId, preset.fallbackConfig, { seed: `${seed}:fallback` })
      if (fallback.tracks.length > generated.tracks.length) generated = fallback
    }
    if (generated.tracks.length === 0) {
      throw new AppError(409, 'not_playable', 'No playable songs match this mix yet')
    }
    const id = presetMixId(userId, preset.slug)
    const [row] = await db.insert(presetMixes).values({
      id,
      userId,
      slug: preset.slug,
      name: preset.name,
      category: preset.category,
      description: preset.description,
      artistIds: generated.artistIds,
      tracks: generated.storedTracks,
    }).onConflictDoUpdate({
      target: [presetMixes.userId, presetMixes.slug],
      set: {
        name: preset.name,
        category: preset.category,
        description: preset.description,
        artistIds: generated.artistIds,
        tracks: generated.storedTracks,
        generatedAt: sql`now()`,
        openedAt: sql`now()`,
      },
    }).returning()
    const [saved] = await db.execute<{ found: boolean }>(sql`
      select exists (select 1 from likes where user_id = ${userId} and entity_type = 'mix' and entity_id = ${row!.id}) as found`)
    if (saved?.found) {
      await publishChanges({ user: userId }, [{ kind: 'updated', entity: 'mix', ids: [row!.id] }])
      await invalidate({ user: userId }, [queryKeys.libraryItems()])
    }
    return row!
  })().finally(() => making.delete(lockKey))
  making.set(lockKey, run)
  return run
}

/**
 * Opens a lazy preset mix by slug (`GET /mixes/preset/:slug`), generating it once per UTC day
 * and returning its full `MixDetail` (including its recipe `config` so it can be customized).
 */
export async function openPresetMix(userId: string, slug: string): Promise<MixDetail> {
  const preset = await resolvePresetForUser(slug)
  if (!preset) throw notFound('No such mix preset', 'mix_preset_not_found')
  const day = today()
  const [stored] = await db.update(presetMixes).set({ openedAt: sql`now()` })
    .where(and(
      eq(presetMixes.userId, userId),
      eq(presetMixes.slug, preset.slug),
      sql`${presetMixes.generatedAt} >= ${`${day}T00:00:00Z`}::timestamptz`,
    ))
    .returning()
  const row = stored ?? await remakePreset(userId, preset, day)
  const detail = await mixDetailOf(userId, row)
  return { ...detail, config: preset.config }
}

/** Refreshes a stored preset mix when opened on a later UTC day, keeping its stable id. */
export async function refreshPresetMix(userId: string, row: PresetMixRow): Promise<PresetMixRow> {
  const day = today()
  if (dayOf(row.generatedAt) >= day) return row
  const preset = await resolvePresetForUser(row.slug)
  if (!preset) return row
  try {
    return await remakePreset(userId, preset, day)
  } catch (error) {
    if (error instanceof AppError && error.status === 409) return row
    throw error
  }
}

/** Deletes preset mixes unopened for `KEPT_DAYS`, sparing mixes saved to the user's library. */
export async function prunePresetMixes(): Promise<number> {
  const gone = await db.delete(presetMixes)
    .where(sql`${presetMixes.openedAt} < now() - make_interval(days => ${KEPT_DAYS})
      and not exists (
        select 1 from likes l
        where l.user_id = ${presetMixes.userId} and l.entity_type = 'mix' and l.entity_id = ${presetMixes.id}
      )`)
    .returning({ id: presetMixes.id })
  return gone.length
}

// ---------------------------------------------------------------------------
// Search integration: user mixes, preset mixes, and synthesized artist mixes
// ---------------------------------------------------------------------------

/** Strips a trailing "mix" or "radio" word so "indie folk mix" matches "indie folk" and boosts mixes. */
function stripMixSuffix(key: string): { topic: string; explicitMix: boolean } {
  const match = /^(.+?)\s+(mix|radio|mixes)$/.exec(key)
  if (match && match[1]) return { topic: match[1].trim(), explicitMix: true }
  return { topic: key, explicitMix: false }
}

function scoreTerm(topic: string, candidate: string): number {
  const key = matchKey(candidate)
  if (!topic || !key) return 0
  if (key === topic) return 1
  if (key.replaceAll(' ', '') === topic.replaceAll(' ', '')) return 0.96
  if (key.startsWith(`${topic} `)) return 0.82
  if (key.startsWith(topic)) return 0.72
  if (` ${key}`.includes(` ${topic}`)) return 0.62
  // Also match when the query names a multi-word preset with extra words (e.g. "90s rock" matching "90s").
  if (topic.length >= 3 && ` ${topic} `.includes(` ${key} `) && key.length >= 3) return 0.55
  return 0
}

function scorePresetForSearch(preset: MixPresetDefinition, topic: string, explicitMix: boolean): number {
  const baseName = preset.name.replace(/\s+mix$/i, '')
  const nameMatch = Math.max(scoreTerm(topic, preset.name), scoreTerm(topic, baseName))
  let keywordMatch = 0
  for (const kw of preset.keywords) {
    keywordMatch = Math.max(keywordMatch, scoreTerm(topic, kw))
  }
  // A direct title match ("Shoegaze Mix" for "shoegaze") always outranks an alias/keyword match ("Dreamy Mix").
  const best = Math.max(nameMatch, keywordMatch * 0.9)
  if (best <= 0) return 0
  if (explicitMix) return Math.min(0.98, 0.5 + 0.48 * best)
  if (nameMatch >= 0.96) return 0.94
  if (keywordMatch >= 0.96) return 0.88
  return Math.min(0.84, best * 0.82)
}

export type ArtistSearchCandidate = {
  artist: ArtistSummary
  /** The artist's own search score (0..1), so the synthesized artist mix always ranks below it unless "mix" was typed. */
  score: number
}

export type MixSearchResult = {
  mixes: MixSummary[]
  mixRank: { id: string; score: number }[]
}

/**
 * Finds mixes matching a search query: the user's custom and daily mixes, eligible curated and
 * dynamic genre presets, and synthesized Artist Mixes for matching artists.
 *
 * Never materializes tracks during search — unmaterialized presets and artist mixes carry
 * `presetSlug` or `seed: { type: 'artist', id }` so opening one generates it lazily.
 */
export async function searchMixesForQuery(
  userId: string,
  rawQuery: string,
  options: {
    limit: number
    offset?: number
    artistCandidates?: readonly ArtistSearchCandidate[]
    /** When true (`type=mix`), also look up matching artists directly so "radiohead" returns "Radiohead Mix". */
    findArtists?: boolean
  },
): Promise<MixSearchResult> {
  const key = matchKey(rawQuery)
  if (!key) return { mixes: [], mixRank: [] }
  const { topic, explicitMix } = stripMixSuffix(key)
  const offset = options.offset ?? 0

  const [customRows, dailyRows, storedPresetRows, signals, extraArtists] = await Promise.all([
    db.select().from(customMixes).where(eq(customMixes.userId, userId)).orderBy(desc(customMixes.createdAt)),
    db.select().from(mixes).where(eq(mixes.userId, userId)).orderBy(asc(mixes.position)),
    db.select().from(presetMixes).where(eq(presetMixes.userId, userId)),
    readLibrarySignals(userId),
    options.findArtists || (explicitMix && (!options.artistCandidates || options.artistCandidates.length === 0))
      ? db.execute<{ id: string; name: string; imageId: string | null; color: string | null; thumbhash: string | null }>(sql`
          select a.id, a.name, art.id as "imageId", art.color, art.thumbhash
          from artists a
          left join assets art on art.id = a.image_asset_id and ${servable('art')}
          where a.merged_into_id is null
            and not exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = a.id)
            and (a.name_key = ${topic} or starts_with(a.name_key, ${topic}))
          order by (a.name_key = ${topic}) desc, a.name_key, a.id
          limit 3`)
      : Promise.resolve([]),
  ])

  const storedSummaryList = await summaries(userId, [...customRows, ...dailyRows, ...storedPresetRows])
  const customSummaries = storedSummaryList.slice(0, customRows.length)
  const dailySummaries = storedSummaryList.slice(customRows.length, customRows.length + dailyRows.length)
  const presetSummaries = storedSummaryList.slice(customRows.length + dailyRows.length)
  const storedPresetBySlug = new Map<string, MixSummary>()
  for (let i = 0; i < storedPresetRows.length; i++) {
    storedPresetBySlug.set(storedPresetRows[i]!.slug, presetSummaries[i]!)
  }

  type ScoredMix = { mix: MixSummary; score: number }
  const results: ScoredMix[] = []
  const seenIds = new Set<string>()
  const push = (mix: MixSummary, score: number) => {
    if (score <= 0 || seenIds.has(mix.id)) return
    seenIds.add(mix.id)
    results.push({ mix, score })
  }

  // 1. User's own custom mixes
  for (const mix of customSummaries) {
    const match = Math.max(scoreTerm(key, mix.name), scoreTerm(topic, mix.name))
    if (match > 0) push(mix, Math.min(0.97, (explicitMix ? 0.55 + 0.42 * match : match * 0.88)))
  }

  // 2. Daily Made for you mixes
  for (let i = 0; i < dailyRows.length; i++) {
    const row = dailyRows[i]!
    const mix = dailySummaries[i]!
    const match = Math.max(scoreTerm(topic, row.label), scoreTerm(topic, mix.name))
    if (match > 0) push(mix, Math.min(0.95, explicitMix ? 0.55 + 0.4 * match : match * 0.86))
  }

  // 3. Curated + dynamic genre presets
  const matchedPresets = allPresetsFor(signals)
    .map((preset) => ({ preset, score: scorePresetForSearch(preset, topic, explicitMix) }))
    .filter((entry) => entry.score > 0)
    .map((entry) => ({ ...entry, eval: evaluatePreset(entry.preset, signals) }))
    .filter((entry) => entry.eval.eligible)
    .sort((a, b) => b.score - a.score || b.eval.relevance - a.eval.relevance || a.preset.name.localeCompare(b.preset.name))
    .slice(0, Math.max(options.limit + offset, 12))

  const presetAlbumIds = matchedPresets.flatMap((entry) => (storedPresetBySlug.has(entry.preset.slug) ? [] : entry.eval.sampleAlbumIds))
  const coverMap = await sampleArtworks(userId, presetAlbumIds)

  for (const entry of matchedPresets) {
    const existing = storedPresetBySlug.get(entry.preset.slug)
    const mix: MixSummary = existing
      ? { ...existing, presetSlug: entry.preset.slug, presetCategory: entry.preset.category }
      : {
          id: presetMixId(userId, entry.preset.slug),
          name: entry.preset.name,
          description: entry.preset.description,
          artworks: entry.eval.sampleAlbumIds.flatMap((id) => coverMap.get(id) ?? []).slice(0, 4),
          trackCount: 0,
          durationMs: 0,
          generatedAt: EPOCH_ISO,
          seed: null,
          liked: false,
          custom: false,
          presetSlug: entry.preset.slug,
          presetCategory: entry.preset.category,
        }
    push(mix, entry.score)
  }

  // 4. Synthesized Artist Mix for top matching artist(s)
  const artistList: ArtistSearchCandidate[] = []
  const seenArtists = new Set<string>()
  for (const candidate of options.artistCandidates ?? []) {
    if (candidate.artist.blocked || seenArtists.has(candidate.artist.id)) continue
    seenArtists.add(candidate.artist.id)
    artistList.push(candidate)
    if (artistList.length >= (options.findArtists ? 3 : 1)) break
  }
  for (const row of extraArtists) {
    if (seenArtists.has(row.id)) continue
    seenArtists.add(row.id)
    const artistMatch = scoreTerm(topic, row.name)
    if (artistMatch <= 0) continue
    artistList.push({
      artist: {
        id: row.id,
        mbid: null,
        name: row.name,
        image: row.imageId ? { id: row.imageId, color: row.color, thumbhash: row.thumbhash } : null,
        inLibrary: true,
        blocked: false,
      },
      score: artistMatch * 0.9,
    })
  }

  if (artistList.length > 0) {
    const artistIds = artistList.map((entry) => entry.artist.id)
    const [existingSimilar, artistCovers] = await Promise.all([
      db.select().from(similarMixes).where(and(
        eq(similarMixes.userId, userId),
        eq(similarMixes.seedType, 'artist'),
        sql`${similarMixes.seedId} = any(${uuidArray(artistIds)})`,
      )),
      db.execute<{ artistId: string; id: string; color: string | null; thumbhash: string | null }>(sql`
        select distinct on (al.primary_artist_id) al.primary_artist_id as "artistId", art.id, art.color, art.thumbhash
        from albums al
        join assets art on art.id = al.artwork_asset_id and ${servable('art')}
        where al.merged_into_id is null
          and al.primary_artist_id = any(${uuidArray(artistIds)})
        order by al.primary_artist_id, al.year desc nulls last, al.id`),
    ])
    const existingSimilarSummaries = existingSimilar.length > 0 ? await summaries(userId, existingSimilar) : []
    const similarByArtist = new Map<string, MixSummary>()
    for (let i = 0; i < existingSimilar.length; i++) {
      similarByArtist.set(existingSimilar[i]!.seedId, existingSimilarSummaries[i]!)
    }
    const albumArtByArtist = new Map<string, Artwork>(artistCovers.map(({ artistId, ...art }) => [artistId, art]))

    for (const { artist, score } of artistList) {
      const nameMatch = scoreTerm(topic, artist.name)
      // Only synthesize an artist mix when the query actually names this artist cleanly.
      if (nameMatch < 0.65) continue
      // Strictly below the artist's own score unless the user explicitly asked for "<artist> mix".
      const mixScore = explicitMix
        ? Math.min(0.97, 0.55 + 0.42 * nameMatch)
        : Math.min(score - 0.05, Math.max(0.35, score * 0.72))
      if (mixScore <= 0) continue
      const existing = similarByArtist.get(artist.id)
      const fallbackArt = albumArtByArtist.get(artist.id) ?? artist.image
      const mix: MixSummary = existing
        ? { ...existing, name: `${artist.name} Mix` }
        : {
            id: artistSearchMixId(userId, artist.id),
            name: `${artist.name} Mix`,
            description: `Songs by ${artist.name} and artists like them`,
            artworks: fallbackArt ? [fallbackArt] : [],
            trackCount: 0,
            durationMs: 0,
            generatedAt: EPOCH_ISO,
            seed: { type: 'artist', id: artist.id },
            liked: false,
            custom: false,
          }
      push(mix, mixScore)
    }
  }

  results.sort((a, b) => b.score - a.score || a.mix.name.localeCompare(b.mix.name))
  const page = results.slice(offset, offset + options.limit)
  return {
    mixes: page.map((entry) => entry.mix),
    mixRank: page.map((entry) => ({ id: entry.mix.id, score: Math.max(0, Math.min(1, entry.score)) })),
  }
}
