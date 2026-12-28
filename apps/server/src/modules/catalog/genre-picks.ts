/**
 * Recommended albums of a genre (`GET /genres/recommended`), shown on a genre page above
 * the user's own albums of it. Like Home's rails they come from the user's own listening and
 * the server's, never from anyone's editorial picks:
 *
 * 1. **Seeds**: the artists the user played in the genre over the last six months (a play
 *    counts when its album or its artist carries the genre), and those of their library
 *    albums of it, weighted by plays.
 * 2. **Similar artists** of the three heaviest seeds, from radio's similar-artist data
 *    (Deezer and ListenBrainz, cached for a day).
 * 3. **Candidates**: albums and EPs with a cover that are new to the user: not in their
 *    library and never played through by them (nor any copy of either, by artist and title).
 *    More by the seeds, by their similar artists, and whatever else carries the genre. An album tagged with other genres is left out; an
 *    untagged one counts when it is a seed's or similar artist's, and otherwise goes by its
 *    lead artist's genres.
 * 4. **Order**: finds first. A similar artist counts for more than a seed, and an artist the
 *    user has never played gets a lift, so more by artists they know comes after artists
 *    they do not. Then the genre being the album's own (and its first), plays by others on
 *    this server over 90 days, a recent release, an album over an EP, a remix, live or
 *    reissued version below the rest, and a small turn of the day, so the rail moves day to
 *    day and stays put within one. Each artist's best album comes first, then a second
 *    album for some; no artist has more.
 *
 * Only what the user can play is kept: albums with a file on the server, and on-demand ones
 * (a provider can fetch them) for a user who may have tracks fetched. Copies of one album
 * (rows with the same artist and title) show once.
 */
import type { AlbumSummary, GenreRecommendations } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { onDemandRecordings } from '../acquisition/coverage.js'
import { isRequester, similarArtists } from '../radio/index.js'
import { canonicalRelease, heldFile, recordingHeld } from './availability.js'
import { albumByBlockedArtist } from './blocked.js'
import { trackExplicit } from './credits.js'
import { explicitAllowed } from './explicit.js'
import { today } from './home-picks.js'
import { albumIsMember, hasGenre, libraryAlbumIds } from './library.js'
import { placeholderArtist, playArtist, tastePlay, uuidArray } from './sql.js'
import { albumSummaries } from './summaries.js'

/** Days of plays the seeds are read from. */
const SEED_DAYS = 180
const SEEDS = 12
/** A library album of the genre counts as this many plays of its artist. */
const LIBRARY_ALBUM_PLAYS = 2
/** Seeds whose similar artists are looked up, heaviest first. */
const SIMILAR_SEEDS = 3
const SIMILAR_PER_SEED = 20
/** Days of other users' plays that lift an album. */
const PLAYED_DAYS = 90
/** How much a seed's and a similar artist's closeness count, and an artist new to the user. */
const SEED_WEIGHT = 0.5
const SIMILAR_WEIGHT = 1
const NEW_ARTIST = 0.3
/** Candidates summarized before the unplayable ones are dropped. */
const CANDIDATES = 120
/** An artist's best albums summarized, more than it may show, in case some do not play. */
const CANDIDATES_PER_ARTIST = 4
const PICKS = 20
const PER_ARTIST = 2

/** A title naming another take in brackets: "(Remixes)", "[Live]", "(Vocal Mix)". */
const versionTitle = String.raw`[(\[][^)\]]*\m(remix(es)?|mix|extended|live|edit|version|instrumentals?|acoustic|sessions?)\M`
/** A title naming a reissue in brackets: "(Deluxe Edition)", "(Remastered)". */
const reissueTitle = String.raw`[(\[][^)\]]*\m(deluxe|edition|anniversary|remaster(ed)?|expanded|bonus)\M`

type Seed = { id: string; weight: number }

/**
 * The genre's seeds: artists of the user's plays in it, and of their library albums of it,
 * heaviest first. A play counts when its album or its artist carries the genre.
 */
