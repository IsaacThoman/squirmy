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
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { customMixes, homePicks, mixes, presetMixes, similarMixes } from '../../database/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import { matchKey } from '../../lib/text.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { blockedArtistIds } from '../catalog/blocked.js'
import { placeholderArtist, playArtist, tastePlay, uuidArray } from '../catalog/sql.js'
import { servable } from '../catalog/summaries.js'
import { sonicPoints } from '../sonic/index.js'
import { generateCustomMixTracks } from './custom-mixes.js'
import { mixDetailOf, seededRandom, smoothOrder, summaries, type MixTrack, type PresetMixRow } from './mix-shared.js'
import { listMixes } from './mixes.js'
import {
  artistSearchMixId,
  CURATED_GENRE_SLUGS,
  CURATED_PRESETS,
  DISCOVER_CATEGORIES,
  dynamicGenrePreset,
  findGenrePresetForName,
  findPresetDefinition,
  genreSlugPart,
  presetMixId,
  type Daypart,
  type MixPresetDefinition,
} from './preset-catalog.js'
import { isRequester } from './ranking.js'
import { createDistinctGenreCache } from './search-genres.js'

/** Target track floor before a preset backfills from its fallback recipe. */
const MIN_PRESET_TRACKS = 20
/** Presets unopened for this many days are pruned unless saved. */
const KEPT_DAYS = 30
/** Maximum dynamic server genres appended past the curated genre presets. */
const MAX_DYNAMIC_GENRES = 60
/** Maximum pre-materialized Made for you presets selected per day. */
const MADE_FOR_YOU_LIMIT = 8
/** Minimum completed taste plays in 90 days before generating Made for you mixes. */
const MIN_MADE_FOR_YOU_PLAYS = 6
/** Listening window and decay used when ranking personal genres for Made for you. */
const MADE_FOR_YOU_DAYS = 90
const MADE_FOR_YOU_DECAY_DAYS = 30
const EPOCH_ISO = new Date(0).toISOString()

const today = () => new Date().toISOString().slice(0, 10)
const dayOf = (at: Date) => at.toISOString().slice(0, 10)

/** Sample albums kept per genre/decade/sonic bucket so per-user blocked-artist filtering preserves 4 covers. */
const SAMPLE_ALBUMS_PER_BUCKET = 12
const DEFAULT_CATALOG_SIGNALS_TTL_MS = 60_000

type SampleAlbum = {
  id: string
  artistIds: string[]
}

type CatalogGenreStat = {
  genre: string
  lower: string
  albumCount: number
  sampleAlbums: SampleAlbum[]
}

type CatalogDecadeStat = {
  decade: number
  albumCount: number
  sampleAlbums: SampleAlbum[]
}

type CatalogSignals = {
  totalTracks: number
  analyzedTracks: number
  lowEnergyTracks: number
  highEnergyTracks: number
  danceableTracks: number
  losslessTracks: number
  recentAdditions: number
  shortTracks: number
  longTracks: number
  genres: CatalogGenreStat[]
  decades: CatalogDecadeStat[]
  lowEnergyAlbums: SampleAlbum[]
  highEnergyAlbums: SampleAlbum[]
  danceableAlbums: SampleAlbum[]
  losslessAlbums: SampleAlbum[]
  recentAddedAlbums: SampleAlbum[]
  shortAlbums: SampleAlbum[]
  longAlbums: SampleAlbum[]
}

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
  lowEnergyAlbumIds: string[]
  highEnergyAlbumIds: string[]
  danceableAlbumIds: string[]
  losslessAlbumIds: string[]
  recentAddedAlbumIds: string[]
  shortAlbumIds: string[]
  longAlbumIds: string[]
  likedAlbumIds: string[]
  playedAlbumIds: string[]
}

let catalogSignalsTtlOverrideMs: number | null = null
const catalogSignalsCache = new Map<boolean, { value: CatalogSignals; expiresAt: number }>()
const catalogSignalsInFlight = new Map<boolean, Promise<CatalogSignals>>()

function catalogSignalsTtlMs(): number {
  if (catalogSignalsTtlOverrideMs !== null) return catalogSignalsTtlOverrideMs
  return process.env.NODE_ENV === 'test' ? 0 : DEFAULT_CATALOG_SIGNALS_TTL_MS
}

async function loadDistinctSearchGenres(): Promise<string[]> {
  const rows = await db.execute<{ genre: string }>(sql`
    select distinct trim(genre) as genre from (
      select unnest(coalesce(genres, '{}')) as genre from albums where merged_into_id is null
      union all
      select unnest(coalesce(genres, '{}')) as genre from artists where merged_into_id is null
    ) g
    where length(trim(genre)) > 0`)
  return rows.map((row) => row.genre)
}

const distinctSearchGenres = createDistinctGenreCache({
  load: loadDistinctSearchGenres,
  ttlMs: catalogSignalsTtlMs,
})

/** Drops cached server-wide preset catalog signals (used by tests). */
export function clearPresetSignalsCache(): void {
  catalogSignalsCache.clear()
  catalogSignalsInFlight.clear()
  distinctSearchGenres.clear()
}

/** Overrides the server-wide preset signals cache TTL in ms (null restores the environment default). */
export function setPresetSignalsCacheTtlMs(ms: number | null): void {
  catalogSignalsTtlOverrideMs = ms
  if (ms === 0) clearPresetSignalsCache()
}

function getCachedCatalogSignals(requester: boolean): CatalogSignals | null {
  const ttl = catalogSignalsTtlMs()
  if (ttl <= 0) return null
  const hit = catalogSignalsCache.get(requester)
  if (hit && hit.expiresAt > Date.now()) return hit.value
  return null
}

