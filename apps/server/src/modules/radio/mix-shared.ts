/**
 * What Home's mixes (mixes.ts) and Similar songs mixes (similar-mixes.ts) share: the theme
 * filter, the order that flows, the seeded random choices, and reading a stored mix of
 * either kind (`summaries`, `mixDetailOf`).
 */
import type { MixDetail, MixPresetCategory, MixSummary, TrackSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import type { customMixes, mixes, presetMixes, similarMixes } from '../../database/schema.js'
import { albumByBlockedArtist, blockedArtistIds, blockedRecordingsFor } from '../catalog/blocked.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { resolveMerged } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { servable, alignedTrackSummaries } from '../catalog/summaries.js'
import type { SonicPoint } from '../sonic/index.js'
import { isRequester, playable, weights } from './ranking.js'
import { soundRank, transitionCost, type SeedSound } from './sonic.js'

/** Songs in a mix. */
export const MIX_LENGTH = 50

export type MixTrack = { id: string; albumId: string | null; durationMs: number }
export type HomeMixRow = typeof mixes.$inferSelect
export type SimilarMixRow = typeof similarMixes.$inferSelect
export type CustomMixRow = typeof customMixes.$inferSelect
export type PresetMixRow = typeof presetMixes.$inferSelect
export type StoredMix = HomeMixRow | SimilarMixRow | CustomMixRow | PresetMixRow

const isSimilar = (row: StoredMix): row is SimilarMixRow => 'seedType' in row
const isCustom = (row: StoredMix): row is CustomMixRow => 'config' in row
const isPreset = (row: StoredMix): row is PresetMixRow => 'slug' in row

export const genreKey = (genre: string) => genre.trim().toLowerCase()

/** Adds a genre and its words ("indie folk": "indie", "folk") to an artist's genres. */
export function addGenre(genres: Map<string, number>, genre: string, weight: number) {
  const key = genreKey(genre)
  genres.set(key, Math.max(genres.get(key) ?? 0, weight))
  for (const word of key.split(/[\s/-]+/).filter((one) => one.length > 2 && one !== 'and')) {
    genres.set(`~${word}`, Math.max(genres.get(`~${word}`) ?? 0, weight * 0.75))
  }
}

export function cosine(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let dot = 0
  for (const [genre, weight] of a) dot += weight * (b.get(genre) ?? 0)
  if (dot === 0) return 0
  const norm = (vector: ReadonlyMap<string, number>) => Math.sqrt([...vector.values()].reduce((sum, weight) => sum + weight * weight, 0))
  return dot / (norm(a) * norm(b))
}

/** A seeded generator (mulberry32) from a text, so one user's mixes of one day repeat exactly. */
export function seededRandom(text: string): () => number {
  let state = 0
  for (let index = 0; index < text.length; index++) state = (Math.imul(state, 31) + text.charCodeAt(index)) >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** "A", "A and B", "A, B and C", "A, B, C and more". */
export function artistLine(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`
  return `${names.slice(0, 3).join(', ')} and more`
}

/**
 * What a mix is about: its artists, and its genres (`addGenre`'s weights). A Home mix's are
 * its cluster's; a Similar songs mix's are the seed's artists and its album's and artists' genres.
 */
export type Topic = { artists: ReadonlySet<string>; theme: ReadonlyMap<string, number> }

/** Least genre similarity of a suggestion to its mix, when the suggestion's genres are known. */
const ON_TOPIC = 0.15
/** When they are not: the most of the library that may sound nearer the mix's seeds than it does. */
const SOUND_ON_TOPIC = 0.5
/** A track sounding this close to the seeds stays on topic even when album/artist genre tags differ. */
const SONIC_ON_TOPIC_RESCUE = 0.15

/**
 * Leaves out suggestions whose genres are known and have nothing to do with the mix's.
 * Radio's ranking pads a batch with unrelated songs when the related ones run out (a radio
 * would rather keep playing); a mix is better a few songs shorter than off its theme. Songs
 * by the mix's artists stay, as do strong sonic matches (`SONIC_ON_TOPIC_RESCUE`). Songs
 * whose genres nothing says (or when the seed itself has no genres) stay unless they are
 * analysed and sound farther from the mix's seeds than most of the library does.
 */
export async function onTopic(tracks: TrackSummary[], topic: Topic, sound: SeedSound): Promise<TrackSummary[]> {
  const albumIds = [...new Set(tracks.flatMap((track) => (track.album ? [track.album.id] : [])))]
  const rows = albumIds.length ? await db.execute<{ id: string; genres: string[] }>(sql`
    select al.id, coalesce(al.genres, '{}') || coalesce(ar.genres, '{}') as genres
    from albums al left join artists ar on ar.id = al.primary_artist_id where al.id = any(${uuidArray(albumIds)})`) : []
  const genresOf = new Map(rows.map((row) => [row.id, row.genres]))
  return tracks.filter((track) => {
    if (track.artists.some((artist) => topic.artists.has(artist.id))) return true
    const rank = soundRank(sound, track.id)
    if (rank !== null && rank <= SONIC_ON_TOPIC_RESCUE) return true
    const genres = track.album ? genresOf.get(track.album.id) ?? [] : []
    if (genres.length === 0) return (rank ?? 0) <= SOUND_ON_TOPIC
    if (topic.theme.size === 0) return sound.query ? (rank !== null && rank <= SOUND_ON_TOPIC) : true
    const vector = new Map<string, number>()
    for (const genre of genres) addGenre(vector, genre, 1)
    return cosine(vector, topic.theme) >= ON_TOPIC
  })
}

/** What the sequence's transitions cost in all (`transitionCost`). */
export function sequenceCost(ids: readonly string[], points: ReadonlyMap<string, SonicPoint>): number {
  let cost = 0
  for (let index = 1; index < ids.length; index++) cost += transitionCost(points.get(ids[index - 1]!), points.get(ids[index]!), weights)
  return cost
}

/** Rounds of swaps `smoothOrder` makes at most: each is one look at every pair, a few thousand for a mix. */
const SMOOTHING_ROUNDS = 4
/** Minimum slot distance `smoothOrder` preserves between two tracks by the same artist. */
const ARTIST_GAP = 3

/**
 * Orders a mix so each song flows into the next: lower tempo, key and energy jumps
 * (`transitionCost`). The shape stays: the first song stays first, favourites keep their
 * places in the order and trade them only with each other, as suggestions do, and no artist
 * plays closer together than in the order given (never back-to-back or within `ARTIST_GAP`).
 * A greedy pass first (at each place, the song of that kind that follows best, ties to the
 * earlier in the mix), then swaps of two songs of one kind while one lowers the total.
 * Deterministic, and with nothing analysed it changes nothing.
 */
export function smoothOrder(tracks: readonly TrackSummary[], favourites: ReadonlySet<string>, points: ReadonlyMap<string, SonicPoint>): TrackSummary[] {
  if (tracks.length < 3 || !tracks.some((track) => points.has(track.id))) return [...tracks]
  const artistOf = (track: TrackSummary) => track.artists[0]?.id ?? track.artistCredit
  const kindOf = (track: TrackSummary) => favourites.has(track.id)
  const cost = (from: TrackSummary, to: TrackSummary) => transitionCost(points.get(from.id), points.get(to.id), weights)
  const greedy = [tracks[0]!]
  const left = tracks.slice(1)
  for (let place = 1; place < tracks.length; place++) {
    const kind = kindOf(tracks[place]!)
    const previous = greedy.at(-1)!
    const recentArtists = new Set(greedy.slice(-(ARTIST_GAP - 1)).map(artistOf))
    let best = -1
    for (let index = 0; index < left.length; index++) {
      const one = left[index]!
      if (kindOf(one) !== kind) continue
      if (best < 0) { best = index; continue }
      const other = left[best]!
      const sameArtist = (track: TrackSummary) => artistOf(track) === artistOf(previous)
      if (sameArtist(one) !== sameArtist(other)) {
        if (!sameArtist(one)) best = index
        continue
      }
      const nearArtist = (track: TrackSummary) => recentArtists.has(artistOf(track))
      if (nearArtist(one) !== nearArtist(other)) {
        if (!nearArtist(one)) best = index
        continue
      }
      if (cost(previous, one) < cost(previous, other) - 1e-9) best = index
    }
    greedy.push(left.splice(best, 1)[0]!)
  }
  const repeats = (order: readonly TrackSummary[]) => order.reduce((sum, track, at) => sum + Number(at > 0 && artistOf(track) === artistOf(order[at - 1]!)), 0)
  const closeRepeats = (order: readonly TrackSummary[]) => {
    let sum = 0
    for (let at = 0; at < order.length; at++) {
      const artist = artistOf(order[at]!)
      for (let d = 1; d < ARTIST_GAP && at + d < order.length; d++) {
        if (artistOf(order[at + d]!) === artist) sum += 1
      }
    }
    return sum
  }
  // Picking the best next song can leave only one artist's songs for the end: then the swaps start from the mix as it was.
  const result = repeats(greedy) <= repeats(tracks) && closeRepeats(greedy) <= closeRepeats(tracks) ? greedy : [...tracks]
  // Swaps: the cost around both places before and after, and no new adjacent or near artist repeats.
  const pairClashes = (order: TrackSummary[], places: number[], gap: number) => {
    const seen = new Set<string>()
    for (const at of places) {
      const artist = artistOf(order[at]!)
      for (let d = 1; d < gap; d++) {
        if (at - d >= 0 && artistOf(order[at - d]!) === artist) seen.add(`${at - d}:${at}`)
        if (at + d < order.length && artistOf(order[at + d]!) === artist) seen.add(`${at}:${at + d}`)
      }
    }
    return seen.size
  }
  const around = (order: TrackSummary[], places: number[]) => {
    const edges = new Set(places.flatMap((at) => [at, at + 1]).filter((edge) => edge > 0 && edge < order.length))
    let sum = 0
    for (const edge of edges) sum += cost(order[edge - 1]!, order[edge]!)
    return sum
  }
  for (let round = 0; round < SMOOTHING_ROUNDS; round++) {
    let improved = false
    for (let a = 1; a < result.length; a++) {
      for (let b = a + 1; b < result.length; b++) {
        if (kindOf(result[a]!) !== kindOf(result[b]!)) continue
        const before = around(result, [a, b])
        const adjacentBefore = pairClashes(result, [a, b], 2)
        const closeBefore = pairClashes(result, [a, b], ARTIST_GAP)
        ;[result[a], result[b]] = [result[b]!, result[a]!]
        const after = around(result, [a, b])
        const adjacentAfter = pairClashes(result, [a, b], 2)
        const closeAfter = pairClashes(result, [a, b], ARTIST_GAP)
        if (after < before - 1e-9 && adjacentAfter <= adjacentBefore && closeAfter <= closeBefore) improved = true
        else [result[a], result[b]] = [result[b]!, result[a]!]
      }
    }
    if (!improved) break
  }
  return result
}

/** Current titles and resolved ids of Similar songs seeds; merged seeds resolve to the row they became. */
export async function resolveSeeds(rows: Pick<SimilarMixRow, 'seedType' | 'seedId'>[]): Promise<{
  titles: Map<string, string>
  resolved: { track: Map<string, string>; album: Map<string, string>; artist: Map<string, string> }
}> {
  const idsOf = (type: SimilarMixRow['seedType']) => [...new Set(rows.flatMap((row) => (row.seedType === type ? [row.seedId] : [])))]
  const [tracks, albums, artists] = [idsOf('track'), idsOf('album'), idsOf('artist')]
  const [resolvedTracks, resolvedAlbums, resolvedArtists] = await Promise.all([
    resolveMerged('recordings', tracks),
    resolveMerged('albums', albums),
    resolveMerged('artists', artists),
  ])
  const currentTracks = [...new Set(resolvedTracks.values())]
  const currentAlbums = [...new Set(resolvedAlbums.values())]
  const currentArtists = [...new Set(resolvedArtists.values())]
  const [trackTitles, albumTitles, artistTitles] = await Promise.all([
    currentTracks.length ? db.execute<{ id: string; title: string }>(sql`
      select r.id, r.title from recordings r where r.id = any(${uuidArray(currentTracks)})`) : [],
    currentAlbums.length ? db.execute<{ id: string; title: string }>(sql`
      select al.id, al.title from albums al where al.id = any(${uuidArray(currentAlbums)})`) : [],
    currentArtists.length ? db.execute<{ id: string; title: string }>(sql`
      select ar.id, ar.name as title from artists ar where ar.id = any(${uuidArray(currentArtists)})`) : [],
  ])
  return {
    titles: new Map([...trackTitles, ...albumTitles, ...artistTitles].map((row) => [row.id, row.title])),
    resolved: { track: resolvedTracks, album: resolvedAlbums, artist: resolvedArtists },
  }
}

/**
 * Summaries of stored mixes of either kind, in the order of the rows. A Home mix is named
 * after its slot and label ("Mix 1 · Indie Folk"); a Similar songs mix after its seed's title now. Blocked artists
 * are kept out of their pictures and descriptions.
 */
export async function summaries(userId: string, rows: StoredMix[]): Promise<MixSummary[]> {
  if (rows.length === 0) return []
  const rowIds = rows.map((row) => row.id)
  const trackIds = [...new Set(rows.flatMap((row) => row.tracks.map((track) => track.id)))]
  const albumIds = [...new Set(rows.flatMap((row) => row.tracks.flatMap((track) => (track.albumId ? [track.albumId] : []))))]
  const artistIds = [...new Set(rows.flatMap((row) => row.artistIds))]
  const [resolvedTracks, resolvedAlbums, resolvedArtists, seeds] = await Promise.all([
    resolveMerged('recordings', trackIds),
    resolveMerged('albums', albumIds),
    resolveMerged('artists', artistIds),
    resolveSeeds(rows.filter(isSimilar)),
  ])
  const currentTrackIds = [...new Set(resolvedTracks.values())]
  const currentAlbumIds = [...new Set(resolvedAlbums.values())]
  const currentArtistIds = [...new Set(resolvedArtists.values())]
  const [covers, names, blockedArtists, blockedTracks, saved] = await Promise.all([
    currentAlbumIds.length ? db.execute<{ albumId: string; id: string; color: string | null; thumbhash: string | null }>(sql`
      select al.id as "albumId", art.id, art.color, art.thumbhash
      from albums al join assets art on art.id = al.artwork_asset_id and ${servable('art')}
      where al.id = any(${uuidArray(currentAlbumIds)})
        and not ${albumByBlockedArtist(sql`al.id`, sql`al.primary_artist_id`, userId)}`) : [],
    currentArtistIds.length ? db.execute<{ id: string; name: string }>(sql`
      select a.id, a.name from artists a where a.id = any(${uuidArray(currentArtistIds)})`) : [],
    blockedArtistIds(userId).then((ids) => new Set(ids)),
    blockedRecordingsFor(userId, currentTrackIds),
    db.execute<{ id: string }>(sql`
      select entity_id as id from likes
      where user_id = ${userId} and entity_type = 'mix' and entity_id = any(${uuidArray(rowIds)})`),
  ])
  const coverOf = new Map(covers.map(({ albumId, ...artwork }) => [albumId, artwork]))
  const nameOf = new Map(names.map((row) => [row.id, row.name]))
  const likedIds = new Set(saved.map((row) => row.id))
  return rows.map((row) => {
    const artworks = [...new Set(row.tracks.flatMap((track) => {
      if (!track.albumId) return []
      const currentTrackId = resolvedTracks.get(track.id) ?? track.id
      if (blockedTracks.has(currentTrackId)) return []
      return [resolvedAlbums.get(track.albumId) ?? track.albumId]
    }))].flatMap((albumId) => coverOf.get(albumId) ?? []).slice(0, 4)
    const currentRowArtists = [...new Set(row.artistIds.map((id) => resolvedArtists.get(id) ?? id))]
    const fallbackDescription = artistLine(currentRowArtists.filter((id) => !blockedArtists.has(id)).flatMap((id) => nameOf.get(id) ?? []))
    if (isCustom(row)) {
      return {
        id: row.id,
        name: row.name,
        // Only what the owner wrote: clients describe a custom mix by its sources, so the artist line would only repeat the songs.
        description: row.description?.trim() ?? '',
        artworks,
        trackCount: row.tracks.length,
        durationMs: row.tracks.reduce((sum, track) => sum + track.durationMs, 0),
        generatedAt: row.generatedAt.toISOString(),
        seed: null,
        liked: true,
        custom: true,
        schedule: row.schedule,
        nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null,
        lastRunError: row.lastRunError ?? null,
      }
    }
    if (isPreset(row)) {
      return {
        id: row.id,
        name: row.name,
        description: row.description.trim() || fallbackDescription,
        artworks,
        trackCount: row.tracks.length,
        durationMs: row.tracks.reduce((sum, track) => sum + track.durationMs, 0),
        generatedAt: row.generatedAt.toISOString(),
        seed: null,
        liked: likedIds.has(row.id),
        custom: false,
        presetSlug: row.slug,
        presetCategory: row.category as MixPresetCategory,
      }
    }
    const similar = isSimilar(row)
    const resolvedSeedId = similar ? (seeds.resolved[row.seedType].get(row.seedId) ?? row.seedId) : null
    const title = similar && resolvedSeedId ? seeds.titles.get(resolvedSeedId) : undefined
    return {
      id: row.id,
      name: similar ? (title ? `Similar to ${title}` : 'Similar songs') : `Mix ${row.position} · ${row.label}`,
      description: fallbackDescription,
      artworks,
      trackCount: row.tracks.length,
      durationMs: row.tracks.reduce((sum, track) => sum + track.durationMs, 0),
      generatedAt: row.generatedAt.toISOString(),
      seed: similar ? { type: row.seedType, id: resolvedSeedId! } : null,
      liked: likedIds.has(row.id),
      custom: false,
    }
  })
}

/** Stored mixes with the songs the user can play now, in play order, batched across all rows. */
export async function mixDetailsOf(userId: string, rows: StoredMix[]): Promise<MixDetail[]> {
  if (rows.length === 0) return []
  const refs: { id: string; albumId: string | null }[] = []
  const ranges: { start: number; count: number }[] = []
  for (const row of rows) {
    ranges.push({ start: refs.length, count: row.tracks.length })
    for (const track of row.tracks) refs.push(track)
  }
  const [summaryList, requester, allowsExplicit, allTracks] = await Promise.all([
    summaries(userId, rows),
    isRequester(userId),
    explicitAllowed(userId),
    alignedTrackSummaries(userId, refs),
  ])
  return rows.map((row, index) => {
    const { start, count } = ranges[index]!
    const playing = allTracks.slice(start, start + count)
      .filter((track): track is TrackSummary => track !== null && playable(track, requester, allowsExplicit))
    return {
      ...summaryList[index]!,
      trackCount: playing.length,
      durationMs: playing.reduce((sum, track) => sum + track.durationMs, 0),
      tracks: playing,
      ...(isCustom(row) ? { config: row.config } : {}),
    }
  })
}

/** A stored mix with the songs the user can play now, in play order. */
export async function mixDetailOf(userId: string, row: StoredMix): Promise<MixDetail> {
  return (await mixDetailsOf(userId, [row]))[0]!
}
