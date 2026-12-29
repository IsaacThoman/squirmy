/**
 * Mixes made for a user (Home's Made for you), in the manner of a "Daily Mix":
 *
 * 1. Profile the user's listening: the artists of their completed plays over the last
 *    `LISTENING_DAYS`, weighted toward recent plays, with the genres of each artist and of
 *    the albums the user played of it.
 * 2. Measure how well each pair of those artists goes together (`affinity`): their genres
 *    (and the words of them, so "Folk" meets "Indie Folk"), the similar-artist data radio uses
 *    (similar.ts), how often the user plays both in one sitting, and how alike they sound once
 *    that analysis exists (the `artistSoundAffinity` seam).
 * 3. Cluster: the most played artist not yet in a mix starts one, and takes the artists that
 *    go with the mix's artists on average, most played first. A cluster becomes a mix when its
 *    artists hold enough of the listening.
 * 4. Fill each mix with the user's favourite songs by its artists and songs like them, picked
 *    by radio's ranking (`suggest`) seeded with those favourites, interleaved so the mix opens
 *    on a favourite and keeps returning to them. No song is in two mixes.
 * 5. Order each mix so one song flows into the next (`smoothOrder`): favourites trade places
 *    with favourites and suggestions with suggestions, where that lowers the tempo, key and
 *    energy jumps radio's `transitionCost` charges.
 *
 * Mixes are made once a day (catalog's `catalog.home-picks` job) and stored, so a mix stays
 * the same all day; random choices are seeded by the user, the day and the slot. A mix is a
 * slot: "Mix 1" keeps its id while its songs change.
 *
 * Similar songs mixes (similar-mixes.ts) are mixes too, made from one song or album when the
 * user opens one; `mixSummaries` and `mixDetail` read both kinds. What the two share is in
 * mix-shared.ts.
 */
