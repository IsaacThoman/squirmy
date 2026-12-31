/**
 * Candidate resolvers for each of the seven custom mix source kinds (`MixSource`).
 * Each resolver returns scored `(recordingId, albumId)` candidates respecting availability
 * (`ownedOnly` vs requester on-demand) and `plays.exclude_from_taste`.
 */
import type {
  MixDiscoverSource,
  MixFilters,
  MixHistorySource,
  MixLibrarySource,
  MixRecentlyAddedSource,
  MixReleasesSource,
  MixSeedsSource,
  MixSource,
  MixTrendingSource,
} from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { onDemandRecordings } from '../acquisition/coverage.js'
import { canonicalRelease, collectionFile } from '../catalog/availability.js'
import { albumIsMember, recordingIsMember } from '../catalog/library.js'
import { resolveMerged } from '../catalog/redirects.js'
import { placeholderArtist, playArtist, tastePlay, uuidArray } from '../catalog/sql.js'
import { albumForTrackNoContext, albumForTrackWhen } from '../catalog/summaries.js'
import { artistRadioTracks, trendingTrackRows } from '../enrichment/detail.js'
import { albumYear, hasCatalogTracks, hasHeldTrack } from './decade.js'
import { genreKey } from './mix-shared.js'
import { suggest } from './ranking.js'
import { similarArtists, type SimilarArtist } from './similar.js'
import type { SonicBounds } from './sonic.js'

export type SourceCandidate = {
  recordingId: string
  albumId: string | null
  score: number
  /** Candidate came from a topic-coherent source (genre seeds, mood seeds, or a genre chart) so unanalyzed/untagged on-demand stubs stay eligible. */
  trustedTopic?: boolean
}

export type SourceContext = {
  userId: string
  requester: boolean
  /** True when `filters.availability === 'owned'` or the user is not a requester. */
  ownedOnly: boolean
  /** True when `libraryIncludesServerMusic` is enabled for `userId` (`collectionCounts`). */
  includesServer: boolean
  filters: MixFilters
  random: () => number
  salt: number
  exclude: ReadonlySet<string>
  /** Active sonic bounds (raw filter bounds for strict custom mixes, calibrated bounds for presets). */
  sonicBounds: SonicBounds | null
  /** Soft sonic mode for mood/activity presets: prefer sonic matches without dropping unanalyzed on-demand tracks. */
  softSonic: boolean
  /** Preset topic genres used for genre-coherent discovery, taste-anchoring and SQL sonic prioritization. */
  topicGenres: readonly string[]
  /** When true (presets), anchor genre/mood seeds in the user's own played & liked tracks matching those genres. */
  tasteAnchor: boolean
  /** Max ms to wait on live external enrichment (Deezer/ListenBrainz); 0 uses cached data only. */
  externalBudgetMs: number
  /** Per-request memoized external lookups shared across sources in one mix build. */
  similarMemo: Map<string, Promise<SimilarArtist[]>>
  radioMemo: Map<string, Promise<string[]>>
}

const MAX_POOL = 250
const SIMILAR_TIMEOUT_MS = 2500
const RADIO_WAIT_MS = 1500
const TRENDING_WAIT_MS = 2500

function memoSimilar(ctx: SourceContext, artistId: string, limit = 15): Promise<SimilarArtist[]> {
  const key = `${artistId}:${limit}`
  let pending = ctx.similarMemo.get(key)
  if (!pending) {
    pending = similarArtists(artistId, { limit }).catch(() => [])
    ctx.similarMemo.set(key, pending)
  }
  return pending
}

function memoRadio(ctx: SourceContext, artistId: string, waitMs: number): Promise<string[]> {
  let pending = ctx.radioMemo.get(artistId)
  if (!pending) {
    pending = artistRadioTracks(artistId, { waitMs }).catch(() => [])
    ctx.radioMemo.set(artistId, pending)
  }
  return pending
}

function hasAnySonicBound(bounds: SonicBounds | null | undefined): bounds is SonicBounds {
  if (!bounds) return false
  return bounds.bpmMin != null
    || bounds.bpmMax != null
    || bounds.energyMin != null
    || bounds.energyMax != null
    || bounds.danceabilityMin != null
    || bounds.danceabilityMax != null
}

const shuffle = (column: string, salt: number) => sql.raw(`uuid_hash_extended(${column}, ${salt})`)

function hasPresentFile(recordingExpr: string): SQL {
  return sql.raw(`coalesce((select true from media_files f where f.recording_id = ${recordingExpr} and (f.missing_since is null or f.remote) limit 1), false)`)
}

/** Album id for `recordings r`, using the shared standard-album selection rule. */
const bestAlbumOf = () => sql`(${albumForTrackNoContext})`

// Prefer the standard album within the year sample. Picking a different edition here can
// move the same recording outside the requested years in the final mix filter.
const bestYearAlbum = () => sql`(${albumForTrackWhen(sql`candidate.album_id in (select id from matching_albums)`)})`

function genrePatternsArray(genres: readonly string[]): SQL | null {
  const cleaned = genres.map(genreKey).filter(Boolean)
  if (cleaned.length === 0) return null
  const patterns = cleaned.map((g) => `%${g.replace(/[%_\\]/g, '\\$&')}%`)
  return sql`${`{${patterns.map((p) => JSON.stringify(p)).join(',')}}`}::text[]`
}

function genreColMatch(col: SQL, patArray: SQL): SQL {
  return sql`(cardinality(${col}) > 0 and lower(array_to_string(${col}, E'\\x1f')) like any(${patArray}))`
}

function uuidToBigInt(uuid: string): bigint {
  return BigInt(`0x${uuid.replaceAll('-', '')}`)
}

function bigIntToUuid(value: bigint): string {
  const hex = value.toString(16).padStart(32, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Generates four deterministic jittered quartile UUID pivots within `[minId, maxId]`, working
 * equally well across UUIDv4 and time-ordered UUIDv7 distributions.
 */
function samplePivots(minId: string, maxId: string, random: () => number): [string, string, string, string] {
  const lo = uuidToBigInt(minId)
  const hi = uuidToBigInt(maxId)
  const span = hi - lo
  const pick = (slot: number) => {
    if (span <= 0n) return minId
    const frac = (slot + random()) / 4
    const scaled = BigInt(Math.floor(frac * 0x1_0000_0000))
    return bigIntToUuid(lo + (span * scaled) / 0x1_0000_0000n)
  }
  return [pick(0), pick(1), pick(2), pick(3)]
}

/**
 * Bounded index-backed sample of recordings in a user's personal saves (`likes`). Uses LATERAL
 * probes on `media_files_album` over sampled liked albums so Postgres never falls back to a full
 * Seq Scan on `media_files` when a user has hundreds of liked albums.
 */
function personalLibraryIds(
  userId: string,
  ownedOnly: boolean,
  salt: number,
  limits: { recordings?: number; albums?: number; perAlbum?: number } = {},
): SQL {
  const recLimit = limits.recordings ?? 400
  const albumLimit = limits.albums ?? 45
  const perAlbum = limits.perAlbum ?? 15
  return sql`
    (select saved.entity_id as id from likes saved
     where saved.user_id = ${userId} and saved.entity_type = 'recording'
     order by ${shuffle('saved.entity_id', salt)} limit ${recLimit})
    union
    (select f.recording_id as id from (
       select saved.entity_id from likes saved
       where saved.user_id = ${userId} and saved.entity_type = 'album'
       order by ${shuffle('saved.entity_id', salt)} limit ${albumLimit}
     ) saved
     cross join lateral (
       select present.recording_id from media_files present
       where present.album_id = saved.entity_id and (present.missing_since is null or present.remote)
         and present.recording_id is not null
       order by ${shuffle('present.recording_id', salt)} limit ${perAlbum}
     ) f)
    ${ownedOnly ? sql`` : sql`
    union
    (select track.recording_id as id from (
       select saved.entity_id from likes saved
       where saved.user_id = ${userId} and saved.entity_type = 'album'
       order by ${shuffle('saved.entity_id', salt)} limit ${albumLimit}
     ) saved
     join albums al on al.id = saved.entity_id
     cross join lateral (
       select rt.recording_id from release_tracks rt
       where rt.release_id = ${canonicalRelease('al')}
       order by ${shuffle('rt.recording_id', salt)} limit ${perAlbum}
     ) track)`}
  `
}

/** Index-backed recording lookup by artist list, resolving `bestAlbumOf()` only after `limit`. */
async function tracksByArtists(
  artistIds: readonly string[],
  ctx: SourceContext,
  limit: number,
  orderByPopularity: boolean,
): Promise<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }[]> {
  if (artistIds.length === 0) return []
  const idArray = uuidArray(artistIds)
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  const orderInner = orderByPopularity ? sql`r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)}` : shuffle('r.id', ctx.salt)
  const orderOuter = orderByPopularity ? sql`p.popularity desc nulls last, ${shuffle('p.id', ctx.salt)}` : shuffle('p.id', ctx.salt)
  return db.execute<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }>(sql`
    with by_artist as (
      select r.id from recordings r where r.primary_artist_id = any(${idArray}) and r.merged_into_id is null
      union
      select ra.recording_id as id from recording_artists ra where ra.artist_id = any(${idArray})
    ),
    picked as (
      select r.id, ${playArtist('r')} as "artistId", r.popularity
      from by_artist b
      join recordings r on r.id = b.id and r.merged_into_id is null
      where true ${ownCond}
      order by ${orderInner}
      limit ${limit}
    )
    select p.id, ${bestAlbumOf()} as "albumId", p."artistId", p.popularity
    from picked p
    join recordings r on r.id = p.id
    order by ${orderOuter}`)
}

/**
 * Finds candidate tracks matching `genres` by filtering the small `albums` and `artists` tables
 * first, pulling bounded tracks per album/artist via LATERAL index probes (preventing full
 * Seq Scans on `recordings`), and resolving `bestAlbumOf()` only after `limit`.
 */