/** Loads the server-wide catalog portion of preset signals (no per-user filters or scans). */
async function loadCatalogSignals(requester: boolean): Promise<CatalogSignals> {
  const ownedAlbumProbe = sql`coalesce((select true from media_files f where f.album_id = al.id and (f.missing_since is null or f.remote) limit 1), false)`

  const genreQuery = requester
    ? sql`
        select min(g.genre) as genre,
          count(distinct al.id)::int as "albumCount",
          (array_agg(distinct al.id))[1:${SAMPLE_ALBUMS_PER_BUCKET}] as "sampleAlbumIds"
        from albums al
        left join artists ar on ar.id = al.primary_artist_id
        cross join lateral unnest(coalesce(al.genres, '{}') || coalesce(ar.genres, '{}')) g(genre)
        where al.merged_into_id is null
          and (al.primary_artist_id is not null or ${ownedAlbumProbe})
          and length(trim(g.genre)) > 0
        group by lower(trim(g.genre))
        order by count(distinct al.id) desc, lower(trim(g.genre))
        limit 250`
    : sql`
        with owned_albums as materialized (
          select distinct f.album_id as id
          from media_files f
          where f.album_id is not null and (f.missing_since is null or f.remote)
        )
        select min(g.genre) as genre,
          count(distinct al.id)::int as "albumCount",
          (array_agg(distinct al.id))[1:${SAMPLE_ALBUMS_PER_BUCKET}] as "sampleAlbumIds"
        from owned_albums oa
        join albums al on al.id = oa.id and al.merged_into_id is null
        left join artists ar on ar.id = al.primary_artist_id
        cross join lateral unnest(coalesce(al.genres, '{}') || coalesce(ar.genres, '{}')) g(genre)
        where length(trim(g.genre)) > 0
        group by lower(trim(g.genre))
        order by count(distinct al.id) desc, lower(trim(g.genre))
        limit 250`

  const decadeQuery = requester
    ? sql`
        select (floor(al.year / 10.0) * 10)::int as decade,
          count(*)::int as "albumCount",
          (array_agg(al.id order by al.created_at desc))[1:${SAMPLE_ALBUMS_PER_BUCKET}] as "sampleAlbumIds"
        from albums al
        where al.merged_into_id is null
          and al.year between 1950 and 2029
          and (al.primary_artist_id is not null or ${ownedAlbumProbe})
        group by 1
        order by 1 desc`
    : sql`
        with owned_albums as materialized (
          select distinct f.album_id as id
          from media_files f
          where f.album_id is not null and (f.missing_since is null or f.remote)
        )
        select (floor(al.year / 10.0) * 10)::int as decade,
          count(*)::int as "albumCount",
          (array_agg(al.id order by al.created_at desc))[1:${SAMPLE_ALBUMS_PER_BUCKET}] as "sampleAlbumIds"
        from owned_albums oa
        join albums al on al.id = oa.id and al.merged_into_id is null
        where al.year between 1950 and 2029
        group by 1
        order by 1 desc`

  const [
    genreRows,
    decadeRows,
    countsRow,
    lowEnergyRows,
    highEnergyRows,
    danceableRows,
    losslessRows,
    recentAddedRows,
    shortRows,
    longRows,
  ] = await Promise.all([
    db.execute<{ genre: string; albumCount: number; sampleAlbumIds: string[] }>(genreQuery),
    db.execute<{ decade: number; albumCount: number; sampleAlbumIds: string[] }>(decadeQuery),
    // Single-pass FILTER aggregates over `media_files` and `sonic_analyses` (no per-column sorts).
    db.execute<{
      totalTracks: number
      analyzedTracks: number
      lowEnergyTracks: number
      highEnergyTracks: number
      danceableTracks: number
      losslessTracks: number
      recentAdditions: number
      shortTracks: number
      longTracks: number
    }>(sql`
      select
        mf."totalTracks", mf."losslessTracks", mf."recentAdditions", mf."shortTracks", mf."longTracks",
        sa."analyzedTracks", sa."lowEnergyTracks", sa."highEnergyTracks", sa."danceableTracks"
      from (
        select
          count(*)::int as "totalTracks",
          count(*) filter (where f.lossless)::int as "losslessTracks",
          count(*) filter (where f.added_at > now() - interval '90 days')::int as "recentAdditions",
          count(*) filter (where f.duration_ms > 0 and f.duration_ms <= 185000)::int as "shortTracks",
          count(*) filter (where f.duration_ms >= 360000)::int as "longTracks"
        from media_files f
        where f.recording_id is not null and (f.missing_since is null or f.remote)
      ) mf,
      (
        select
          count(*) filter (where energy is not null and version is not null and error is null)::int as "analyzedTracks",
          count(*) filter (where energy is not null and energy <= 0.5 and version is not null and error is null)::int as "lowEnergyTracks",
          count(*) filter (where energy is not null and energy >= 0.65 and version is not null and error is null)::int as "highEnergyTracks",
          count(*) filter (where danceability is not null and danceability >= 0.55 and version is not null and error is null)::int as "danceableTracks"
        from sonic_analyses
      ) sa`),
    db.execute<{ id: string }>(sql`
      select distinct f.album_id as id
      from sonic_analyses s join media_files f on f.id = s.file_id
      where s.version is not null and s.error is null and s.energy is not null and s.energy <= 0.52
        and f.album_id is not null and (f.missing_since is null or f.remote)
      limit ${SAMPLE_ALBUMS_PER_BUCKET}`),
    db.execute<{ id: string }>(sql`
      select distinct f.album_id as id
      from sonic_analyses s join media_files f on f.id = s.file_id
      where s.version is not null and s.error is null and s.energy is not null and s.energy >= 0.62
        and f.album_id is not null and (f.missing_since is null or f.remote)
      limit ${SAMPLE_ALBUMS_PER_BUCKET}`),
    db.execute<{ id: string }>(sql`
      select distinct f.album_id as id
      from sonic_analyses s join media_files f on f.id = s.file_id
      where s.version is not null and s.error is null and s.danceability is not null and s.danceability >= 0.55
        and f.album_id is not null and (f.missing_since is null or f.remote)
      limit ${SAMPLE_ALBUMS_PER_BUCKET}`),
    db.execute<{ id: string }>(sql`
      select distinct f.album_id as id from media_files f
      where f.lossless and f.album_id is not null and (f.missing_since is null or f.remote)
      limit ${SAMPLE_ALBUMS_PER_BUCKET}`),
    db.execute<{ id: string }>(sql`
      select f.album_id as id from media_files f
      where f.album_id is not null and (f.missing_since is null or f.remote)
        and f.added_at > now() - interval '90 days'
      group by f.album_id order by max(f.added_at) desc
      limit ${SAMPLE_ALBUMS_PER_BUCKET}`),
    db.execute<{ id: string }>(sql`
      select distinct f.album_id as id from media_files f
      where f.duration_ms > 0 and f.duration_ms <= 185000 and f.album_id is not null and (f.missing_since is null or f.remote)
      limit ${SAMPLE_ALBUMS_PER_BUCKET}`),
    db.execute<{ id: string }>(sql`
      select distinct f.album_id as id from media_files f
      where f.duration_ms >= 360000 and f.album_id is not null and (f.missing_since is null or f.remote)
      limit ${SAMPLE_ALBUMS_PER_BUCKET}`),
  ])

  const allSampleIds = [...new Set([
    ...genreRows.flatMap((row) => row.sampleAlbumIds ?? []),
    ...decadeRows.flatMap((row) => row.sampleAlbumIds ?? []),
    ...lowEnergyRows.map((row) => row.id),
    ...highEnergyRows.map((row) => row.id),
    ...danceableRows.map((row) => row.id),
    ...losslessRows.map((row) => row.id),
    ...recentAddedRows.map((row) => row.id),
    ...shortRows.map((row) => row.id),
    ...longRows.map((row) => row.id),
  ])]

  const artistRows = allSampleIds.length > 0
    ? await db.execute<{ id: string; artistIds: string[] }>(sql`
        select al.id,
          array_remove(
            array[al.primary_artist_id::text] || array(select aa.artist_id::text from album_artists aa where aa.album_id = al.id),
            null
          ) as "artistIds"
        from albums al
        where al.id = any(${uuidArray(allSampleIds)})`)
    : []
  const artistsByAlbum = new Map(artistRows.map((row) => [row.id, [...new Set(row.artistIds ?? [])]]))
  const toSample = (id: string): SampleAlbum => ({ id, artistIds: artistsByAlbum.get(id) ?? [] })

  const counts = countsRow[0] ?? {
    totalTracks: 0, analyzedTracks: 0, lowEnergyTracks: 0, highEnergyTracks: 0, danceableTracks: 0,
    losslessTracks: 0, recentAdditions: 0, shortTracks: 0, longTracks: 0,
  }

  return {
    ...counts,
    genres: genreRows.map((row) => ({
      genre: row.genre.trim(),
      lower: row.genre.trim().toLowerCase(),
      albumCount: row.albumCount,
      sampleAlbums: (row.sampleAlbumIds ?? []).map(toSample),
    })),
    decades: decadeRows.map((row) => ({
      decade: row.decade,
      albumCount: row.albumCount,
      sampleAlbums: (row.sampleAlbumIds ?? []).map(toSample),
    })),
    lowEnergyAlbums: lowEnergyRows.map((row) => toSample(row.id)),
    highEnergyAlbums: highEnergyRows.map((row) => toSample(row.id)),
    danceableAlbums: danceableRows.map((row) => toSample(row.id)),
    losslessAlbums: losslessRows.map((row) => toSample(row.id)),
    recentAddedAlbums: recentAddedRows.map((row) => toSample(row.id)),
    shortAlbums: shortRows.map((row) => toSample(row.id)),
    longAlbums: longRows.map((row) => toSample(row.id)),
  }
}