import { canFetch } from '@squirmy/client-core'
import { parseUserSettings, type MixDetail, type MixSummary, type TrackSummary, type UserRole } from '@squirmy/contracts'
import { and, asc, eq, gt, sql, type SQL } from 'drizzle-orm'
import { db, type Executor } from '../../database/client.js'
import { customMixes, mixes, presetMixes, similarMixes } from '../../database/schema.js'
import { notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { mostListenedTrackIdsByArtist, topTrackIdsByArtist } from '../catalog/artist-songs.js'
import { trackAvailability } from '../catalog/availability.js'
import { blockedArtistIds, blockedRecordingsFor, recordingNotBlocked } from '../catalog/blocked.js'
import { trackExplicit } from '../catalog/credits.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { resolveMerged } from '../catalog/redirects.js'
import { isoTime, placeholderArtist, playArtist, tastePlay, uuidArray } from '../catalog/sql.js'
import { albumForTrackWhen, alignedTrackSummaries, trackSummaries } from '../catalog/summaries.js'
import { sonicPoints } from '../sonic/index.js'
import { artistMixDetails, artistMixRows, hydrateArtistMixRows } from './artist-mixes.js'
import { HOME_MIX_LIMIT, homeMixDetail, homeMixDetails, homeMixId, homeMixSlugOf, homeMixTitle, homeMostPlayedQuery, mixOwnedByUser } from './home-mixes.js'
import { addGenre, artistLine, cosine, genreKey, MIX_LENGTH, mixDetailOf, mixDetailsOf, onTopic, resolveSeeds, seededRandom, smoothOrder, summaries, type MixTrack, type StoredMix } from './mix-shared.js'
import { findPresetDefinition } from './preset-catalog.js'
import { refreshPresetMix } from './preset-mixes.js'
import { isRequester, playable, suggest } from './ranking.js'
import { similarArtists } from './similar.js'
import { refreshSimilarMix } from './similar-mixes.js'
import { artistSoundAffinity, pairKey, seedSound } from './sonic.js'

/** Most daily artist-cluster mixes generated for a user (Home surfaces a subset; Library discovers all). */
export const MIX_LIMIT = 12
/** How far back a user's listening shapes their mixes. */
const LISTENING_DAYS = 90
/** Half-life-ish of a play's weight: a play this many days old counts a third as much. */
const DECAY_DAYS = 30
/** The user's most played artists that mixes are made from. */
const TOP_ARTISTS = 60
/** Artists, most played first, whose similar artists are looked up. */
const SIMILAR_LOOKUPS = 12
/** Longest wait for the similar-artist lookups, all together. */
const SIMILAR_TIMEOUT_MS = 8000
/** Most artists in one mix's cluster. */
const CLUSTER_SIZE = 8
/** Least average affinity that brings an artist into a mix. */
export const LINKED = 0.35
/** Least completed plays of a mix's artists over `LISTENING_DAYS` for it to be made. */
const MIN_MIX_PLAYS = 6
/** Least completed plays for one artist alone to make a mix. */
const MIN_SOLO_PLAYS = 12
/** Fewest songs a mix may have; a cluster with fewer is not a mix. */
const MIN_MIX_TRACKS = 10
/** Favourites in a mix, and how many of them seed its suggestions. */
const FAVOURITES = 15
const SEEDS = 10
/** How far back favourites are found. */
const FAVOURITE_DAYS = 180

/**
 * `sessions`: the hours the user played the artist in, a sitting each. `genres`: genre → weight,
 * and each word of a genre under `~word` at three quarters of its weight.
 */
type ListenedArtist = { id: string; name: string; plays: number; sessions: number; score: number; genres: Map<string, number> }

type Signals = {
  similar: Map<string, number>
  together: Map<string, number>
  sound: Map<string, number> | null
}

export type MadeMix = { label: string; artistIds: string[]; tracks: MixTrack[] }

/** A genre as a mix's name shows it: "indie folk" is "Indie Folk", "r&b" is "R&B". */
export function genreLabel(genre: string): string {
  return genreKey(genre).split(/(\s+|-|\/)/).map((word) => {
    if (word === 'and' || word === 'of' || /^\s+$|^[-/]$/.test(word)) return word
    if (/^[a-z]&[a-z]$/.test(word) || word === 'edm' || word === 'uk' || word === 'us') return word.toUpperCase()
    return word.charAt(0).toUpperCase() + word.slice(1)
  }).join('')
}

/** The user's most played artists of the last `LISTENING_DAYS`, best first, with their genres. */
async function listenedArtists(userId: string): Promise<ListenedArtist[]> {
  const rows = await db.execute<{ id: string; name: string; plays: number; sessions: number; score: number; genres: string[] }>(sql`
    with recent as materialized (
      select p.recording_id, p.started_at
      from plays p
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - make_interval(days => ${LISTENING_DAYS})
    ),
    rec_artist as materialized (
      select r.id as recording_id, ${playArtist('r')} as artist_id
      from (select distinct recording_id from recent) d
      join recordings r on r.id = d.recording_id
    )
    select a.id, a.name, count(*)::int as plays, count(distinct date_trunc('hour', l.started_at))::int as sessions,
      sum(exp(-extract(epoch from now() - l.started_at) / ${DECAY_DAYS * 86_400}))::float8 as score,
      coalesce(a.genres, '{}') as genres
    from recent l
    join rec_artist ra on ra.recording_id = l.recording_id
    join artists a on a.id = ra.artist_id
    where a.merged_into_id is null and not ${placeholderArtist('a')}
      and not exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = a.id)
    group by a.id order by score desc, a.id limit ${TOP_ARTISTS}`)
  if (rows.length === 0) return []
  const albumGenres = await db.execute<{ artistId: string; genre: string; plays: number }>(sql`
    with recent as materialized (
      select p.recording_id, p.album_id, count(*)::int as plays
      from plays p
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - make_interval(days => ${LISTENING_DAYS})
        and p.album_id is not null
      group by p.recording_id, p.album_id
    ),
    rec_artist as materialized (
      select r.id as recording_id, ${playArtist('r')} as artist_id
      from (select distinct recording_id from recent) d
      join recordings r on r.id = d.recording_id
    )
    select ra.artist_id as "artistId", g.genre, sum(l.plays)::int as plays
    from recent l
    join rec_artist ra on ra.recording_id = l.recording_id
    join albums al on al.id = l.album_id
    cross join unnest(al.genres) g(genre)
    where ra.artist_id = any(${uuidArray(rows.map((row) => row.id))})
    group by 1, 2`)
  const artists = rows.map((row) => {
    const genres = new Map<string, number>()
    for (const genre of row.genres) addGenre(genres, genre, 1)
    return { id: row.id, name: row.name, plays: row.plays, sessions: row.sessions, score: row.score, genres }
  })
  const byId = new Map(artists.map((artist) => [artist.id, artist]))
  for (const row of albumGenres) {
    const artist = byId.get(row.artistId)
    if (!artist) continue
    // An album genre counts by the share of the artist's plays it holds, beside the artist's own genres.
    addGenre(artist.genres, row.genre, Math.min(1, row.plays / artist.plays))
  }
  return artists
}

/** In how many sittings (hours) the user played both artists of each pair, as a cosine of their sittings (0..1). */
async function playedTogether(userId: string, artists: ListenedArtist[]): Promise<Map<string, number>> {
  const ids = artists.map((artist) => artist.id)
  const idArray = uuidArray(ids)
  const rows = await db.execute<{ a: string; b: string; sessions: number }>(sql`
    with played_hours as materialized (
      select distinct p.recording_id, date_trunc('hour', p.started_at) as hour
      from plays p
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - make_interval(days => ${LISTENING_DAYS})
    ),
    rec_artist as materialized (
      select r.id as recording_id, ${playArtist('r')} as artist_id
      from (select distinct recording_id from played_hours) d
      join recordings r on r.id = d.recording_id
      where r.primary_artist_id = any(${idArray})
        or (r.primary_artist_id is null and exists (
          select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id = any(${idArray})
        ))
    ),
    sittings as materialized (
      select distinct ra.artist_id, ph.hour
      from played_hours ph
      join rec_artist ra on ra.recording_id = ph.recording_id
      where ra.artist_id = any(${idArray})
    )
    select x.artist_id as a, y.artist_id as b, count(*)::int as sessions
    from sittings x join sittings y on y.hour = x.hour and x.artist_id < y.artist_id
    group by 1, 2`)
  const sessions = new Map(artists.map((artist) => [artist.id, artist.sessions]))
  return new Map(rows.map((row) => [pairKey(row.a, row.b), row.sessions / Math.sqrt((sessions.get(row.a) ?? 1) * (sessions.get(row.b) ?? 1))]))
}

/** Radio's similar artists of the most played artists, as pair → similarity. A source that fails or takes too long adds nothing. */
async function similarPairs(artists: ListenedArtist[]): Promise<Map<string, number>> {
  const listed = new Set(artists.map((artist) => artist.id))
  const pairs = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never[]>((resolve) => { timer = setTimeout(() => resolve([]), SIMILAR_TIMEOUT_MS) })
  const lookups = Promise.all(artists.slice(0, SIMILAR_LOOKUPS).map(async (artist) =>
    (await similarArtists(artist.id).catch(() => [])).map((one) => ({ from: artist.id, ...one }))))
  const answers = await Promise.race([lookups, timeout]).finally(() => clearTimeout(timer))
  for (const one of answers.flat()) {
    if (!listed.has(one.artistId)) continue
    const key = pairKey(one.from, one.artistId)
    pairs.set(key, Math.max(pairs.get(key) ?? 0, one.score))
  }
  return pairs
}

/**
 * How well two artists go together in one mix, 0..1: a noisy-or of the signals, so any one
 * strong signal is enough. Shared genres, similar-artist data, or being played in the same
 * sittings again and again can each link two artists; a little of several adds up.
 */
export function affinity(a: ListenedArtist, b: ListenedArtist, signals: Signals): number {
  const key = pairKey(a.id, b.id)
  const genre = cosine(a.genres, b.genres)
  const similar = signals.similar.get(key) ?? 0
  const together = signals.together.get(key) ?? 0
  const sound = signals.sound?.get(key) ?? 0
  return 1 - (1 - 0.85 * genre) * (1 - 0.9 * similar) * (1 - 0.5 * together) * (1 - 0.85 * sound)
}

/** Groups the artists into at most `MIX_LIMIT` clusters, most played first. */
export function cluster(artists: ListenedArtist[], signals: Signals): ListenedArtist[][] {
  const remaining = [...artists]
  const clusters: ListenedArtist[][] = []
  while (remaining.length && clusters.length < MIX_LIMIT) {
    const members = [remaining.shift()!]
    for (let index = 0; index < remaining.length && members.length < CLUSTER_SIZE;) {
      const candidate = remaining[index]!
      const link = members.reduce((sum, member) => sum + affinity(member, candidate, signals), 0) / members.length
      if (link >= LINKED) {
        members.push(candidate)
        remaining.splice(index, 1)
      } else index++
    }
    const plays = members.reduce((sum, member) => sum + member.plays, 0)
    if (members.length > 1 ? plays >= MIN_MIX_PLAYS : plays >= MIN_SOLO_PLAYS) clusters.push(members)
  }
  return clusters
}

/** A cluster's topic for `onTopic`: its artists, and their genres added up. */
function topicOf(members: ListenedArtist[]) {
  const theme = new Map<string, number>()
  for (const member of members) for (const [genre, weight] of member.genres) theme.set(genre, (theme.get(genre) ?? 0) + weight)
  return { artists: new Set(members.map((member) => member.id)), theme }
}

/**
 * The words of a genre's label, for telling one genre that only narrows another ("Folk" in
 * "Indie Folk") from a different one.
 */
const genreWords = (label: string) => label.toLowerCase().split(/[\s/-]+/).filter(Boolean)

/** Whether one genre is the other or narrows it: every word of the shorter is in the longer. */
function overlaps(one: string, other: string): boolean {
  const [short, long] = genreWords(one).length <= genreWords(other).length ? [one, other] : [other, one]
  const words = new Set(genreWords(long))
  return genreWords(short).every((word) => words.has(word))
}

/**
 * A mix's label, which its name is made of ("Indie Folk" is the Indie Folk Mix): its leading
 * genre, or its two leading genres when another of today's mixes has the first, else its first
 * artist, or first two. A genre that only repeats a leading one ("Folk" beside "Indie Folk") is
 * never the second.
 */
export function labelOf(members: Pick<ListenedArtist, 'genres' | 'score' | 'name'>[], taken: ReadonlySet<string>): string {
  const weights = new Map<string, number>()
  for (const member of members) {
    const total = [...member.genres].reduce((sum, [genre, weight]) => sum + (genre.startsWith('~') ? 0 : weight), 0)
    for (const [genre, weight] of member.genres) {
      if (!genre.startsWith('~')) weights.set(genre, (weights.get(genre) ?? 0) + (member.score * weight) / total)
    }
  }
  const ranked = [...weights].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const top = ranked[0]?.[1] ?? 0
  const genres: string[] = []
  for (const [genre, weight] of ranked) {
    if (weight < top / 4 || genres.length === 2) break
    const label = genreLabel(genre)
    if (!genres.some((kept) => overlaps(kept, label))) genres.push(label)
  }
  const artists = members.slice(0, 2).map((member) => member.name)
  const candidates = [genres[0], genres.length === 2 ? genres.join(' & ') : undefined, artists[0], artists.length === 2 ? artists.join(' & ') : undefined]
    .filter((candidate): candidate is string => Boolean(candidate))
  return candidates.find((candidate) => !taken.has(candidate)) ?? candidates.at(-1) ?? 'Daily'
}

/** The user's most played songs across all clusters' artists over `FAVOURITE_DAYS`, most played first, in one pass. */
async function favouritesForClusters(
  userId: string,
  clusters: readonly ListenedArtist[][],
): Promise<{ id: string; albumId: string | null }[][]> {
  const allArtistIds = [...new Set(clusters.flatMap((members) => members.map((member) => member.id)))]
  if (allArtistIds.length === 0) return clusters.map(() => [])
  const idArray = uuidArray(allArtistIds)
  const rows = await db.execute<{ id: string; albumId: string | null; primaryArtistId: string | null; artistIds: string[] }>(sql`
    with counts as materialized (
      select p.recording_id as id,
        (array_agg(p.album_id order by p.started_at desc))[1] as "albumId",
        count(*)::int as plays,
        max(p.started_at) as "lastPlayed"
      from plays p
      where p.user_id = ${userId} and ${tastePlay('p')}
        and p.started_at > now() - make_interval(days => ${FAVOURITE_DAYS})
      group by p.recording_id
    )
    select c.id, c."albumId", r.primary_artist_id as "primaryArtistId",
      array(select ra.artist_id::text from recording_artists ra where ra.recording_id = r.id) as "artistIds"
    from counts c
    join recordings r on r.id = c.id
    where ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
      and (r.primary_artist_id = any(${idArray}) or exists (
        select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id = any(${idArray})
      ))
    order by c.plays desc, c."lastPlayed" desc, c.id`)

  const limit = FAVOURITES * 3
  return clusters.map((members) => {
    const artistSet = new Set(members.map((member) => member.id))
    const picked: { id: string; albumId: string | null }[] = []
    for (const row of rows) {
      if (
        (row.primaryArtistId && artistSet.has(row.primaryArtistId))
        || row.artistIds.some((id) => artistSet.has(id))
      ) {
        picked.push({ id: row.id, albumId: row.albumId })
        if (picked.length >= limit) break
      }
    }
    return picked
  })
}

/**
 * Favourites and suggestions in one order: a favourite first, then two suggestions to each
 * favourite while both last, never one artist twice in a row when another order avoids it.
 */
export function interleave(loved: TrackSummary[], fresh: TrackSummary[], length: number): TrackSummary[] {
  const queues = [[...loved], [...fresh]]
  const result: TrackSummary[] = []
  const artistOf = (track: TrackSummary) => track.artists[0]?.id ?? track.artistCredit
  for (let turn = 0; result.length < length && (queues[0]!.length || queues[1]!.length); turn++) {
    const preferred = turn % 3 === 0 ? 0 : 1
    const queue = queues[preferred]!.length ? queues[preferred]! : queues[1 - preferred]!
    const last = result.at(-1)
    const at = last ? queue.findIndex((track) => artistOf(track) !== artistOf(last)) : 0
    result.push(queue.splice(Math.max(at, 0), 1)[0]!)
  }
  return result
}

/**
 * The user's mixes for today, best first, without storing them. `day` seeds the random
 * choices (an ISO date), so a second run on the same day picks the same songs.
 */
export async function makeMixes(userId: string, day: string): Promise<MadeMix[]> {
  const artists = await listenedArtists(userId)
  if (artists.length === 0) return []
  const [similar, together, sound, requester, allowsExplicit, blockedArtists] = await Promise.all([
    similarPairs(artists),
    playedTogether(userId, artists),
    artistSoundAffinity(artists.map((artist) => artist.id)).catch(() => null),
    isRequester(userId),
    explicitAllowed(userId),
    blockedArtistIds(userId).then((ids) => new Set(ids)),
  ])
  const clusters = cluster(artists, { similar, together, sound })
  if (clusters.length === 0) return []

  // Fetch and hydrate all clusters' favourites in one batched pass instead of per-cluster scans.
  const clusterFavRefs = await favouritesForClusters(userId, clusters)
  const uniqueFavRefs = [...new Map(
    clusterFavRefs.flat().map((ref) => [`${ref.id}|${ref.albumId ?? ''}`, ref]),
  ).values()]
  const favSummaryList = uniqueFavRefs.length > 0 ? await alignedTrackSummaries(userId, uniqueFavRefs) : []
  const presentFavSummaries = favSummaryList.filter((track): track is TrackSummary => track !== null)
  const blockedFavs = blockedArtists.size > 0 && presentFavSummaries.length > 0
    ? await blockedRecordingsFor(userId, presentFavSummaries.map((track) => track.id))
    : new Set<string>()
  const favSummaryByKey = new Map<string, TrackSummary>()
  for (let i = 0; i < uniqueFavRefs.length; i++) {
    const ref = uniqueFavRefs[i]
    const summary = favSummaryList[i]
    if (ref && summary) favSummaryByKey.set(`${ref.id}|${ref.albumId ?? ''}`, summary)
  }

  const used = new Set<string>()
  const labels = new Set<string>()
  const made: MadeMix[] = []
  for (const [index, members] of clusters.entries()) {
    const artistIds = members.map((member) => member.id)
    const favSummaries = clusterFavRefs[index]!
      .flatMap((ref) => favSummaryByKey.get(`${ref.id}|${ref.albumId ?? ''}`) ?? [])
    const loved = favSummaries
      .filter((track) => !track.blocked && !blockedFavs.has(track.id) && !track.artists.some((artist) => blockedArtists.has(artist.id)) && playable(track, requester, allowsExplicit) && !used.has(track.id))
      .slice(0, FAVOURITES)
    if (loved.length === 0) continue
    const seeds = loved.slice(0, SEEDS).map((track) => track.id).toReversed()
    const exclude = [...used, ...loved.map((track) => track.id)]
    // Compute the cluster's sonic neighbourhood once and share it between `suggest` and `onTopic`.
    const clusterSound = await seedSound(seeds, new Set(exclude), false)
    const suggested = await suggest(
      { userId, seeds, exclude, limit: MIX_LENGTH - loved.length },
      { random: seededRandom(`${userId}:${day}:${index}`), sound: clusterSound, requester, allowsExplicit },
    )
    // `suggest` already marks blocked tracks via `blockedRecordingsFor`; `trackSummaries` checks `blocked_tracks` too.
    const suggestedSummaries = await trackSummaries(userId, suggested.filter((one) => !one.blocked).map((seed) => ({ id: seed.trackId, albumId: seed.albumId })))
    const suggestions = suggestedSummaries
      .filter((track) => !track.blocked && !track.artists.some((artist) => blockedArtists.has(artist.id)) && playable(track, requester, allowsExplicit) && !used.has(track.id))
    const fresh = await onTopic(suggestions, topicOf(members), clusterSound)
    const mixed = interleave(loved, fresh, MIX_LENGTH)
    if (mixed.length < MIN_MIX_TRACKS) continue
    const tracks = smoothOrder(mixed, new Set(loved.map((track) => track.id)), await sonicPoints(mixed.map((track) => track.id)))
    for (const track of tracks) used.add(track.id)
    const label = labelOf(members, labels)
    labels.add(label)
    made.push({
      label,
      artistIds,
      tracks: tracks.map((track) => ({ id: track.id, albumId: track.album?.id ?? null, durationMs: track.durationMs })),
    })
  }
  return made
}

export type SaveMixesResult = { savedUpdatedIds: string[]; savedDeletedIds: string[] }

/**
 * Stores the user's mixes in their slots, keeping each slot's id, and drops slots past them
 * (cleaning up any saves and pins on deleted slots). Returns which of the user's saved mixes
 * were updated or deleted so callers can notify clients and library sync.
 */
export async function saveMixes(userId: string, made: readonly MadeMix[]): Promise<SaveMixesResult> {
  return db.transaction(async (tx) => {
    const savedRows = await tx.execute<{ id: string }>(sql`
      select entity_id as id from likes where user_id = ${userId} and entity_type = 'mix'`)
    const saved = new Set(savedRows.map((row) => row.id))
    const upsertedIds: string[] = []
    for (const [index, mix] of made.entries()) {
      const [row] = await tx.insert(mixes).values({ id: newId(), userId, position: index + 1, label: mix.label, artistIds: mix.artistIds, tracks: mix.tracks })
        .onConflictDoUpdate({
          target: [mixes.userId, mixes.position],
          set: { label: mix.label, artistIds: mix.artistIds, tracks: mix.tracks, generatedAt: sql`now()` },
        })
        .returning({ id: mixes.id })
      if (row) upsertedIds.push(row.id)
    }
    const deleted = await tx.delete(mixes)
      .where(and(eq(mixes.userId, userId), gt(mixes.position, made.length)))
      .returning({ id: mixes.id })
    const deletedIds = deleted.map((row) => row.id)
    if (deletedIds.length > 0) {
      await tx.execute(sql`delete from likes where user_id = ${userId} and entity_type = 'mix' and entity_id = any(${uuidArray(deletedIds)})`)
      await tx.execute(sql`delete from library_pins where user_id = ${userId} and entity_type = 'mix' and entity_id = any(${uuidArray(deletedIds)})`)
    }
    return {
      savedUpdatedIds: upsertedIds.filter((id) => saved.has(id)),
      savedDeletedIds: deletedIds.filter((id) => saved.has(id)),
    }
  })
}

export async function userMixExists(userId: string, id: string): Promise<boolean> {
  const [row] = await db.execute<{ found: boolean }>(sql`select ${mixOwnedByUser(sql`${id}::uuid`, userId)} as found`)
  return Boolean(row?.found)
}

function homeLists(userId: string, ids: readonly string[]) {
  return homeMixDetails(userId, [...new Set(ids.flatMap(id => homeMixSlugOf(userId, id) ?? []))])
}

/** Live mixes share the same resolution path for Library, pins and offline sync. */
async function liveMixDetails(userId: string, ids: readonly string[], wanted?: ReadonlySet<string>): Promise<MixDetail[]> {
  const [home, artists] = await Promise.all([homeLists(userId, ids), artistMixDetails(userId, ids, wanted)])
  return [...home, ...artists]
}

async function liveMixSummaries(userId: string, ids: readonly string[]): Promise<MixSummary[]> {
  return (await liveMixDetails(userId, ids)).map(({ tracks: _tracks, ...summary }) => summary)
}

/** The user's library mixes (saved system mixes plus all custom mixes) with the sort keys Library's All needs. */
export async function savedMixCollectionRows(
  userId: string,
  options: { includeDescription?: boolean } = {},
): Promise<{ id: string; name: string; description: string; savedAt: string }[]> {
  const includeDescription = options.includeDescription ?? true
  const [saved, custom] = await Promise.all([
    db.execute<{ id: string; savedAt: string }>(sql`
      select entity_id as id, ${isoTime('created_at')} as "savedAt" from likes
      where user_id = ${userId} and entity_type = 'mix'`),
    db.select({
      id: customMixes.id,
      name: customMixes.name,
      description: customMixes.description,
      createdAt: customMixes.createdAt,
    }).from(customMixes).where(eq(customMixes.userId, userId)),
  ])
  if (saved.length === 0 && custom.length === 0) return []
  const ids = saved.map((row) => row.id)
  const savedAtOf = new Map(saved.map((row) => [row.id, row.savedAt]))
  const customCreatedAt = new Map(custom.map((row) => [row.id, row.createdAt.toISOString()]))
  const homeSlugs = [...new Set(ids.flatMap((id) => homeMixSlugOf(userId, id) ?? []))]
  const [home, similar, presets, builtIn, artists] = ids.length > 0
    ? await Promise.all([
        db.select({
          id: mixes.id,
          position: mixes.position,
          label: mixes.label,
          artistIds: mixes.artistIds,
        }).from(mixes).where(and(eq(mixes.userId, userId), sql`${mixes.id} = any(${uuidArray(ids)})`)),
        db.select({
          id: similarMixes.id,
          seedType: similarMixes.seedType,
          seedId: similarMixes.seedId,
          artistIds: similarMixes.artistIds,
        }).from(similarMixes).where(and(eq(similarMixes.userId, userId), sql`${similarMixes.id} = any(${uuidArray(ids)})`)),
        db.select({
          id: presetMixes.id,
          name: presetMixes.name,
          description: presetMixes.description,
          artistIds: presetMixes.artistIds,
        }).from(presetMixes).where(and(eq(presetMixes.userId, userId), sql`${presetMixes.id} = any(${uuidArray(ids)})`)),
        includeDescription && homeSlugs.length > 0
          ? homeMixDetails(userId, homeSlugs)
          : homeSlugs.map((slug) => ({ id: homeMixId(userId, slug), name: homeMixTitle(slug), description: '' })),
        artistMixRows(userId, ids),
      ])
    : [[], [], [], [], []]

  const storedArtistIds = includeDescription
    ? [...new Set([...home, ...similar, ...presets].flatMap((row) => row.artistIds))]
    : []
  const [seeds, resolvedArtists, blockedArtists] = await Promise.all([
    similar.length > 0 ? resolveSeeds(similar) : null,
    storedArtistIds.length > 0 ? resolveMerged('artists', storedArtistIds) : new Map<string, string>(),
    storedArtistIds.length > 0 ? blockedArtistIds(userId).then((list) => new Set(list)) : new Set<string>(),
  ])
  const currentArtistIds = [...new Set(resolvedArtists.values())]
  const artistNames = currentArtistIds.length > 0
    ? await db.execute<{ id: string; name: string }>(sql`
        select a.id, a.name from artists a where a.id = any(${uuidArray(currentArtistIds)})`)
    : []
  const nameOf = new Map(artistNames.map((row) => [row.id, row.name]))
  const describeArtists = (rowArtistIds: readonly string[]) => {
    if (!includeDescription || rowArtistIds.length === 0) return ''
    const current = [...new Set(rowArtistIds.map((id) => resolvedArtists.get(id) ?? id))]
    return artistLine(current.filter((id) => !blockedArtists.has(id)).flatMap((id) => nameOf.get(id) ?? []))
  }

  const listed: { id: string; name: string; description: string }[] = [
    ...home.map((row) => ({
      id: row.id,
      name: `Mix ${row.position} · ${row.label}`,
      description: describeArtists(row.artistIds),
    })),
    ...similar.map((row) => {
      const resolvedSeedId = seeds!.resolved[row.seedType].get(row.seedId) ?? row.seedId
      const title = seeds!.titles.get(resolvedSeedId)
      return {
        id: row.id,
        name: title ? `Similar to ${title}` : 'Similar songs',
        description: describeArtists(row.artistIds),
      }
    }),
    ...presets.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description.trim() || describeArtists(row.artistIds),
    })),
    ...custom.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description?.trim() ?? '',
    })),
    ...builtIn,
    ...artists,
  ]
  const seen = new Set<string>()
  const result: { id: string; name: string; description: string; savedAt: string }[] = []
  for (const mix of listed) {
    if (seen.has(mix.id)) continue
    seen.add(mix.id)
    result.push({
      id: mix.id,
      name: mix.name,
      description: mix.description,
      savedAt: savedAtOf.get(mix.id) ?? customCreatedAt.get(mix.id)!,
    })
  }
  return result
}

