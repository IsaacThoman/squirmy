/**
 * Track suggestions for autoplay and radios.
 *
 * 1. Profile the seeds: their artists, genres (album and artist) and years, the artists
 *    similar to them (similar.ts), and Deezer's radio of the most recent seed artists
 *    (enrichment's `artistRadioTracks`: their tracks and popular tracks of artists like
 *    them, written as catalog rows). The radio's artists count as similar artists too.
 * 2. Gather a few hundred candidates in one query, from bounded pools: tracks by the seed
 *    artists, by similar artists, Deezer's radio, on albums sharing a genre, on albums from
 *    the same years, played near the seeds in the user's history, liked tracks, tracks by
 *    liked artists, and a few random albums so the pool is never empty.
 *    With sonic analysis, the owned tracks that sound most like the seeds are a pool too
 *    (`sonic.ts`).
 * 3. Score each candidate (see `weights`), plus noise so runs differ. A candidate is
 *    related to the seeds when it is by a seed or similar artist, in Deezer's radio, shares
 *    their genres, sounds like them (one of the nearest in the library), or the user played
 *    it near a seed on several days. Likes and popularity only order candidates; they never
 *    make one related.
 * 4. Pick greedily under variety rules over a sliding window of `WINDOW` tracks that
 *    includes the seeds: at most two tracks per artist, one per album and three by seed
 *    artists, never the same artist twice in a row. Related candidates go first, under the
 *    strict rules and then relaxed ones. Unrelated ones (the random albums, a liked track
 *    of another genre) only fill a batch up to one window (`FILL_UP_TO`); past that a
 *    batch ends early rather than play them. The rules drop last. Each pick is the best
 *    score less what following the previous track costs (`transitionCost`: a tempo jump, a
 *    clashing key, a jump in energy), so the order flows where the analysis knows enough.
 *
 * `mode: 'sonic'` is the same with the sound weighing far more (`SONIC_RADIO_WEIGHT`) and
 * more of the nearest tracks gathered: Similar songs mixes (similar-mixes.ts) are made with
 * it, as is the sonic radio older apps still start. Without analysis of the seeds it is the
 * ordinary ranking.
 *
 * For a user who may have tracks fetched (an admin, or `canAcquire`), tracks an acquisition
 * provider can supply (`on_demand`) from the artist, similar-artist, radio and liked pools
 * are ranked together with the owned ones, so a server that holds few files still has a
 * radio. Owning a track is not a reason to suggest it: what is on the server is mostly
 * whatever was played lately. It only breaks a near tie for the first pick
 * (`INSTANT_MARGIN`), so playback after the seeds can start at once; the rest are fetched
 * ahead while the first ones play. Everyone else gets owned tracks only.
 *
 * An artist's tracks are the ones it is credited on, plus the ones it leads
 * (`primary_artist_id`): rows from older imports and catalog stubs can lack credit rows.
 */
