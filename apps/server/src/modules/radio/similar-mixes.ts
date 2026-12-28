/**
 * Similar songs: a mix made from one song, album or artist, opened from its menu
 * (`GET /mixes/track/:id`, `GET /mixes/album/:id`, `GET /mixes/artist/:id`). It is a mix as
 * Home's are (mixes.ts): up to `MIX_LENGTH` songs, stored (`similar_mixes`), made at most
 * once a (UTC) day, with an id of the user and the seed that stays from day to day while its
 * songs change.
 *
 * - From a song: the song, then songs like it.
 * - From an album: its best-known song first (the user's most played on it, else the most
 *   popular, else its first track), then songs like the album and none of its own. Up to
 *   `ALBUM_SEEDS` of its songs seed the suggestions, the best known weighing most.
 * - From an artist: their best-known song first, seeded with up to `ALBUM_SEEDS` of their
 *   songs.
 *
 * Suggestions come from radio's ranking with `discover: true` (`mode: 'sonic'` for songs and
 * albums, `mode: 'default'` for artists), seeded deterministically per user, seed and day;
 * then `onTopic` (with sonic rescue), deduplication of remixes/alternate versions of the same
 * song, a ~70% discovery / ~30% familiar anchor balance with global per-artist caps, and
 * `smoothOrder`, which keeps the opener first and preserves anchor pacing and artist spacing.
 *
 * A mix is made on the first open of the day; `GET /mixes/:id` also makes one made on an
 * earlier day again. Rows not opened for `KEPT_DAYS` are deleted by `radio.similar-mixes-prune`.
 */