export const genreSeedsQuery = (userId: string, genre: string) => sql`
  with recent_plays as materialized (
    select p.recording_id, p.album_id, count(*)::float8 as weight
    from plays p
    where p.user_id = ${userId} and ${tastePlay('p')} and p.started_at > now() - make_interval(days => ${SEED_DAYS})
    group by p.recording_id, p.album_id
  )
  select s.id, sum(s.weight)::float8 as weight from (
    select ${playArtist('r')} as id, sum(p.weight)::float8 as weight
    from recent_plays p join recordings r on r.id = p.recording_id
    left join albums pal on pal.id = p.album_id
    left join artists par on par.id = ${playArtist('r')}
    where (${hasGenre('pal', genre)} or ${hasGenre('par', genre)})
    group by 1
    union all
    select lal.primary_artist_id, ${LIBRARY_ALBUM_PLAYS}::float8
    from albums lal
    where ${hasGenre('lal', genre)} and lal.merged_into_id is null and ${albumIsMember('lal.id', userId)}
  ) s
  join artists a on a.id = s.id
  where a.merged_into_id is null and not ${placeholderArtist('a')}
    and not exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = a.id)
  group by s.id order by sum(s.weight) desc, s.id limit ${SEEDS}`

/** Below this many genre-matching albums, probing candidate keys and artists beats scanning the user's whole history. */
const SELECTIVE_GENRE_ALBUMS = 500

/** Whether `genre` matches few enough albums to probe `known` and `heard` per candidate rather than hash-joining full history. */
export async function genreIsSelective(genre: string): Promise<boolean> {
  const [row] = await db.execute<{ count: number }>(sql`
    select count(*)::int as count from (
      select 1 from albums a where ${hasGenre('a', genre)} limit ${SELECTIVE_GENRE_ALBUMS}
    ) matched`)
  return row!.count < SELECTIVE_GENRE_ALBUMS
}

/**
 * Candidate albums of the genre for the user, best first, with the lead artist of each.
 * `seeds` and `similar` carry weights from 0 to 1. Exported for EXPLAIN in tests.
 */