async function tracksByGenres(
  genres: readonly string[],
  ctx: SourceContext,
  limit: number,
  excludeIds: readonly string[] = [],
  excludeArtistIds: readonly string[] = [],
): Promise<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }[]> {
  const patArray = genrePatternsArray(genres)
  if (!patArray) return []
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  const albumOwned = ctx.ownedOnly
    ? sql`and coalesce((select true from media_files mf where mf.album_id = al.id and (mf.missing_since is null or mf.remote) and mf.recording_id is not null limit 1), false)`
    : sql``
  const artistOwned = ctx.ownedOnly
    ? sql`and exists (
        select 1 from recordings r2 join media_files mf on mf.recording_id = r2.id
        where r2.primary_artist_id = ar.id and r2.merged_into_id is null and (mf.missing_since is null or mf.remote)
      )`
    : sql``
  const excludeCond = excludeIds.length > 0 ? sql`and not (r.id = any(${uuidArray(excludeIds)}))` : sql``
  const excludeArtistCond = excludeArtistIds.length > 0 ? sql`and not (ar.id = any(${uuidArray(excludeArtistIds)}))` : sql``
  const excludeAlbumArtistCond = excludeArtistIds.length > 0
    ? sql`and (al.primary_artist_id is null or not (al.primary_artist_id = any(${uuidArray(excludeArtistIds)})))`
    : sql``
  const excludePickedArtistCond = excludeArtistIds.length > 0
    ? sql`and not (${playArtist('r')} = any(${uuidArray(excludeArtistIds)}))`
    : sql``

  return db.execute<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }>(sql`
    with genre_artists as materialized (
      select ar.id from artists ar
      where ar.merged_into_id is null and ${genreColMatch(sql`ar.genres`, patArray)} ${excludeArtistCond}
    ),
    matching_artists as materialized (
      select ar.id from genre_artists ar
      where true ${artistOwned}
      order by ${shuffle('ar.id', ctx.salt)}
      limit 35
    ),
    genre_albums as materialized (
      select al.id from albums al
      where al.merged_into_id is null and ${genreColMatch(sql`al.genres`, patArray)} ${excludeAlbumArtistCond}
    ),
    matching_albums as materialized (
      select al.id from genre_albums al
      where true ${albumOwned}
      order by ${shuffle('al.id', ctx.salt)}
      limit 35
    ),
    candidates as (
      select track.id from matching_albums ma
      cross join lateral (
        select mf.recording_id as id from media_files mf
        where mf.album_id = ma.id and mf.recording_id is not null and (mf.missing_since is null or mf.remote)
        order by ${shuffle('mf.recording_id', ctx.salt)} limit 12
      ) track
      union
      select track.id from matching_artists ma
      cross join lateral (
        select r.id from recordings r
        where r.primary_artist_id = ma.id and r.merged_into_id is null ${ownCond}
        order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)} limit 10
      ) track
      union
      select track.id from matching_artists ma
      cross join lateral (
        select ra.recording_id as id from recording_artists ra
        where ra.artist_id = ma.id
        order by ${shuffle('ra.recording_id', ctx.salt)} limit 10
      ) track
      ${ctx.ownedOnly ? sql`` : sql`
      union
      select track.id from matching_albums ma
      cross join lateral (
        select rt.recording_id as id from releases rel
        join release_tracks rt on rt.release_id = rel.id
        where rel.album_id = ma.id
        order by ${shuffle('rt.recording_id', ctx.salt)} limit 12
      ) track
      union
      select track.id from matching_albums ma
      cross join lateral (
        select r.id from recordings r
        where r.album_hint_id = ma.id and r.merged_into_id is null
        order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)} limit 12
      ) track`}
    ),
    picked as (
      select r.id, ${playArtist('r')} as "artistId", r.popularity
      from candidates c
      join recordings r on r.id = c.id and r.merged_into_id is null
      where true ${ownCond} ${excludeCond} ${excludePickedArtistCond}
      order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)}
      limit ${limit}
    )
    select p.id, ${bestAlbumOf()} as "albumId", p."artistId", p.popularity
    from picked p
    join recordings r on r.id = p.id
    order by p.popularity desc nulls last, ${shuffle('p.id', ctx.salt)}`)
}

function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms) })
  return Promise.race([promise.catch(() => fallback), timeout]).finally(() => clearTimeout(timer))
}

/** Keeps candidates that are owned or (when `!ownedOnly`) covered by an acquisition provider. */
async function keepPlayable(candidates: SourceCandidate[], ownedOnly: boolean): Promise<SourceCandidate[]> {
  if (candidates.length === 0) return []
  const ids = [...new Set(candidates.map((c) => c.recordingId))]
  const ownedRows = await db.execute<{ id: string }>(sql`
    select distinct recording_id as id from media_files
    where recording_id = any(${uuidArray(ids)}) and (missing_since is null or remote)`)
  const owned = new Set(ownedRows.map((row) => row.id))
  if (ownedOnly) return candidates.filter((c) => owned.has(c.recordingId))
  const unowned = ids.filter((id) => !owned.has(id))
  const onDemand = unowned.length > 0 ? await onDemandRecordings(unowned) : new Set<string>()
  return candidates.filter((c) => owned.has(c.recordingId) || onDemand.has(c.recordingId))
}

function dedupeCandidates(candidates: SourceCandidate[]): SourceCandidate[] {
  const best = new Map<string, SourceCandidate>()
  for (const item of candidates) {
    const existing = best.get(item.recordingId)
    if (!existing || item.score > existing.score) {
      best.set(item.recordingId, {
        recordingId: item.recordingId,
        albumId: item.albumId ?? existing?.albumId ?? null,
        score: item.score,
        trustedTopic: Boolean(item.trustedTopic || existing?.trustedTopic),
      })
    } else {
      if (!existing.albumId && item.albumId) existing.albumId = item.albumId
      if (item.trustedTopic) existing.trustedTopic = true
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score)
}

/** Parses `YYYY-MM-DD`, `YYYY-MM`, `YYYY`, or `year` into epoch ms, or null. */
export function parseReleaseDateMs(releaseDate: string | null, year: number | null): number | null {
  if (releaseDate) {
    const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(releaseDate)
    if (full) {
      const ms = Date.UTC(Number(full[1]), Number(full[2]) - 1, Number(full[3]))
      if (Number.isFinite(ms)) return ms
    }
    const ym = /^(\d{4})-(\d{2})$/.exec(releaseDate)
    if (ym) {
      const ms = Date.UTC(Number(ym[1]), Number(ym[2]) - 1, 1)
      if (Number.isFinite(ms)) return ms
    }
    const y = /^(\d{4})$/.exec(releaseDate)
    if (y) return Date.UTC(Number(y[1]), 0, 1)
  }
  if (year != null && year >= 1900 && year <= 2100) return Date.UTC(year, 0, 1)
  return null
}

/** Catalog tracks (owned or on-demand for requesters) from albums inside `[yearFrom, yearTo]`. */
async function tracksByYears(
  yearFrom: number | null | undefined,
  yearTo: number | null | undefined,
  ctx: SourceContext,
  limit: number,
  preferredArtistIds: readonly string[] = [],
): Promise<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }[]> {
  if (yearFrom == null && yearTo == null) return []
  const fromCond = yearFrom != null ? sql`and ${albumYear} >= ${yearFrom}` : sql``
  const toCond = yearTo != null ? sql`and ${albumYear} <= ${yearTo}` : sql``
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  const hasTracks = ctx.ownedOnly ? hasHeldTrack : sql`(${hasHeldTrack} or ${hasCatalogTracks})`
  const prefBoost = preferredArtistIds.length > 0
    ? sql`(al.primary_artist_id = any(${uuidArray(preferredArtistIds)}))`
    : sql`false`

  return db.execute<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }>(sql`
    with matching_albums as materialized (
      select al.id, ${prefBoost} as preferred
      from albums al
      where al.merged_into_id is null ${fromCond} ${toCond} and ${hasTracks}
      order by preferred desc, ${shuffle('al.id', ctx.salt)}
      limit 45
    ),
    candidates as (
      select track.id from matching_albums ma
      cross join lateral (
        select mf.recording_id as id from media_files mf
        where mf.album_id = ma.id and mf.recording_id is not null and (mf.missing_since is null or mf.remote)
        order by ${shuffle('mf.recording_id', ctx.salt)} limit 10
      ) track
      ${ctx.ownedOnly ? sql`` : sql`
      union
      select track.id from matching_albums ma
      cross join lateral (
        select rt.recording_id as id from releases rel
        join release_tracks rt on rt.release_id = rel.id
        where rel.album_id = ma.id
        order by ${shuffle('rt.recording_id', ctx.salt)} limit 10
      ) track
      union
      select track.id from matching_albums ma
      cross join lateral (
        select r.id from recordings r
        where r.album_hint_id = ma.id and r.merged_into_id is null
        order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)} limit 10
      ) track`}
    ),
    picked as (
      select r.id, ${playArtist('r')} as "artistId", r.popularity
      from candidates c
      join recordings r on r.id = c.id and r.merged_into_id is null
      where true ${ownCond}
      order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)}
      limit ${limit}
    )
    select p.id, ${bestYearAlbum()} as "albumId", p."artistId", p.popularity
    from picked p
    join recordings r on r.id = p.id
    order by p.popularity desc nulls last, ${shuffle('p.id', ctx.salt)}`)
}

function genresOverlap(artistGenres: readonly string[], targets: readonly string[]): boolean {
  if (artistGenres.length === 0 || targets.length === 0) return false
  const needles = targets.map(genreKey).filter(Boolean)
  return artistGenres.some((raw) => {
    const key = genreKey(raw)
    return key.length > 0 && needles.some((needle) => key === needle || key.includes(needle))
  })
}

// ---------------------------------------------------------------------------
// 1. Discover
// ---------------------------------------------------------------------------