import { canFetch } from '@squirmy/client-core'
import type { QueueSeed, TrackSummary } from '@squirmy/contracts'
import { eq, sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { users } from '../../database/schema.js'
import { onDemandRecordings } from '../acquisition/coverage.js'
import { remoteRecordings } from '../acquisition/holdings.js'
import { blockedRecordingsFor } from '../catalog/blocked.js'
import { explicitAllowed, explicitRecordings } from '../catalog/explicit.js'
import { uuidArray } from '../catalog/sql.js'
import { albumForTrackNoContext } from '../catalog/summaries.js'
import { artistRadioTracks, artistTopTracks } from '../enrichment/detail.js'
import { sonicPoints, type SonicPoint } from '../sonic/index.js'
import { seedSound, similarity, transitionCost, type SeedSound } from './sonic.js'
import { similarArtists, type SimilarArtist } from './similar.js'

export type SuggestRequest = {
  /** Null ranks the shared catalog alone, without a listener's taste, external lookups or acquisition. */
  userId: string | null
  /** Recordings the suggestions should resemble, most recent last. Never suggested themselves. */
  seeds: readonly string[]
  exclude: readonly string[]
  limit: number
  /** `sonic`: tracks that sound like the seeds above all (Similar songs, and the sonic radio). */
  mode?: 'default' | 'sonic'
  /**
   * Tilt ranking toward discovery: populate top tracks for sparse similar artists, boost
   * unplayed tracks, cool down recently played ones, dial back familiarity bonuses, and stop
   * zeroing out unanalyzed/on-demand tracks in sonic mode.
   */
  discover?: boolean
  /**
   * Break a near tie for the first pick in favour of an owned track (`INSTANT_MARGIN`), so
   * playback starts without waiting for a fetch. Defaults to true; set false when topping up
   * behind tracks that are already queued ahead.
   */
  instantFirst?: boolean
}

export type SuggestOptions = {
  /** Uniform in [0, 1). Inject a seeded generator for repeatable suggestions. */
  random?: () => number
  /** Longest wait for the similar-artist services and Deezer's radio before ranking without them. */
  similarTimeoutMs?: number
  /** Precomputed seed sound, avoiding a duplicate neighbourhood scan when callers also call `onTopic`. */
  sound?: SeedSound
  /** Pre-resolved user flags so multi-cluster callers (`makeMixes`) avoid repeated lookups. */
  requester?: boolean
  allowsExplicit?: boolean
  /** Optional per-request memoized external lookups shared across sources in a mix build. */
  similarLookup?: (artistId: string) => Promise<SimilarArtist[]>
  radioLookup?: (artistId: string, waitMs: number) => Promise<string[]>
}

/**
 * The ranking formula: a candidate's score is the sum of these weights times its
 * features, each in 0..1.
 *
 * - `sameArtist`: credited to a seed artist.
 * - `similarArtist`: the best similarity of its artists to a seed artist.
 * - `radio`: in Deezer's radio of a seed artist, 1 at the top falling to 0.5 at the end.
 * - `genre`: cosine similarity of its genres to the seeds' genres (recent seeds weigh more).
 * - `era`: 1 for the same year as a seed, falling to 0 ten years away.
 * - `coListened`: on how many days the user played it within half an hour of playing a
 *   seed: 0 for one day, rising to 1 at `CO_LISTENED_FULL` days. One day is one listening
 *   session (or several people testing one account), not a habit.
 * - `liked`, `likedArtist`, `likedAlbum`: the user liked the track, its artist, its album.
 * - `popularity`: the recording's popularity, when a source provided one.
 * - `recentlyPlayed`: the user played it in the last `RECENT_HOURS` hours.
 * - `repeatedlySkipped`: the user skipped it early at least twice in the last 30 days.
 * - `sonic`: how close it sounds to the seeds, by rank in the library (`sonic.ts`). A
 *   candidate that is not analysed gets the average of those that are, so analysis never
 *   favours owned tracks over ones a provider would fetch.
 * - `noise`: uniform random, so two runs differ and equal candidates take turns.
 *
 * Applied at each pick, for following the previous track (`transitionCost`):
 * - `tempoJump`: tempos more than 3% apart, fully at 15% (double or half time is no jump).
 * - `keyClash`: keys two steps apart on the Camelot wheel count half, three or more fully.
 * - `energyJump`: energy changing by more than 0.15, fully at 0.5.
 *
 * They are small next to the noise on purpose: the analysis reorders near equals, it does
 * not overrule who and what the seeds are.
 */
export const weights = {
  sameArtist: 2,
  similarArtist: 3,
  radio: 2.5,
  genre: 2,
  era: 0.75,
  coListened: 4,
  liked: 1.5,
  likedArtist: 1,
  likedAlbum: 0.5,
  popularity: 0.5,
  recentlyPlayed: -4,
  repeatedlySkipped: -0.75,
  sonic: 1.5,
  noise: 1,
  tempoJump: -0.5,
  keyClash: -0.4,
  energyJump: -0.5,
}

/** The `sonic` weight in `mode: 'sonic'`, where sounding alike is the point. */
export const SONIC_RADIO_WEIGHT = 6

/** The `sonic` weight in `mode: 'sonic'` with `discover: true`: strong, without burying unanalyzed tracks. */
export const SONIC_DISCOVERY_WEIGHT = 4

/**
 * Weights when `discover: true` (Similar songs mixes): lean harder on similar artists,
 * Deezer radio and unplayed tracks, dial back familiarity bonuses, and cool down tracks
 * played in the last two weeks so underplayed library cuts and new on-demand artists surface
 * alongside familiar anchors.
 */
export const discoveryWeights = {
  ...weights,
  sameArtist: 0.5,
  similarArtist: 3.5,
  radio: 3,
  coListened: 1.5,
  liked: 0.5,
  likedArtist: 0.25,
  likedAlbum: 0,
  unplayed: 1.5,
  playedLately: -1.5,
}

/** Variety rules apply to any run of this many tracks. */
export const WINDOW = 10
const RECENT_HOURS = 3
/** Cooldown window for `discover: true` so songs played in the last two weeks yield to fresher ones. */
const RECENT_DISCOVERY_DAYS = 14
/** Maximum baseline sonic score given to unanalyzed tracks in `discover: true`. */
const DISCOVERY_UNKNOWN_SONIC_CAP = 0.45
/** Sparse similar artists whose Deezer top tracks are populated on the fly for requesters. */
const SIMILAR_TOP_TRACK_LOOKUPS = 6
const SIMILAR_TOP_TRACK_LIMIT = 5
/** Similar artists with fewer catalog recordings than this get their top tracks populated. */
const SPARSE_ARTIST_TRACKS = 3
/** Days of playing a track near a seed that earn the full `coListened` weight. */
const CO_LISTENED_FULL = 4
/** Seed artists whose similar artists are looked up, most recent first. */
const SIMILAR_LOOKUPS = 3
/** Seed artists whose Deezer radio is read, most recent first. */
const RADIO_LOOKUPS = 2
/** How similar an artist in Deezer's radio of a seed artist counts, when similar.ts does not rank it higher. */
const RADIO_ARTIST_SIMILARITY = 0.5
const SIMILAR_TIMEOUT_MS = 2500
/** The least the similar-artist lookup is waited for after Deezer's radio took its time. */
const MIN_SIMILAR_WAIT_MS = 500
/** Least genre similarity that makes a candidate related: one specific genre in common. */
export const GENRE_RELATED = 0.15
/**
 * How far below the best candidate an owned one may score and still take the first pick,
 * so playback after the seeds starts without a fetch. The noise's range: within it, the
 * order is a coin toss anyway.
 */
export const INSTANT_MARGIN = weights.noise

type Seed = { id: string; artistIds: string[]; primaryArtistId: string | null; albumId: string | null; year: number | null; genres: string[] }

type Candidate = Seed & {
  owned: boolean
  /**
   * A file of it is on this server now. An owned track that is not is a provider's holding:
   * it is in the collection and plays for everyone, but has to be fetched first.
   */
  present: boolean
  related: boolean
  durationMs: number
  liked: boolean
  likedArtist: boolean
  likedAlbum: boolean
  popularity: number
  recentlyPlayed: boolean
  playedEver: boolean
  playedLately: boolean
  repeatedlySkipped: boolean
  coListened: number
  /** 0..1, see `weights.sonic`. */
  sonic: number
  score: number
}

type Profile = {
  seeds: Seed[]
  artists: Set<string>
  /** Genre key → weight. */
  genres: Map<string, number>
  genreNorm: number
  years: number[]
  similar: Map<string, number>
  /** Recording → place in Deezer's radio of a seed artist (1 first, 0.5 last). */
  radio: Map<string, number>
  sound: SeedSound
  /** Sonic facts of the seeds and candidates, once gathered. */
  points: Map<string, SonicPoint>
  sonicWeight: number
  discover: boolean
}

const genreKey = (genre: string) => genre.trim().toLowerCase()

/** Puts the lead artist among the credited ones, for rows that have no credit rows for it. */
function withLead<T extends { artistIds: string[]; primaryArtistId: string | null }>(row: T): T {
  const lead = row.primaryArtistId
  return lead && !row.artistIds.includes(lead) ? { ...row, artistIds: [...row.artistIds, lead] } : row
}

/**
 * Recordings by an artist that `artistIs` accepts: credited, or led without being
 * credited. `artistIs` gets the artist id column to test.
 */
export function byArtist(artistIs: (column: SQL) => SQL): SQL {
  return sql`(select ra.recording_id as id from recording_artists ra where ${artistIs(sql`ra.artist_id`)}
    union select led.id from recordings led where ${artistIs(sql`led.primary_artist_id`)} and led.merged_into_id is null)`
}

/** Whether tracks may be fetched for the user, by the rule acquisition applies to a request. */
export async function isRequester(userId: string): Promise<boolean> {
  const [user] = await db.select({ role: users.role, canAcquire: users.canAcquire, disabledAt: users.disabledAt }).from(users).where(eq(users.id, userId))
  return Boolean(user && !user.disabledAt && canFetch(user))
}

/**
 * Whether the user can start the track now, by the queue's rule: a file plays for everyone
 * and so does a provider's holding (`remote`),
 * `on_demand` only for a user who may have tracks fetched, and no explicit song for a user
 * who has explicit content off. Blocked artists are the caller's to check.
 */
export const playable = (track: Pick<TrackSummary, 'availability' | 'explicit'>, requester: boolean, allowsExplicit: boolean) =>
  (track.availability === 'server' || track.availability === 'remote' || (track.availability === 'on_demand' && requester)) && (allowsExplicit || track.explicit !== true)

/** Artists, album, year and genres of each recording, in the order given; missing ids are left out. */
async function describe(ids: readonly string[]): Promise<Seed[]> {
  if (ids.length === 0) return []
  const rows = await db.execute<Seed>(sql`
    select r.id, r.primary_artist_id as "primaryArtistId", al.id as "albumId", al.year,
      array(select ra.artist_id::text from recording_artists ra where ra.recording_id = r.id order by ra.position) as "artistIds",
      coalesce(al.genres, '{}') || coalesce(ar.genres, '{}') as genres
    from unnest(${uuidArray(ids)}) with ordinality s(id, n)
    join recordings r on r.id = s.id
    left join lateral (${albumForTrackNoContext}) chosen on true
    left join albums al on al.id = chosen.album_id
    left join artists ar on ar.id = r.primary_artist_id
    order by s.n`)
  return rows.map(withLead)
}

/** Waits for `promise` at most `ms`, settling with `fallback` instead of throwing. */
function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms) })
  return Promise.race([promise.catch(() => fallback), timeout]).finally(() => clearTimeout(timer))
}