export function genreCandidatesQuery(userId: string, genre: string, seeds: readonly Seed[], similar: readonly Seed[], day: string, selective = false, personal = true) {
  const ids = (list: readonly Seed[]) => uuidArray(list.map((one) => one.id))
  const weights = (list: readonly Seed[]) => sql`${`{${list.map((one) => one.weight).join(',')}}`}::float8[]`
  const knownBody = selective
    ? sql`
      select distinct k.match_key
      from (select distinct match_key from candidate_albums) ck
      join albums k on k.match_key = ck.match_key
      where ${albumIsMember('k.id', userId)}${personal
        ? sql`
        or exists (
          select 1 from plays mine
          where mine.user_id = ${userId} and ${tastePlay('mine')} and mine.album_id = k.id
        )`
        : sql``}`
    : personal
      ? sql`
      select k.match_key from albums k where k.id in (${libraryAlbumIds(userId)})
      union
      select k.match_key from (
        select distinct mine.album_id from plays mine
        where mine.user_id = ${userId} and ${tastePlay('mine')} and mine.album_id is not null
      ) played join albums k on k.id = played.album_id`
      : sql`
      select k.match_key from albums k where k.id in (${libraryAlbumIds(userId)})`
  const heardBody = !personal
    ? sql`select null::uuid as id where false`
    : selective
      ? sql`
      select ca.id from (
        select distinct primary_artist_id as id from candidate_albums where primary_artist_id is not null
      ) ca
      where exists (
        select 1 from recordings r
        where r.primary_artist_id = ca.id
          and exists (select 1 from plays mine where mine.user_id = ${userId} and mine.recording_id = r.id and ${tastePlay('mine')})
      ) or exists (
        select 1 from recording_artists ra join recordings r on r.id = ra.recording_id
        where ra.artist_id = ca.id and r.primary_artist_id is null and ${playArtist('r')} = ca.id
          and exists (select 1 from plays mine where mine.user_id = ${userId} and mine.recording_id = r.id and ${tastePlay('mine')})
      )`
      : sql`
      select distinct ${playArtist('r')} as id
      from (
        select distinct mine.recording_id from plays mine
        where mine.user_id = ${userId} and ${tastePlay('mine')}
      ) played
      join recordings r on r.id = played.recording_id`
  return sql`
    with seeds as materialized (select * from unnest(${ids(seeds)}, ${weights(seeds)}) as s(id, weight)),
    alike as materialized (select * from unnest(${ids(similar)}, ${weights(similar)}) as s(id, weight)),
    -- Drive from GIN genre indexes and seed/similar artists instead of scanning every album.
    candidate_albums as materialized (
      select al.id, al.match_key, al.primary_artist_id from albums al
      where ${hasGenre('al', genre)}
        and al.merged_into_id is null and al.edition_of_id is null and al.type in ('album', 'ep')
        and al.artwork_asset_id is not null
      union
      select al.id, al.match_key, al.primary_artist_id from albums al
      where al.primary_artist_id in (select id from seeds union select id from alike)
        and cardinality(al.genres) = 0
        and al.merged_into_id is null and al.edition_of_id is null and al.type in ('album', 'ep')
        and al.artwork_asset_id is not null
      union
      select al.id, al.match_key, al.primary_artist_id from artists pa
      join albums al on al.primary_artist_id = pa.id
      where ${hasGenre('pa', genre)} and pa.merged_into_id is null
        and cardinality(al.genres) = 0
        and al.merged_into_id is null and al.edition_of_id is null and al.type in ('album', 'ep')
        and al.artwork_asset_id is not null
    ),
    -- Albums the user knows, by artist and title so another copy of a library or played album is excluded.
    known as (${knownBody}),
    heard as (${heardBody}),
    others as (
      select p.album_id, count(*)::float8 as plays from plays p
      where p.album_id in (select id from candidate_albums)
        and p.user_id <> ${userId} and ${tastePlay('p')}
        and p.started_at > now() - make_interval(days => ${PLAYED_DAYS})
      group by p.album_id
    ),
    scored as (
      select distinct on (al.match_key) al.id, al.primary_artist_id as "artistId",
        ${SEED_WEIGHT}::float8 * coalesce(sd.weight, 0) + ${SIMILAR_WEIGHT}::float8 * coalesce(sm.weight, 0)
          + case when sd.id is null and not exists (select 1 from heard h where h.id = pa.id) then ${NEW_ARTIST}::float8 else 0 end
          + case when ${hasGenre('al', genre)} then 0.35 else 0 end
          + case when lower(al.genres[1]) = lower(${genre}) then 0.15 else 0 end
          + least(ln(1 + coalesce(o.plays, 0)) / 10, 0.3)
          + case when al.year >= extract(year from now())::int - 2 then 0.1 else 0 end
          + case when al.type = 'album' then 0.2 else 0 end
          -- Stores type remix packages and live sets as albums; their titles say what they are.
          - case when al.title ~* ${versionTitle} then 0.4 when al.title ~* ${reissueTitle} then 0.15 else 0 end
          + (('x' || substr(md5(${`${userId}:${day}:`} || al.id::text), 1, 6))::bit(24)::int / 16777215.0) * 0.2 as score
      from candidate_albums ca
      join albums al on al.id = ca.id
      join artists pa on pa.id = al.primary_artist_id
      left join seeds sd on sd.id = pa.id
      left join alike sm on sm.id = pa.id
      left join others o on o.album_id = al.id
      where pa.merged_into_id is null and not ${placeholderArtist('pa')}
        and not exists (select 1 from known k where k.match_key = al.match_key)
        and not ${albumByBlockedArtist(sql`al.id`, sql`al.primary_artist_id`, userId)}
      -- One row of copies of an album: the one with a file here, else the most complete.
      order by al.match_key,
        exists (select 1 from media_files f where f.album_id = al.id and (f.missing_since is null or f.remote)) desc,
        (al.mbid is not null) desc, al.detail_level desc, al.id
    )
    -- A few per artist, so one with a long discography cannot fill every place.
    select id, "artistId" from (
      select *, row_number() over (partition by "artistId" order by score desc, id) as place from scored
    ) ranked
    where place <= ${CANDIDATES_PER_ARTIST}
    order by score desc, id limit ${CANDIDATES}`
}

/** Each artist's best album first, then their next ones, up to `PER_ARTIST` each. */
export function spreadArtists<T extends { artistId: string }>(ranked: readonly T[], limit = PICKS, perArtist = PER_ARTIST): T[] {
  const rounds: T[][] = []
  const counts = new Map<string, number>()
  for (const item of ranked) {
    const count = counts.get(item.artistId) ?? 0
    if (count >= perArtist) continue
    counts.set(item.artistId, count + 1)
    ;(rounds[count] ??= []).push(item)
  }
  return rounds.flat().slice(0, limit)
}

/** Similar artists of the heaviest seeds, each scored by its best seed's share times its similarity. */
async function similarToSeeds(seeds: readonly Seed[]): Promise<Seed[]> {
  const top = seeds.slice(0, SIMILAR_SEEDS)
  const answers = await Promise.all(top.map((seed) => similarArtists(seed.id, { limit: SIMILAR_PER_SEED }).catch(() => [])))
  const seedIds = new Set(seeds.map((seed) => seed.id))
  const best = new Map<string, number>()
  answers.forEach((similar, index) => {
    for (const one of similar) {
      if (seedIds.has(one.artistId)) continue
      const weight = top[index]!.weight * one.score
      if (weight > (best.get(one.artistId) ?? 0)) best.set(one.artistId, weight)
    }
  })
  return [...best].map(([id, weight]) => ({ id, weight }))
}