async function resolveDiscover(source: MixDiscoverSource, ctx: SourceContext): Promise<SourceCandidate[]> {
  const targetGenres = ctx.filters.includeGenres.length > 0 ? ctx.filters.includeGenres : ctx.topicGenres
  const hasTargetGenres = targetGenres.length > 0
  const hasTargetYears = ctx.filters.yearFrom != null || ctx.filters.yearTo != null

  const onlyNew = source.familiarity === 'new'
  const [playedArtists, likedArtists, everPlayedArtists] = await Promise.all([
    db.execute<{ id: string; plays: number; genres: string[] }>(sql`
      with recent as materialized (
        select p.recording_id, count(*)::int as plays, max(p.started_at) as last_played
        from plays p
        where p.user_id = ${ctx.userId} and ${tastePlay('p')}
          and p.started_at > now() - interval '365 days'
        group by p.recording_id
      ),
      by_artist as (
        select ${playArtist('r')} as artist_id, sum(rc.plays)::int as plays, max(rc.last_played) as last_played
        from recent rc join recordings r on r.id = rc.recording_id
        group by 1
      )
      select a.id, b.plays, coalesce(a.genres, '{}') as genres
      from by_artist b
      join artists a on a.id = b.artist_id
      where a.merged_into_id is null and not ${placeholderArtist('a')}
        and not exists (select 1 from blocked_artists ba where ba.user_id = ${ctx.userId} and ba.artist_id = a.id)
      order by b.plays desc, b.last_played desc
      limit 40`),
    db.execute<{ id: string; genres: string[] }>(sql`
      select a.id, coalesce(a.genres, '{}') as genres
      from likes l join artists a on a.id = l.entity_id
      where l.user_id = ${ctx.userId} and l.entity_type = 'artist'
        and a.merged_into_id is null and not ${placeholderArtist('a')}
        and not exists (select 1 from blocked_artists ba where ba.user_id = ${ctx.userId} and ba.artist_id = a.id)
      order by l.created_at desc limit 20`),
    // `new` promises artists the listener has not played: one play at any time counts, and so does a heart.
    onlyNew
      ? db.execute<{ id: string | null }>(sql`
          select ${playArtist('r')} as id from recordings r
          where r.id in (select p.recording_id from plays p where p.user_id = ${ctx.userId} and not p.skipped)
          union
          select l.entity_id from likes l where l.user_id = ${ctx.userId} and l.entity_type = 'artist'`)
      : [],
  ])
  const notNew = new Set(everPlayedArtists.flatMap((row) => (row.id ? [row.id] : [])))
  const excludeArtistIds = onlyNew ? [...notNew] : []

  const artistPlayCount = new Map(playedArtists.map((row) => [row.id, row.plays]))
  const seedArtistRows: { id: string; genres: string[] }[] = []
  const seenSeeds = new Set<string>()
  for (const row of playedArtists) {
    if (!seenSeeds.has(row.id)) { seenSeeds.add(row.id); seedArtistRows.push({ id: row.id, genres: row.genres }) }
  }
  for (const row of likedArtists) {
    if (!seenSeeds.has(row.id)) { seenSeeds.add(row.id); seedArtistRows.push({ id: row.id, genres: row.genres }) }
  }

  // Fallback for users with no plays/likes yet: artists from their library.
  if (seedArtistRows.length === 0) {
    const libraryArtists = await db.execute<{ id: string; genres: string[] }>(sql`
      select distinct aa.artist_id as id, coalesce(a.genres, '{}') as genres from album_artists aa
      join artists a on a.id = aa.artist_id and a.merged_into_id is null and not ${placeholderArtist('a')}
      where ${albumIsMember('aa.album_id', ctx.userId)}
        and not exists (select 1 from blocked_artists ba where ba.user_id = ${ctx.userId} and ba.artist_id = a.id)
      limit 12`)
    for (const row of libraryArtists) seedArtistRows.push(row)
  }

  // When targeting specific genres (e.g. Jazz Mix or Mellow Mix), seed discovery from the user's
  // artists that actually align with those genres first instead of pulling unrelated top artists.
  const orderedSeedArtists = hasTargetGenres
    ? [
        ...seedArtistRows.filter((row) => genresOverlap(row.genres, targetGenres)),
        ...seedArtistRows.filter((row) => !genresOverlap(row.genres, targetGenres)),
      ]
    : seedArtistRows

  const budget = Math.max(0, ctx.externalBudgetMs)
  const similarBudget = Math.min(SIMILAR_TIMEOUT_MS, budget)
  const radioBudget = Math.min(RADIO_WAIT_MS, budget)
  const topSeeds = orderedSeedArtists.slice(0, 3).map((row) => row.id)
  const chartGenre = hasTargetGenres && !ctx.ownedOnly && budget > 0 ? targetGenres[0] : null

  const [similarLists, radioLists, playedAlbumGenres, chartIds] = await Promise.all([
    topSeeds.length > 0 && similarBudget > 0
      ? within(Promise.all(topSeeds.map((id) => memoSimilar(ctx, id, 15))), similarBudget, [])
      : [],
    topSeeds.length > 0
      ? within(Promise.all(topSeeds.slice(0, 2).map((id) => memoRadio(ctx, id, radioBudget))), radioBudget + 150, [])
      : [],
    !hasTargetGenres && topSeeds.length > 0
      ? db.execute<{ genre: string }>(sql`
          select g.genre from albums al cross join unnest(al.genres) g(genre)
          where al.primary_artist_id = any(${uuidArray(topSeeds)})
          group by g.genre order by count(*) desc limit 10`)
      : [],
    chartGenre
      ? trendingTrackRows({ genre: chartGenre, limit: 40, waitMs: Math.min(budget, 500) })
      : [],
  ])

  const similarScore = new Map<string, number>()
  for (const list of similarLists) {
    for (const one of list) similarScore.set(one.artistId, Math.max(similarScore.get(one.artistId) ?? 0, one.score))
  }
  const radioScore = new Map<string, number>()
  for (const list of radioLists) {
    list.forEach((id, index) => {
      radioScore.set(id, Math.max(radioScore.get(id) ?? 0, 1 - (0.5 * index) / list.length))
    })
  }

  const effectiveGenres = hasTargetGenres
    ? [...targetGenres]
    : [...new Set([
        ...playedArtists.slice(0, 10).flatMap((row) => row.genres),
        ...likedArtists.slice(0, 10).flatMap((row) => row.genres),
        ...playedAlbumGenres.map((row) => row.genre),
      ])].slice(0, 8)

  const familiarArtistIds = [...new Set([...playedArtists.map((r) => r.id), ...likedArtists.map((r) => r.id)])]
  const similarArtistIds = [...similarScore.keys()].filter((id) => !notNew.has(id))
  const radioIds = [...radioScore.keys()]
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  const radioAndChartIds = [...new Set([...radioIds, ...chartIds])]

  const [similarTracks, familiarTracks, externalRows, genreTracks, yearTracks] = await Promise.all([
    tracksByArtists(similarArtistIds, ctx, 120, true),
    !onlyNew ? tracksByArtists(familiarArtistIds, ctx, 120, false) : [],
    radioAndChartIds.length > 0
      ? db.execute<{ id: string; albumId: string | null; artistId: string | null }>(sql`
          select r.id, ${bestAlbumOf()} as "albumId", ${playArtist('r')} as "artistId"
          from recordings r
          where r.id = any(${uuidArray(radioAndChartIds)}) and r.merged_into_id is null ${ownCond}`)
      : [],
    tracksByGenres(effectiveGenres, ctx, 140, [], excludeArtistIds),
    hasTargetYears ? tracksByYears(ctx.filters.yearFrom, ctx.filters.yearTo, ctx, 140, [...similarArtistIds, ...familiarArtistIds]) : [],
  ])

  const externalById = new Map(externalRows.map((row) => [row.id, row]))
  // A higher-scoring radio or artist pick may refer to the same song on a later release.
  const yearAlbums = new Map(yearTracks.map(row => [row.id, row.albumId]))
  const candidates: SourceCandidate[] = []
  const isKnownArtist = (artistId: string | null) => artistId !== null && (artistPlayCount.get(artistId) ?? 0) >= 2
  const seedAligned = hasTargetGenres && orderedSeedArtists.slice(0, 3).some((row) => genresOverlap(row.genres, targetGenres))

  const push = (id: string, albumId: string | null, artistId: string | null, base: number, trustedTopic = false) => {
    if (artistId !== null && notNew.has(artistId)) return
    const known = isKnownArtist(artistId)
    let score = base
    if (source.familiarity === 'familiar') {
      score += known ? 1.2 : -0.5
    } else if (onlyNew) {
      score += 0.4
    } else {
      score += known ? 0.1 : 0.35
    }
    score += 0.15 * ctx.random()
    candidates.push({ recordingId: id, albumId: yearAlbums.get(id) ?? albumId, score, trustedTopic })
  }

  for (const row of similarTracks) {
    const sim = row.artistId ? (similarScore.get(row.artistId) ?? 0.5) : 0.5
    push(row.id, row.albumId, row.artistId, 1.5 + sim + (row.popularity ?? 0) * 0.3, seedAligned)
  }
  for (const id of radioIds) {
    const row = externalById.get(id)
    if (!row) continue
    push(row.id, row.albumId, row.artistId, 1.4 + (radioScore.get(row.id) ?? 0.5), seedAligned)
  }
  chartIds.forEach((id, index) => {
    const row = externalById.get(id)
    if (!row) return
    push(row.id, row.albumId, row.artistId, 1.5 - (0.5 * index) / Math.max(1, chartIds.length), true)
  })
  for (const row of genreTracks) {
    push(row.id, row.albumId, row.artistId, (hasTargetGenres ? 1.45 : 1.0) + (row.popularity ?? 0) * 0.3, hasTargetGenres)
  }
  for (const row of yearTracks) {
    push(row.id, row.albumId, row.artistId, 1.35 + (row.popularity ?? 0) * 0.3, false)
  }
  for (const row of familiarTracks) {
    const plays = row.artistId ? Math.min(1, (artistPlayCount.get(row.artistId) ?? 1) / 10) : 0.2
    push(row.id, row.albumId, row.artistId, 0.9 + plays * 0.6 + (row.popularity ?? 0) * 0.2, false)
  }

  // Last, and only when closer sources fell short, backfill from unplayed server artists in SQL.
  if (onlyNew && dedupeCandidates(candidates).length < Math.floor(MAX_POOL / 2)) {
    for (const row of await unplayedServerTracks(ctx, excludeArtistIds)) {
      push(row.id, row.albumId, row.artistId, 0.5)
    }
  }

  return keepPlayable(dedupeCandidates(candidates).slice(0, MAX_POOL), ctx.ownedOnly)
}

/**
 * Collection tracks by artists not in `excludeArtistIds`, filtered in SQL so a library where
 * most artists have already been played still surfaces the remaining unplayed artists.
 */
async function unplayedServerTracks(
  ctx: SourceContext,
  excludeArtistIds: readonly string[],
  limit = MAX_POOL,
): Promise<{ id: string; albumId: string | null; artistId: string | null }[]> {
  const excludeCond = excludeArtistIds.length > 0 ? sql`and not (ar.id = any(${uuidArray(excludeArtistIds)}))` : sql``
  const excludeTrackArtist = excludeArtistIds.length > 0 ? sql`and not (${playArtist('r')} = any(${uuidArray(excludeArtistIds)}))` : sql``
  return db.execute<{ id: string; albumId: string | null; artistId: string | null }>(sql`
    with unplayed_artists as materialized (
      select ar.id from artists ar
      where ar.merged_into_id is null and not ${placeholderArtist('ar')}
        ${excludeCond}
        and not exists (select 1 from blocked_artists ba where ba.user_id = ${ctx.userId} and ba.artist_id = ar.id)
        and (
          exists (
            select 1 from recordings r join media_files mf on mf.recording_id = r.id
            where r.primary_artist_id = ar.id and r.merged_into_id is null and ${collectionFile('mf')}
          )
          or exists (
            select 1 from recording_artists ra
            join recordings r on r.id = ra.recording_id and r.merged_into_id is null and r.primary_artist_id is null
            join media_files mf on mf.recording_id = r.id
            where ra.artist_id = ar.id and ${collectionFile('mf')}
          )
        )
      order by ${shuffle('ar.id', ctx.salt)}
      limit 60
    ),
    candidates as (
      select track.id from unplayed_artists ua
      cross join lateral (
        select r.id from recordings r
        where r.primary_artist_id = ua.id and r.merged_into_id is null
          and exists (select 1 from media_files mf where mf.recording_id = r.id and ${collectionFile('mf')})
        order by ${shuffle('r.id', ctx.salt)}
        limit 8
      ) track
      union
      select track.id from unplayed_artists ua
      cross join lateral (
        select r.id from recording_artists ra
        join recordings r on r.id = ra.recording_id and r.merged_into_id is null and r.primary_artist_id is null
        where ra.artist_id = ua.id
          and exists (select 1 from media_files mf where mf.recording_id = r.id and ${collectionFile('mf')})
        order by ${shuffle('r.id', ctx.salt)}
        limit 8
      ) track
    ),
    picked as (
      select r.id, ${playArtist('r')} as "artistId"
      from candidates c
      join recordings r on r.id = c.id and r.merged_into_id is null
      where true ${excludeTrackArtist}
      order by ${shuffle('r.id', ctx.salt)}
      limit ${limit}
    )
    select p.id, ${bestAlbumOf()} as "albumId", p."artistId"
    from picked p
    join recordings r on r.id = p.id
    order by ${shuffle('p.id', ctx.salt)}`)
}

// ---------------------------------------------------------------------------
// 2. Library
// ---------------------------------------------------------------------------

function libraryScopeCondition(source: MixLibrarySource, ctx: SourceContext): SQL {
  return source.scope === 'server'
    ? sql`exists (select 1 from media_files mf where mf.recording_id = r.id and ${collectionFile('mf')})`
    : ctx.ownedOnly
      ? recordingIsMember('r.id', ctx.userId)
      : sql`(${recordingIsMember('r.id', ctx.userId)} or exists (
          select 1 from likes saved
          join albums al on al.id = saved.entity_id
          join release_tracks rt on rt.release_id = ${canonicalRelease('al')}
          where saved.user_id = ${ctx.userId} and saved.entity_type = 'album' and rt.recording_id = r.id
        ))`
}

/**
 * Samples tracks from the library/server scope for `all`, `unheard` (`maxPlays = 0`), or the
 * `deepCuts` fallback (`maxPlays = 1`). Pushes selective filters (likes, ratings, year, genres,
 * lossless, duration) and uses seeded multi-pivot B-tree range scans over
 * `media_files_collection_recording` (or personal `likes` when `collectionCounts` is false).
 */