/** The seeds' lead artists, most recent first. */
const recentArtists = (seeds: Seed[], count: number) =>
  [...new Set(seeds.toReversed().flatMap((seed) => (seed.primaryArtistId ? [seed.primaryArtistId] : [])))].slice(0, count)

async function similarTo(
  seeds: Seed[],
  timeoutMs: number,
  lookup: (artistId: string) => Promise<SimilarArtist[]> = (id) => similarArtists(id),
): Promise<Map<string, number>> {
  if (timeoutMs <= 0) return new Map()
  const lists = await within(Promise.all(recentArtists(seeds, SIMILAR_LOOKUPS).map((id) => lookup(id))), timeoutMs, [])
  const similar = new Map<string, number>()
  for (const list of lists) for (const one of list) similar.set(one.artistId, Math.max(similar.get(one.artistId) ?? 0, one.score))
  return similar
}

/** Deezer's radio of the most recent seed artists: recording → place (1 first, 0.5 last). */
async function radioOf(
  seeds: Seed[],
  timeoutMs: number,
  lookup: (artistId: string, waitMs: number) => Promise<string[]> = (id, waitMs) => artistRadioTracks(id, { waitMs }),
): Promise<Map<string, number>> {
  // The seam answers within the wait with what it has; `within` only guards against a hang.
  const lists = await within(Promise.all(recentArtists(seeds, RADIO_LOOKUPS).map((id) => lookup(id, Math.max(0, timeoutMs)))), Math.max(0, timeoutMs) + 250, [])
  const radio = new Map<string, number>()
  for (const list of lists) {
    list.forEach((id, index) => radio.set(id, Math.max(radio.get(id) ?? 0, 1 - (0.5 * index) / list.length)))
  }
  return radio
}