/**
 * Stored details of the user's library mixes (all of them, or those in `ids`), without
 * regenerating Similar songs mixes, for library sync.
 */
export async function storedMixDetails(userId: string, ids?: readonly string[]): Promise<MixDetail[]> {
  if (ids && ids.length === 0) return []
  const [saved, custom] = await Promise.all([
    db.execute<{ id: string }>(sql`
      select entity_id as id from likes
      where user_id = ${userId} and entity_type = 'mix'
        ${ids ? sql`and entity_id = any(${uuidArray([...ids])})` : sql``}
      order by entity_id`),
    db.select().from(customMixes).where(
      ids
        ? and(eq(customMixes.userId, userId), sql`${customMixes.id} = any(${uuidArray([...ids])})`)
        : eq(customMixes.userId, userId),
    ),
  ])
  const allIds = [...new Set([...saved.map((row) => row.id), ...custom.map((row) => row.id)])].sort()
  if (allIds.length === 0) return []
  const [home, similar, presets, builtIn] = await Promise.all([
    db.select().from(mixes).where(and(eq(mixes.userId, userId), sql`${mixes.id} = any(${uuidArray(allIds)})`)),
    db.select().from(similarMixes).where(and(eq(similarMixes.userId, userId), sql`${similarMixes.id} = any(${uuidArray(allIds)})`)),
    db.select().from(presetMixes).where(and(eq(presetMixes.userId, userId), sql`${presetMixes.id} = any(${uuidArray(allIds)})`)),
    liveMixDetails(userId, allIds),
  ])
  const storedById = new Map<string, StoredMix>([...home, ...similar, ...presets, ...custom].map((row) => [row.id, row]))
  const builtInById = new Map(builtIn.map((detail) => [detail.id, detail]))
  const storedRows = allIds.flatMap((id) => (builtInById.has(id) ? [] : storedById.get(id) ?? []))
  const storedDetails = await mixDetailsOf(userId, storedRows)
  const storedDetailById = new Map(storedDetails.map((detail) => [detail.id, detail]))
  return allIds.flatMap((id) => builtInById.get(id) ?? storedDetailById.get(id) ?? [])
}