async function resolveLibrarySample(
  source: MixLibrarySource,
  ctx: SourceContext,
  maxPlays: 0 | 1 | null,
): Promise<{ id: string; albumId: string | null; popularity: number | null; plays: number }[]> {
  const useCollection = source.scope === 'server' || ctx.includesServer
  const scopeCond = libraryScopeCondition(source, ctx)
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  const losslessRecCond = ctx.filters.losslessOnly
    ? sql`and exists (select 1 from media_files lf where lf.recording_id = r.id and (lf.missing_since is null or lf.remote) and lf.lossless)`
    : sql``
  const playCondFor = (recExpr: string): SQL => {
    const parts: SQL[] = []
    if (maxPlays === 0) {
      parts.push(sql`and not exists (select 1 from plays p where p.user_id = ${ctx.userId} and p.recording_id = ${sql.raw(recExpr)} and not p.skipped)`)
    } else if (maxPlays === 1) {
      parts.push(sql`and (select count(*) from plays p where p.user_id = ${ctx.userId} and p.recording_id = ${sql.raw(recExpr)} and not p.skipped) <= 1`)
    }
    if (ctx.filters.notPlayedInDays != null && maxPlays !== 0) {
      parts.push(sql`and not exists (
        select 1 from plays p where p.user_id = ${ctx.userId} and p.recording_id = ${sql.raw(recExpr)} and not p.skipped
          and p.started_at > now() - make_interval(days => ${ctx.filters.notPlayedInDays})
      )`)
    }
    return parts.length > 0 ? sql.join(parts, sql` `) : sql``
  }
  const playCountExpr = (recExpr: string): SQL =>
    maxPlays === 1
      ? sql`coalesce((select count(*)::int from plays p where p.user_id = ${ctx.userId} and p.recording_id = ${sql.raw(recExpr)} and not p.skipped), 0)`
      : sql`0::int`
  const orderAfterPick = maxPlays === 1
    ? sql`p.plays asc, ${shuffle('p.id', ctx.salt)}`
    : shuffle('p.id', ctx.salt)

  // Fast path 1: likedOnly filter — start from the user's liked recordings index.
  if (ctx.filters.likedOnly) {
    return db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
      with picked as (
        select r.id, r.popularity, ${playCountExpr('r.id')} as plays
        from likes l
        join recordings r on r.id = l.entity_id and r.merged_into_id is null
        where l.user_id = ${ctx.userId} and l.entity_type = 'recording'
          and ${scopeCond} ${ownCond} ${losslessRecCond} ${playCondFor('r.id')}
        order by ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
        limit ${MAX_POOL}
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.popularity, p.plays
      from picked p
      join recordings r on r.id = p.id
      order by ${orderAfterPick}`)
  }

  // Fast path 2: minRating filter — start from the user's ratings index.
  if (ctx.filters.minRating != null) {
    return db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
      with picked as (
        select r.id, r.popularity, ${playCountExpr('r.id')} as plays
        from ratings rt
        join recordings r on r.id = rt.entity_id and r.merged_into_id is null
        where rt.user_id = ${ctx.userId} and rt.entity_type = 'recording' and rt.rating >= ${ctx.filters.minRating}
          and ${scopeCond} ${ownCond} ${losslessRecCond} ${playCondFor('r.id')}
        order by ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
        limit ${MAX_POOL}
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.popularity, p.plays
      from picked p
      join recordings r on r.id = p.id
      order by ${orderAfterPick}`)
  }

  // Fast path 3: personal library only (`libraryIncludesServerMusic` is false) — start from `likes`.
  if (!useCollection) {
    return db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
      with personal as (${personalLibraryIds(ctx.userId, ctx.ownedOnly, ctx.salt)}),
      picked as (
        select r.id, r.popularity, ${playCountExpr('r.id')} as plays
        from personal pl
        join recordings r on r.id = pl.id and r.merged_into_id is null
        where true ${ownCond} ${losslessRecCond} ${playCondFor('r.id')}
        order by ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
        limit ${MAX_POOL}
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.popularity, p.plays
      from picked p
      join recordings r on r.id = p.id
      order by ${orderAfterPick}`)
  }

  // Fast path 4: year or genre filter pushed down to the small `albums` / `artists` tables.
  const hasYear = ctx.filters.yearFrom != null || ctx.filters.yearTo != null
  const patArray = genrePatternsArray(ctx.filters.includeGenres)
  if (hasYear || patArray) {
    const yearFromCond = ctx.filters.yearFrom != null ? sql`and ${albumYear} >= ${ctx.filters.yearFrom}` : sql``
    const yearToCond = ctx.filters.yearTo != null ? sql`and ${albumYear} <= ${ctx.filters.yearTo}` : sql``
    const fileScopeCond = source.scope === 'server'
      ? collectionFile('mf')
      : sql`(mf.missing_since is null or mf.remote)`
    const albumOwnedCond = source.scope === 'server' || ctx.ownedOnly
      ? sql`and exists (select 1 from media_files mf where mf.album_id = al.id and ${fileScopeCond} and mf.recording_id is not null)`
      : sql``

    if (hasYear) {
      const genreAlbumCond = patArray
        ? sql`and (
            ${genreColMatch(sql`al.genres`, patArray)}
            or ${genreColMatch(sql`ar.genres`, patArray)}
            or exists (
              select 1 from album_artists aa join artists a2 on a2.id = aa.artist_id
              where aa.album_id = al.id and ${genreColMatch(sql`a2.genres`, patArray)}
            )
          )`
        : sql``
      const yearScopeCheck = source.scope === 'server'
        ? sql`true`
        : scopeCond
      return db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
        with year_albums as materialized (
          select al.id from albums al
          left join artists ar on ar.id = al.primary_artist_id
          where al.merged_into_id is null ${yearFromCond} ${yearToCond} ${genreAlbumCond}
        ),
        matching_albums as materialized (
          select al.id from year_albums al
          where true ${albumOwnedCond}
          order by ${shuffle('al.id', ctx.salt)}
          limit 45
        ),
        candidates as (
          select track.id from matching_albums ma
          cross join lateral (
            select mf.recording_id as id from media_files mf
            where mf.album_id = ma.id and ${fileScopeCond} and mf.recording_id is not null
            order by ${shuffle('mf.recording_id', ctx.salt)} limit 12
          ) track
          ${source.scope === 'library' && !ctx.ownedOnly ? sql`
          union
          select track.id from likes saved
          join albums al on al.id = saved.entity_id
          cross join lateral (
            select rt.recording_id as id from release_tracks rt
            where rt.release_id = ${canonicalRelease('al')}
            order by ${shuffle('rt.recording_id', ctx.salt)} limit 12
          ) track
          where saved.user_id = ${ctx.userId} and saved.entity_type = 'album'
            and al.id in (select id from matching_albums)` : sql``}
        ),
        picked as (
          select r.id, r.popularity, ${playCountExpr('r.id')} as plays
          from candidates c
          join recordings r on r.id = c.id and r.merged_into_id is null
          where ${yearScopeCheck} ${ownCond} ${losslessRecCond} ${playCondFor('r.id')}
          order by ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
          limit ${MAX_POOL}
        )
        select p.id, ${bestYearAlbum()} as "albumId", p.popularity, p.plays
        from picked p
        join recordings r on r.id = p.id
        order by ${orderAfterPick}`)
    }

    // Only `includeGenres` (no year bounds): match albums and artists first, with bounded LATERAL probes.
    const artistOwnedCond = source.scope === 'server' || ctx.ownedOnly
      ? sql`and exists (
          select 1 from recordings r2 join media_files mf on mf.recording_id = r2.id
          where r2.primary_artist_id = ar.id and r2.merged_into_id is null and ${fileScopeCond}
        )`
      : sql``
    const genreScopeCheck = source.scope === 'server'
      ? sql`exists (select 1 from media_files mf where mf.recording_id = r.id and ${collectionFile('mf')})`
      : scopeCond
    return db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
      with genre_artists as materialized (
        select ar.id from artists ar
        where ar.merged_into_id is null and ${genreColMatch(sql`ar.genres`, patArray!)}
      ),
      matching_artists as materialized (
        select ar.id from genre_artists ar
        where true ${artistOwnedCond}
        order by ${shuffle('ar.id', ctx.salt)}
        limit 35
      ),
      genre_albums as materialized (
        select al.id from albums al
        where al.merged_into_id is null and ${genreColMatch(sql`al.genres`, patArray!)}
      ),
      matching_albums as materialized (
        select al.id from genre_albums al
        where true ${albumOwnedCond}
        order by ${shuffle('al.id', ctx.salt)}
        limit 35
      ),
      candidates as (
        select track.id from matching_albums ma
        cross join lateral (
          select mf.recording_id as id from media_files mf
          where mf.album_id = ma.id and ${fileScopeCond} and mf.recording_id is not null
          order by ${shuffle('mf.recording_id', ctx.salt)} limit 12
        ) track
        union
        select track.id from matching_artists ma
        cross join lateral (
          select r.id from recordings r
          where r.primary_artist_id = ma.id and r.merged_into_id is null
          order by ${shuffle('r.id', ctx.salt)} limit 10
        ) track
        union
        select track.id from matching_artists ma
        cross join lateral (
          select ra.recording_id as id from recording_artists ra
          where ra.artist_id = ma.id
          order by ${shuffle('ra.recording_id', ctx.salt)} limit 10
        ) track
      ),
      picked as (
        select r.id, r.popularity, ${playCountExpr('r.id')} as plays
        from candidates c
        join recordings r on r.id = c.id and r.merged_into_id is null
        where ${genreScopeCheck} ${ownCond} ${losslessRecCond} ${playCondFor('r.id')}
        order by ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
        limit ${MAX_POOL}
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.popularity, p.plays
      from picked p
      join recordings r on r.id = p.id
      order by ${orderAfterPick}`)
  }

  // Fast path 4b: sonic bounds pushed down directly to `sonic_analyses` (using the partial B-tree
  // indexes on `energy`, `bpm`, and `danceability`) so selective sonic presets/filters never
  // rely on sampling 250 random tracks and post-filtering them down to a handful of survivors.
  if (hasAnySonicBound(ctx.sonicBounds)) {
    const bounds = ctx.sonicBounds
    const fileScopeCond = source.scope === 'server'
      ? collectionFile('mf')
      : sql`(mf.missing_since is null or mf.remote)`
    const marginE = ctx.softSonic ? 0.14 : 0
    const marginB = ctx.softSonic ? 15 : 0
    const marginD = ctx.softSonic ? 0.18 : 0
    const sonicConds: SQL[] = [sql`s.version is not null and s.error is null`]
    if (bounds.energyMin != null) sonicConds.push(sql`s.energy >= ${Math.max(0, bounds.energyMin - marginE)}`)
    if (bounds.energyMax != null) sonicConds.push(sql`s.energy <= ${Math.min(1, bounds.energyMax + marginE)}`)
    if (bounds.danceabilityMin != null) sonicConds.push(sql`s.danceability >= ${Math.max(0, bounds.danceabilityMin - marginD)}`)
    if (bounds.danceabilityMax != null) sonicConds.push(sql`s.danceability <= ${Math.min(1, bounds.danceabilityMax + marginD)}`)
    if (bounds.bpmMin != null || bounds.bpmMax != null) {
      if (ctx.softSonic) {
        const lo = bounds.bpmMin != null ? bounds.bpmMin - marginB : 0
        const hi = bounds.bpmMax != null ? bounds.bpmMax + marginB : 999
        sonicConds.push(sql`s.bpm is not null and (
          (s.bpm between ${lo} and ${hi})
          or (s.bpm * 2 between ${lo} and ${hi})
          or (s.bpm / 2 between ${lo} and ${hi})
        )`)
      } else {
        if (bounds.bpmMin != null) sonicConds.push(sql`s.bpm >= ${bounds.bpmMin}`)
        if (bounds.bpmMax != null) sonicConds.push(sql`s.bpm <= ${bounds.bpmMax}`)
      }
    }
    const extraFileConds: SQL[] = []
    if (ctx.filters.losslessOnly) extraFileConds.push(sql`and mf.lossless`)
    if (ctx.filters.durationMinSec != null) extraFileConds.push(sql`and (mf.duration_ms = 0 or mf.duration_ms >= ${ctx.filters.durationMinSec * 1000})`)
    if (ctx.filters.durationMaxSec != null) extraFileConds.push(sql`and (mf.duration_ms = 0 or mf.duration_ms <= ${ctx.filters.durationMaxSec * 1000})`)
    const extraFileSql = extraFileConds.length > 0 ? sql.join(extraFileConds, sql` `) : sql``
    const topicPat = ctx.softSonic ? genrePatternsArray(ctx.topicGenres) : null
    const topicMatchExpr = topicPat
      ? sql`coalesce(${genreColMatch(sql`al.genres`, topicPat)} or ${genreColMatch(sql`ar.genres`, topicPat)}, false)`
      : sql`false`
    const inExactExpr = ctx.softSonic
      ? sql`(
          (${bounds.energyMin == null ? sql`true` : sql`s.energy >= ${bounds.energyMin}`})
          and (${bounds.energyMax == null ? sql`true` : sql`s.energy <= ${bounds.energyMax}`})
          and (${bounds.danceabilityMin == null ? sql`true` : sql`s.danceability >= ${bounds.danceabilityMin}`})
          and (${bounds.danceabilityMax == null ? sql`true` : sql`s.danceability <= ${bounds.danceabilityMax}`})
        )`
      : sql`true`

    const sonicRows = await db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
      with matched as (
        select distinct on (mf.recording_id)
          mf.recording_id as id,
          ${topicMatchExpr} as "topicMatch",
          ${inExactExpr} as "inExact"
        from sonic_analyses s
        join media_files mf on mf.id = s.file_id
        left join albums al on al.id = mf.album_id
        left join artists ar on ar.id = al.primary_artist_id
        where ${sql.join(sonicConds, sql` and `)}
          and mf.recording_id is not null and ${fileScopeCond} ${extraFileSql} ${playCondFor('mf.recording_id')}
        order by mf.recording_id, "topicMatch" desc, "inExact" desc
      ),
      picked as (
        select r.id, r.popularity, ${playCountExpr('r.id')} as plays, m."topicMatch", m."inExact"
        from matched m
        join recordings r on r.id = m.id and r.merged_into_id is null
        where true ${ownCond} ${losslessRecCond}
        order by m."topicMatch" desc, m."inExact" desc, ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
        limit ${MAX_POOL}
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.popularity, p.plays
      from picked p
      join recordings r on r.id = p.id
      order by p."topicMatch" desc, p."inExact" desc, ${orderAfterPick}`)

    if (sonicRows.length > 0 || !ctx.softSonic) {
      // In strict mode, if only BPM was requested and no `sonic_analyses` matched, fall through so
      // tag-only / Deezer BPM hints can still be found by the multi-pivot scan.
      const bpmOnly = bounds.bpmMin != null || bounds.bpmMax != null
        ? (bounds.energyMin == null && bounds.energyMax == null && bounds.danceabilityMin == null && bounds.danceabilityMax == null)
        : false
      if (sonicRows.length > 0 || !bpmOnly) return sonicRows
    }
  }

  // Fast path 5: seeded multi-pivot B-tree range scan on `media_files_collection_recording`.
  const [bounds] = await db.execute<{ minId: string | null; maxId: string | null }>(sql`
    select
      (select f.recording_id from media_files f where ${collectionFile('f')} and f.recording_id is not null order by f.recording_id asc limit 1) as "minId",
      (select f.recording_id from media_files f where ${collectionFile('f')} and f.recording_id is not null order by f.recording_id desc limit 1) as "maxId"`)

  if (!bounds?.minId || !bounds.maxId) {
    if (source.scope === 'server') return []
    return db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
      with personal as (${personalLibraryIds(ctx.userId, ctx.ownedOnly, ctx.salt)}),
      picked as (
        select r.id, r.popularity, ${playCountExpr('r.id')} as plays
        from personal pl
        join recordings r on r.id = pl.id and r.merged_into_id is null
        where true ${ownCond} ${losslessRecCond} ${playCondFor('r.id')}
        order by ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
        limit ${MAX_POOL}
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.popularity, p.plays
      from picked p
      join recordings r on r.id = p.id
      order by ${orderAfterPick}`)
  }

  const [p0, p1, p2, p3] = samplePivots(bounds.minId, bounds.maxId, ctx.random)
  const fileFilters: SQL[] = []
  if (ctx.filters.losslessOnly) fileFilters.push(sql`and f.lossless`)
  if (ctx.filters.durationMinSec != null) fileFilters.push(sql`and (f.duration_ms = 0 or f.duration_ms >= ${ctx.filters.durationMinSec * 1000})`)
  if (ctx.filters.durationMaxSec != null) fileFilters.push(sql`and (f.duration_ms = 0 or f.duration_ms <= ${ctx.filters.durationMaxSec * 1000})`)
  const fileFilter = fileFilters.length > 0 ? sql.join(fileFilters, sql` `) : sql``
  const branchPlayCond = playCondFor('f.recording_id')
  const branchLimit = 90
  const personalBranch = source.scope === 'library'
    ? sql`union
      (select pl.id from (${personalLibraryIds(ctx.userId, ctx.ownedOnly, ctx.salt, { recordings: 40, albums: 8, perAlbum: 8 })}) pl
       where true ${playCondFor('pl.id')}
       order by ${shuffle('pl.id', ctx.salt)} limit 40)`
    : sql``

  const rows = await db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
    with sample as (
      (select distinct f.recording_id as id from media_files f
       where ${collectionFile('f')} and f.recording_id is not null and f.recording_id < ${p0}::uuid ${fileFilter} ${branchPlayCond}
       order by f.recording_id asc limit ${branchLimit})
      union
      (select distinct f.recording_id as id from media_files f
       where ${collectionFile('f')} and f.recording_id is not null and f.recording_id >= ${p0}::uuid ${fileFilter} ${branchPlayCond}
       order by f.recording_id asc limit ${branchLimit})
      union
      (select distinct f.recording_id as id from media_files f
       where ${collectionFile('f')} and f.recording_id is not null and f.recording_id >= ${p1}::uuid ${fileFilter} ${branchPlayCond}
       order by f.recording_id asc limit ${branchLimit})
      union
      (select distinct f.recording_id as id from media_files f
       where ${collectionFile('f')} and f.recording_id is not null and f.recording_id >= ${p2}::uuid ${fileFilter} ${branchPlayCond}
       order by f.recording_id asc limit ${branchLimit})
      union
      (select distinct f.recording_id as id from media_files f
       where ${collectionFile('f')} and f.recording_id is not null and f.recording_id >= ${p3}::uuid ${fileFilter} ${branchPlayCond}
       order by f.recording_id asc limit ${branchLimit})
      ${personalBranch}
    ),
    picked as (
      select r.id, r.popularity, ${playCountExpr('r.id')} as plays
      from sample s
      join recordings r on r.id = s.id and r.merged_into_id is null
      where true ${ownCond} ${losslessRecCond}
      order by ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
      limit ${MAX_POOL}
    )
    select p.id, ${bestAlbumOf()} as "albumId", p.popularity, p.plays
    from picked p
    join recordings r on r.id = p.id
    order by ${orderAfterPick}`)

  // If a skewed small/sparse collection hit the per-branch cap without reaching MAX_POOL, scan from start up to MAX_POOL.
  if (rows.length >= branchLimit && rows.length < MAX_POOL) {
    return db.execute<{ id: string; albumId: string | null; popularity: number | null; plays: number }>(sql`
      with sample as (
        (select distinct f.recording_id as id from media_files f
         where ${collectionFile('f')} and f.recording_id is not null ${fileFilter} ${branchPlayCond}
         order by f.recording_id asc limit ${MAX_POOL})
        ${personalBranch}
      ),
      picked as (
        select r.id, r.popularity, ${playCountExpr('r.id')} as plays
        from sample s
        join recordings r on r.id = s.id and r.merged_into_id is null
        where true ${ownCond} ${losslessRecCond}
        order by ${maxPlays === 1 ? sql`plays asc, ` : sql``}${shuffle('r.id', ctx.salt)}
        limit ${MAX_POOL}
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.popularity, p.plays
      from picked p
      join recordings r on r.id = p.id
      order by ${orderAfterPick}`)
  }

  return rows
}