/** The artists of the given recordings, credited or leading. */
async function artistsOf(ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return []
  const rows = await db.execute<{ id: string }>(sql`
    select ra.artist_id as id from recording_artists ra where ra.recording_id = any(${uuidArray(ids)})
    union select r.primary_artist_id from recordings r where r.id = any(${uuidArray(ids)}) and r.primary_artist_id is not null`)
  return rows.map((row) => row.id)
}

/**
 * Populates popular Deezer tracks for top similar artists that have few or no recordings in
 * the catalog yet, so `gather()` has playable on-demand candidates from newly discovered
 * artists instead of empty artist stubs.
 */
async function populateSparseSimilar(similar: ReadonlyMap<string, number>, timeoutMs: number): Promise<void> {
  const candidates = [...similar.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, SIMILAR_TOP_TRACK_LOOKUPS * 2)
    .map(([id]) => id)
  if (candidates.length === 0) return
  const counts = await db.execute<{ artistId: string; count: number }>(sql`
    select artist_id as "artistId", count(distinct recording_id)::int as count from (
      select r.primary_artist_id as artist_id, r.id as recording_id from recordings r
      where r.primary_artist_id = any(${uuidArray(candidates)}) and r.merged_into_id is null
      union all
      select ra.artist_id, ra.recording_id from recording_artists ra
      join recordings r on r.id = ra.recording_id and r.merged_into_id is null
      where ra.artist_id = any(${uuidArray(candidates)})
    ) tracks
    group by artist_id`)
  const trackCount = new Map(counts.map((row) => [row.artistId, row.count]))
  const sparse = candidates.filter((id) => (trackCount.get(id) ?? 0) < SPARSE_ARTIST_TRACKS).slice(0, SIMILAR_TOP_TRACK_LOOKUPS)
  if (sparse.length === 0) return
  await within(
    Promise.all(sparse.map((id) => artistTopTracks(id, { limit: SIMILAR_TOP_TRACK_LIMIT, waitMs: timeoutMs }))),
    timeoutMs + 250,
    [],
  )
}

function profileOf(seeds: Seed[], similar: Map<string, number>, radio: Map<string, number>, radioArtists: readonly string[], sound: SeedSound, sonicWeight: number, discover: boolean): Profile {
  for (const id of radioArtists) similar.set(id, Math.max(similar.get(id) ?? 0, RADIO_ARTIST_SIMILARITY))
  const genres = new Map<string, number>()
  seeds.forEach((seed, index) => {
    const weight = 0.5 + (0.5 * (index + 1)) / seeds.length
    for (const genre of new Set(seed.genres.map(genreKey))) genres.set(genre, (genres.get(genre) ?? 0) + weight)
  })
  const artists = new Set(seeds.flatMap((seed) => seed.artistIds))
  for (const id of artists) similar.delete(id)
  return {
    seeds,
    artists,
    genres,
    genreNorm: Math.sqrt([...genres.values()].reduce((sum, weight) => sum + weight * weight, 0)),
    years: seeds.flatMap((seed) => (seed.year ? [seed.year] : [])),
    similar,
    radio,
    sound,
    points: new Map(),
    sonicWeight,
    discover,
  }
}

/**
 * Candidate recording ids with on how many days each was played near a seed. `owned`
 * picks owned tracks; otherwise unowned tracks from the artist, similar, radio and liked
 * pools.
 */