import { queryKeys, type MixDetail, type MixSeed, type TrackSummary } from '@squirmy/contracts'
import { and, eq, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { similarMixes } from '../../database/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import { newId, newPublicId } from '../../lib/ids.js'
import { matchKey } from '../../lib/text.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { canonicalRelease, recordingHeld } from '../catalog/availability.js'
import { albumByBlockedArtist, blockedRecordingsFor, isArtistBlockedFor, recordingBlockedFor } from '../catalog/blocked.js'
import { explicitAllowed, recordingExplicit } from '../catalog/explicit.js'
import { resolveOne } from '../catalog/redirects.js'
import { tastePlay, uuidArray } from '../catalog/sql.js'
import { trackSummaries } from '../catalog/summaries.js'
import { analyzeSoon, sonicPoints } from '../sonic/index.js'
import { addGenre, MIX_LENGTH, mixDetailOf, onTopic, seededRandom, smoothOrder, summaries, type MixTrack, type SimilarMixRow, type Topic } from './mix-shared.js'
import { byArtist, isRequester, playable, suggest } from './ranking.js'
import { seedSound } from './sonic.js'

/** Suggestions asked for: enough that theme filtering, dedup and 70/30 balancing still fill a mix. */
const SUGGESTIONS = 100
/** Most of an album's or artist's songs that seed its suggestions. */
const ALBUM_SEEDS = 10
const ARTIST_CANDIDATES = 50
/** Fewest suggestions a mix keeps; below it, ones the theme filter left out come back. */
const MIN_KEPT = 10
/** Share of non-opener slots reserved for familiar anchors (liked, played, or seed artist). */
const FAMILIAR_SHARE = 0.3
/** Strict global per-artist caps across the full mix (relaxed only if a small library needs more). */
const MAX_SEED_ARTIST_EXTRA = 2
const MAX_PER_ARTIST = 2
/** Artists in a mix's description, the seed's first. */
const LEADING_ARTISTS = 4
/** A mix not opened for this long is deleted. */
const KEPT_DAYS = 30

type SeedKey = { type: MixSeed['type']; id: string }

export type GuestSimilarOptions = {
  /** Whether explicit recordings are playable for the host (default true). */
  allowsExplicit?: boolean
  /**
   * Filters candidate seed tracks (already checked for availability and `allowsExplicit`)
   * down to those playable under the host's rules. Return empty to reject the seed.
   */
  filterSeed?: (tracks: readonly TrackSummary[], resolved: SeedKey) => Promise<readonly string[]>
}

/** What a mix is made from: the song it opens on, and what its suggestions are seeded with. */
type Seed = {
  opener: TrackSummary
  /** For `suggest`: most important last, as it weighs later seeds more. */
  seeds: string[]
  exclude: string[]
  /** An album seed's id: none of its songs is suggested. */
  albumId: string | null
  /** The seed's artists, its lead first. */
  artistIds: string[]
  theme: Map<string, number>
}

/** The (UTC) day mixes are made for. */
const today = () => new Date().toISOString().slice(0, 10)
const dayOf = (at: Date) => at.toISOString().slice(0, 10)
const tableOf = (type: SeedKey['type']) => (type === 'track' ? 'recordings' : type === 'album' ? 'albums' : 'artists')

const notPlayable = () => new AppError(409, 'not_playable', 'Nothing here can be played')

async function resolveSeed(type: SeedKey['type'], seedId: string): Promise<SeedKey> {
  const id = await resolveOne(tableOf(type), seedId)
  if (!id) throw notFound(type === 'track' ? 'No such track' : type === 'album' ? 'No such album' : 'No such artist')
  return { type, id }
}

/** The albums' and artists' genres, as a theme for `onTopic`. */
async function themeOf(albumIds: string[], artistIds: string[]): Promise<Map<string, number>> {
  const rows = await db.execute<{ genre: string }>(sql`
    select unnest(coalesce(al.genres, '{}')) as genre from albums al where al.id = any(${uuidArray(albumIds)})
    union all
    select unnest(coalesce(a.genres, '{}')) from artists a where a.id = any(${uuidArray(artistIds)})`)
  const theme = new Map<string, number>()
  for (const row of rows) addGenre(theme, row.genre, 1)
  return theme
}

/**
 * The track (a resolved id) as a Similar songs mix starts from it, by the rule the queue
 * applies (`playable`); a blocked song, or one by a blocked artist, never starts one either.
 * Else 409 `not_playable`.
 */
async function startableTrack(userId: string, trackId: string, options?: GuestSimilarOptions): Promise<TrackSummary> {
  const [[track], requester, allowsExplicit, blocked] = await Promise.all([
    trackSummaries(userId, [{ id: trackId }]),
    isRequester(userId),
    options?.allowsExplicit !== undefined ? Promise.resolve(options.allowsExplicit) : explicitAllowed(userId),
    recordingBlockedFor(userId, trackId),
  ])
  if (!track || blocked || !playable(track, requester, allowsExplicit)) throw new AppError(409, 'not_playable', 'This track cannot be played')
  if (options?.filterSeed) {
    const kept = await options.filterSeed([track], { type: 'track', id: trackId })
    if (!kept.includes(track.id)) throw new AppError(409, 'not_playable', 'This track cannot be played')
  }
  return track
}

/** A song the user can start, else 409 `not_playable`. */
async function trackSeed(userId: string, trackId: string, options?: GuestSimilarOptions): Promise<Seed> {
  const track = await startableTrack(userId, trackId, options)
  const artistIds = [...new Set(track.artists.map((artist) => artist.id))]
  return {
    opener: track,
    seeds: [track.id],
    exclude: [track.id],
    albumId: null,
    artistIds,
    theme: await themeOf(track.album ? [track.album.id] : [], artistIds),
  }
}

/**
 * An album's songs the user can start, best known first: the user's most played, then the
 * most popular, then in track-list order (the album's track list and the files of it the
 * server holds). 409 `not_playable` when it is by a blocked artist or none can be started.
 */
async function albumSeed(userId: string, albumId: string, options?: GuestSimilarOptions): Promise<Seed> {
  const [[album], listed, requester, allowsExplicit] = await Promise.all([
    db.execute<{ blocked: boolean; artistIds: string[] }>(sql`
      select ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, userId)} as blocked,
        array_remove(array[a.primary_artist_id::text] || array(select aa.artist_id::text from album_artists aa where aa.album_id = a.id order by aa.position), null) as "artistIds"
      from albums a where a.id = ${albumId}`),
    db.execute<{ id: string }>(sql`
      with listed as (
        select rt.recording_id as id, rt.disc * 10000 + rt.position as place
        from albums a join release_tracks rt on rt.release_id = ${canonicalRelease('a')} where a.id = ${albumId}
        union all
        select f.recording_id, 100000000 from media_files f
        where f.album_id = ${albumId} and f.recording_id is not null and (f.missing_since is null or f.remote)
      )
      select l.id from listed l join recordings r on r.id = l.id and r.merged_into_id is null
      group by l.id, r.popularity
      order by (select count(*) from plays p where p.user_id = ${userId} and p.recording_id = l.id and ${tastePlay('p')}) desc,
        r.popularity desc nulls last, min(l.place), l.id`),
    isRequester(userId),
    options?.allowsExplicit !== undefined ? Promise.resolve(options.allowsExplicit) : explicitAllowed(userId),
  ])
  if (!album || album.blocked) throw notPlayable()
  const ids = listed.map((row) => row.id)
  const [tracks, blocked] = await Promise.all([trackSummaries(userId, ids.map((id) => ({ id, albumId }))), blockedRecordingsFor(userId, ids)])
  let startable = tracks.filter((track) => !blocked.has(track.id) && playable(track, requester, allowsExplicit))
  if (options?.filterSeed && startable.length > 0) {
    const allowed = new Set(await options.filterSeed(startable, { type: 'album', id: albumId }))
    startable = startable.filter((track) => allowed.has(track.id))
  }
  if (startable.length === 0) throw notPlayable()
  const artistIds = [...new Set(album.artistIds)]
  return {
    opener: startable[0]!,
    seeds: startable.slice(0, ALBUM_SEEDS).map((track) => track.id).toReversed(),
    exclude: ids,
    albumId,
    artistIds,
    theme: await themeOf([albumId], artistIds),
  }
}

/**
 * An artist's songs the user can start, best known first: the user's most played, then the
 * most popular. 409 `not_playable` when the artist is blocked or has no track the user can
 * start. The opener stays first; other songs by the artist remain eligible under radio's
 * variety rules.
 */
async function artistSeed(userId: string, artistId: string, guest: boolean, options?: GuestSimilarOptions): Promise<Seed> {
  const [[artist], requester, allowsExplicit] = await Promise.all([
    db.execute<{ blocked: boolean }>(sql`
      select exists (
        select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = a.id
      ) as blocked from artists a where a.id = ${artistId}`),
    isRequester(userId),
    options?.allowsExplicit !== undefined ? Promise.resolve(options.allowsExplicit) : explicitAllowed(userId),
  ])
  if (!artist || artist.blocked) throw notPlayable()
  const listed = await db.execute<{ id: string }>(sql`
    select r.id from ${byArtist((column) => sql`${column} = ${artistId}`)} credit
    join recordings r on r.id = credit.id
    where r.merged_into_id is null
      ${guest ? sql`and ${recordingHeld('r.id')}` : sql``}
      ${allowsExplicit ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`}
      ${!guest ? sql`and not exists (select 1 from blocked_tracks bt where bt.user_id = ${userId} and bt.recording_id = r.id)` : sql``}
    order by (select count(*) from plays p where p.user_id = ${userId} and p.recording_id = r.id and ${tastePlay('p')}) desc,
      r.popularity desc nulls last, r.id
    limit ${ARTIST_CANDIDATES}`)
  const ids = listed.map((row) => row.id)
  if (ids.length === 0) throw notPlayable()
  const [tracks, blocked] = await Promise.all([trackSummaries(userId, ids.map((id) => ({ id }))), blockedRecordingsFor(userId, ids)])
  let startable = tracks.filter((track) => !blocked.has(track.id) && playable(track, requester, allowsExplicit))
  if (options?.filterSeed && startable.length > 0) {
    const allowed = new Set(await options.filterSeed(startable, { type: 'artist', id: artistId }))
    startable = startable.filter((track) => allowed.has(track.id))
  }
  if (startable.length === 0) throw notPlayable()
  const picked = startable.slice(0, ALBUM_SEEDS)
  const albumIds = [...new Set(picked.flatMap((track) => (track.album ? [track.album.id] : [])))]
  return {
    opener: startable[0]!,
    seeds: picked.map((track) => track.id).toReversed(),
    exclude: [startable[0]!.id],
    albumId: null,
    artistIds: [artistId],
    theme: await themeOf(albumIds, [artistId]),
  }
}

const seedOf = (userId: string, key: SeedKey, guest = false, options?: GuestSimilarOptions) =>
  key.type === 'track' ? trackSeed(userId, key.id, options)
    : key.type === 'album' ? albumSeed(userId, key.id, options)
      : artistSeed(userId, key.id, guest, options)

/** The artists with the most songs in the list (by each song's lead), the seed's lead first. */
function leadingArtists(tracks: readonly TrackSummary[], lead: string | undefined): string[] {
  const counts = new Map<string, number>()
  for (const track of tracks) {
    const id = track.artists[0]?.id
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  // Ties keep the order of first appearance: Map iteration order, and a stable sort.
  const ranked = [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => id).filter((id) => id !== lead)
  return [...(lead ? [lead] : []), ...ranked].slice(0, LEADING_ARTISTS)
}

const VERSION_TAG = /\s*(?:\(([^)]*)\)|\[([^\]]*)\])\s*$/
const VERSION_WORDS = /\b(?:remix|mix|edit|version|remaster(?:ed)?|live|acoustic|demo|instrumental|radio|extended|club|dub|vip|sped\s+up|slowed|reverb|clean|explicit|deluxe|bonus|mono|stereo|feat\.?|ft\.?|featuring)\b/i
const DASH_VERSION = /\s+-\s+.*$/

/** Normalized `(lead artist, base title)` key so remixes, edits and remasters of one song deduplicate. */
export function songKey(track: Pick<TrackSummary, 'title' | 'artistCredit' | 'artists'>): string {
  let title = track.title.trim()
  while (true) {
    const match = title.match(VERSION_TAG)
    if (!match) break
    const inner = match[1] ?? match[2] ?? ''
    if (!VERSION_WORDS.test(inner)) break
    title = title.slice(0, match.index).trim()
  }
  const dash = title.match(DASH_VERSION)
  if (dash && VERSION_WORDS.test(dash[0])) title = title.slice(0, dash.index).trim()
  const artist = track.artists[0]?.id ?? matchKey(track.artistCredit)
  return `${artist}|${matchKey(title)}`
}

/**
 * Balances discovery (~70%) and familiar anchors (~30%) with global per-artist caps and
 * remix/version deduplication, then interleaves them so discoveries lead while familiar
 * anchors recur steadily without clustering one artist near the top.
 */
export function balanceMix(
  opener: TrackSummary,
  candidates: readonly TrackSummary[],
  seedArtistIds: ReadonlySet<string>,
  playedIds: ReadonlySet<string>,
  length = MIX_LENGTH,
): { tracks: TrackSummary[]; anchors: Set<string> } {
  const slots = Math.max(0, length - 1)
  if (slots === 0 || candidates.length === 0) return { tracks: [opener], anchors: new Set([opener.id]) }

  // Deduplicate alternate versions / remixes of the same song (including the opener's own song).
  const seenSongs = new Set<string>([songKey(opener)])
  const unique: TrackSummary[] = []
  for (const track of candidates) {
    const key = songKey(track)
    if (seenSongs.has(key)) continue
    seenSongs.add(key)
    unique.push(track)
  }

  const isSeedArtist = (track: TrackSummary) => track.artists.some((artist) => seedArtistIds.has(artist.id))
  const isFamiliar = (track: TrackSummary) => track.liked || playedIds.has(track.id) || isSeedArtist(track)
  const leadOf = (track: TrackSummary) => track.artists[0]?.id ?? track.artistCredit

  const discoveryPool = unique.filter((track) => !isFamiliar(track))
  const familiarPool = unique.filter((track) => isFamiliar(track))

  const familiarTarget = Math.round(slots * FAMILIAR_SHARE)
  const discoveryTarget = slots - familiarTarget

  const artistCounts = new Map<string, number>()
  const takenIds = new Set<string>()
  let seedExtra = 0

  const take = (pool: readonly TrackSummary[], maxToAdd: number, perArtistCap: number, seedExtraCap: number, into: TrackSummary[]) => {
    let added = 0
    for (const track of pool) {
      if (added >= maxToAdd) break
      if (takenIds.has(track.id)) continue
      const seedTrack = isSeedArtist(track)
      if (seedTrack && seedExtra >= seedExtraCap) continue
      const lead = leadOf(track)
      if ((artistCounts.get(lead) ?? 0) >= perArtistCap) continue
      takenIds.add(track.id)
      artistCounts.set(lead, (artistCounts.get(lead) ?? 0) + 1)
      if (seedTrack) seedExtra += 1
      into.push(track)
      added += 1
    }
  }

  const discovery: TrackSummary[] = []
  const familiar: TrackSummary[] = []

  // Pass 1: hit the ~70/30 target under strict per-artist caps, then spill any shortfall to the other bucket.
  take(discoveryPool, discoveryTarget, MAX_PER_ARTIST, MAX_SEED_ARTIST_EXTRA, discovery)
  take(familiarPool, familiarTarget, MAX_PER_ARTIST, MAX_SEED_ARTIST_EXTRA, familiar)
  if (discovery.length + familiar.length < slots) {
    take(discoveryPool, slots - (discovery.length + familiar.length), MAX_PER_ARTIST, MAX_SEED_ARTIST_EXTRA, discovery)
  }
  if (discovery.length + familiar.length < slots) {
    take(familiarPool, slots - (discovery.length + familiar.length), MAX_PER_ARTIST, MAX_SEED_ARTIST_EXTRA, familiar)
  }

  // Pass 2: for smaller libraries where strict per-artist caps leave slots empty, relax other
  // artists' caps first while keeping the seed artist capped; only relax the seed artist cap
  // when there are still fewer than `MIN_KEPT` suggestions.
  for (const perArtistCap of [3, 4, slots]) {
    if (discovery.length + familiar.length >= slots) break
    take(discoveryPool, slots - (discovery.length + familiar.length), perArtistCap, MAX_SEED_ARTIST_EXTRA, discovery)
    if (discovery.length + familiar.length >= slots) break
    take(familiarPool, slots - (discovery.length + familiar.length), perArtistCap, MAX_SEED_ARTIST_EXTRA, familiar)
  }
  if (discovery.length + familiar.length < MIN_KEPT) {
    take(familiarPool, Math.min(slots, MIN_KEPT) - (discovery.length + familiar.length), slots, slots, familiar)
  }

  // Interleave discoveries and familiar anchors at their actual ratio, starting with discovery after the opener.
  const ordered: TrackSummary[] = [opener]
  const dLeft = [...discovery]
  const fLeft = [...familiar]
  const totalPicks = dLeft.length + fLeft.length
  const familiarRate = totalPicks > 0 ? fLeft.length / totalPicks : 0
  let familiarBudget = 0

  const pullNext = (pool: TrackSummary[]): TrackSummary => {
    const recent = new Set(ordered.slice(-2).map(leadOf))
    const prev = leadOf(ordered.at(-1)!)
    let index = pool.findIndex((track) => !recent.has(leadOf(track)))
    if (index < 0) index = pool.findIndex((track) => leadOf(track) !== prev)
    if (index < 0) index = 0
    return pool.splice(index, 1)[0]!
  }

  while (dLeft.length > 0 || fLeft.length > 0) {
    familiarBudget += familiarRate
    const wantFamiliar = fLeft.length > 0 && (dLeft.length === 0 || familiarBudget >= 1)
    if (wantFamiliar) {
      ordered.push(pullNext(fLeft))
      familiarBudget -= 1
    } else {
      ordered.push(pullNext(dLeft))
    }
  }

  return { tracks: ordered, anchors: new Set([opener.id, ...familiar.map((track) => track.id)]) }
}

/** Today's list for the seed: the opener, then discovery-balanced suggestions on its theme, in an order that flows. */
async function makeList(userId: string, key: SeedKey, seed: Seed, day: string, guestId?: string, guestAllowsExplicit?: boolean): Promise<TrackSummary[]> {
  const guest = guestId !== undefined
  // Unanalysed seeds are measured ahead of the backlog, for the next time; this mix does without.
  if (!guest) await analyzeSoon(seed.seeds).catch(() => {})
  const sonicMode = key.type !== 'artist'
  const excluded = new Set([seed.opener.id, ...seed.exclude])
  // Compute the seed's sonic neighbourhood once and share it between `suggest` and `onTopic`.
  const sound = await seedSound(seed.seeds, excluded, sonicMode)
  const [suggested, requester, allowsExplicit] = await Promise.all([
    suggest(
      {
        userId: guest ? null : userId,
        seeds: seed.seeds,
        exclude: seed.exclude,
        limit: SUGGESTIONS,
        mode: sonicMode ? 'sonic' : 'default',
        discover: true,
        instantFirst: false,
      },
      { random: seededRandom(`${guestId ?? userId}:${key.type}:${key.id}:${day}`), sound },
    ),
    guest ? false : isRequester(userId),
    guest ? (guestAllowsExplicit ?? true) : explicitAllowed(userId),
  ])
  // A mix made for this seed lists no song the user would only see skipped.
  const ranked = (await trackSummaries(userId, suggested.filter((one) => !one.blocked).map((one) => ({ id: one.trackId, albumId: one.albumId }))))
    .filter((track) => !excluded.has(track.id) && playable(track, requester, allowsExplicit) && (!seed.albumId || track.album?.id !== seed.albumId))
  const seedArtists = new Set(seed.artistIds)
  const topic: Topic = { artists: seedArtists, theme: seed.theme }
  const [onTopicList, playedRows] = await Promise.all([
    onTopic(ranked, topic, sound),
    !guest && ranked.length > 0
      ? db.execute<{ id: string }>(sql`
          select distinct p.recording_id as id from plays p
          where p.user_id = ${userId} and not p.skipped and p.recording_id = any(${uuidArray(ranked.map((track) => track.id))})`)
      : [],
  ])
  const kept = new Set(onTopicList.map((track) => track.id))
  let topUp = MIN_KEPT - kept.size
  const fresh = ranked.filter((track) => {
    if (kept.has(track.id)) return true
    return topUp-- > 0
  })
  const playedIds = new Set(playedRows.map((row) => row.id))
  const { tracks: balanced, anchors } = balanceMix(seed.opener, fresh, seedArtists, playedIds, MIX_LENGTH)
  return smoothOrder(balanced, anchors, await sonicPoints(balanced.map((track) => track.id)))
}

function trackRefs(tracks: TrackSummary[]): MixTrack[] {
  return tracks.map((track) => ({ id: track.id, albumId: track.album?.id ?? null, durationMs: track.durationMs }))
}

/** Makes being made, by user and seed: a second open waits for the first rather than making the mix twice. */
const making = new Map<string, Promise<SimilarMixRow>>()
/** Caps background stale-while-revalidate refreshes so bursts cannot saturate the DB pool. */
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

function handleRefreshError(name: string, error: unknown): void {
  if (error instanceof AppError && error.status === 409) return
  if (isShutdownError(error)) {
    queuedRefreshes.clear()
    return
  }
  if (getConfig().LOG_LEVEL !== 'silent') {
    console.warn(`[radio] background similar mix refresh failed (${name})`, error)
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

function scheduleSimilarRefresh(userId: string, key: SeedKey, day: string): void {
  const lockKey = `${userId}:${key.type}:${key.id}`
  if (making.has(lockKey) || queuedRefreshes.has(lockKey)) return
  queuedRefreshes.set(lockKey, () => remake(userId, key, null, day, { invalidateRoute: true }))
  drainRefreshQueue()
}

/** Waits for all in-flight and queued background Similar songs refreshes to settle (used by tests and shutdown). */
export async function drainSimilarMixRefreshes(): Promise<void> {
  while (activeRefreshes.size > 0 || queuedRefreshes.size > 0) {
    if (activeRefreshes.size === 0) drainRefreshQueue()
    await Promise.allSettled([...activeRefreshes])
  }
}

/**
 * Makes the seed's mix for today and stores it, keeping the row's id. One process makes a
 * mix once at a time (`making`); between processes, the upsert keeps one row.
 */
function remake(
  userId: string,
  key: SeedKey,
  seed: Seed | null,
  day: string,
  options: { invalidateRoute?: boolean } = {},
): Promise<SimilarMixRow> {
  const name = `${userId}:${key.type}:${key.id}`
  queuedRefreshes.delete(name)
  const pending = making.get(name)
  if (pending) return pending
  const invalidateRoute = options.invalidateRoute ?? false
  const made = (async () => {
    const resolvedSeed = seed ?? await seedOf(userId, key)
    const ordered = await makeList(userId, key, resolvedSeed, day)
    const artistIds = leadingArtists(ordered, resolvedSeed.artistIds[0])
    const tracks = trackRefs(ordered)
    const [row] = await db.insert(similarMixes).values({ id: newId(), userId, seedType: key.type, seedId: key.id, artistIds, tracks })
      .onConflictDoUpdate({
        target: [similarMixes.userId, similarMixes.seedType, similarMixes.seedId],
        set: { artistIds, tracks, generatedAt: sql`now()`, openedAt: sql`now()` },
      })
      .returning()
    const [saved] = await db.execute<{ found: boolean }>(sql`
      select exists (select 1 from likes where user_id = ${userId} and entity_type = 'mix' and entity_id = ${row!.id}) as found`)
    if (saved?.found) {
      await publishChanges({ user: userId }, [{ kind: 'updated', entity: 'mix', ids: [row!.id] }])
      await invalidate({ user: userId }, [
        queryKeys.libraryItems(),
        ...(invalidateRoute ? [queryKeys.similarMix(key.type, key.id)] : []),
      ])
    } else if (invalidateRoute) {
      await invalidate({ user: userId }, [queryKeys.mix(row!.id), queryKeys.similarMix(key.type, key.id)])
    }
    return row!
  })().finally(() => making.delete(name))
  making.set(name, made)
  return made
}

/**
 * Checks whether a seed that already has today's stored mix can still be started by `userId`
 * without running full seed scoring on the hot cache-hit path.
 */
async function assertCachedSeedPlayable(userId: string, key: SeedKey, stored: SimilarMixRow, detail: MixDetail): Promise<void> {
  if (key.type === 'track') {
    if (await recordingBlockedFor(userId, key.id)) throw new AppError(409, 'not_playable', 'This track cannot be played')
    if (detail.tracks[0]?.id === key.id) return
    await startableTrack(userId, key.id)
    return
  }
  const openerId = stored.tracks[0]?.id
  const [entityBlocked, openerBlocked] = await Promise.all([
    key.type === 'album'
      ? db.execute<{ blocked: boolean }>(sql`
          select ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, userId)} as blocked
          from albums a where a.id = ${key.id}`).then(([row]) => !row || row.blocked)
      : isArtistBlockedFor(userId, key.id),
    openerId ? recordingBlockedFor(userId, openerId) : true,
  ])
  if (entityBlocked) throw notPlayable()
  if (openerId && !openerBlocked && detail.tracks.some((track) => track.id === openerId)) return
  // Opener is no longer playable or blocked; verify whether any other track of the album/artist can start.
  await seedOf(userId, key)
}

/**
 * A listening guest's read-only mix. The participant id only seeds the daily shuffle.
 * Use the fresh mix id as an empty account scope for catalog reads, so even a participant
 * id matching a user cannot personalize the result. Sessions applies the host's filters
 * before the artist line, cover art and totals are drawn from the remaining songs.
 */
export async function guestSimilarMix(
  guestId: string,
  type: SeedKey['type'],
  seedId: string,
  present?: (tracks: TrackSummary[], resolved: SeedKey) => Promise<TrackSummary[]>,
  options?: GuestSimilarOptions,
): Promise<MixDetail> {
  const key = await resolveSeed(type, seedId)
  const id = newPublicId()
  const seed = await seedOf(id, key, true, options)
  const now = new Date()
  const ordered = await makeList(id, key, seed, dayOf(now), guestId, options?.allowsExplicit)
  const tracks = present ? await present(ordered, key) : ordered
  if (tracks.length === 0) throw notPlayable()
  const lead = seed.artistIds[0]
  const artistIds = leadingArtists(tracks, tracks.some((track) => track.artists.some((artist) => artist.id === lead)) ? lead : undefined)
  const [summary] = await summaries(id, [{
    id, userId: id, seedType: type, seedId: key.id, artistIds, tracks: trackRefs(tracks), generatedAt: now, openedAt: now,
  }])
  return { ...summary!, tracks }
}

/**
 * The user's Similar songs mix of a song, album or artist (`GET /mixes/track/:id`,
 * `/mixes/album/:id`, `/mixes/artist/:id`): today's when there is one, stale-while-revalidate
 * when an earlier day's row still has playable tracks, else made now. 404 for an unknown seed,
 * 409 `not_playable` for one the user cannot start.
 */
export async function openSimilarMix(userId: string, type: SeedKey['type'], seedId: string): Promise<MixDetail> {
  const key = await resolveSeed(type, seedId)
  const day = today()
  const [stored] = await db.update(similarMixes).set({ openedAt: sql`now()` })
    .where(and(eq(similarMixes.userId, userId), eq(similarMixes.seedType, type), eq(similarMixes.seedId, key.id)))
    .returning()
  if (stored && stored.tracks.length > 0) {
    const detail = await mixDetailOf(userId, stored)
    await assertCachedSeedPlayable(userId, key, stored, detail)
    if (dayOf(stored.generatedAt) >= day) return detail
    if (detail.tracks.length > 0) {
      scheduleSimilarRefresh(userId, key, day)
      return detail
    }
  }
  const seed = await seedOf(userId, key)
  return mixDetailOf(userId, await remake(userId, key, seed, day))
}

/**
 * Refreshes a loaded Similar songs mix when it was made on an earlier UTC day, keeping its id.
 * Existing mixes with tracks return immediately and refresh in the background
 * (stale-while-revalidate); empty mixes regenerate synchronously.
 */
export async function refreshSimilarMix(userId: string, row: SimilarMixRow): Promise<SimilarMixRow> {
  const day = today()
  if (dayOf(row.generatedAt) >= day) return row
  const current = await resolveOne(tableOf(row.seedType), row.seedId)
  if (!current) return row
  if (current !== row.seedId) {
    await db.execute(sql`
      update similar_mixes set seed_id = ${current}
      where id = ${row.id}
        and not exists (
          select 1 from similar_mixes existing
          where existing.user_id = ${userId} and existing.seed_type = ${row.seedType} and existing.seed_id = ${current}
        )`)
  }
  const key = { type: row.seedType, id: current }
  if (row.tracks.length > 0) {
    scheduleSimilarRefresh(userId, key, day)
    return current !== row.seedId ? { ...row, seedId: current } : row
  }
  try {
    return await remake(userId, key, await seedOf(userId, key), day)
  } catch (error) {
    if (error instanceof AppError && error.status === 409) return row
    throw error
  }
}

/**
 * The user's Similar songs mix by its id, for `GET /mixes/:id`, marked opened; made again
 * first when it was made on an earlier day. A seed that is gone, or that the user can no
 * longer start, keeps the stored list. Null when the user has no such mix.
 */
export async function openedSimilarMix(userId: string, id: string): Promise<SimilarMixRow | null> {
  const [row] = await db.update(similarMixes).set({ openedAt: sql`now()` })
    .where(and(eq(similarMixes.id, id), eq(similarMixes.userId, userId)))
    .returning()
  if (!row) return null
  return refreshSimilarMix(userId, row)
}

/**
 * Deletes Similar songs mixes nobody opened in `KEPT_DAYS` (the daily `radio.similar-mixes-prune`),
 * sparing mixes the user saved to their library.
 */
export async function pruneSimilarMixes(): Promise<number> {
  const gone = await db.delete(similarMixes)
    .where(sql`${similarMixes.openedAt} < now() - make_interval(days => ${KEPT_DAYS})
      and not exists (
        select 1 from likes l
        where l.user_id = ${similarMixes.userId} and l.entity_type = 'mix' and l.entity_id = ${similarMixes.id}
      )`)
    .returning({ id: similarMixes.id })
  return gone.length
}