/** Drops candidate albums whose playable tracks are all explicit when explicit content is off. */
async function filterExplicitUnplayable(
  albums: readonly { artistId: string; album: AlbumSummary }[],
  requester: boolean,
): Promise<{ artistId: string; album: AlbumSummary }[]> {
  if (albums.length === 0) return []
  const ids = albums.map((one) => one.album.id)
  const rows = await db.execute<{ albumId: string; recordingId: string; held: boolean; explicit: boolean }>(sql`
    with album_tracks as (
      select a.id as "albumId", rt.recording_id as "recordingId"
      from albums a
      join release_tracks rt on rt.release_id = ${canonicalRelease('a')}
      where a.id = any(${uuidArray(ids)})
      union
      select f.album_id as "albumId", f.recording_id as "recordingId"
      from media_files f
      where f.album_id = any(${uuidArray(ids)}) and f.recording_id is not null and ${heldFile('f')}
    )
    select t."albumId", r.id as "recordingId",
      ${recordingHeld('r.id')} as held,
      coalesce(${trackExplicit(sql`r.id`, sql`r.explicit`, sql`t."albumId"`)}, false) as explicit
    from album_tracks t
    join recordings r on r.id = t."recordingId"
    where r.merged_into_id is null`)
  const byAlbum = new Map<string, { recordingId: string; held: boolean; explicit: boolean }[]>()
  for (const row of rows) {
    const list = byAlbum.get(row.albumId)
    if (list) list.push(row)
    else byAlbum.set(row.albumId, [row])
  }
  const checkOnDemand: string[] = []
  const allowed = new Set<string>()
  for (const { album } of albums) {
    const tracks = byAlbum.get(album.id)
    if (!tracks || tracks.length === 0 || tracks.some((track) => !track.explicit && track.held)) {
      allowed.add(album.id)
      continue
    }
    if (requester) {
      for (const track of tracks) {
        if (!track.explicit && !track.held) checkOnDemand.push(track.recordingId)
      }
    }
  }
  if (checkOnDemand.length > 0) {
    const covered = await onDemandRecordings([...new Set(checkOnDemand)])
    for (const { album } of albums) {
      if (allowed.has(album.id)) continue
      const tracks = byAlbum.get(album.id)
      if (tracks?.some((track) => !track.explicit && !track.held && covered.has(track.recordingId))) {
        allowed.add(album.id)
      }
    }
  }
  return albums.filter((one) => allowed.has(one.album.id))
}

/** The genre's recommended albums for the user; see the file comment. */
export async function genreRecommendations(userId: string, genre: string, { personal = true } = {}): Promise<GenreRecommendations> {
  // Guests can discover playable albums outside the shared library. Never seed
  // their picks from the host's private plays or infer which albums they heard.
  const [rows, requester, allowsExplicit, selective] = await Promise.all([
    personal ? db.execute<{ id: string; weight: number }>(genreSeedsQuery(userId, genre)) : [],
    isRequester(userId),
    explicitAllowed(userId),
    genreIsSelective(genre),
  ])
  const heaviest = rows[0]?.weight ?? 1
  const seeds = rows.map((row) => ({ id: row.id, weight: row.weight / heaviest }))
  const similar = seeds.length ? await similarToSeeds(seeds) : []
  const candidates = await db.execute<{ id: string; artistId: string }>(genreCandidatesQuery(userId, genre, seeds, similar, today(), selective, personal))
  const summaries = new Map((await albumSummaries(candidates.map((one) => one.id))).map((album) => [album.id, album]))
  const plays = (album: AlbumSummary | undefined): album is AlbumSummary =>
    album !== undefined && (album.availability === 'full' || album.availability === 'partial' || (album.availability === 'on_demand' && requester))
  const playable = candidates.flatMap((one) => {
    const album = summaries.get(one.id)
    return plays(album) ? [{ artistId: one.artistId, album }] : []
  })
  const filtered = allowsExplicit ? playable : await filterExplicitUnplayable(playable, requester)
  return { albums: spreadArtists(filtered).map((one) => one.album) }
}