async function gather(userId: string | null, profile: Profile, owned: boolean, salt: number): Promise<Map<string, number>> {
  // A salted hash orders rows randomly but repeatably for one salt.
  const shuffle = (column: string) => sql.raw(`uuid_hash_extended(${column}, ${salt})`)
  // A scalar subquery with a limit is probed per row through the index; an `exists` here
  // tends to become a hash join over every file.
  const ownership = (column: string) => sql.raw(`${owned ? '' : 'not '}coalesce((
    select true from media_files f where f.recording_id = ${column} and (f.missing_since is null or f.remote) limit 1), false)`)
  const seedIds = uuidArray(profile.seeds.map((seed) => seed.id))
  const genres = sql`${`{${[...new Set(profile.seeds.flatMap((seed) => seed.genres))].map((genre) => JSON.stringify(genre)).join(',')}}`}::text[]`
  const [fromYear, toYear] = profile.years.length ? [Math.min(...profile.years) - 3, Math.max(...profile.years) + 3] : [0, -1]

  const seedArtists = uuidArray([...profile.artists])
  const pools: SQL[] = [
    sql`select t.id, 0 from ${byArtist((column) => sql`${column} = any(${seedArtists})`)} t
      where ${ownership('t.id')}
      order by ${shuffle('t.id')} limit 80`,
    sql`select pick.id, 0 from unnest(${uuidArray([...profile.similar.keys()])}) s(id) cross join lateral (
        select t.id from ${byArtist((column) => sql`${column} = s.id`)} t where ${ownership('t.id')}
        order by ${shuffle('t.id')} limit 10) pick`,
    sql`select r.id, 0 from unnest(${uuidArray([...profile.radio.keys()])}) r(id) where ${ownership('r.id')}`,
    sql`select l.entity_id, 0 from likes l
      where l.user_id = ${userId} and l.entity_type = 'recording' and ${ownership('l.entity_id')}
      order by ${shuffle('l.entity_id')} limit 60`,
    sql`select t.id, 0 from ${byArtist((column) => sql`${column} in (
        select entity_id from likes where user_id = ${userId} and entity_type = 'artist' order by ${shuffle('entity_id')} limit 20)`)} t
      where ${ownership('t.id')}
      order by ${shuffle('t.id')} limit 60`,
  ]
  if (owned) {
    pools.push(
      // The analysed tracks that sound most like the seeds; owned, since only files are analysed.
      sql`select n.id, 0 from unnest(${uuidArray([...profile.sound.neighbours])}) n(id) where ${ownership('n.id')}`,
      // One pass over the albums: some sharing a genre, some from the seeds' years, a few at
      // random; a few tracks of each, as a window takes one track per album anyway.
      sql`select file.recording_id, 0 from (
          select id from (
            select id, kind, row_number() over (partition by kind order by ${shuffle('id')}) as n from (
              select a.id, case when a.genres && ${genres} or ar.genres && ${genres} then 0 when a.year between ${fromYear} and ${toYear} then 1 else 2 end as kind
              from albums a left join artists ar on ar.id = a.primary_artist_id
              where a.merged_into_id is null
                and exists (
                  select 1 from media_files mf where mf.album_id = a.id and (mf.missing_since is null or mf.remote) and mf.recording_id is not null
                )
            ) typed
          ) ranked
          where n <= (array[40, 20, 15])[kind + 1]
          limit 75
        ) pick
        cross join lateral (
          select mf.recording_id from media_files mf where mf.album_id = pick.id and (mf.missing_since is null or mf.remote) and mf.recording_id is not null
          order by ${shuffle('mf.recording_id')} limit 4
        ) file`,
      // Tracks the user played within half an hour of playing a seed, by on how many days.
      sql`select p.recording_id, count(distinct (s.started_at at time zone 'UTC')::date)::int as days from (
          select started_at from plays where user_id = ${userId} and not skipped and not exclude_from_taste and recording_id = any(${seedIds})
          order by started_at desc limit 30
        ) s join plays p on p.user_id = ${userId} and p.started_at between s.started_at - interval '30 minutes' and s.started_at + interval '30 minutes'
        where not p.skipped and not p.exclude_from_taste
        group by p.recording_id having ${ownership('p.recording_id')}
        order by days desc, p.recording_id limit 150`,
    )
    if (profile.discover && profile.genres.size > 0) {
      // Dedicated pool of unplayed owned tracks sharing the seed's genres so deep library cuts
      // enter the pool reliably instead of losing the general album lottery.
      pools.push(
        sql`select file.recording_id, 0 from (
            select a.id from albums a left join artists ar on ar.id = a.primary_artist_id
            where a.merged_into_id is null
              and (a.genres && ${genres} or ar.genres && ${genres})
              and exists (
                select 1 from media_files mf where mf.album_id = a.id and (mf.missing_since is null or mf.remote) and mf.recording_id is not null
              )
            order by ${shuffle('a.id')} limit 30
          ) pick
          cross join lateral (
            select mf.recording_id from media_files mf
            where mf.album_id = pick.id and (mf.missing_since is null or mf.remote) and mf.recording_id is not null
              and not exists (
                select 1 from plays p where p.user_id = ${userId} and p.recording_id = mf.recording_id and not p.skipped
              )
            order by ${shuffle('mf.recording_id')} limit 3
          ) file`,
      )
    }
  } else if (profile.discover && profile.genres.size > 0) {
    // Unowned catalog tracks on albums sharing the seed's genres, expanding on-demand discovery
    // beyond Deezer's radio and similar-artist lists when the catalog already knows genre peers.
    pools.push(
      sql`select track.id, 0 from (
          select a.id from albums a left join artists ar on ar.id = a.primary_artist_id
          where a.merged_into_id is null
            and (a.genres && ${genres} or ar.genres && ${genres})
          order by ${shuffle('a.id')} limit 25
        ) pick
        cross join lateral (
          select u.id from (
            select r.id, r.popularity from recordings r
            where r.album_hint_id = pick.id and r.merged_into_id is null
              and ${ownership('r.id')}
            union
            select r.id, r.popularity from releases rel
            join release_tracks rt on rt.release_id = rel.id
            join recordings r on r.id = rt.recording_id
            where rel.album_id = pick.id and r.merged_into_id is null
              and ${ownership('r.id')}
          ) u
          order by u.popularity desc nulls last, ${shuffle('u.id')} limit 3
        ) track`,
    )
  }
  const rows = await db.execute<{ id: string; near: number }>(sql`
    select id, max(near)::int as near from (${sql.join(pools.map((pool) => sql`(${pool})`), sql` union all `)}) pool(id, near)
    group by id`)
  return new Map(rows.map((row) => [row.id, row.near]))
}

/** Features of the candidates that can be suggested: not merged away, owned (or not, per `owned`). */
type Features = Omit<Candidate, 'owned' | 'related' | 'coListened' | 'sonic' | 'score'>