/** Follows recording and album merge redirects on `executor`, matching `alignedTrackSummaries`. */
async function resolveMixRefs(
  refs: readonly { id: string; albumId: string | null }[],
  executor: Executor = db,
  existingRecs?: ReadonlyMap<string, string>,
): Promise<{ id: string; albumId: string | null }[]> {
  if (refs.length === 0) return []
  const recIds = refs.map((ref) => ref.id)
  const albumIds = refs.flatMap((ref) => (ref.albumId ? [ref.albumId] : []))
  const [resolvedRecs, resolvedAlbums] = existingRecs
    ? [existingRecs, await resolveMerged('albums', albumIds, executor)]
    : executor === db
      ? await Promise.all([resolveMerged('recordings', recIds, executor), resolveMerged('albums', albumIds, executor)])
      : [await resolveMerged('recordings', recIds, executor), await resolveMerged('albums', albumIds, executor)]
  return refs.flatMap((ref) => {
    const id = resolvedRecs.get(ref.id)
    if (!id) return []
    return [{ id, albumId: ref.albumId ? resolvedAlbums.get(ref.albumId) ?? null : null }]
  })
}

/**
 * Evaluates blocked and explicit visibility for already redirect-resolved `(id, albumId)` refs
 * using the same resolved album context (`albumForTrackWhen`) and `trackExplicit` expression as
 * `alignedTrackSummaries`.
 */