async function getCatalogSignals(requester: boolean): Promise<CatalogSignals> {
  const ttl = catalogSignalsTtlMs()
  if (ttl <= 0) return loadCatalogSignals(requester)
  const hit = catalogSignalsCache.get(requester)
  if (hit && hit.expiresAt > Date.now()) return hit.value
  const pending = catalogSignalsInFlight.get(requester)
  if (pending) return pending
  const run = loadCatalogSignals(requester)
    .then((value) => {
      const currentTtl = catalogSignalsTtlMs()
      if (currentTtl > 0) {
        catalogSignalsCache.set(requester, { value, expiresAt: Date.now() + currentTtl })
      }
      return value
    })
    .finally(() => {
      catalogSignalsInFlight.delete(requester)
    })
  catalogSignalsInFlight.set(requester, run)
  return run
}

/** Applies per-user blocked-artist filtering and user listening slices onto cached catalog signals. */
function buildLibrarySignals(
  catalog: CatalogSignals,
  requester: boolean,
  blockedArtists: ReadonlySet<string>,
  playedGenreRows: readonly { genre: string; plays: number }[],
  userCounts: { likedTracks: number; playCount: number },
  userAlbums: { likedAlbumIds: string[]; playedAlbumIds: string[] } = { likedAlbumIds: [], playedAlbumIds: [] },
): LibrarySignals {
  const isUnblocked = (album: SampleAlbum) =>
    blockedArtists.size === 0 || !album.artistIds.some((id) => blockedArtists.has(id))
  const pickAlbums = (list: readonly SampleAlbum[]) => list.filter(isUnblocked).slice(0, 4).map((album) => album.id)

  const genres: GenreStat[] = []
  for (const stat of catalog.genres) {
    const visible = stat.sampleAlbums.filter(isUnblocked)
    const albumCount = blockedArtists.size > 0 && stat.albumCount <= stat.sampleAlbums.length
      ? visible.length
      : stat.albumCount
    if (albumCount <= 0) continue
    genres.push({
      genre: stat.genre,
      lower: stat.lower,
      albumCount,
      sampleAlbumIds: visible.slice(0, 4).map((album) => album.id),
    })
  }

  const decades: DecadeStat[] = []
  for (const stat of catalog.decades) {
    const visible = stat.sampleAlbums.filter(isUnblocked)
    const albumCount = blockedArtists.size > 0 && stat.albumCount <= stat.sampleAlbums.length
      ? visible.length
      : stat.albumCount
    if (albumCount <= 0) continue
    decades.push({
      decade: stat.decade,
      albumCount,
      sampleAlbumIds: visible.slice(0, 4).map((album) => album.id),
    })
  }

  return {
    requester,
    totalTracks: catalog.totalTracks,
    analyzedTracks: catalog.analyzedTracks,
    lowEnergyTracks: catalog.lowEnergyTracks,
    highEnergyTracks: catalog.highEnergyTracks,
    danceableTracks: catalog.danceableTracks,
    losslessTracks: catalog.losslessTracks,
    likedTracks: userCounts.likedTracks,
    playCount: userCounts.playCount,
    recentAdditions: catalog.recentAdditions,
    shortTracks: catalog.shortTracks,
    longTracks: catalog.longTracks,
    genres,
    playedGenres: new Map(playedGenreRows.map((row) => [row.genre, row.plays])),
    decades,
    lowEnergyAlbumIds: pickAlbums(catalog.lowEnergyAlbums),
    highEnergyAlbumIds: pickAlbums(catalog.highEnergyAlbums),
    danceableAlbumIds: pickAlbums(catalog.danceableAlbums),
    losslessAlbumIds: pickAlbums(catalog.losslessAlbums),
    recentAddedAlbumIds: pickAlbums(catalog.recentAddedAlbums),
    shortAlbumIds: pickAlbums(catalog.shortAlbums),
    longAlbumIds: pickAlbums(catalog.longAlbums),
    likedAlbumIds: userAlbums.likedAlbumIds,
    playedAlbumIds: userAlbums.playedAlbumIds,
  }
}