async function features(userId: string | null, ids: readonly string[], owned: boolean, discover: boolean): Promise<Features[]> {
  if (ids.length === 0) return []
  const rows = await db.execute<Features>(sql`
    select r.id, r.primary_artist_id as "primaryArtistId", al.id as "albumId", al.year,
      array(select ra.artist_id::text from recording_artists ra where ra.recording_id = r.id order by ra.position) as "artistIds",
      coalesce(al.genres, '{}') || coalesce(ar.genres, '{}') as genres,
      coalesce(r.duration_ms, f.duration_ms, 0) as "durationMs",
      coalesce(r.popularity, 0)::float8 as popularity,
      ${owned ? sql`coalesce((select true from media_files p where p.recording_id = r.id and p.missing_since is null limit 1), false)` : sql`false`} as present,
      exists (select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'recording' and l.entity_id = r.id) as liked,
      exists (select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'artist' and l.entity_id = r.primary_artist_id) as "likedArtist",
      exists (select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'album' and l.entity_id = al.id) as "likedAlbum",
      exists (
        select 1 from plays p where p.recording_id = r.id and p.user_id = ${userId} and not p.skipped
          and p.started_at > now() - ${`${RECENT_HOURS} hours`}::interval
      ) as "recentlyPlayed",
      ${discover
        ? sql`exists (select 1 from plays p where p.recording_id = r.id and p.user_id = ${userId} and not p.skipped)`
        : sql`false`} as "playedEver",
      ${discover
        ? sql`exists (
            select 1 from plays p where p.recording_id = r.id and p.user_id = ${userId} and not p.skipped
              and p.started_at > now() - ${`${RECENT_DISCOVERY_DAYS} days`}::interval
          )`
        : sql`false`} as "playedLately",
      exists (
        select 1 from plays p where p.recording_id = r.id and p.user_id = ${userId} and p.skipped
          and p.started_at > now() - interval '30 days'
        offset 1
      ) as "repeatedlySkipped"
    from unnest(${uuidArray(ids)}) c(id)
    join recordings r on r.id = c.id and r.merged_into_id is null
    left join lateral (
      select mf.id, mf.duration_ms from media_files mf
      where mf.recording_id = r.id and (mf.missing_since is null or mf.remote) order by mf.added_at, mf.id limit 1
    ) f on true
    left join lateral (${albumForTrackNoContext}) chosen on true
    left join albums al on al.id = chosen.album_id
    left join artists ar on ar.id = r.primary_artist_id
    where (f.id is not null) = ${owned}
    order by r.id`)
  return rows.map(withLead)
}

/** The candidate's score and whether it is related to the seeds (see the top of this file). */
function score(candidate: Omit<Candidate, 'score' | 'related'>, profile: Profile, random: () => number): { score: number; related: boolean } {
  const keys = [...new Set(candidate.genres.map(genreKey))]
  const genreDot = keys.reduce((sum, key) => sum + (profile.genres.get(key) ?? 0), 0)
  const genre = keys.length && profile.genreNorm ? genreDot / (Math.sqrt(keys.length) * profile.genreNorm) : 0
  const year = candidate.year
  const era = year && profile.years.length ? Math.max(0, 1 - Math.min(...profile.years.map((seed) => Math.abs(seed - year))) / 10) : 0
  const sameArtist = candidate.artistIds.some((id) => profile.artists.has(id))
  const similar = Math.max(0, ...candidate.artistIds.map((id) => profile.similar.get(id) ?? 0))
  const radio = profile.radio.get(candidate.id) ?? 0
  const coListened = Math.min(1, Math.max(0, candidate.coListened - 1) / (CO_LISTENED_FULL - 1))
  const soundsLike = profile.sound.neighbours.has(candidate.id)
  const related = sameArtist || similar > 0 || radio > 0 || genre >= GENRE_RELATED || coListened > 0 || soundsLike
  const w = profile.discover ? discoveryWeights : weights
  const total = w.sameArtist * Number(sameArtist)
    + w.similarArtist * similar
    + w.radio * radio
    + w.genre * genre
    + w.era * era
    + w.coListened * coListened
    + w.liked * Number(candidate.liked)
    + w.likedArtist * Number(candidate.likedArtist)
    + w.likedAlbum * Number(candidate.likedAlbum)
    + w.popularity * candidate.popularity
    + w.recentlyPlayed * Number(candidate.recentlyPlayed)
    + (profile.discover ? discoveryWeights.unplayed * Number(!candidate.playedEver) : 0)
    + (profile.discover ? discoveryWeights.playedLately * Number(candidate.playedLately && !candidate.recentlyPlayed) : 0)
    + w.repeatedlySkipped * Number(candidate.repeatedlySkipped)
    + profile.sonicWeight * candidate.sonic
    + w.noise * random()
  return { score: total, related }
}

type Placed = { id: string; artistId: string | null; albumId: string | null; bySeedArtist: boolean }

/** Variety limits per window, from strict to none. */
const levels = [
  { perArtist: 2, perAlbum: 1, bySeedArtists: 3, backToBack: false },
  { perArtist: 3, perAlbum: 2, bySeedArtists: WINDOW, backToBack: false },
  { perArtist: WINDOW, perAlbum: WINDOW, bySeedArtists: WINDOW, backToBack: true },
] as const

