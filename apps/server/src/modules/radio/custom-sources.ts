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
import { artistRadioTracks, trendingTrackRows } from '../enrichment/detail.js'
import { genreKey } from './mix-shared.js'
import { suggest } from './ranking.js'
import { similarArtists } from './similar.js'

export type SourceCandidate = {
  recordingId: string
  albumId: string | null
  score: number
}

export type SourceContext = {
  userId: string
  requester: boolean
  /** True when `filters.availability === 'owned'` or the user is not a requester. */
  ownedOnly: boolean
  filters: MixFilters
  random: () => number
  salt: number
  exclude: ReadonlySet<string>
}

const MAX_POOL = 250
const SIMILAR_TIMEOUT_MS = 4000
const RADIO_WAIT_MS = 2500
const TRENDING_WAIT_MS = 4000

const shuffle = (column: string, salt: number) => sql.raw(`uuid_hash_extended(${column}, ${salt})`)

function hasPresentFile(recordingExpr: string): SQL {
  return sql.raw(`coalesce((select true from media_files f where f.recording_id = ${recordingExpr} and (f.missing_since is null or f.remote) limit 1), false)`)
}

/** Album id for a recording: present file's album, else release track's album, else stub hint. */
function bestAlbumOf(recordingAlias: string): SQL {
  return sql.raw(`coalesce(
    (select mf.album_id from media_files mf where mf.recording_id = ${recordingAlias}.id and (mf.missing_since is null or mf.remote) and mf.album_id is not null order by mf.added_at, mf.id limit 1),
    (select rel.album_id from release_tracks rt join releases rel on rel.id = rt.release_id where rt.recording_id = ${recordingAlias}.id order by rel.album_id limit 1),
    ${recordingAlias}.album_hint_id)`)
}