async function readUserPlayedGenres(userId: string): Promise<{ genre: string; plays: number }[]> {
  return db.execute<{ genre: string; plays: number }>(sql`
    with album_plays as (
      select p.album_id, count(*)::int as plays
      from plays p
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - interval '180 days'
        and p.album_id is not null
      group by p.album_id
    )
    select lower(trim(g.genre)) as genre, sum(ap.plays)::int as plays
    from album_plays ap
    join albums al on al.id = ap.album_id
    cross join unnest(coalesce(al.genres, '{}')) g(genre)
    group by 1`)
}

async function readUserCounts(userId: string): Promise<{ likedTracks: number; playCount: number }> {
  const [row] = await db.execute<{ likedTracks: number; playCount: number }>(sql`
    select
      (select count(*)::int from likes where user_id = ${userId} and entity_type = 'recording') as "likedTracks",
      (select count(*)::int from plays where user_id = ${userId} and ${tastePlay('plays')}) as "playCount"`)
  return row ?? { likedTracks: 0, playCount: 0 }
}

async function readUserDiscoveryAlbums(userId: string): Promise<{ likedAlbumIds: string[]; playedAlbumIds: string[] }> {
  const [likedRows, playedRows] = await Promise.all([
    db.execute<{ id: string }>(sql`
      select distinct coalesce(f.album_id, r.album_hint_id) as id
      from likes l
      join recordings r on r.id = l.entity_id and r.merged_into_id is null
      left join lateral (
        select mf.album_id from media_files mf
        where mf.recording_id = r.id and mf.album_id is not null and (mf.missing_since is null or mf.remote)
        limit 1
      ) f on true
      where l.user_id = ${userId} and l.entity_type = 'recording'
        and coalesce(f.album_id, r.album_hint_id) is not null
      limit 8`),
    db.execute<{ id: string }>(sql`
      select p.album_id as id
      from plays p
      where p.user_id = ${userId} and ${tastePlay('p')} and p.album_id is not null
      group by p.album_id
      order by count(*) desc, max(p.started_at) desc
      limit 8`),
  ])
  return {
    likedAlbumIds: likedRows.map((row) => row.id),
    playedAlbumIds: playedRows.map((row) => row.id),
  }
}