async function mixRefVisibility(
  userId: string,
  refs: readonly { id: string; albumId: string | null }[],
  { checkBlocked, checkExplicit, executor = db }: { checkBlocked: boolean; checkExplicit: boolean; executor?: Executor },
): Promise<Map<string, { blocked: boolean; explicit: boolean }>> {
  const unique = [...new Map(refs.map((ref) => [`${ref.id}|${ref.albumId ?? ''}`, ref])).values()]
  if (unique.length === 0 || (!checkBlocked && !checkExplicit)) return new Map()
  const albumJoin = checkExplicit
    ? sql`
        left join albums context on context.id = req.album_id
        left join lateral (${albumForTrackWhen(sql`context.id is null`)}) chosen on true
        left join albums al on al.id = coalesce(context.id, chosen.album_id)`
    : sql``
  const rows = await executor.execute<{ id: string; albumId: string | null; blocked: boolean; explicit: boolean }>(sql`
    select req.id, req.album_id as "albumId",
      ${checkBlocked ? sql`not ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}` : sql`false`} as blocked,
      ${checkExplicit ? sql`coalesce(${trackExplicit(sql`r.id`, sql`r.explicit`, sql`al.id`)}, false)` : sql`false`} as explicit
    from unnest(${uuidArray(unique.map((ref) => ref.id))}, ${uuidArray(unique.map((ref) => ref.albumId))}) req(id, album_id)
    join recordings r on r.id = req.id
    ${albumJoin}`)
  return new Map(rows.map((row) => [`${row.id}|${row.albumId ?? ''}`, { blocked: row.blocked, explicit: row.explicit }]))
}