function genreArrayMatch(genres: readonly string[], albumAlias: string, artistAlias: string): SQL {
  const cleaned = genres.map(genreKey).filter(Boolean)
  if (cleaned.length === 0) return sql`false`
  const patterns = cleaned.map((g) => `%${g.replace(/[%_\\]/g, '\\$&')}%`)
  const patArray = sql`${`{${patterns.map((p) => JSON.stringify(p)).join(',')}}`}::text[]`
  return sql`(
    exists (select 1 from unnest(coalesce(${sql.raw(albumAlias)}.genres, '{}')) g(v), unnest(${patArray}) p(pat) where lower(g.v) like p.pat escape '\\')
    or exists (select 1 from unnest(coalesce(${sql.raw(artistAlias)}.genres, '{}')) g(v), unnest(${patArray}) p(pat) where lower(g.v) like p.pat escape '\\')
  )`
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
      })
    } else if (!existing.albumId && item.albumId) {
      existing.albumId = item.albumId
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

// ---------------------------------------------------------------------------
// 1. Discover
// ---------------------------------------------------------------------------

async function resolveDiscover(source: MixDiscoverSource, ctx: SourceContext): Promise<SourceCandidate[]> {
  const [playedArtists, likedArtists] = await Promise.all([
    db.execute<{ id: string; plays: number; genres: string[] }>(sql`
      select a.id, count(*)::int as plays, coalesce(a.genres, '{}') as genres
      from plays p join recordings r on r.id = p.recording_id
      join artists a on a.id = ${playArtist('r')}
      where p.user_id = ${ctx.userId} and ${tastePlay('p')}
        and p.started_at > now() - interval '365 days'
        and a.merged_into_id is null and not ${placeholderArtist('a')}
        and not exists (select 1 from blocked_artists ba where ba.user_id = ${ctx.userId} and ba.artist_id = a.id)
      group by a.id order by count(*) desc, max(p.started_at) desc limit 40`),
    db.execute<{ id: string; genres: string[] }>(sql`
      select a.id, coalesce(a.genres, '{}') as genres
      from likes l join artists a on a.id = l.entity_id
      where l.user_id = ${ctx.userId} and l.entity_type = 'artist'
        and a.merged_into_id is null and not ${placeholderArtist('a')}
        and not exists (select 1 from blocked_artists ba where ba.user_id = ${ctx.userId} and ba.artist_id = a.id)
      order by l.created_at desc limit 20`),
  ])

  const artistPlayCount = new Map(playedArtists.map((row) => [row.id, row.plays]))
  const seedArtistIds: string[] = []
  const seenSeeds = new Set<string>()
  for (const row of playedArtists) {
    if (!seenSeeds.has(row.id)) { seenSeeds.add(row.id); seedArtistIds.push(row.id) }
  }
  for (const row of likedArtists) {
    if (!seenSeeds.has(row.id)) { seenSeeds.add(row.id); seedArtistIds.push(row.id) }
  }

  // Fallback for users with no plays/likes yet: artists from their library.
  if (seedArtistIds.length === 0) {
    const libraryArtists = await db.execute<{ id: string }>(sql`
      select distinct aa.artist_id as id from album_artists aa
      join artists a on a.id = aa.artist_id and a.merged_into_id is null and not ${placeholderArtist('a')}
      where ${albumIsMember('aa.album_id', ctx.userId)}
        and not exists (select 1 from blocked_artists ba where ba.user_id = ${ctx.userId} and ba.artist_id = a.id)
      limit 12`)
    for (const row of libraryArtists) seedArtistIds.push(row.id)
  }

  const topSeeds = seedArtistIds.slice(0, 6)
  const [similarLists, radioLists, playedAlbumGenres] = await Promise.all([
    topSeeds.length > 0
      ? within(Promise.all(topSeeds.map((id) => similarArtists(id, { limit: 15 }))), SIMILAR_TIMEOUT_MS, [])
      : [],
    topSeeds.length > 0
      ? within(Promise.all(topSeeds.slice(0, 3).map((id) => artistRadioTracks(id, { waitMs: RADIO_WAIT_MS }))), RADIO_WAIT_MS + 300, [])
      : [],
    topSeeds.length > 0
      ? db.execute<{ genre: string }>(sql`
          select g.genre from albums al cross join unnest(al.genres) g(genre)
          where al.primary_artist_id = any(${uuidArray(topSeeds)})
          group by g.genre order by count(*) desc limit 10`)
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

  const topGenres = [...new Set([
    ...playedArtists.slice(0, 10).flatMap((row) => row.genres),
    ...likedArtists.slice(0, 10).flatMap((row) => row.genres),
    ...playedAlbumGenres.map((row) => row.genre),
  ])].slice(0, 8)

  const familiarArtistIds = [...new Set([...playedArtists.map((r) => r.id), ...likedArtists.map((r) => r.id)])]
  const similarArtistIds = [...similarScore.keys()]
  const radioIds = [...radioScore.keys()]
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``

  const [similarTracks, familiarTracks, radioRows, genreTracks] = await Promise.all([
    similarArtistIds.length > 0
      ? db.execute<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }>(sql`
          select r.id, ${bestAlbumOf('r')} as "albumId", r.primary_artist_id as "artistId", r.popularity
          from recordings r
          where r.merged_into_id is null
            and (r.primary_artist_id = any(${uuidArray(similarArtistIds)}) or exists (
              select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id = any(${uuidArray(similarArtistIds)})
            ))
            ${ownCond}
          order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)} limit 120`)
      : [],
    familiarArtistIds.length > 0 && source.familiarity !== 'new'
      ? db.execute<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }>(sql`
          select r.id, ${bestAlbumOf('r')} as "albumId", r.primary_artist_id as "artistId", r.popularity
          from recordings r
          where r.merged_into_id is null
            and (r.primary_artist_id = any(${uuidArray(familiarArtistIds)}) or exists (
              select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id = any(${uuidArray(familiarArtistIds)})
            ))
            ${ownCond}
          order by ${shuffle('r.id', ctx.salt)} limit 120`)
      : [],
    radioIds.length > 0
      ? db.execute<{ id: string; albumId: string | null; artistId: string | null }>(sql`
          select r.id, ${bestAlbumOf('r')} as "albumId", r.primary_artist_id as "artistId"
          from recordings r
          where r.id = any(${uuidArray(radioIds)}) and r.merged_into_id is null ${ownCond}`)
      : [],
    topGenres.length > 0
      ? db.execute<{ id: string; albumId: string | null; artistId: string | null; popularity: number | null }>(sql`
          select r.id, al.id as "albumId", r.primary_artist_id as "artistId", r.popularity
          from recordings r
          left join albums al on al.id = ${bestAlbumOf('r')}
          left join artists ar on ar.id = r.primary_artist_id
          where r.merged_into_id is null ${ownCond}
            and ${genreArrayMatch(topGenres, 'al', 'ar')}
          order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)} limit 120`)
      : [],
  ])

  const candidates: SourceCandidate[] = []
  const isKnownArtist = (artistId: string | null) => artistId !== null && (artistPlayCount.get(artistId) ?? 0) >= 2

  const push = (id: string, albumId: string | null, artistId: string | null, base: number) => {
    const known = isKnownArtist(artistId)
    if (source.familiarity === 'new' && known) return
    let score = base
    if (source.familiarity === 'familiar') {
      score += known ? 1.2 : -0.5
    } else if (source.familiarity === 'new') {
      score += 0.4
    } else {
      score += known ? 0.1 : 0.35
    }
    score += 0.15 * ctx.random()
    candidates.push({ recordingId: id, albumId, score })
  }

  for (const row of similarTracks) {
    const sim = row.artistId ? (similarScore.get(row.artistId) ?? 0.5) : 0.5
    push(row.id, row.albumId, row.artistId, 1.5 + sim + (row.popularity ?? 0) * 0.3)
  }
  for (const row of radioRows) {
    push(row.id, row.albumId, row.artistId, 1.4 + (radioScore.get(row.id) ?? 0.5))
  }
  for (const row of genreTracks) {
    push(row.id, row.albumId, row.artistId, 1.0 + (row.popularity ?? 0) * 0.3)
  }
  for (const row of familiarTracks) {
    const plays = row.artistId ? Math.min(1, (artistPlayCount.get(row.artistId) ?? 1) / 10) : 0.2
    push(row.id, row.albumId, row.artistId, 0.9 + plays * 0.6 + (row.popularity ?? 0) * 0.2)
  }

  return keepPlayable(dedupeCandidates(candidates).slice(0, MAX_POOL), ctx.ownedOnly)
}

// ---------------------------------------------------------------------------
// 2. Library
// ---------------------------------------------------------------------------

async function resolveLibrary(source: MixLibrarySource, ctx: SourceContext): Promise<SourceCandidate[]> {
  const scopeCond = source.scope === 'server'
    ? sql`exists (select 1 from media_files mf where mf.recording_id = r.id and ${collectionFile('mf')})`
    : ctx.ownedOnly
      ? recordingIsMember('r.id', ctx.userId)
      : sql`(${recordingIsMember('r.id', ctx.userId)} or exists (
          select 1 from likes saved
          join albums al on al.id = saved.entity_id
          join release_tracks rt on rt.release_id = ${canonicalRelease('al')}
          where saved.user_id = ${ctx.userId} and saved.entity_type = 'album' and rt.recording_id = r.id
        ))`
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``

  if (source.focus === 'favorites') {
    const rows = await db.execute<{ id: string; albumId: string | null; liked: boolean; rating: number | null; plays: number }>(sql`
      select r.id, ${bestAlbumOf('r')} as "albumId",
        exists (select 1 from likes l where l.user_id = ${ctx.userId} and l.entity_type = 'recording' and l.entity_id = r.id) as liked,
        (select rt.rating from ratings rt where rt.user_id = ${ctx.userId} and rt.entity_type = 'recording' and rt.entity_id = r.id) as rating,
        coalesce((select count(*)::int from plays p where p.user_id = ${ctx.userId} and p.recording_id = r.id and ${tastePlay('p')}), 0) as plays
      from recordings r
      where r.merged_into_id is null and ${scopeCond} ${ownCond}
        and (
          exists (select 1 from likes l where l.user_id = ${ctx.userId} and l.entity_type = 'recording' and l.entity_id = r.id)
          or exists (select 1 from ratings rt where rt.user_id = ${ctx.userId} and rt.entity_type = 'recording' and rt.entity_id = r.id and rt.rating >= 4)
          or exists (select 1 from plays p where p.user_id = ${ctx.userId} and p.recording_id = r.id and ${tastePlay('p')})
        )
      order by liked desc, rating desc nulls last, plays desc, ${shuffle('r.id', ctx.salt)}
      limit ${MAX_POOL}`)
    return keepPlayable(rows.map((row) => ({
      recordingId: row.id,
      albumId: row.albumId,
      score: (row.liked ? 2 : 0) + ((row.rating ?? 0) / 5) + Math.min(2, row.plays * 0.25) + 0.15 * ctx.random(),
    })), ctx.ownedOnly)
  }

  if (source.focus === 'unheard') {
    const rows = await db.execute<{ id: string; albumId: string | null; popularity: number | null }>(sql`
      select r.id, ${bestAlbumOf('r')} as "albumId", r.popularity
      from recordings r
      where r.merged_into_id is null and ${scopeCond} ${ownCond}
        and not exists (
          select 1 from plays p where p.user_id = ${ctx.userId} and p.recording_id = r.id and not p.skipped
        )
      order by ${shuffle('r.id', ctx.salt)}
      limit ${MAX_POOL}`)
    return keepPlayable(rows.map((row) => ({
      recordingId: row.id,
      albumId: row.albumId,
      score: 1 + (row.popularity ?? 0) * 0.2 + 0.3 * ctx.random(),
    })), ctx.ownedOnly)
  }

  if (source.focus === 'deepCuts') {
    // Tracks with <= 1 play by artists or albums the user likes or plays.
    const rows = await db.execute<{ id: string; albumId: string | null; plays: number; affinity: boolean }>(sql`
      with liked_or_played_artists as (
        select entity_id as id from likes where user_id = ${ctx.userId} and entity_type = 'artist'
        union
        select ${playArtist('r2')} as id from plays p2 join recordings r2 on r2.id = p2.recording_id
        where p2.user_id = ${ctx.userId} and ${tastePlay('p2')}
        group by 1 having count(*) >= 2
      ),
      liked_or_played_albums as (
        select entity_id as id from likes where user_id = ${ctx.userId} and entity_type = 'album'
        union
        select p2.album_id as id from plays p2
        where p2.user_id = ${ctx.userId} and ${tastePlay('p2')} and p2.album_id is not null
        group by 1 having count(*) >= 2
      )
      select r.id, al.id as "albumId",
        coalesce((select count(*)::int from plays p where p.user_id = ${ctx.userId} and p.recording_id = r.id and not p.skipped), 0) as plays,
        (
          r.primary_artist_id in (select id from liked_or_played_artists)
          or exists (select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id in (select id from liked_or_played_artists))
          or al.id in (select id from liked_or_played_albums)
        ) as affinity
      from recordings r
      left join albums al on al.id = ${bestAlbumOf('r')}
      where r.merged_into_id is null and ${scopeCond} ${ownCond}
        and coalesce((select count(*)::int from plays p where p.user_id = ${ctx.userId} and p.recording_id = r.id and not p.skipped), 0) <= 1
      order by affinity desc, plays asc, ${shuffle('r.id', ctx.salt)}
      limit ${MAX_POOL}`)
    const withAffinity = rows.filter((row) => row.affinity)
    const chosen = withAffinity.length > 0 ? withAffinity : rows
    return keepPlayable(chosen.map((row) => ({
      recordingId: row.id,
      albumId: row.albumId,
      score: (row.affinity ? 1.5 : 0.8) + (row.plays === 0 ? 0.2 : 0) + 0.3 * ctx.random(),
    })), ctx.ownedOnly)
  }

  // focus === 'all'
  const rows = await db.execute<{ id: string; albumId: string | null; popularity: number | null }>(sql`
    select r.id, ${bestAlbumOf('r')} as "albumId", r.popularity
    from recordings r
    where r.merged_into_id is null and ${scopeCond} ${ownCond}
    order by ${shuffle('r.id', ctx.salt)}
    limit ${MAX_POOL}`)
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

  const chartIds = await trendingTrackRows({ genre: effectiveGenre, limit: 80, waitMs: TRENDING_WAIT_MS })
  const candidates: SourceCandidate[] = []

  if (chartIds.length > 0) {
    const albumRows = await db.execute<{ id: string; albumId: string | null }>(sql`
      select r.id, ${bestAlbumOf('r')} as "albumId"
      from recordings r where r.id = any(${uuidArray(chartIds)}) and r.merged_into_id is null`)
    const albumOfId = new Map(albumRows.map((row) => [row.id, row.albumId]))
    chartIds.forEach((id, index) => {
      if (!albumOfId.has(id)) return
      candidates.push({
        recordingId: id,
        albumId: albumOfId.get(id) ?? null,
        score: 2 - (0.8 * index) / chartIds.length,
      })
    })
  }

  const playableChart = await keepPlayable(dedupeCandidates(candidates), ctx.ownedOnly)
  if (playableChart.length >= 30) return playableChart

  // Fallback / supplement: server & catalog popularity (respecting genre & availability).
  const ownCond = ctx.ownedOnly ? sql`and ${hasPresentFile('r.id')}` : sql``
  const genreCond = effectiveGenre ? sql`and ${genreArrayMatch([effectiveGenre], 'al', 'ar')}` : sql``
  const fallbackRows = await db.execute<{ id: string; albumId: string | null; plays: number; popularity: number | null }>(sql`
    select r.id, al.id as "albumId",
      coalesce((
        select count(*)::int from plays p
        where p.recording_id = r.id and ${tastePlay('p')} and p.started_at > now() - interval '90 days'
      ), 0) as plays,
      r.popularity
    from recordings r
    left join albums al on al.id = ${bestAlbumOf('r')}
    left join artists ar on ar.id = r.primary_artist_id
    where r.merged_into_id is null ${ownCond} ${genreCond}
    order by plays desc, r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)}
    limit 120`)

  const chartSet = new Set(playableChart.map((c) => c.recordingId))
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
        coalesce((array_agg(p.album_id order by p.started_at desc))[1], ${bestAlbumOf('r')}) as "albumId",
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
        coalesce((array_agg(p.album_id order by p.started_at desc))[1], ${bestAlbumOf('r')}) as "albumId",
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
      select r.id, ${bestAlbumOf('r')} as "albumId", l.created_at as "likedAt"
      from likes l join recordings r on r.id = l.entity_id and r.merged_into_id is null
      where l.user_id = ${ctx.userId} and l.entity_type = 'recording'
        and l.created_at >= now() - make_interval(days => ${source.lookbackDays})
        ${ownCond}
      order by l.created_at desc limit 120`),
    db.execute<{ id: string; albumId: string | null; plays: number }>(sql`
      select p.recording_id as id,
        coalesce((array_agg(p.album_id order by p.started_at desc))[1], ${bestAlbumOf('r')}) as "albumId",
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

  const [directTracks, albumTracks, artistTracks, genreTracks] = await Promise.all([
    trackIds.length > 0
      ? db.execute<{ id: string; albumId: string | null }>(sql`
          select r.id, ${bestAlbumOf('r')} as "albumId"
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
    artistIds.length > 0
      ? db.execute<{ id: string; albumId: string | null; popularity: number | null }>(sql`
          select r.id, ${bestAlbumOf('r')} as "albumId", r.popularity
          from recordings r
          where r.merged_into_id is null ${ownCond}
            and (r.primary_artist_id = any(${uuidArray(artistIds)}) or exists (
              select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id = any(${uuidArray(artistIds)})
            ))
          order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)} limit 120`)
      : [],
    genres.length > 0
      ? db.execute<{ id: string; albumId: string | null; popularity: number | null }>(sql`
          select r.id, al.id as "albumId", r.popularity
          from recordings r
          left join albums al on al.id = ${bestAlbumOf('r')}
          left join artists ar on ar.id = r.primary_artist_id
          where r.merged_into_id is null ${ownCond}
            and ${genreArrayMatch(genres, 'al', 'ar')}
          order by r.popularity desc nulls last, ${shuffle('r.id', ctx.salt)} limit 120`)
      : [],
  ])

  const candidates: SourceCandidate[] = []
  for (const row of directTracks) candidates.push({ recordingId: row.id, albumId: row.albumId, score: 2.5 + 0.1 * ctx.random() })
  for (const row of albumTracks) candidates.push({ recordingId: row.id, albumId: row.albumId, score: 1.8 + 0.2 * ctx.random() })
  for (const row of artistTracks) candidates.push({ recordingId: row.id, albumId: row.albumId, score: 1.6 + (row.popularity ?? 0) * 0.3 + 0.2 * ctx.random() })
  for (const row of genreTracks) candidates.push({ recordingId: row.id, albumId: row.albumId, score: 1.3 + (row.popularity ?? 0) * 0.3 + 0.25 * ctx.random() })

  if (source.mode === 'strict') {
    return keepPlayable(dedupeCandidates(candidates).slice(0, MAX_POOL), ctx.ownedOnly)
  }

  // balanced / sonic: gather seed recording IDs and ask ranking's `suggest` for similar/sonic picks.
  const seedRecordings = [...new Set([
    ...directTracks.map((r) => r.id),
    ...albumTracks.slice(0, 4).map((r) => r.id),
    ...artistTracks.slice(0, 4).map((r) => r.id),
    ...(directTracks.length === 0 && albumTracks.length === 0 && artistTracks.length === 0 ? genreTracks.slice(0, 4).map((r) => r.id) : []),
  ])].slice(0, 10)

  if (seedRecordings.length > 0) {
    const suggested = await suggest(
      {
        userId: ctx.userId,
        seeds: seedRecordings,
        exclude: [...ctx.exclude],
        limit: 80,
        mode: source.mode === 'sonic' ? 'sonic' : 'default',
      },
      { random: ctx.random },
    )
    suggested.forEach((seed, index) => {
      if (ctx.ownedOnly && seed.state !== 'ready') return
      candidates.push({
        recordingId: seed.trackId,
        albumId: seed.albumId ?? null,
        score: (source.mode === 'sonic' ? 2.4 : 2.1) - (0.8 * index) / Math.max(1, suggested.length),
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