async function resolveLibrary(source: MixLibrarySource, ctx: SourceContext): Promise<SourceCandidate[]> {
  const useCollection = source.scope === 'server' || ctx.includesServer
  const scopeCond = libraryScopeCondition(source, ctx)
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``

  if (source.focus === 'favorites') {
    const rows = await db.execute<{ id: string; albumId: string | null; liked: boolean; rating: number | null; plays: number }>(sql`
      with play_counts as materialized (
        select p.recording_id as id, count(*)::int as plays
        from plays p
        where p.user_id = ${ctx.userId} and ${tastePlay('p')}
        group by p.recording_id
      ),
      user_likes as materialized (
        select l.entity_id as id from likes l
        where l.user_id = ${ctx.userId} and l.entity_type = 'recording'
      ),
      user_ratings as materialized (
        select rt.entity_id as id, rt.rating from ratings rt
        where rt.user_id = ${ctx.userId} and rt.entity_type = 'recording'
      ),
      fav_ids as (
        select id from user_likes
        union
        select id from user_ratings where rating >= 4
        union
        select id from play_counts
      ),
      picked as (
        select r.id,
          (ul.id is not null) as liked,
          ur.rating as rating,
          coalesce(pc.plays, 0)::int as plays
        from fav_ids f
        join recordings r on r.id = f.id and r.merged_into_id is null
        left join user_likes ul on ul.id = r.id
        left join user_ratings ur on ur.id = r.id
        left join play_counts pc on pc.id = r.id
        where ${scopeCond} ${ownCond}
        order by liked desc, rating desc nulls last, plays desc, ${shuffle('r.id', ctx.salt)}
        limit ${MAX_POOL}
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.liked, p.rating, p.plays
      from picked p
      join recordings r on r.id = p.id
      order by p.liked desc, p.rating desc nulls last, p.plays desc, ${shuffle('p.id', ctx.salt)}`)
    return keepPlayable(rows.map((row) => ({
      recordingId: row.id,
      albumId: row.albumId,
      score: (row.liked ? 2 : 0) + ((row.rating ?? 0) / 5) + Math.min(2, row.plays * 0.25) + 0.15 * ctx.random(),
    })), ctx.ownedOnly)
  }

  if (source.focus === 'unheard') {
    const rows = await resolveLibrarySample(source, ctx, 0)
    return keepPlayable(rows.map((row) => ({
      recordingId: row.id,
      albumId: row.albumId,
      score: 1 + (row.popularity ?? 0) * 0.2 + 0.3 * ctx.random(),
    })), ctx.ownedOnly)
  }

  if (source.focus === 'deepCuts') {
    // Tracks with <= 1 play by artists or albums the user likes or plays.
    let affinityRows: { id: string; albumId: string | null; plays: number; affinity: boolean }[]
    if (!useCollection) {
      // Personal library only: start from lateral-sampled `likes` and evaluate affinity in memory/indexes.
      affinityRows = await db.execute<{ id: string; albumId: string | null; plays: number; affinity: boolean }>(sql`
        with user_plays as materialized (
          select p.recording_id as id,
            count(*)::int as plays,
            count(*) filter (where ${tastePlay('p')})::int as taste_plays
          from plays p
          where p.user_id = ${ctx.userId} and not p.skipped
          group by p.recording_id
        ),
        liked_or_played_artists as materialized (
          select entity_id as id from likes where user_id = ${ctx.userId} and entity_type = 'artist'
          union
          select artist_id as id from (
            select ${playArtist('r2')} as artist_id, sum(up.taste_plays) as total
            from user_plays up join recordings r2 on r2.id = up.id
            where up.taste_plays > 0
            group by 1
          ) a where artist_id is not null and total >= 2
        ),
        liked_or_played_albums as materialized (
          select entity_id as id from likes where user_id = ${ctx.userId} and entity_type = 'album'
          union
          select p2.album_id as id from plays p2
          where p2.user_id = ${ctx.userId} and ${tastePlay('p2')} and p2.album_id is not null
          group by 1 having count(*) >= 2
        ),
        personal as (${personalLibraryIds(ctx.userId, ctx.ownedOnly, ctx.salt)}),
        picked as (
          select r.id,
            coalesce(up.plays, 0)::int as plays,
            (
              r.primary_artist_id in (select id from liked_or_played_artists)
              or exists (select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id in (select id from liked_or_played_artists))
              or exists (
                select 1 from media_files mf where mf.recording_id = r.id and (mf.missing_since is null or mf.remote)
                  and mf.album_id in (select id from liked_or_played_albums)
              )
              ${ctx.ownedOnly ? sql`` : sql`
              or exists (
                select 1 from release_tracks rt join releases rel on rel.id = rt.release_id
                where rt.recording_id = r.id and rel.album_id in (select id from liked_or_played_albums)
              )`}
            ) as affinity
          from personal pl
          join recordings r on r.id = pl.id and r.merged_into_id is null
          left join user_plays up on up.id = r.id
          where coalesce(up.plays, 0) <= 1 ${ownCond}
          order by affinity desc, plays asc, ${shuffle('r.id', ctx.salt)}
          limit ${MAX_POOL}
        )
        select p.id, ${bestAlbumOf()} as "albumId", p.plays, p.affinity
        from picked p
        join recordings r on r.id = p.id
        order by p.affinity desc, p.plays asc, ${shuffle('p.id', ctx.salt)}`)
    } else {
      // Server collection included: sample affinity artists & albums first, then pull bounded tracks via LATERAL.
      const fileScopeCond = source.scope === 'server'
        ? collectionFile('mf')
        : sql`(mf.missing_since is null or mf.remote)`
      const fastScopeCond = source.scope === 'server'
        ? sql`exists (select 1 from media_files mf where mf.recording_id = r.id and ${collectionFile('mf')})`
        : ctx.ownedOnly
          ? hasPresentFile('r.id')
          : scopeCond
      affinityRows = await db.execute<{ id: string; albumId: string | null; plays: number; affinity: boolean }>(sql`
        with user_plays as materialized (
          select p.recording_id as id,
            count(*)::int as plays,
            count(*) filter (where ${tastePlay('p')})::int as taste_plays
          from plays p
          where p.user_id = ${ctx.userId} and not p.skipped
          group by p.recording_id
        ),
        liked_or_played_artists as materialized (
          select id from (
            select entity_id as id from likes where user_id = ${ctx.userId} and entity_type = 'artist'
            union
            select artist_id as id from (
              select ${playArtist('r2')} as artist_id, sum(up.taste_plays) as total
              from user_plays up join recordings r2 on r2.id = up.id
              where up.taste_plays > 0
              group by 1
            ) a where artist_id is not null and total >= 2
          ) all_artists
          order by ${shuffle('id', ctx.salt)}
          limit 40
        ),
        liked_or_played_albums as materialized (
          select id from (
            select entity_id as id from likes where user_id = ${ctx.userId} and entity_type = 'album'
            union
            select p2.album_id as id from plays p2
            where p2.user_id = ${ctx.userId} and ${tastePlay('p2')} and p2.album_id is not null
            group by 1 having count(*) >= 2
          ) all_albums
          order by ${shuffle('id', ctx.salt)}
          limit 40
        ),
        candidates as (
          select track.id from liked_or_played_artists la
          cross join lateral (
            select r.id from recordings r
            where r.primary_artist_id = la.id and r.merged_into_id is null
            order by ${shuffle('r.id', ctx.salt)} limit 15
          ) track
          union
          select track.id from liked_or_played_artists la
          cross join lateral (
            select ra.recording_id as id from recording_artists ra
            where ra.artist_id = la.id
            order by ${shuffle('ra.recording_id', ctx.salt)} limit 15
          ) track
          union
          select track.id from liked_or_played_albums la
          cross join lateral (
            select mf.recording_id as id from media_files mf
            where mf.album_id = la.id and mf.recording_id is not null and ${fileScopeCond}
            order by ${shuffle('mf.recording_id', ctx.salt)} limit 12
          ) track
          ${source.scope === 'library' && !ctx.ownedOnly ? sql`
          union
          select track.id from liked_or_played_albums la
          join albums al on al.id = la.id
          cross join lateral (
            select rt.recording_id as id from release_tracks rt
            where rt.release_id = ${canonicalRelease('al')}
            order by ${shuffle('rt.recording_id', ctx.salt)} limit 12
          ) track` : sql``}
        ),
        picked as (
          select r.id, coalesce(up.plays, 0)::int as plays, true as affinity
          from candidates c
          join recordings r on r.id = c.id and r.merged_into_id is null
          left join user_plays up on up.id = r.id
          where coalesce(up.plays, 0) <= 1 and ${fastScopeCond} ${ownCond}
          order by plays asc, ${shuffle('r.id', ctx.salt)}
          limit ${MAX_POOL}
        )
        select p.id, ${bestAlbumOf()} as "albumId", p.plays, p.affinity
        from picked p
        join recordings r on r.id = p.id
        order by p.plays asc, ${shuffle('p.id', ctx.salt)}`)

      if (affinityRows.length === 0) {
        const fallback = await resolveLibrarySample(source, ctx, 1)
        affinityRows = fallback.map((row) => ({ id: row.id, albumId: row.albumId, plays: row.plays, affinity: false }))
      }
    }

    const withAffinity = affinityRows.filter((row) => row.affinity)
    const chosen = withAffinity.length > 0 ? withAffinity : affinityRows
    return keepPlayable(chosen.map((row) => ({
      recordingId: row.id,
      albumId: row.albumId,
      score: (row.affinity ? 1.5 : 0.8) + (row.plays === 0 ? 0.2 : 0) + 0.3 * ctx.random(),
    })), ctx.ownedOnly)
  }

  // focus === 'all'
  const rows = await resolveLibrarySample(source, ctx, null)
  return keepPlayable(rows.map((row) => ({
    recordingId: row.id,
    albumId: row.albumId,
    score: 1 + (row.popularity ?? 0) * 0.2 + 0.5 * ctx.random(),
  })), ctx.ownedOnly)
}

