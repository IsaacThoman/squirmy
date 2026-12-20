/**
 * Similar songs: a mix made from one song or one album, opened from its menu
 * (`GET /mixes/track/:id`, `GET /mixes/album/:id`). It is a mix as Home's are (mixes.ts): up
 * to `MIX_LENGTH` songs, stored (`similar_mixes`), made at most once a (UTC) day, with an id
 * of the user and the seed that stays from day to day while its songs change.
 *
 * - From a song: the song, then songs like it.
 * - From an album: its best-known song first (the user's most played on it, else the most
 *   popular, else its first track), then songs like the album and none of its own. Up to
 *   `ALBUM_SEEDS` of its songs seed the suggestions, the best known weighing most.
 *
 * Songs like it are radio's ranking in `mode: 'sonic'` (sound weighs most), with random
 * choices seeded by the user, the seed and the day; then the theme filter of Home's mixes
 * (`onTopic`), with the seed's artists and its album's and artists' genres as the theme,
 * topped up from what it left out (best ranked first) when fewer than `MIN_KEPT` remain;
 * then `smoothOrder`, which keeps the first song first.
 *
 * A mix is made on the first open of the day; `GET /mixes/:id` also makes one made on an
 * earlier day again. Rows not opened for `KEPT_DAYS` are deleted by `radio.similar-mixes-prune`.
 */
import { queryKeys, type MixDetail, type MixSeed, type TrackSummary } from '@squirmy/contracts'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { similarMixes } from '../../database/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { canonicalRelease } from '../catalog/availability.js'
import { albumByBlockedArtist, blockedRecordingsFor, isArtistBlockedFor, recordingBlockedFor } from '../catalog/blocked.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { resolveOne } from '../catalog/redirects.js'
import { tastePlay, uuidArray } from '../catalog/sql.js'
import { trackSummaries } from '../catalog/summaries.js'
import { analyzeSoon, sonicPoints } from '../sonic/index.js'
import { addGenre, MIX_LENGTH, mixDetailOf, onTopic, seededRandom, smoothOrder, type MixTrack, type SimilarMixRow, type Topic } from './mix-shared.js'
import { isRequester, playable, suggest } from './ranking.js'
import { seedSound } from './sonic.js'

/** Suggestions asked for: enough that the theme filter still leaves a full mix. */
const SUGGESTIONS = 70
/** Most of an album's or artist's songs that seed its suggestions. */
const ALBUM_SEEDS = 10
const ARTIST_CANDIDATES = 50
/** Fewest suggestions a mix keeps; below it, ones the theme filter left out come back. */
const MIN_KEPT = 10
/** Artists in a mix's description, the seed's first. */
const LEADING_ARTISTS = 4
/** A mix not opened for this long is deleted. */
const KEPT_DAYS = 30

type SeedKey = { type: MixSeed['type']; id: string }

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
async function startableTrack(userId: string, trackId: string): Promise<TrackSummary> {
  const [[track], requester, allowsExplicit, blocked] = await Promise.all([
    trackSummaries(userId, [{ id: trackId }]), isRequester(userId), explicitAllowed(userId), recordingBlockedFor(userId, trackId),
  ])
  if (!track || blocked || !playable(track, requester, allowsExplicit)) throw new AppError(409, 'not_playable', 'This track cannot be played')
  return track
}