/** Applies snapshot visibility and `playable` rules to a live Home mix's track refs before an optional cap. */
async function filterLiveHomeMixRefs(
  userId: string,
  rawRefs: readonly { id: string; albumId: string | null }[],
  viewer: { requester: boolean; allowsExplicit: boolean },
  { limit, executor = db, resolvedRecs }: { limit?: number; executor?: Executor; resolvedRecs?: ReadonlyMap<string, string> },
): Promise<string[]> {
  const resolved = await resolveMixRefs(rawRefs, executor, resolvedRecs)
  if (resolved.length === 0) return []
  const visibility = await mixRefVisibility(userId, resolved, {
    checkBlocked: true,
    checkExplicit: !viewer.allowsExplicit,
    executor,
  })
  const candidateIds = [...new Set(resolved.flatMap((ref) => {
    const info = visibility.get(`${ref.id}|${ref.albumId ?? ''}`)
    if (!info || info.blocked || (!viewer.allowsExplicit && info.explicit)) return []
    return [ref.id]
  }))]
  if (candidateIds.length === 0) return []
  const availability = await trackAvailability(candidateIds, { executor, schedule: false })
  const kept: string[] = []
  for (const ref of resolved) {
    const info = visibility.get(`${ref.id}|${ref.albumId ?? ''}`)
    if (!info || info.blocked) continue
    const avail = availability.get(ref.id) ?? 'none'
    if (!playable({ availability: avail, explicit: info.explicit }, viewer.requester, viewer.allowsExplicit)) continue
    kept.push(ref.id)
    if (limit !== undefined && kept.length >= limit) break
  }
  return kept
}

/**
 * Visible recording ids across `userId`'s saved and custom mixes that also appear in
 * `pendingTrackIds` (a subquery yielding unique `id` uuids), for library sync's `readLog`.
 * Runs in a bounded number of batched queries inside `executor`'s repeatable-read snapshot,
 * intersects every stored and live path against `pendingTrackIds` before returning, resolves
 * recording/album redirects, applies snapshot visibility/playable rules (and the 20-track cap
 * on Rediscover/Most played), and preserves availability-loss updates on stored mixes.
 */