/**
 * The order in which candidates are tried for each pick; the next step is used only when
 * nothing fits. A related track that bends the variety rules a little beats an unrelated
 * one: a radio heavy on similar artists is still that radio, one padded with whatever the
 * server holds is not. Unrelated tracks only fill a batch up to `FILL_UP_TO`.
 */
const steps: { related: boolean; level: (typeof levels)[number] }[] = [
  { related: true, level: levels[0] },
  { related: true, level: levels[1] },
  { related: false, level: levels[0] },
  { related: false, level: levels[1] },
  { related: true, level: levels[2] },
  { related: false, level: levels[2] },
]

/**
 * How many picks a batch may reach with unrelated candidates. Past it a batch ends early
 * instead: a radio that runs out continues through autoplay, seeded by its own last
 * (related) tracks, which finds more like them. A short library still gets a full window.
 */
export const FILL_UP_TO = WINDOW

function fits(placed: Placed, recent: Placed[], level: (typeof levels)[number]): boolean {
  const last = recent.at(-1)
  if (!level.backToBack && last && placed.artistId && last.artistId === placed.artistId) return false
  const count = (match: (one: Placed) => boolean) => recent.filter(match).length
  if (placed.artistId && count((one) => one.artistId === placed.artistId) >= level.perArtist) return false
  if (placed.albumId && count((one) => one.albumId === placed.albumId) >= level.perAlbum) return false
  return !placed.bySeedArtist || count((one) => one.bySeedArtist) < level.bySeedArtists
}

/**
 * Picks up to `limit` candidates under the variety rules and `steps`, continuing after
 * `history`: each time the best score less what following the previous track costs
 * (`transitionCost`), ties to the earlier in score order. The first pick goes to an owned
 * candidate within `INSTANT_MARGIN` of the best one, when there is one.
 */
type Ranked = Pick<Candidate, 'id' | 'albumId' | 'artistIds' | 'primaryArtistId' | 'owned' | 'related' | 'score'>

type PickOptions = {
  /** Recordings the user blocked, or by artists they blocked: kept in the list (grayed out and skipped), never crowding out playable music. */
  blocked?: ReadonlySet<string>
  /** Prefer an owned track within `INSTANT_MARGIN` for the first pick. Defaults to true. */
  instantFirst?: boolean
}

function pick<T extends Ranked>(ranked: T[], history: Placed[], profile: Pick<Profile, 'points' | 'artists'>, limit: number, options: PickOptions = {}): T[] {
  const blocked = options.blocked ?? new Set<string>()
  const instantFirst = options.instantFirst ?? true
  const maxBlocked = Math.floor(limit / 2)
  const placedOf = (candidate: T): Placed => ({
    id: candidate.id,
    artistId: candidate.primaryArtistId ?? candidate.artistIds[0] ?? null,
    albumId: candidate.albumId,
    bySeedArtist: candidate.artistIds.some((id) => profile.artists.has(id)),
  })
  const sequence = [...history]
  const left = [...ranked]
  const chosen: T[] = []
  let blockedChosen = 0
  while (chosen.length < limit && left.length > 0) {
    const recent = sequence.slice(-(WINDOW - 1))
    const previous = profile.points.get(sequence.at(-1)?.id ?? '')
    const value = (candidate: T) => candidate.score - transitionCost(previous, profile.points.get(candidate.id), weights)
    const hasPlayableLeft = blocked.size > 0 && left.some((candidate) => !blocked.has(candidate.id))
    const allowBlocked = !hasPlayableLeft || blockedChosen < maxBlocked
    let index = -1
    for (const step of steps) {
      if (!step.related && chosen.length >= FILL_UP_TO) continue
      const allowed = (candidate: T) => candidate.related === step.related
        && (allowBlocked || !blocked.has(candidate.id))
        && fits(placedOf(candidate), recent, step.level)
      const best = bestOf(left, (candidate) => allowed(candidate), value)
      index = best.index
      if (index < 0) continue
      if (instantFirst && chosen.length === 0 && !left[index]!.owned) {
        const instant = bestOf(left, (candidate) => candidate.owned && allowed(candidate), value)
        if (instant.index >= 0 && instant.value >= best.value - INSTANT_MARGIN) index = instant.index
      }
      break
    }
    if (index < 0) break
    const [next] = left.splice(index, 1)
    chosen.push(next!)
    if (blocked.has(next!.id)) blockedChosen += 1
    sequence.push(placedOf(next!))
  }
  return chosen
}

/** The candidate `allowed` accepts with the highest `value`; the earliest on a tie. */
function bestOf<T>(candidates: T[], allowed: (candidate: T) => boolean, value: (candidate: T) => number) {
  let best = { index: -1, value: -Infinity }
  candidates.forEach((candidate, index) => {
    if (!allowed(candidate)) return
    const score = value(candidate)
    if (score > best.value) best = { index, value: score }
  })
  return best
}

/**
 * Up to `limit` tracks to play after the seeds, best first, as queue seeds: owned tracks
 * `ready`, on-demand ones (for a user who may have tracks fetched) `preparing`. Never
 * returns a seed, an excluded track or, for a user who has explicit content off, an
 * explicit one. See the top of this file for the method.
 */