// ---------------------------------------------------------------------------
// 3. Releases (Release Radar)
// ---------------------------------------------------------------------------

async function resolveReleases(source: MixReleasesSource, ctx: SourceContext): Promise<SourceCandidate[]> {
  const cutoffMs = Date.now() - source.windowDays * 86_400_000
  const maxFutureMs = Date.now() + 7 * 86_400_000
  const minYear = new Date(cutoffMs).getUTCFullYear() - 1
  const singleClause = source.includeSingles ? sql`` : sql`and a.type <> 'single'`

  const albumRows = await db.execute<{ id: string; releaseDate: string | null; year: number | null }>(sql`
    with my_artists as (
      select entity_id as id from likes where user_id = ${ctx.userId} and entity_type = 'artist'
      union
      select aa.artist_id as id from album_artists aa where ${albumIsMember('aa.album_id', ctx.userId)}
      union
      select ${playArtist('r')} as id from plays p join recordings r on r.id = p.recording_id
      where p.user_id = ${ctx.userId} and ${tastePlay('p')} and p.started_at > now() - interval '365 days'
    )
    select a.id, a.release_date as "releaseDate", a.year
    from albums a
    where a.merged_into_id is null and a.edition_of_id is null ${singleClause}
      and (a.year >= ${minYear} or a.release_date is not null)
      and (
        a.primary_artist_id in (select id from my_artists)
        or exists (select 1 from album_artists aa where aa.album_id = a.id and aa.artist_id in (select id from my_artists))
      )
    order by a.release_date desc nulls last, a.year desc nulls last, a.id
    limit 200`)

  const recentAlbums = albumRows
    .map((row) => ({ id: row.id, releasedMs: parseReleaseDateMs(row.releaseDate, row.year) }))
    .filter((row): row is { id: string; releasedMs: number } => row.releasedMs !== null && row.releasedMs >= cutoffMs && row.releasedMs <= maxFutureMs)
    .sort((a, b) => b.releasedMs - a.releasedMs)
    .slice(0, 60)

  if (recentAlbums.length === 0) return []
  const albumDate = new Map(recentAlbums.map((a) => [a.id, a.releasedMs]))
  const albumIds = recentAlbums.map((a) => a.id)
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``

  const tracks = await db.execute<{ id: string; albumId: string; place: number; popularity: number | null }>(sql`
    with listed as (
      select a.id as album_id, rt.recording_id as id, rt.disc * 10000 + rt.position as place
      from albums a join release_tracks rt on rt.release_id = ${canonicalRelease('a')}
      where a.id = any(${uuidArray(albumIds)})
      union all
      select f.album_id, f.recording_id as id, 100000000 as place
      from media_files f
      where f.album_id = any(${uuidArray(albumIds)}) and f.recording_id is not null and (f.missing_since is null or f.remote)
    )
    select r.id, l.album_id as "albumId", min(l.place)::int as place, r.popularity
    from listed l join recordings r on r.id = l.id and r.merged_into_id is null
    where true ${ownCond}
    group by r.id, l.album_id, r.popularity
    order by r.popularity desc nulls last, min(l.place), r.id
    limit ${MAX_POOL}`)

  const span = Math.max(1, Date.now() - cutoffMs)
  const candidates = tracks.map((row) => {
    const releasedMs = albumDate.get(row.albumId) ?? cutoffMs
    const recency = Math.max(0, Math.min(1, (releasedMs - cutoffMs) / span))
    return {
      recordingId: row.id,
      albumId: row.albumId,
      score: 1 + recency * 2 + (row.popularity ?? 0) * 0.3 - Math.min(0.2, (row.place % 10000) * 0.005),
    }
  })

  return keepPlayable(dedupeCandidates(candidates), ctx.ownedOnly)
}

// ---------------------------------------------------------------------------
// 4. Trending
// ---------------------------------------------------------------------------