/** A song the user can start, else 409 `not_playable`. */
async function trackSeed(userId: string, trackId: string): Promise<Seed> {
  const track = await startableTrack(userId, trackId)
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
async function albumSeed(userId: string, albumId: string): Promise<Seed> {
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
    explicitAllowed(userId),
  ])
  if (!album || album.blocked) throw notPlayable()
  const ids = listed.map((row) => row.id)
  const [tracks, blocked] = await Promise.all([trackSummaries(userId, ids.map((id) => ({ id, albumId }))), blockedRecordingsFor(userId, ids)])
  const startable = tracks.filter((track) => !blocked.has(track.id) && playable(track, requester, allowsExplicit))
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
async function artistSeed(userId: string, artistId: string): Promise<Seed> {
  const [[artist], listed, requester, allowsExplicit] = await Promise.all([
    db.execute<{ blocked: boolean }>(sql`
      select exists (
        select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = a.id
      ) as blocked from artists a where a.id = ${artistId}`),
    db.execute<{ id: string }>(sql`
      select r.id from recordings r
      where r.merged_into_id is null
        and (r.primary_artist_id = ${artistId} or exists (
          select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id = ${artistId}
        ))
      order by (select count(*) from plays p where p.user_id = ${userId} and p.recording_id = r.id and ${tastePlay('p')}) desc,
        r.popularity desc nulls last, r.id
      limit ${ARTIST_CANDIDATES}`),
    isRequester(userId),
    explicitAllowed(userId),
  ])
  if (!artist || artist.blocked) throw notPlayable()
  const ids = listed.map((row) => row.id)
  if (ids.length === 0) throw notPlayable()
  const [tracks, blocked] = await Promise.all([trackSummaries(userId, ids.map((id) => ({ id }))), blockedRecordingsFor(userId, ids)])
  const startable = tracks.filter((track) => !blocked.has(track.id) && playable(track, requester, allowsExplicit))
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

const seedOf = (userId: string, key: SeedKey) =>
  key.type === 'track' ? trackSeed(userId, key.id)
    : key.type === 'album' ? albumSeed(userId, key.id)
      : artistSeed(userId, key.id)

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

/** Today's list for the seed: the opener, then suggestions on its theme, in an order that flows. */
async function makeList(userId: string, key: SeedKey, seed: Seed, day: string): Promise<{ artistIds: string[]; tracks: MixTrack[] }> {
  // Unanalysed seeds are measured ahead of the backlog, for the next time; this mix does without.
  await analyzeSoon(seed.seeds).catch(() => {})
  const [suggested, requester, allowsExplicit] = await Promise.all([
    suggest(
      { userId, seeds: seed.seeds, exclude: seed.exclude, limit: SUGGESTIONS, mode: 'sonic' },
      { random: seededRandom(`${userId}:${key.type}:${key.id}:${day}`) },
    ),
    isRequester(userId),
    explicitAllowed(userId),
  ])
  const excluded = new Set([seed.opener.id, ...seed.exclude])
  // A mix made for this seed lists no song the user would only see skipped.
  const ranked = (await trackSummaries(userId, suggested.filter((one) => !one.blocked).map((one) => ({ id: one.trackId, albumId: one.albumId }))))
    .filter((track) => !excluded.has(track.id) && playable(track, requester, allowsExplicit) && (!seed.albumId || track.album?.id !== seed.albumId))
  const topic: Topic = { artists: new Set(seed.artistIds), theme: seed.theme }
  const kept = new Set((await onTopic(ranked, topic, await seedSound(seed.seeds, new Set(), false))).map((track) => track.id))
  let topUp = MIN_KEPT - kept.size
  const fresh = ranked.filter((track) => {
    if (kept.has(track.id)) return true
    return topUp-- > 0
  })
  const list = [seed.opener, ...fresh].slice(0, MIX_LENGTH)
  const tracks = smoothOrder(list, new Set([seed.opener.id]), await sonicPoints(list.map((track) => track.id)))
  return {
    artistIds: leadingArtists(tracks, seed.artistIds[0]),
    tracks: tracks.map((track) => ({ id: track.id, albumId: track.album?.id ?? null, durationMs: track.durationMs })),
  }
}

/** Makes being made, by user and seed: a second open waits for the first rather than making the mix twice. */
const making = new Map<string, Promise<SimilarMixRow>>()

/**
 * Makes the seed's mix for today and stores it, keeping the row's id. One process makes a
 * mix once at a time (`making`); between processes, the upsert keeps one row.
 */
function remake(userId: string, key: SeedKey, seed: Seed, day: string): Promise<SimilarMixRow> {
  const name = `${userId}:${key.type}:${key.id}`
  const pending = making.get(name)
  if (pending) return pending
  const made = (async () => {
    const { artistIds, tracks } = await makeList(userId, key, seed, day)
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
      await invalidate({ user: userId }, [queryKeys.libraryItems()])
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
 * The user's Similar songs mix of a song, album or artist (`GET /mixes/track/:id`,
 * `/mixes/album/:id`, `/mixes/artist/:id`): today's when there is one, else made now. 404
 * for an unknown seed, 409 `not_playable` for one the user cannot start.
 */
export async function openSimilarMix(userId: string, type: SeedKey['type'], seedId: string): Promise<MixDetail> {
  const id = await resolveOne(tableOf(type), seedId)
  if (!id) throw notFound(type === 'track' ? 'No such track' : type === 'album' ? 'No such album' : 'No such artist')
  const key = { type, id }
  const day = today()
  const [stored] = await db.update(similarMixes).set({ openedAt: sql`now()` })
    .where(and(
      eq(similarMixes.userId, userId), eq(similarMixes.seedType, type), eq(similarMixes.seedId, id),
      sql`${similarMixes.generatedAt} >= ${`${day}T00:00:00Z`}::timestamptz`,
    ))
    .returning()
  if (stored) {
    const detail = await mixDetailOf(userId, stored)
    await assertCachedSeedPlayable(userId, key, stored, detail)
    return detail
  }
  const seed = await seedOf(userId, key)
  return mixDetailOf(userId, await remake(userId, key, seed, day))
}

/** Refreshes a loaded Similar songs mix when it was made on an earlier day, keeping its id. */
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