export async function suggest(request: SuggestRequest, options: SuggestOptions = {}): Promise<QueueSeed[]> {
  const random = options.random ?? Math.random
  if (request.limit <= 0) return []
  const [seeds, requester, allowsExplicit] = await Promise.all([
    describe(request.seeds),
    options.requester !== undefined ? Promise.resolve(options.requester) : (request.userId === null ? false : isRequester(request.userId)),
    options.allowsExplicit !== undefined ? Promise.resolve(options.allowsExplicit) : explicitAllowed(request.userId),
  ])
  const timeoutMs = options.similarTimeoutMs ?? SIMILAR_TIMEOUT_MS
  const started = Date.now()
  const enrich = request.userId !== null && seeds.length > 0
  let radio: Map<string, number>
  let similar: Map<string, number>
  if (!enrich) {
    radio = new Map()
    similar = new Map()
  } else if (timeoutMs <= 1200) {
    // Tight interactive budget: run Deezer radio and similar-artist lookups in parallel rather than serially.
    ;[radio, similar] = await Promise.all([
      radioOf(seeds, timeoutMs, options.radioLookup),
      similarTo(seeds, timeoutMs, options.similarLookup),
    ])
  } else {
    // Generous budget: Deezer's radio runs first (capped to half the budget) so artists it writes map cleanly.
    radio = await radioOf(seeds, Math.min(timeoutMs, 1200), options.radioLookup)
    similar = await similarTo(seeds, Math.max(MIN_SIMILAR_WAIT_MS, timeoutMs - (Date.now() - started)), options.similarLookup)
  }
  const banned = new Set([...request.seeds, ...request.exclude])
  const sonicMode = request.mode === 'sonic'
  const discover = request.discover === true
  const remainingForSparse = Math.max(0, timeoutMs - (Date.now() - started))
  const [radioArtists, sound] = await Promise.all([
    artistsOf([...radio.keys()]),
    options.sound ? Promise.resolve(options.sound) : seedSound(seeds.map((seed) => seed.id), banned, sonicMode),
    ...(discover && requester && similar.size > 0
      ? [
          remainingForSparse >= 250
            ? populateSparseSimilar(similar, remainingForSparse)
            : (void populateSparseSimilar(similar, 2000).catch(() => {}), Promise.resolve()),
        ]
      : []),
  ])
  const sonicWeight = sonicMode ? (discover ? SONIC_DISCOVERY_WEIGHT : SONIC_RADIO_WEIGHT) : weights.sonic
  const profile = profileOf(seeds, similar, radio, radioArtists, sound, sonicWeight, discover)
  // Seeds count towards the artist and album limits, not the limit on seed artists.
  const history: Placed[] = seeds.map((seed) => ({
    id: seed.id,
    artistId: seed.primaryArtistId ?? seed.artistIds[0] ?? null,
    albumId: seed.albumId,
    bySeedArtist: false,
  }))
  const salt = Math.floor(random() * 2 ** 32)

  const found = await Promise.all((requester ? [true, false] : [true]).map(async (owned) => {
    const near = await gather(request.userId, profile, owned, salt)
    let rows = await features(request.userId, [...near.keys()].filter((id) => !banned.has(id)), owned, discover)
    if (!allowsExplicit) {
      const explicit = await explicitRecordings(rows.map((candidate) => candidate.id))
      rows = rows.filter((candidate) => !explicit.has(candidate.id))
    }
    if (!owned) {
      const available = await onDemandRecordings(rows.map((candidate) => candidate.id))
      rows = rows.filter((candidate) => available.has(candidate.id))
    } else if (rows.some((candidate) => !candidate.present)) {
      // A holding plays only while it is covered: its provider is up and no fetch just failed.
      const covered = await remoteRecordings(rows.filter((candidate) => !candidate.present).map((candidate) => candidate.id))
      rows = rows.filter((candidate) => candidate.present || covered.has(candidate.id))
    }
    return rows.map((candidate) => ({ ...candidate, owned, coListened: near.get(candidate.id) ?? 0 }))
  }))
  const candidates = found.flat()
  const [points, blocked] = await Promise.all([
    sonicPoints([...seeds.map((seed) => seed.id), ...candidates.map((candidate) => candidate.id)]),
    request.userId === null ? new Set<string>() : blockedRecordingsFor(request.userId, candidates.map((candidate) => candidate.id)),
  ])
  profile.points = points
  const sonic = candidates.map((candidate) => similarity(sound, candidate.id))
  const known = sonic.filter((value) => value !== null)
  // Unknown sound counts as average (capped in discovery mode so unanalyzed on-demand tracks
  // compete fairly without beating close local sonic matches), except in strict `mode: 'sonic'`.
  const meanSonic = known.length === 0 ? 0 : known.reduce((sum, value) => sum + value, 0) / known.length
  const unknown = discover ? Math.min(DISCOVERY_UNKNOWN_SONIC_CAP, meanSonic) : (sonicMode ? 0 : meanSonic)
  const ranked = candidates
    .map((candidate, index) => ({ ...candidate, sonic: sonic[index] ?? unknown }))
    .map((candidate) => ({ ...candidate, ...score(candidate, profile, random) }))
    .sort((a, b) => b.score - a.score)
  return pick(ranked, history, profile, request.limit, { blocked, instantFirst: request.instantFirst }).map((candidate) => ({
    trackId: candidate.id,
    albumId: candidate.albumId,
    durationMs: candidate.durationMs,
    // A holding is fetched like a track on demand, so the session asks for it ahead of time.
    state: candidate.present ? 'ready' : 'preparing',
    ...(blocked.has(candidate.id) ? { blocked: true } : {}),
  }))
}