async function resolveTrending(source: MixTrendingSource, ctx: SourceContext): Promise<SourceCandidate[]> {
  const effectiveGenre = source.scope === 'genre'
    ? (source.genre ?? ctx.filters.includeGenres[0] ?? null)
    : null

  const effectiveWaitMs = Math.min(TRENDING_WAIT_MS, Math.max(0, ctx.externalBudgetMs))
  const chartIds = effectiveWaitMs > 0
    ? await trendingTrackRows({ genre: effectiveGenre, limit: 80, waitMs: effectiveWaitMs })
    : []
  const candidates: SourceCandidate[] = []

  if (chartIds.length > 0) {
    const albumRows = await db.execute<{ id: string; albumId: string | null }>(sql`
      select r.id, ${bestAlbumOf()} as "albumId"
      from recordings r where r.id = any(${uuidArray(chartIds)}) and r.merged_into_id is null`)
    const albumOfId = new Map(albumRows.map((row) => [row.id, row.albumId]))
    chartIds.forEach((id, index) => {
      if (!albumOfId.has(id)) return
      candidates.push({
        recordingId: id,
        albumId: albumOfId.get(id) ?? null,
        score: 2 - (0.8 * index) / chartIds.length,
        trustedTopic: Boolean(effectiveGenre),
      })
    })
  }

  const playableChart = await keepPlayable(dedupeCandidates(candidates), ctx.ownedOnly)
  if (playableChart.length >= 30) return playableChart

  // Fallback / supplement: aggregate 90-day plays first, then fill with top popularity only if < 120.
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  const chartSet = new Set(playableChart.map((c) => c.recordingId))
  let fallbackRows: { id: string; albumId: string | null; plays: number; popularity: number | null }[]

  if (effectiveGenre) {
    const patArray = genrePatternsArray([effectiveGenre])
    if (!patArray) {
      fallbackRows = []
    } else {
      const albumOwned = ctx.ownedOnly
        ? sql`and coalesce((select true from media_files mf where mf.album_id = al.id and (mf.missing_since is null or mf.remote) and mf.recording_id is not null limit 1), false)`
        : sql``
      const artistOwned = ctx.ownedOnly
        ? sql`and exists (
            select 1 from recordings r2 join media_files mf on mf.recording_id = r2.id
            where r2.primary_artist_id = ar.id and r2.merged_into_id is null and (mf.missing_since is null or mf.remote)
          )`
        : sql``
      const playedGenreRows = await db.execute<{ id: string; albumId: string | null; plays: number; popularity: number | null }>(sql`
        with genre_artists as materialized (
          select ar.id from artists ar
          where ar.merged_into_id is null and ${genreColMatch(sql`ar.genres`, patArray)}
        ),
        matching_artists as materialized (
          select ar.id from genre_artists ar
          where true ${artistOwned}
        ),
        genre_albums as materialized (
          select al.id from albums al
          where al.merged_into_id is null and ${genreColMatch(sql`al.genres`, patArray)}
        ),
        matching_albums as materialized (
          select al.id from genre_albums al
          where true ${albumOwned}
        ),
        recent_plays as materialized (
          select p.recording_id as id, count(*)::int as plays
          from plays p
          where (exists (select 1 from matching_artists) or exists (select 1 from matching_albums))
            and ${tastePlay('p')} and p.started_at > now() - interval '90 days'
          group by p.recording_id
          order by count(*) desc
          limit 1200
        ),
        picked as (
          select r.id, rp.plays, r.popularity
          from recent_plays rp
          join recordings r on r.id = rp.id and r.merged_into_id is null
          where true ${ownCond}
            and (
              r.primary_artist_id in (select id from matching_artists)
              or exists (select 1 from media_files mf where mf.recording_id = r.id and (mf.missing_since is null or mf.remote) and mf.album_id in (select id from matching_albums))
              or r.album_hint_id in (select id from matching_albums)
              ${ctx.ownedOnly ? sql`` : sql`or exists (select 1 from release_tracks rt join releases rel on rel.id = rt.release_id where rt.recording_id = r.id and rel.album_id in (select id from matching_albums))`}
            )
          order by rp.plays desc, r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)}
          limit 120
        )
        select p.id, ${bestAlbumOf()} as "albumId", p.plays, p.popularity
        from picked p
        join recordings r on r.id = p.id
        order by p.plays desc, p.popularity desc nulls last, ${shuffle('p.id', ctx.salt)}`)

      fallbackRows = playedGenreRows
      if (fallbackRows.length < 120) {
        const excludeIds = [...chartSet, ...fallbackRows.map((row) => row.id)]
        const popularGenre = await tracksByGenres([effectiveGenre], ctx, 120 - fallbackRows.length, excludeIds)
        fallbackRows = [
          ...fallbackRows,
          ...popularGenre.map((row) => ({ id: row.id, albumId: row.albumId, plays: 0, popularity: row.popularity })),
        ]
      }
    }
  } else {
    const playedRows = await db.execute<{ id: string; albumId: string | null; plays: number; popularity: number | null }>(sql`
      with recent_plays as (
        select p.recording_id as id, count(*)::int as plays
        from plays p
        where ${tastePlay('p')} and p.started_at > now() - interval '90 days'
        group by p.recording_id
        order by count(*) desc
        limit 600
      ),
      picked as (
        select r.id, rp.plays, r.popularity
        from recent_plays rp
        join recordings r on r.id = rp.id and r.merged_into_id is null
        where true ${ownCond}
        order by rp.plays desc, r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)}
        limit 120
      )
      select p.id, ${bestAlbumOf()} as "albumId", p.plays, p.popularity
      from picked p
      join recordings r on r.id = p.id
      order by p.plays desc, p.popularity desc nulls last, ${shuffle('p.id', ctx.salt)}`)

    fallbackRows = playedRows
    if (fallbackRows.length < 120) {
      const remaining = 120 - fallbackRows.length
      const excludeIds = [...chartSet, ...fallbackRows.map((row) => row.id)]
      const excludeCond = excludeIds.length > 0 ? sql`and not (r.id = any(${uuidArray(excludeIds)}))` : sql``
      const ownBulkCond = ctx.ownedOnly
        ? sql`and exists (select 1 from media_files f where f.recording_id = r.id and (f.missing_since is null or f.remote))`
        : sql``
      const popularRows = await db.execute<{ id: string; albumId: string | null; plays: number; popularity: number | null }>(sql`
        with picked as (
          select r.id, r.popularity
          from recordings r
          where r.merged_into_id is null ${excludeCond} ${ownBulkCond}
          order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)}
          limit ${remaining}
        )
        select p.id, ${bestAlbumOf()} as "albumId", 0::int as plays, p.popularity
        from picked p
        join recordings r on r.id = p.id
        order by p.popularity desc nulls last, ${shuffle('p.id', ctx.salt)}`)
      fallbackRows = [...fallbackRows, ...popularRows]
    }
  }

  const fallback = await keepPlayable(
    fallbackRows
      .filter((row) => !chartSet.has(row.id))
      .map((row, index) => ({
        recordingId: row.id,
        albumId: row.albumId,
        score: 0.8 - (0.5 * index) / Math.max(1, fallbackRows.length) + Math.min(0.4, row.plays * 0.05) + (row.popularity ?? 0) * 0.2,
      })),
    ctx.ownedOnly,
  )

  return [...playableChart, ...fallback]
}

// ---------------------------------------------------------------------------
// 5. History
// ---------------------------------------------------------------------------

async function resolveHistory(source: MixHistorySource, ctx: SourceContext): Promise<SourceCandidate[]> {
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``

  if (source.mode === 'mostPlayed') {
    const rows = await db.execute<{ id: string; albumId: string | null; plays: number }>(sql`
      select p.recording_id as id,
        coalesce((array_agg(p.album_id order by p.started_at desc))[1], ${bestAlbumOf()}) as "albumId",
        count(*)::int as plays
      from plays p join recordings r on r.id = p.recording_id and r.merged_into_id is null
      where p.user_id = ${ctx.userId} and ${tastePlay('p')}
        and p.started_at >= now() - make_interval(days => ${source.lookbackDays})
        ${ownCond}
      group by p.recording_id, r.id
      order by count(*) desc, max(p.started_at) desc
      limit ${MAX_POOL}`)
    const top = Math.max(1, rows[0]?.plays ?? 1)
    return keepPlayable(rows.map((row) => ({
      recordingId: row.id,
      albumId: row.albumId,
      score: 1 + (row.plays / top) + 0.05 * ctx.random(),
    })), ctx.ownedOnly)
  }

  if (source.mode === 'rediscover') {
    const quietDays = source.notPlayedInDays ?? 60
    const quietCond = quietDays > 0
      ? sql`and not exists (
          select 1 from plays recent
          where recent.user_id = ${ctx.userId} and recent.recording_id = p.recording_id
            and not recent.skipped and not recent.exclude_from_taste
            and recent.started_at > now() - make_interval(days => ${quietDays})
        )`
      : sql``
    const rows = await db.execute<{ id: string; albumId: string | null; plays: number }>(sql`
      select p.recording_id as id,
        coalesce((array_agg(p.album_id order by p.started_at desc))[1], ${bestAlbumOf()}) as "albumId",
        count(*)::int as plays
      from plays p join recordings r on r.id = p.recording_id and r.merged_into_id is null
      where p.user_id = ${ctx.userId} and ${tastePlay('p')}
        and p.started_at >= now() - make_interval(days => ${source.lookbackDays})
        ${ownCond}
      group by p.recording_id, r.id
      having true ${quietCond}
      order by count(*) desc, max(p.started_at) desc
      limit ${MAX_POOL}`)
    const top = Math.max(1, rows[0]?.plays ?? 1)
    return keepPlayable(rows.map((row) => ({
      recordingId: row.id,
      albumId: row.albumId,
      score: 1 + (row.plays / top) + 0.1 * ctx.random(),
    })), ctx.ownedOnly)
  }

  // recentFavorites: recently liked or recently heavily played in lookbackDays.
  const [recentLikes, recentPlays] = await Promise.all([
    db.execute<{ id: string; albumId: string | null; likedAt: Date }>(sql`
      select r.id, ${bestAlbumOf()} as "albumId", l.created_at as "likedAt"
      from likes l join recordings r on r.id = l.entity_id and r.merged_into_id is null
      where l.user_id = ${ctx.userId} and l.entity_type = 'recording'
        and l.created_at >= now() - make_interval(days => ${source.lookbackDays})
        ${ownCond}
      order by l.created_at desc limit 120`),
    db.execute<{ id: string; albumId: string | null; plays: number }>(sql`
      select p.recording_id as id,
        coalesce((array_agg(p.album_id order by p.started_at desc))[1], ${bestAlbumOf()}) as "albumId",
        count(*)::int as plays
      from plays p join recordings r on r.id = p.recording_id and r.merged_into_id is null
      where p.user_id = ${ctx.userId} and ${tastePlay('p')}
        and p.started_at >= now() - make_interval(days => ${source.lookbackDays})
        ${ownCond}
      group by p.recording_id, r.id
      order by count(*) desc, max(p.started_at) desc limit 120`),
  ])
  const candidates: SourceCandidate[] = []
  recentLikes.forEach((row, index) => {
    candidates.push({
      recordingId: row.id,
      albumId: row.albumId,
      score: 2 - (0.6 * index) / Math.max(1, recentLikes.length) + 0.1 * ctx.random(),
    })
  })
  const topPlays = Math.max(1, recentPlays[0]?.plays ?? 1)
  for (const row of recentPlays) {
    candidates.push({
      recordingId: row.id,
      albumId: row.albumId,
      score: 1 + (row.plays / topPlays) + 0.1 * ctx.random(),
    })
  }
  return keepPlayable(dedupeCandidates(candidates).slice(0, MAX_POOL), ctx.ownedOnly)
}