export async function savedSyncMixTrackIds(
  userId: string,
  executor: Executor,
  pendingTrackIds: SQL,
): Promise<string[]> {
  const mostPlayedId = homeMixId(userId, 'most-played')
  const rediscoverId = homeMixId(userId, 'rediscover')
  const [summary] = await executor.execute<{
    role: UserRole
    canAcquire: boolean
    disabledAt: Date | null
    allowsExplicit: boolean
    settings: Record<string, unknown>
    hasStored: boolean
    hasMostPlayed: boolean
    rediscover: { id: string; albumId: string | null }[] | null
    topArtistIds: string[]
    mostListenedArtistIds: string[]
  }>(sql`
    select u.role,
      u.can_acquire as "canAcquire",
      u.disabled_at as "disabledAt",
      not u.explicit_restricted and coalesce((u.settings ->> 'allowExplicit')::boolean, true) as "allowsExplicit",
      u.settings,
      (
        exists (select 1 from custom_mixes cm where cm.user_id = u.id)
        or exists (
          select 1 from likes l
          where l.user_id = u.id and l.entity_type = 'mix'
            and (
              exists (select 1 from mixes m where m.id = l.entity_id and m.user_id = l.user_id)
              or exists (select 1 from similar_mixes sm where sm.id = l.entity_id and sm.user_id = l.user_id)
              or exists (select 1 from preset_mixes pm where pm.id = l.entity_id and pm.user_id = l.user_id)
            )
        )
      ) as "hasStored",
      exists (
        select 1 from likes l
        where l.user_id = u.id and l.entity_type = 'mix' and l.entity_id = ${mostPlayedId}
      ) as "hasMostPlayed",
      (
        select hp.rediscover from likes l join home_picks hp on hp.user_id = l.user_id
        where l.user_id = u.id and l.entity_type = 'mix' and l.entity_id = ${rediscoverId}
      ) as rediscover,
      coalesce(array(
        select am.artist_id from likes l
        join artist_song_mixes am on am.id = l.entity_id and am.user_id = l.user_id
        where l.user_id = u.id and l.entity_type = 'mix' and am.kind = 'top'
      ), '{}'::uuid[]) as "topArtistIds",
      coalesce(array(
        select am.artist_id from likes l
        join artist_song_mixes am on am.id = l.entity_id and am.user_id = l.user_id
        where l.user_id = u.id and l.entity_type = 'mix' and am.kind = 'most-listened'
      ), '{}'::uuid[]) as "mostListenedArtistIds"
    from users u where u.id = ${userId}`)
  if (!summary) return []
  const hasRediscover = Boolean(summary.rediscover?.length)
  if (
    !summary.hasStored
    && !summary.hasMostPlayed
    && !hasRediscover
    && summary.topArtistIds.length === 0
    && summary.mostListenedArtistIds.length === 0
  ) {
    return []
  }

  const viewer = {
    requester: !summary.disabledAt && canFetch({ role: summary.role, canAcquire: summary.canAcquire }),
    allowsExplicit: summary.allowsExplicit,
  }
  const ids = new Set<string>()
  const matchedStored: { id: string; albumId: string | null }[] = []
  const mergedStored: { id: string; albumId: string | null }[] = []

  if (summary.hasStored) {
    // Intersect unmerged stored tracks in SQL to avoid round-tripping large stored lists;
    // only rare merged rows return to JS for multi-hop redirect resolution.
    const storedRows = await executor.execute<{ id: string; albumId: string | null; merged: boolean }>(sql`
      with pending as materialized (
        ${pendingTrackIds}
      ),
      raw as (
        select nullif(elem->>'id', '')::uuid as id, nullif(elem->>'albumId', '')::uuid as album_id
        from (
          select cm.tracks from custom_mixes cm where cm.user_id = ${userId}
          union all
          select m.tracks from likes l join mixes m on m.id = l.entity_id and m.user_id = l.user_id
          where l.user_id = ${userId} and l.entity_type = 'mix'
          union all
          select sm.tracks from likes l join similar_mixes sm on sm.id = l.entity_id and sm.user_id = l.user_id
          where l.user_id = ${userId} and l.entity_type = 'mix'
          union all
          select pm.tracks from likes l join preset_mixes pm on pm.id = l.entity_id and pm.user_id = l.user_id
          where l.user_id = ${userId} and l.entity_type = 'mix'
        ) saved
        cross join lateral jsonb_array_elements(saved.tracks) elem
        where nullif(elem->>'id', '') is not null
      )
      select distinct r.id, raw.album_id as "albumId", (r.merged_into_id is not null) as merged
      from raw
      join recordings r on r.id = raw.id
      left join pending p on p.id = r.id
      where r.merged_into_id is not null or p.id is not null`)
    for (const row of storedRows) {
      if (row.merged) mergedStored.push({ id: row.id, albumId: row.albumId })
      else matchedStored.push({ id: row.id, albumId: row.albumId })
    }
  }

  const played = summary.hasMostPlayed
    ? await executor.execute<{ id: string; albumId: string | null }>(
        homeMostPlayedQuery(userId, parseUserSettings(summary.settings).mostPlayedWindow, viewer.allowsExplicit),
      )
    : []

  const recIdsToResolve = [
    ...mergedStored.map((row) => row.id),
    ...(hasRediscover ? summary.rediscover!.map((row) => row.id) : []),
    ...played.map((row) => row.id),
  ]
  const resolvedRecs = recIdsToResolve.length > 0
    ? await resolveMerged('recordings', recIdsToResolve, executor)
    : new Map<string, string>()

  const resolvedMergedStored = mergedStored.flatMap((row) => {
    const id = resolvedRecs.get(row.id)
    return id ? [{ id, albumId: row.albumId }] : []
  })
  const rediscoverIds = hasRediscover
    ? [...new Set(summary.rediscover!.flatMap((row) => resolvedRecs.get(row.id) ?? []))]
    : []
  const mostPlayedIds = played.length > 0
    ? [...new Set(played.flatMap((row) => resolvedRecs.get(row.id) ?? []))]
    : []

  const artistLiveIds = new Set<string>()
  if (summary.topArtistIds.length > 0) {
    const topByArtist = await topTrackIdsByArtist(summary.topArtistIds, executor)
    for (const list of topByArtist.values()) for (const id of list) artistLiveIds.add(id)
  }
  if (summary.mostListenedArtistIds.length > 0) {
    const listenedByArtist = await mostListenedTrackIdsByArtist(userId, summary.mostListenedArtistIds, executor)
    for (const list of listenedByArtist.values()) for (const id of list) artistLiveIds.add(id)
  }

  const toIntersect = [
    ...new Set([
      ...resolvedMergedStored.map((row) => row.id),
      ...rediscoverIds,
      ...mostPlayedIds,
      ...artistLiveIds,
    ]),
  ]
  const matchedPending = toIntersect.length > 0
    ? new Set((await executor.execute<{ id: string }>(sql`
        with pending as materialized (
          ${pendingTrackIds}
        ),
        wanted as materialized (
          select distinct id from unnest(${uuidArray(toIntersect)}) t(id)
        )
        select w.id from wanted w join pending p on p.id = w.id`)).map((row) => row.id))
    : new Set<string>()

  const allMatchedStored = [
    ...matchedStored,
    ...resolvedMergedStored.filter((row) => matchedPending.has(row.id)),
  ]
  if (allMatchedStored.length > 0) {
    if (viewer.allowsExplicit) {
      for (const row of allMatchedStored) ids.add(row.id)
    } else {
      const resolvedAlbums = await resolveMerged(
        'albums',
        allMatchedStored.flatMap((row) => (row.albumId ? [row.albumId] : [])),
        executor,
      )
      const resolvedPairs = allMatchedStored.map((row) => ({
        id: row.id,
        albumId: row.albumId ? resolvedAlbums.get(row.albumId) ?? null : null,
      }))
      const visibility = await mixRefVisibility(userId, resolvedPairs, { checkBlocked: false, checkExplicit: true, executor })
      for (const pair of resolvedPairs) {
        const info = visibility.get(`${pair.id}|${pair.albumId ?? ''}`)
        if (info && !info.explicit) ids.add(pair.id)
      }
    }
  }

  if (rediscoverIds.some((id) => matchedPending.has(id))) {
    for (const id of await filterLiveHomeMixRefs(userId, summary.rediscover!, viewer, { limit: HOME_MIX_LIMIT, executor, resolvedRecs })) {
      if (matchedPending.has(id)) ids.add(id)
    }
  }

  if (mostPlayedIds.some((id) => matchedPending.has(id))) {
    for (const id of await filterLiveHomeMixRefs(userId, played, viewer, { executor, resolvedRecs })) {
      if (matchedPending.has(id)) ids.add(id)
    }
  }

  for (const id of artistLiveIds) {
    if (matchedPending.has(id)) ids.add(id)
  }

  return [...ids]
}