/** Reads server-wide catalog signals (cached for 60s outside tests) plus lightweight per-user slices. */
async function readLibrarySignals(userId: string, knownRequester?: boolean): Promise<LibrarySignals> {
  const requester = knownRequester ?? await isRequester(userId)
  const [catalog, blockedList, playedGenreRows, userCounts, userAlbums] = await Promise.all([
    getCatalogSignals(requester),
    blockedArtistIds(userId),
    readUserPlayedGenres(userId),
    readUserCounts(userId),
    readUserDiscoveryAlbums(userId),
  ])
  return buildLibrarySignals(catalog, requester, new Set(blockedList), playedGenreRows, userCounts, userAlbums)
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
        return { preset, eligible: signals.losslessTracks > 0, relevance: signals.losslessTracks, sampleAlbumIds: signals.losslessAlbumIds }
      case 'discovery:liked-essentials':
        return { preset, eligible: signals.likedTracks > 0, relevance: signals.likedTracks * 2, sampleAlbumIds: signals.likedAlbumIds }
      case 'discovery:forgotten-favorites':
      case 'discovery:recent-favorites':
      case 'discovery:deep-cuts':
        return { preset, eligible: signals.playCount > 0, relevance: signals.playCount, sampleAlbumIds: signals.playedAlbumIds }
      case 'discovery:new-on-server':
        return { preset, eligible: signals.recentAdditions > 0, relevance: signals.recentAdditions, sampleAlbumIds: signals.recentAddedAlbumIds }
      case 'discovery:short-and-sweet':
        return { preset, eligible: signals.shortTracks > 0 || signals.requester, relevance: signals.shortTracks, sampleAlbumIds: signals.shortAlbumIds }
      case 'discovery:long-journeys':
        return { preset, eligible: signals.longTracks > 0 || signals.requester, relevance: signals.longTracks, sampleAlbumIds: signals.longAlbumIds }
      default:
        return { preset, eligible: hasMusic, relevance: signals.totalTracks, sampleAlbumIds: [] }
    }
  }

  // Mood & Activity presets: match genres, sonic analysis, or general library availability.
  // Never invent unrelated recent-upload cover art when no matching genre/sonic albums exist.
  const genreMatch = matchingGenreStats(preset.genres, signals)
  const sonicReady = signals.analyzedTracks >= 5
  let sonicHits = 0
  let sonicAlbums: string[] = []
  if (sonicReady && preset.sonic) {
    if (preset.sonic.energyMax !== undefined && preset.sonic.energyMax <= 0.55) {
      sonicHits = signals.lowEnergyTracks
      sonicAlbums = signals.lowEnergyAlbumIds
    } else if (preset.sonic.energyMin !== undefined && preset.sonic.energyMin >= 0.6) {
      sonicHits = signals.highEnergyTracks
      sonicAlbums = signals.highEnergyAlbumIds
    } else if (preset.sonic.danceabilityMin !== undefined) {
      sonicHits = signals.danceableTracks
      sonicAlbums = signals.danceableAlbumIds
    } else {
      sonicHits = signals.analyzedTracks
    }
  }
  const eligible = genreMatch.count > 0 || sonicHits > 0 || signals.totalTracks >= 6 || signals.requester
  const relevance = genreMatch.plays * 3 + genreMatch.count * 2 + (sonicHits > 0 ? 4 : 0)
  const sampleAlbumIds = genreMatch.albums.length > 0 ? genreMatch.albums : sonicAlbums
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
    with blocked as materialized (
      select artist_id from blocked_artists where user_id = ${userId}
    )
    select al.id as "albumId", art.id, art.color, art.thumbhash
    from albums al
    join assets art on art.id = al.artwork_asset_id and ${servable('art')}
    where al.id = any(${uuidArray(unique)})
      and (al.primary_artist_id is null or al.primary_artist_id not in (select artist_id from blocked))
      and not exists (select 1 from album_artists aa where aa.album_id = al.id and aa.artist_id in (select artist_id from blocked))`)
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
    !query.category || query.category === 'daily' ? madeForYouMixes(userId) : Promise.resolve([]),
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
  const cached = getCachedCatalogSignals(true) ?? getCachedCatalogSignals(false)
  if (cached) {
    const hit = cached.genres.find((row) => genreSlugPart(row.genre) === part)
    if (hit) return dynamicGenrePreset(hit.genre)
  }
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

function leadArtistIds(tracks: readonly { artists: readonly { id: string }[] }[], max = 6): string[] {
  const counts = new Map<string, number>()
  for (const track of tracks) {
    const id = track.artists[0]?.id
    if (!id) continue
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([id]) => id)
}

/** Concurrent preset builds deduplicated per `(userId, slug)`. */
const making = new Map<string, Promise<PresetMixRow>>()
/** Caps background stale-while-revalidate preset refreshes so bursts cannot saturate the DB pool. */
const MAX_BACKGROUND_REFRESHES = 2
const activeRefreshes = new Set<Promise<void>>()
const queuedRefreshes = new Map<string, () => Promise<unknown>>()

function isShutdownError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.message === 'The database is closed') return true
  const code = (error as { code?: unknown }).code
  if (code === 'CONNECTION_ENDED' || code === 'CONNECTION_CLOSED' || code === 'CONNECTION_DESTROYED' || code === '57P01' || code === '57P02' || code === '57P03') {
    return true
  }
  return 'cause' in error && error.cause !== error ? isShutdownError(error.cause) : false
}

function handleRefreshError(slug: string, error: unknown): void {
  if (error instanceof AppError && error.status === 409) return
  if (isShutdownError(error)) {
    queuedRefreshes.clear()
    return
  }
  if (getConfig().LOG_LEVEL !== 'silent') {
    console.warn(`[radio] background preset mix refresh failed (${slug})`, error)
  }
}

function drainRefreshQueue(): void {
  while (activeRefreshes.size < MAX_BACKGROUND_REFRESHES && queuedRefreshes.size > 0) {
    const next = queuedRefreshes.entries().next().value
    if (!next) break
    const [lockKey, run] = next
    queuedRefreshes.delete(lockKey)
    if (making.has(lockKey)) continue
    let promise: Promise<unknown>
    try {
      promise = run()
    } catch (error) {
      handleRefreshError(lockKey, error)
      continue
    }
    const task = promise
      .then(() => {})
      .catch((error: unknown) => handleRefreshError(lockKey, error))
      .finally(() => {
        activeRefreshes.delete(task)
        drainRefreshQueue()
      })
    activeRefreshes.add(task)
  }
}

function schedulePresetRefresh(userId: string, preset: MixPresetDefinition, day: string): void {
  const lockKey = `${userId}:${preset.slug}`
  if (making.has(lockKey) || queuedRefreshes.has(lockKey)) return
  queuedRefreshes.set(lockKey, () => remakePreset(userId, preset, day, {
    externalBudgetMs: 700,
    announce: true,
    invalidateRoute: true,
  }))
  drainRefreshQueue()
}

/** Waits for all in-flight and queued background preset refreshes to settle (used by tests and shutdown). */
export async function drainPresetMixRefreshes(): Promise<void> {
  while (activeRefreshes.size > 0 || queuedRefreshes.size > 0) {
    if (activeRefreshes.size === 0) drainRefreshQueue()
    await Promise.allSettled([...activeRefreshes])
  }
}

function remakePreset(
  userId: string,
  preset: MixPresetDefinition,
  day: string,
  options: { externalBudgetMs?: number; announce?: boolean; invalidateRoute?: boolean } = {},
): Promise<PresetMixRow> {
  const lockKey = `${userId}:${preset.slug}`
  queuedRefreshes.delete(lockKey)
  const pending = making.get(lockKey)
  if (pending) return pending
  const externalBudgetMs = options.externalBudgetMs ?? 700
  const announce = options.announce ?? true
  const invalidateRoute = options.invalidateRoute ?? false
  const run = (async () => {
    const seed = `${userId}:preset:${preset.slug}:${day}`
    const primary = await generateCustomMixTracks(userId, preset.config, {
      seed,
      sonicMode: preset.sonic ? 'soft' : 'strict',
      calibrateSonic: Boolean(preset.sonic),
      topicGenres: preset.genres,
      tasteAnchor: true,
      excludeNonSongs: true,
      allowInstrumental: preset.allowInstrumental,
      externalBudgetMs,
    })

    let tracks = primary.tracks
    let artistIds = primary.artistIds
    let storedTracks: MixTrack[] = primary.storedTracks

    const targetFloor = Math.min(MIN_PRESET_TRACKS, preset.config.trackCount)
    if (tracks.length < targetFloor && preset.fallbackConfig) {
      // Backfill remaining slots without repeating slow external calls.
      const existingIds = new Set(tracks.map((track) => track.id))
      const backfill = await generateCustomMixTracks(userId, preset.fallbackConfig, {
        seed: `${seed}:fallback`,
        sonicMode: 'strict',
        topicGenres: preset.genres,
        tasteAnchor: true,
        excludeNonSongs: true,
        allowInstrumental: preset.allowInstrumental,
        externalBudgetMs: 0,
        excludeTrackIds: existingIds,
      })
      if (backfill.tracks.length > 0) {
        const artistCounts = new Map<string, number>()
        const albumCounts = new Map<string, number>()
        for (const track of tracks) {
          const artist = track.artists[0]?.id ?? track.artistCredit
          artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + 1)
          if (track.album?.id) albumCounts.set(track.album.id, (albumCounts.get(track.album.id) ?? 0) + 1)
        }
        const merged = [...tracks]
        for (const track of backfill.tracks) {
          if (merged.length >= preset.config.trackCount) break
          if (existingIds.has(track.id)) continue
          const artist = track.artists[0]?.id ?? track.artistCredit
          if ((artistCounts.get(artist) ?? 0) >= preset.fallbackConfig.maxPerArtist) continue
          if (track.album?.id && (albumCounts.get(track.album.id) ?? 0) >= preset.fallbackConfig.maxPerAlbum) continue
          existingIds.add(track.id)
          artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + 1)
          if (track.album?.id) albumCounts.set(track.album.id, (albumCounts.get(track.album.id) ?? 0) + 1)
          merged.push(track)
        }
        if (merged.length > tracks.length) {
          tracks = preset.config.order === 'flow'
            ? smoothOrder(merged, new Set(), await sonicPoints(merged.map((track) => track.id)))
            : merged
          artistIds = leadArtistIds(tracks)
          storedTracks = tracks.map((track) => ({ id: track.id, albumId: track.album?.id ?? null, durationMs: track.durationMs }))
        }
      }
    }

    if (tracks.length === 0) {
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
      artistIds,
      tracks: storedTracks,
    }).onConflictDoUpdate({
      target: [presetMixes.userId, presetMixes.slug],
      set: {
        name: preset.name,
        category: preset.category,
        description: preset.description,
        artistIds,
        tracks: storedTracks,
        generatedAt: sql`now()`,
        openedAt: sql`now()`,
      },
    }).returning()
    if (announce) {
      const [saved] = await db.execute<{ found: boolean }>(sql`
        select exists (select 1 from likes where user_id = ${userId} and entity_type = 'mix' and entity_id = ${row!.id}) as found`)
      if (saved?.found) {
        await publishChanges({ user: userId }, [{ kind: 'updated', entity: 'mix', ids: [row!.id] }])
        await invalidate({ user: userId }, [
          queryKeys.libraryItems(),
          ...(invalidateRoute ? [queryKeys.presetMix(row!.slug)] : []),
        ])
      } else if (invalidateRoute) {
        await invalidate({ user: userId }, [queryKeys.mix(row!.id), queryKeys.presetMix(row!.slug)])
      }
    }
    return row!
  })().finally(() => making.delete(lockKey))
  making.set(lockKey, run)
  return run
}

/**
 * Opens a lazy preset mix by slug (`GET /mixes/preset/:slug`), generating it once per UTC day
 * and returning its full `MixDetail` (including its recipe `config` so it can be customized).
 * Existing mixes from a previous UTC day that still have playable tracks return immediately
 * while refreshing in the background (stale-while-revalidate).
 */
export async function openPresetMix(userId: string, slug: string): Promise<MixDetail> {
  const preset = await resolvePresetForUser(slug)
  if (!preset) throw notFound('No such mix preset', 'mix_preset_not_found')
  const day = today()
  const [stored] = await db.update(presetMixes).set({ openedAt: sql`now()` })
    .where(and(eq(presetMixes.userId, userId), eq(presetMixes.slug, preset.slug)))
    .returning()
  if (stored && stored.tracks.length > 0) {
    const detail = await mixDetailOf(userId, stored)
    if (dayOf(stored.generatedAt) >= day) return { ...detail, config: preset.config }
    if (detail.tracks.length > 0) {
      schedulePresetRefresh(userId, preset, day)
      return { ...detail, config: preset.config }
    }
  }
  const row = await remakePreset(userId, preset, day, { externalBudgetMs: 700 })
  const detail = await mixDetailOf(userId, row)
  return { ...detail, config: preset.config }
}

/**
 * Refreshes a stored preset mix when opened on a later UTC day, keeping its stable id.
 * Existing mixes with tracks return immediately and refresh in the background
 * (stale-while-revalidate); empty mixes regenerate synchronously.
 */
export async function refreshPresetMix(userId: string, row: PresetMixRow): Promise<PresetMixRow> {
  const day = today()
  if (dayOf(row.generatedAt) >= day) return row
  const preset = await resolvePresetForUser(row.slug)
  if (!preset) return row
  if (row.tracks.length > 0) {
    schedulePresetRefresh(userId, preset, day)
    return row
  }
  try {
    return await remakePreset(userId, preset, day, { externalBudgetMs: 700 })
  } catch (error) {
    if (error instanceof AppError && error.status === 409) return row
    throw error
  }
}

// ---------------------------------------------------------------------------
// Daily Made for you: stable, pre-materialized preset mixes rotated each day
// ---------------------------------------------------------------------------

export type MadeForYouMix = {
  mix: MixSummary
  artistIds: string[]
  dayparts?: readonly Daypart[]
}

/**
 * Selects today's personalized Made for you slate (top listened genres + daypart-diverse moods,
 * activities, decade & discovery presets), pre-materializes them into `preset_mixes`, refreshes
 * any user-saved preset mixes for today, and clears unsaved legacy `mixes` slot rows.
 */
export async function buildMadeForYou(userId: string, day: string): Promise<{ slugs: string[]; savedUpdatedIds: string[] }> {
  const [playTotalRows, genreScoreRows, decadeScoreRows, savedPresetRows] = await Promise.all([
    db.execute<{ plays: number }>(sql`
      select count(*)::int as plays from plays p
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - make_interval(days => ${MADE_FOR_YOU_DAYS})`),
    db.execute<{ genre: string; plays: number; score: number }>(sql`
      with recent as materialized (
        select p.recording_id, p.album_id,
          exp(-extract(epoch from now() - p.started_at) / ${MADE_FOR_YOU_DECAY_DAYS * 86_400})::float8 as w
        from plays p
        where p.user_id = ${userId} and ${tastePlay('p')}
          and p.started_at > now() - make_interval(days => ${MADE_FOR_YOU_DAYS})
      ),
      rec_artist as materialized (
        select r.id as recording_id, ${playArtist('r')} as artist_id
        from (select distinct recording_id from recent) d
        join recordings r on r.id = d.recording_id
      ),
      genre_hits as (
        select g.genre, rc.w
        from recent rc
        join albums al on al.id = rc.album_id
        cross join unnest(coalesce(al.genres, '{}')) g(genre)
        where length(trim(g.genre)) > 0
        union all
        select g.genre, rc.w
        from recent rc
        join rec_artist ra on ra.recording_id = rc.recording_id
        join artists a on a.id = ra.artist_id
        cross join unnest(coalesce(a.genres, '{}')) g(genre)
        where a.merged_into_id is null and not ${placeholderArtist('a')}
          and not exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = a.id)
          and length(trim(g.genre)) > 0
      )
      select min(trim(genre)) as genre, count(*)::int as plays, sum(w)::float8 as score
      from genre_hits
      group by lower(trim(genre))
      order by score desc, lower(trim(genre))
      limit 25`),
    db.execute<{ decade: number; plays: number }>(sql`
      select (floor(al.year / 10.0) * 10)::int as decade, count(*)::int as plays
      from plays p join albums al on al.id = p.album_id
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - make_interval(days => ${MADE_FOR_YOU_DAYS})
        and al.year between 1950 and 2029
      group by 1
      order by count(*) desc, 1 desc
      limit 3`),
    db.select().from(presetMixes)
      .where(and(
        eq(presetMixes.userId, userId),
        sql`exists (
          select 1 from likes l
          where l.user_id = ${userId} and l.entity_type = 'mix' and l.entity_id = ${presetMixes.id}
        )`,
      )),
  ])

  const totalPlays = playTotalRows[0]?.plays ?? 0
  const savedSlugSet = new Set(savedPresetRows.map((row) => row.slug))
  const candidates: MixPresetDefinition[] = []
  const pickedSlugs = new Set<string>()
  const addCandidate = (preset: MixPresetDefinition | null | undefined) => {
    if (!preset || pickedSlugs.has(preset.slug)) return
    pickedSlugs.add(preset.slug)
    candidates.push(preset)
  }

  if (totalPlays >= MIN_MADE_FOR_YOU_PLAYS) {
    // 1. Top personal genre presets (up to 4, ordered by decayed listening score).
    const genreCandidates: MixPresetDefinition[] = []
    for (const row of genreScoreRows) {
      if (genreCandidates.length >= 4) break
      if (genreCandidates.length > 0 && row.plays < 2) continue
      const preset = findGenrePresetForName(row.genre)
      if (!preset || pickedSlugs.has(preset.slug)) continue
      pickedSlugs.add(preset.slug)
      genreCandidates.push(preset)
    }
    candidates.push(...genreCandidates)

    // 2. When the library has real breadth (or on-demand is active), add a daily-rotated
    //    mix of daypart-diverse moods/activities, the listener's top decade, and a discovery lens.
    const signals = await readLibrarySignals(userId)
    const hasBreadth = signals.totalTracks >= 30 || signals.requester
    if (hasBreadth) {
      const random = seededRandom(`${userId}:made-for-you:${day}`)
      const shufflePick = <T>(items: readonly T[]): T[] => {
        const copy = [...items]
        for (let i = copy.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1))
          ;[copy[i], copy[j]] = [copy[j]!, copy[i]!]
        }
        return copy
      }

      const moodAndActivity = CURATED_PRESETS
        .filter((preset) => (preset.category === 'mood' || preset.category === 'activity') && !preset.config.excludeFromTaste)
        .map((preset) => evaluatePreset(preset, signals))
        .filter((item) => item.eligible && item.relevance > 0)
        .sort((a, b) => b.relevance - a.relevance || a.preset.name.localeCompare(b.preset.name))
        .slice(0, 18)

      // Pick up to 3 mood/activity presets covering distinct dayparts so genres never get crowded off Home.
      const daypartOrder: Daypart[] = shufflePick(['morning', 'afternoon', 'evening', 'night'] as const)
      let moodAdded = 0
      for (const part of daypartOrder) {
        if (moodAdded >= 3) break
        const pool = shufflePick(moodAndActivity.filter((item) => item.preset.dayparts?.includes(part) && !pickedSlugs.has(item.preset.slug)))
        if (pool[0]) {
          addCandidate(pool[0].preset)
          moodAdded += 1
        }
      }
      if (moodAdded < 3) {
        for (const item of shufflePick(moodAndActivity)) {
          if (moodAdded >= 3) break
          if (pickedSlugs.has(item.preset.slug)) continue
          addCandidate(item.preset)
          moodAdded += 1
        }
      }

      // Top played decade preset (if any).
      const topDecade = decadeScoreRows[0]
      if (topDecade && topDecade.plays >= 3) {
        const decadePreset = CURATED_PRESETS.find((preset) => preset.slug === `decade:${topDecade.decade}s`)
        if (decadePreset && evaluatePreset(decadePreset, signals).eligible) {
          addCandidate(decadePreset)
        }
      }

      // One rotated discovery lens (New to You, Deep Cuts, Forgotten Favorites, Liked Essentials).
      const discoverySlugs = ['discovery:new-to-you', 'discovery:deep-cuts', 'discovery:forgotten-favorites', 'discovery:liked-essentials']
      const eligibleDiscovery = shufflePick(discoverySlugs)
        .map((slug) => findPresetDefinition(slug))
        .filter((preset): preset is MixPresetDefinition => Boolean(preset && evaluatePreset(preset, signals).eligible))
      if (eligibleDiscovery[0]) addCandidate(eligibleDiscovery[0])
    }
  }

  const slate = candidates.slice(0, MADE_FOR_YOU_LIMIT)
  const slateSlugs = slate.map((preset) => preset.slug)
  const existingTodayRows = slateSlugs.length > 0
    ? await db.select({ slug: presetMixes.slug }).from(presetMixes).where(and(
        eq(presetMixes.userId, userId),
        inArray(presetMixes.slug, slateSlugs),
        sql`${presetMixes.generatedAt} >= ${`${day}T00:00:00Z`}::timestamptz`,
      ))
    : []
  const freshToday = new Set(existingTodayRows.map((row) => row.slug))

  const materializedSlugs: string[] = []
  const savedUpdatedIds: string[] = []

  for (const preset of slate) {
    if (freshToday.has(preset.slug)) {
      materializedSlugs.push(preset.slug)
      continue
    }
    try {
      const row = await remakePreset(userId, preset, day, { externalBudgetMs: 2000, announce: false })
      materializedSlugs.push(row.slug)
      if (savedSlugSet.has(row.slug)) savedUpdatedIds.push(row.id)
    } catch (error) {
      if (error instanceof AppError && error.status === 409) continue
      throw error
    }
  }

  // Refresh any saved preset mixes not in today's Made for you slate so library saves stay daily.
  const materializedSet = new Set(materializedSlugs)
  for (const savedRow of savedPresetRows) {
    if (materializedSet.has(savedRow.slug) || dayOf(savedRow.generatedAt) >= day) continue
    const preset = await resolvePresetForUser(savedRow.slug)
    if (!preset) continue
    try {
      const refreshed = await remakePreset(userId, preset, day, { externalBudgetMs: 1500, announce: false })
      savedUpdatedIds.push(refreshed.id)
    } catch (error) {
      if (error instanceof AppError && error.status === 409) continue
      throw error
    }
  }

  // Remove unsaved legacy slot mixes (`Mix 1..N`) while preserving any mixes the user saved.
  await db.delete(mixes).where(sql`${mixes.userId} = ${userId}
    and not exists (
      select 1 from likes l
      where l.user_id = ${userId} and l.entity_type = 'mix' and l.entity_id = ${mixes.id}
    )`)

  return { slugs: materializedSlugs, savedUpdatedIds }
}

/**
 * Today's pre-materialized Made for you mixes (`preset_mixes` named by `home_picks.made_for_you_slugs`),
 * falling back to legacy `mixes` rows only when no preset slate exists yet.
 */
export async function madeForYouMixes(userId: string, knownSlugs?: readonly string[]): Promise<MadeForYouMix[]> {
  let slugs = knownSlugs
  if (slugs === undefined) {
    const [picks] = await db.select({ slugs: homePicks.madeForYouSlugs }).from(homePicks).where(eq(homePicks.userId, userId))
    slugs = picks?.slugs ?? []
  }
  if (slugs.length === 0) {
    return listMixes(userId)
  }
  const rows = await db.select().from(presetMixes).where(and(
    eq(presetMixes.userId, userId),
    inArray(presetMixes.slug, [...slugs]),
  ))
  if (rows.length === 0) return listMixes(userId)
  const bySlug = new Map(rows.map((row) => [row.slug, row]))
  const ordered = slugs.flatMap((slug) => bySlug.get(slug) ?? [])
  const listed = await summaries(userId, ordered)
  return listed.map((mix, index) => {
    const row = ordered[index]!
    return {
      mix,
      artistIds: row.artistIds,
      dayparts: findPresetDefinition(row.slug)?.dayparts,
    }
  })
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
 * `playedGenres` only influences `evaluatePreset().relevance` for genre/mood/activity presets,
 * which is only consulted as a secondary sort tie-breaker when two preset candidates share a score.
 */
function needsPlayedGenresForPresetHits(hits: readonly { preset: MixPresetDefinition; score: number }[]): boolean {
  const seenScore = new Map<number, boolean>()
  for (const { preset, score } of hits) {
    const playWeighted = preset.category === 'genre' || preset.category === 'mood' || preset.category === 'activity'
    const previous = seenScore.get(score)
    if (previous !== undefined) {
      if (previous || playWeighted) return true
    } else {
      seenScore.set(score, playWeighted)
    }
  }
  return false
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

  // Match curated presets in JS first so non-mix queries skip full library-signal queries.
  const curatedHits = CURATED_PRESETS
    .map((preset) => ({ preset, score: scorePresetForSearch(preset, topic, explicitMix) }))
    .filter((entry) => entry.score > 0)

  const [customRows, dailyRows, requester, extraArtists] = await Promise.all([
    db.select().from(customMixes).where(eq(customMixes.userId, userId)).orderBy(desc(customMixes.createdAt)),
    db.select().from(mixes).where(and(
      eq(mixes.userId, userId),
      sql`exists (select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'mix' and l.entity_id = ${mixes.id})`,
    )).orderBy(asc(mixes.position)),
    isRequester(userId),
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

  // Filter custom and daily mixes by title before hydrating artwork/artist summaries.
  const matchedCustom = customRows
    .map((row) => ({ row, match: Math.max(scoreTerm(key, row.name), scoreTerm(topic, row.name)) }))
    .filter((entry) => entry.match > 0)
  const matchedDaily = dailyRows
    .map((row) => ({ row, match: Math.max(scoreTerm(topic, row.label), scoreTerm(topic, `Mix ${row.position} · ${row.label}`)) }))
    .filter((entry) => entry.match > 0)

  // Match dynamic genre presets from cached catalog signals (or a lightweight distinct-genre scan when cold).
  const cachedCatalog = getCachedCatalogSignals(requester)
  const dynamicPresetHits = (genreNames: readonly string[]): { preset: MixPresetDefinition; score: number }[] => {
    const hits: { preset: MixPresetDefinition; score: number }[] = []
    const seenSlugs = new Set<string>(CURATED_GENRE_SLUGS)
    for (const rawGenre of genreNames) {
      const slugPart = genreSlugPart(rawGenre)
      if (!slugPart || seenSlugs.has(slugPart)) continue
      seenSlugs.add(slugPart)
      const preset = dynamicGenrePreset(rawGenre)
      const score = scorePresetForSearch(preset, topic, explicitMix)
      if (score > 0) hits.push({ preset, score })
    }
    return hits
  }

  let candidatePresetHits: { preset: MixPresetDefinition; score: number }[] = [...curatedHits]
  let signals: LibrarySignals | null = null

  if (cachedCatalog) {
    candidatePresetHits.push(...dynamicPresetHits(cachedCatalog.genres.slice(0, MAX_DYNAMIC_GENRES + CURATED_GENRE_SLUGS.size).map((g) => g.genre)))
    if (candidatePresetHits.length > 0) {
      const needsPlayedGenres = needsPlayedGenresForPresetHits(candidatePresetHits)
      const needsUserCounts = candidatePresetHits.some(({ preset }) => preset.category === 'discovery')
      const [blockedList, playedGenreRows, userCounts] = await Promise.all([
        blockedArtistIds(userId),
        needsPlayedGenres ? readUserPlayedGenres(userId) : Promise.resolve([]),
        needsUserCounts ? readUserCounts(userId) : Promise.resolve({ likedTracks: 0, playCount: 0 }),
      ])
      signals = buildLibrarySignals(cachedCatalog, requester, new Set(blockedList), playedGenreRows, userCounts)
    }
  } else {
    let hasDynamicMatch = false
    if (candidatePresetHits.length === 0) {
      const distinctGenres = await distinctSearchGenres.get()
      hasDynamicMatch = dynamicPresetHits(distinctGenres).length > 0
    }
    if (candidatePresetHits.length > 0 || hasDynamicMatch) {
      signals = await readLibrarySignals(userId, requester)
      const allDynamic = allPresetsFor(signals).slice(CURATED_PRESETS.length)
      for (const preset of allDynamic) {
        const score = scorePresetForSearch(preset, topic, explicitMix)
        if (score > 0) candidatePresetHits.push({ preset, score })
      }
    }
  }

  const matchedPresets = signals
    ? candidatePresetHits
        .map((entry) => ({ ...entry, eval: evaluatePreset(entry.preset, signals!) }))
        .filter((entry) => entry.eval.eligible)
        .sort((a, b) => b.score - a.score || b.eval.relevance - a.eval.relevance || a.preset.name.localeCompare(b.preset.name))
        .slice(0, Math.max(options.limit + offset, 12))
    : []

  const matchedPresetSlugs = matchedPresets.map((entry) => entry.preset.slug)
  const storedPresetRows = matchedPresetSlugs.length > 0
    ? await db.select().from(presetMixes).where(and(
        eq(presetMixes.userId, userId),
        inArray(presetMixes.slug, matchedPresetSlugs),
      ))
    : []

  const storedToHydrate = [
    ...matchedCustom.map((entry) => entry.row),
    ...matchedDaily.map((entry) => entry.row),
    ...storedPresetRows,
  ]
  const storedSummaryList = storedToHydrate.length > 0 ? await summaries(userId, storedToHydrate) : []
  const customSummaries = storedSummaryList.slice(0, matchedCustom.length)
  const dailySummaries = storedSummaryList.slice(matchedCustom.length, matchedCustom.length + matchedDaily.length)
  const presetSummaries = storedSummaryList.slice(matchedCustom.length + matchedDaily.length)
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
  for (let i = 0; i < matchedCustom.length; i++) {
    const { match } = matchedCustom[i]!
    const mix = customSummaries[i]!
    push(mix, Math.min(0.97, (explicitMix ? 0.55 + 0.42 * match : match * 0.88)))
  }

  // 2. Daily Made for you mixes
  for (let i = 0; i < matchedDaily.length; i++) {
    const { match } = matchedDaily[i]!
    const mix = dailySummaries[i]!
    push(mix, Math.min(0.95, explicitMix ? 0.55 + 0.4 * match : match * 0.86))
  }

  // 3. Curated + dynamic genre presets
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