// ---------------------------------------------------------------------------
// 6. Seeds
// ---------------------------------------------------------------------------

/** The user's own played and liked tracks matching `genres`, most played/liked first, for taste-anchored presets. */
async function userGenreFavorites(
  userId: string,
  genres: readonly string[],
  ctx: SourceContext,
  limit = 40,
): Promise<{ id: string; albumId: string | null; plays: number; liked: boolean }[]> {
  const patArray = genrePatternsArray(genres)
  if (!patArray) return []
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  return db.execute<{ id: string; albumId: string | null; plays: number; liked: boolean }>(sql`
    with user_plays as materialized (
      select p.recording_id as id, count(*)::int as plays, max(p.started_at) as last_played
      from plays p
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - interval '365 days'
      group by p.recording_id
    ),
    user_likes as materialized (
      select l.entity_id as id from likes l
      where l.user_id = ${userId} and l.entity_type = 'recording'
    ),
    pool as (
      select id from user_plays
      union
      select id from user_likes
    ),
    matched as (
      select r.id, coalesce(up.plays, 0)::int as plays, (ul.id is not null) as liked, up.last_played
      from pool p
      join recordings r on r.id = p.id and r.merged_into_id is null
      left join user_plays up on up.id = r.id
      left join user_likes ul on ul.id = r.id
      left join artists ar on ar.id = r.primary_artist_id
      where true ${ownCond}
        and (
          ${genreColMatch(sql`ar.genres`, patArray)}
          or exists (
            select 1 from media_files mf join albums al on al.id = mf.album_id
            where mf.recording_id = r.id and (mf.missing_since is null or mf.remote)
              and ${genreColMatch(sql`al.genres`, patArray)}
          )
          or exists (
            select 1 from albums al where al.id = r.album_hint_id and ${genreColMatch(sql`al.genres`, patArray)}
          )
          or exists (
            select 1 from release_tracks rt join releases rel on rel.id = rt.release_id join albums al on al.id = rel.album_id
            where rt.recording_id = r.id and ${genreColMatch(sql`al.genres`, patArray)}
          )
        )
      order by (ul.id is not null) desc, coalesce(up.plays, 0) desc, up.last_played desc nulls last, ${shuffle('r.id', ctx.salt)}
      limit ${limit}
    )
    select m.id, ${bestAlbumOf()} as "albumId", m.plays, m.liked
    from matched m
    join recordings r on r.id = m.id
    order by m.liked desc, m.plays desc, ${shuffle('m.id', ctx.salt)}`)
}

async function resolveSeeds(source: MixSeedsSource, ctx: SourceContext): Promise<SourceCandidate[]> {
  const [artistMap, albumMap, trackMap] = await Promise.all([
    source.artists.length > 0 ? resolveMerged('artists', source.artists) : new Map<string, string>(),
    source.albums.length > 0 ? resolveMerged('albums', source.albums) : new Map<string, string>(),
    source.tracks.length > 0 ? resolveMerged('recordings', source.tracks) : new Map<string, string>(),
  ])
  const artistIds = [...new Set(source.artists.map((id) => artistMap.get(id) ?? id))]
  const albumIds = [...new Set(source.albums.map((id) => albumMap.get(id) ?? id))]
  const trackIds = [...new Set(source.tracks.map((id) => trackMap.get(id) ?? id))]
  const genres = source.genres.map(genreKey).filter(Boolean)

  if (artistIds.length === 0 && albumIds.length === 0 && trackIds.length === 0 && genres.length === 0) return []

  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  const wantGenreChart = genres.length > 0 && !ctx.ownedOnly && ctx.externalBudgetMs > 0

  const [directTracks, albumTracks, artistTracks, genreTracks, personalGenreTracks, genreChartIds] = await Promise.all([
    trackIds.length > 0
      ? db.execute<{ id: string; albumId: string | null }>(sql`
          select r.id, ${bestAlbumOf()} as "albumId"
          from recordings r where r.id = any(${uuidArray(trackIds)}) and r.merged_into_id is null ${ownCond}`)
      : [],
    albumIds.length > 0
      ? db.execute<{ id: string; albumId: string; place: number }>(sql`
          with listed as (
            select a.id as album_id, rt.recording_id as id, rt.disc * 10000 + rt.position as place
            from albums a join release_tracks rt on rt.release_id = ${canonicalRelease('a')}
            where a.id = any(${uuidArray(albumIds)})
            union all
            select f.album_id, f.recording_id as id, 100000000 as place
            from media_files f
            where f.album_id = any(${uuidArray(albumIds)}) and f.recording_id is not null and (f.missing_since is null or f.remote)
          )
          select r.id, l.album_id as "albumId", min(l.place)::int as place
          from listed l join recordings r on r.id = l.id and r.merged_into_id is null
          where true ${ownCond}
          group by r.id, l.album_id
          order by min(l.place), r.id limit 120`)
      : [],
    tracksByArtists(artistIds, ctx, 120, true),
    tracksByGenres(genres, ctx, 140),
    ctx.tasteAnchor && genres.length > 0 ? userGenreFavorites(ctx.userId, genres, ctx, 40) : [],
    wantGenreChart ? trendingTrackRows({ genre: genres[0], limit: 40, waitMs: Math.min(ctx.externalBudgetMs, 500) }) : [],
  ])

  const candidates: SourceCandidate[] = []
  for (const row of directTracks) candidates.push({ recordingId: row.id, albumId: row.albumId, score: 2.5 + 0.1 * ctx.random(), trustedTopic: true })
  for (const row of albumTracks) candidates.push({ recordingId: row.id, albumId: row.albumId, score: 1.8 + 0.2 * ctx.random(), trustedTopic: true })
  for (const row of artistTracks) candidates.push({ recordingId: row.id, albumId: row.albumId, score: 1.6 + (row.popularity ?? 0) * 0.3 + 0.2 * ctx.random(), trustedTopic: true })
  for (const row of personalGenreTracks) {
    const affinity = (row.liked ? 0.5 : 0) + Math.min(0.6, row.plays * 0.1)
    candidates.push({ recordingId: row.id, albumId: row.albumId, score: 1.85 + affinity + 0.2 * ctx.random(), trustedTopic: true })
  }
  for (const row of genreTracks) candidates.push({ recordingId: row.id, albumId: row.albumId, score: 1.3 + (row.popularity ?? 0) * 0.3 + 0.25 * ctx.random(), trustedTopic: true })

  if (genreChartIds.length > 0) {
    const chartRows = await db.execute<{ id: string; albumId: string | null }>(sql`
      select r.id, ${bestAlbumOf()} as "albumId"
      from recordings r where r.id = any(${uuidArray(genreChartIds)}) and r.merged_into_id is null ${ownCond}`)
    const albumOfChart = new Map(chartRows.map((row) => [row.id, row.albumId]))
    genreChartIds.forEach((id, index) => {
      if (!albumOfChart.has(id)) return
      candidates.push({
        recordingId: id,
        albumId: albumOfChart.get(id) ?? null,
        score: 1.65 - (0.5 * index) / genreChartIds.length + 0.15 * ctx.random(),
        trustedTopic: true,
      })
    })
  }

  if (source.mode === 'strict') {
    return keepPlayable(dedupeCandidates(candidates).slice(0, MAX_POOL), ctx.ownedOnly)
  }

  // balanced / sonic: gather seed recording IDs (preferring the user's own favorites in the genre)
  // and ask ranking's `suggest` for similar/sonic picks. Pass `discover: !ctx.ownedOnly` so
  // requesters get on-demand discovery instead of zeroing out unanalyzed tracks in sonic mode.
  const seedRecordings = [...new Set([
    ...directTracks.map((r) => r.id),
    ...albumTracks.slice(0, 4).map((r) => r.id),
    ...artistTracks.slice(0, 4).map((r) => r.id),
    ...(directTracks.length === 0 && albumTracks.length === 0 && artistTracks.length === 0
      ? [
          ...personalGenreTracks.slice(0, 4).map((r) => r.id),
          ...genreTracks.slice(0, 4).map((r) => r.id),
        ]
      : []),
  ])].slice(0, 10)

  if (seedRecordings.length > 0) {
    const suggested = await suggest(
      {
        userId: ctx.userId,
        seeds: seedRecordings,
        exclude: [...ctx.exclude],
        limit: 80,
        mode: source.mode === 'sonic' ? 'sonic' : 'default',
        discover: !ctx.ownedOnly,
      },
      {
        random: ctx.random,
        requester: ctx.requester,
        similarTimeoutMs: ctx.externalBudgetMs,
        similarLookup: (id) => memoSimilar(ctx, id, 15),
        radioLookup: (id, waitMs) => memoRadio(ctx, id, waitMs),
      },
    )
    suggested.forEach((seed, index) => {
      candidates.push({
        recordingId: seed.trackId,
        albumId: seed.albumId ?? null,
        score: (source.mode === 'sonic' ? 2.4 : 2.1) - (0.8 * index) / Math.max(1, suggested.length),
        trustedTopic: genres.length > 0 || artistIds.length > 0 || albumIds.length > 0 || trackIds.length > 0,
      })
    })
  }

  return keepPlayable(dedupeCandidates(candidates).slice(0, MAX_POOL), ctx.ownedOnly)
}

// ---------------------------------------------------------------------------
// 7. Recently added (server collection)
// ---------------------------------------------------------------------------

async function resolveRecentlyAdded(source: MixRecentlyAddedSource): Promise<SourceCandidate[]> {
  const rows = await db.execute<{ id: string; albumId: string | null; addedAt: Date | string }>(sql`
    select mf.recording_id as id,
      (array_agg(mf.album_id order by mf.added_at desc, mf.id))[1] as "albumId",
      max(mf.added_at) as "addedAt"
    from media_files mf
    join recordings r on r.id = mf.recording_id and r.merged_into_id is null
    where ${collectionFile('mf')}
      and mf.recording_id is not null
      and mf.added_at >= now() - make_interval(days => ${source.windowDays})
    group by mf.recording_id
    order by max(mf.added_at) desc, mf.recording_id
    limit ${MAX_POOL}`)

  const cutoffMs = Date.now() - source.windowDays * 86_400_000
  const span = Math.max(1, Date.now() - cutoffMs)
  return rows.map((row) => {
    const addedMs = new Date(row.addedAt).getTime()
    const recency = Math.max(0, Math.min(1, (addedMs - cutoffMs) / span))
    return {
      recordingId: row.id,
      albumId: row.albumId,
      score: 1 + recency * 2,
    }
  })
}

/** Dispatches one `MixSource` to its candidate resolver. */
export async function resolveMixSource(source: MixSource, ctx: SourceContext): Promise<SourceCandidate[]> {
  switch (source.kind) {
    case 'discover': return resolveDiscover(source, ctx)
    case 'library': return resolveLibrary(source, ctx)
    case 'releases': return resolveReleases(source, ctx)
    case 'trending': return resolveTrending(source, ctx)
    case 'history': return resolveHistory(source, ctx)
    case 'seeds': return resolveSeeds(source, ctx)
    case 'recentlyAdded': return resolveRecentlyAdded(source)
  }
}