/** Track refs in the user's library mixes that name any of `recordingIds`, for library sync deltas. */
export async function savedMixTrackRefs(userId: string, recordingIds: readonly string[]): Promise<{ id: string; albumId: string | null }[]> {
  if (recordingIds.length === 0) return []
  const wanted = new Set(recordingIds)
  const [saved, custom, allowsExplicit] = await Promise.all([
    db.execute<{ id: string }>(sql`
      select entity_id as id from likes where user_id = ${userId} and entity_type = 'mix'`),
    db.select({ tracks: customMixes.tracks }).from(customMixes).where(eq(customMixes.userId, userId)),
    explicitAllowed(userId),
  ])
  if (saved.length === 0 && custom.length === 0) return []
  const ids = saved.map((row) => row.id)
  const [home, similar, presets, live] = ids.length > 0
    ? await Promise.all([
        db.select({ tracks: mixes.tracks }).from(mixes).where(and(eq(mixes.userId, userId), sql`${mixes.id} = any(${uuidArray(ids)})`)),
        db.select({ tracks: similarMixes.tracks }).from(similarMixes).where(and(eq(similarMixes.userId, userId), sql`${similarMixes.id} = any(${uuidArray(ids)})`)),
        db.select({ tracks: presetMixes.tracks }).from(presetMixes).where(and(eq(presetMixes.userId, userId), sql`${presetMixes.id} = any(${uuidArray(ids)})`)),
        liveMixDetails(userId, ids, wanted),
      ])
    : [[], [], [], []]
  const refs: { id: string; albumId: string | null }[] = []
  for (const mix of live) {
    for (const track of mix.tracks) {
      if (wanted.has(track.id)) refs.push({ id: track.id, albumId: track.album?.id ?? null })
    }
  }
  const rawStored = [...home, ...similar, ...presets, ...custom].flatMap((row) =>
    row.tracks.map((track) => ({ id: track.id, albumId: track.albumId })),
  )
  if (rawStored.length > 0) {
    const resolvedRecs = await resolveMerged('recordings', rawStored.map((row) => row.id))
    const matchedRaw = rawStored.flatMap((row) => {
      const id = resolvedRecs.get(row.id)
      return id && wanted.has(id) ? [{ id, albumId: row.albumId }] : []
    })
    if (matchedRaw.length > 0) {
      const resolvedAlbums = await resolveMerged('albums', matchedRaw.flatMap((row) => (row.albumId ? [row.albumId] : [])))
      const storedRefs = matchedRaw.map((row) => ({
        id: row.id,
        albumId: row.albumId ? resolvedAlbums.get(row.albumId) ?? null : null,
      }))
      if (allowsExplicit) {
        refs.push(...storedRefs)
      } else {
        const visibility = await mixRefVisibility(userId, storedRefs, { checkBlocked: false, checkExplicit: true })
        for (const ref of storedRefs) {
          const info = visibility.get(`${ref.id}|${ref.albumId ?? ''}`)
          if (info && !info.explicit) refs.push(ref)
        }
      }
    }
  }
  return refs
}

/** The user's mixes, Mix 1 first, with the artists each was made from (most played first). */
export async function listMixes(userId: string): Promise<{ mix: MixSummary; artistIds: string[] }[]> {
  const rows = await db.select().from(mixes).where(eq(mixes.userId, userId)).orderBy(asc(mixes.position))
  const listed = await summaries(userId, rows)
  return listed.map((mix, index) => ({ mix, artistIds: rows[index]!.artistIds }))
}

/**
 * Some of the user's mixes of any kind, in the order asked, as they are stored (a Similar
 * songs mix made on an earlier day is not made again here); ids that are not theirs are left out.
 */
export async function mixSummaries(userId: string, ids: readonly string[]): Promise<MixSummary[]> {
  if (ids.length === 0) return []
  const [home, similar, presets, custom, builtIn] = await Promise.all([
    db.select().from(mixes).where(and(eq(mixes.userId, userId), sql`${mixes.id} = any(${uuidArray([...ids])})`)),
    db.select().from(similarMixes).where(and(eq(similarMixes.userId, userId), sql`${similarMixes.id} = any(${uuidArray([...ids])})`)),
    db.select().from(presetMixes).where(and(eq(presetMixes.userId, userId), sql`${presetMixes.id} = any(${uuidArray([...ids])})`)),
    db.select().from(customMixes).where(and(eq(customMixes.userId, userId), sql`${customMixes.id} = any(${uuidArray([...ids])})`)),
    liveMixSummaries(userId, ids),
  ])
  const listed = [...await summaries(userId, [...home, ...similar, ...presets, ...custom]), ...builtIn]
  const byId = new Map(listed.map((mix) => [mix.id, mix]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}

const OPENED_AT_TOUCH_MS = 60 * 60_000

/**
 * One of the user's mixes with the songs they can play now, in play order. A Similar songs
 * mix counts as opened, and is made again first when it was made on an earlier day.
 */
export async function mixDetail(userId: string, id: string): Promise<MixDetail> {
  if (homeMixSlugOf(userId, id)) {
    const live = await homeMixDetail(userId, id)
    if (live) return live
  }
  const [[row], [custom], [preset], artistRows, [similar]] = await Promise.all([
    db.select().from(mixes).where(and(eq(mixes.id, id), eq(mixes.userId, userId))),
    db.select().from(customMixes).where(and(eq(customMixes.id, id), eq(customMixes.userId, userId))),
    db.select().from(presetMixes).where(and(eq(presetMixes.id, id), eq(presetMixes.userId, userId))),
    artistMixRows(userId, [id]),
    db.select().from(similarMixes).where(and(eq(similarMixes.id, id), eq(similarMixes.userId, userId))),
  ])
  if (row) return mixDetailOf(userId, row)
  if (custom) return mixDetailOf(userId, custom)
  if (preset) {
    const refreshed = await refreshPresetMix(userId, preset)
    if (refreshed === preset && Date.now() - preset.openedAt.getTime() >= OPENED_AT_TOUCH_MS) {
      await db.update(presetMixes).set({ openedAt: sql`now()` }).where(and(eq(presetMixes.id, id), eq(presetMixes.userId, userId)))
    }
    const detail = await mixDetailOf(userId, refreshed)
    const definition = findPresetDefinition(refreshed.slug)
    return definition ? { ...detail, config: definition.config } : detail
  }
  if (artistRows.length > 0) {
    const [artist] = await hydrateArtistMixRows(userId, artistRows)
    if (artist) return artist
  }
  if (similar) {
    const refreshed = await refreshSimilarMix(userId, similar)
    if (refreshed === similar && Date.now() - similar.openedAt.getTime() >= OPENED_AT_TOUCH_MS) {
      await db.update(similarMixes).set({ openedAt: sql`now()` }).where(and(eq(similarMixes.id, id), eq(similarMixes.userId, userId)))
    }
    return mixDetailOf(userId, refreshed)
  }
  throw notFound('No such mix')
}
