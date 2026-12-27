import { sql } from 'drizzle-orm'
import { db } from '../../../database/client.js'
import { recordingNotBlocked } from '../../catalog/blocked.js'
import { recordingExplicit } from '../../catalog/explicit.js'
import { uuidArray } from '../../catalog/sql.js'
import { centroid, distance, neighbourhood, sonicIndex, vectorOf, type SonicIndex } from '../../sonic/index.js'
import { expectId, trackId } from '../ids.js'
import { invalidParameter, notFound, Params, type Context, type Handler } from '../protocol.js'
import { songs } from '../songs.js'
import { libraryRecording, presentFiles } from '../sql.js'
import { resolve, similarSongs } from './browsing.js'

/** Small personal libraries are fetched once instead of expanding kNN batches over a large server. */
const SMALL_LIBRARY_LIMIT = 2_000

async function userSonicPrefs(userId: string): Promise<{ includesServer: boolean; allowed: boolean }> {
  const [row] = await db.execute<{ includesServer: boolean; allowed: boolean }>(sql`
    select
      (settings @> '{"libraryIncludesServerMusic": true}'::jsonb) as "includesServer",
      (not explicit_restricted and coalesce((settings ->> 'allowExplicit')::boolean, true)) as allowed
    from users where id = ${userId}`)
  return row ?? { includesServer: false, allowed: true }
}

/**
 * Visible library recording ids for a user whose library excludes the server's collection,
 * capped at `SMALL_LIBRARY_LIMIT`. Returns null when the user saved more than that so the
 * caller falls back to batched kNN filtering.
 */
async function smallLibraryRecordings(userId: string, allowed: boolean): Promise<Set<string> | null> {
  const rows = await db.execute<{ id: string }>(sql`
    with saved as (
      select l.entity_id as id from likes l
      where l.user_id = ${userId} and l.entity_type = 'recording'
        and exists (select 1 from media_files f where f.recording_id = l.entity_id and ${presentFiles('f')})
      union
      select f.recording_id as id from likes l
      join media_files f on f.album_id = l.entity_id
      where l.user_id = ${userId} and l.entity_type = 'album'
        and f.recording_id is not null and ${presentFiles('f')}
    )
    select r.id from saved s
    join recordings r on r.id = s.id
    where r.merged_into_id is null
      and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
      ${allowed ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`}
    limit ${SMALL_LIBRARY_LIMIT + 1}`)
  if (rows.length > SMALL_LIBRARY_LIMIT) return null
  return new Set(rows.map((row) => row.id))
}

/** Filters a small kNN candidate batch to recordings visible in `userId`'s library. */
async function visibleCandidates(userId: string, candidates: readonly string[], allowed: boolean): Promise<Set<string>> {
  if (!candidates.length) return new Set()
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from recordings r
    where r.id = any(${uuidArray(candidates)}) and r.merged_into_id is null
      and ${libraryRecording('r.id', userId)}
      and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
      ${allowed ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`}`)
  return new Set(rows.map((row) => row.id))
}

/**
 * Finds the `limit` nearest library-visible recordings to `query`, skipping `skip`.
 * Runs in-memory kNN first on large libraries so Postgres only checks ~200 candidates per
 * batch instead of the whole index; for small personal libraries, pre-fetches the user's
 * saved recordings and scores only those vectors.
 */
async function nearestVisible(
  index: SonicIndex,
  userId: string,
  query: Float32Array,
  limit: number,
  skip: ReadonlySet<string>,
  needPercentile: boolean,
): Promise<{ nearest: { id: string; distance: number }[]; percentile: (distance: number) => number }> {
  if (limit <= 0 || index.ids.length === 0) return { nearest: [], percentile: () => 0 }
  const { includesServer, allowed } = await userSonicPrefs(userId)

  if (!includesServer) {
    const owned = await smallLibraryRecordings(userId, allowed)
    if (owned !== null) {
      const scored: { id: string; row: number; distance: number }[] = []
      for (const candidateId of owned) {
        if (skip.has(candidateId)) continue
        const row = index.rows.get(candidateId)
        if (row === undefined) continue
        scored.push({ id: candidateId, row, distance: distance(query, vectorOf(index, candidateId)!) })
      }
      scored.sort((a, b) => (a.distance - b.distance) || (a.row - b.row))
      const nearest = scored.slice(0, limit).map(({ id, distance: dist }) => ({ id, distance: dist }))
      const percentile = needPercentile && nearest.length > 0 ? neighbourhood(index, query, 1).percentile : () => 0
      return { nearest, percentile }
    }
  }

  const seen = new Set(skip)
  const kept: { id: string; distance: number }[] = []
  let percentile: ((value: number) => number) | undefined
  let batch = Math.min(index.ids.length, Math.max(limit * 4, 200))

  while (kept.length < limit && seen.size < index.ids.length) {
    const ask = Math.min(batch, index.ids.length - seen.size)
    const near = neighbourhood(index, query, ask, seen)
    percentile ??= near.percentile
    if (near.nearest.length === 0) break
    const visible = await visibleCandidates(userId, near.nearest.map((one) => one.id), allowed)
    for (const candidate of near.nearest) {
      seen.add(candidate.id)
      if (!visible.has(candidate.id)) continue
      kept.push(candidate)
      if (kept.length >= limit) break
    }
    if (near.nearest.length < ask) break
    batch = Math.min(4_000, batch * 4)
  }

  return { nearest: kept, percentile: percentile ?? (() => 0) }
}

async function getSonicSimilarTracks(context: Context) {
  const { params, user } = context
  const id = await resolve('track', expectId(params.required('id'), 'track').id)
  const count = params.int('count', 10, { min: 0, max: 500 })
  if (!(await songs(user.id, [{ id }])).length) throw notFound('Song')
  if (count === 0) return { sonicMatch: [] }

  const index = await sonicIndex()
  const seed = vectorOf(index, id)
  if (!seed) {
    const entries = await similarSongs({ ...context, params: Params.from({ id: trackId(id), count: String(count) }) })
    // The radio can rank related tracks without measuring an audio similarity.
    return { sonicMatch: entries.map((entry) => ({ entry, similarity: -1 })) }
  }

  const query = centroid([{ vector: seed, weight: 1 }])!
  const { nearest, percentile } = await nearestVisible(index, user.id, query, count, new Set([id]), true)
  const scores = new Map(nearest.map(({ id: recId, distance: dist }) => [trackId(recId), 1 - percentile(dist)]))
  const entries = await songs(user.id, nearest)
  return { sonicMatch: entries.map((entry) => ({ entry, similarity: scores.get(String(entry.id))! })) }
}

/**
 * Split the largest jumps with recordings that sound closer to both sides. Require
 * progress toward the endpoint in timbre space so the path cannot loop or double back.
 */
function routeBetween(index: SonicIndex, start: string, end: string, count: number, nearest: readonly { id: string }[]): string[] {
  const first = vectorOf(index, start)!
  const last = vectorOf(index, end)!
  const candidates = nearest.map(({ id }) => {
    const vector = vectorOf(index, id)!
    return { id, vector, remaining: distance(vector, last) }
  })
  const route = [{ id: start, vector: first, remaining: distance(first, last) }, { id: end, vector: last, remaining: 0 }]
  while (route.length < count) {
    let gap = 0
    let at = 0
    let bridge: (typeof candidates)[number] | undefined
    for (let i = 1; i < route.length; i++) {
      const before = route[i - 1]!
      const after = route[i]!
      const jump = distance(before.vector, after.vector)
      if (jump <= gap) continue
      let best = jump
      for (const candidate of candidates) {
        if (candidate.remaining >= before.remaining || candidate.remaining <= after.remaining) continue
        const step = Math.max(distance(before.vector, candidate.vector), distance(candidate.vector, after.vector))
        if (step >= best) continue
        best = step
        at = i
        gap = jump
        bridge = candidate
      }
    }
    if (!bridge) break
    route.splice(at, 0, bridge)
  }
  return route.map(({ id }) => id)
}

async function findSonicPath(context: Context) {
  const { params, user } = context
  const [start, end] = await Promise.all([
    resolve('track', expectId(params.required('startSongId'), 'track').id),
    resolve('track', expectId(params.required('endSongId'), 'track').id),
  ])
  const count = params.int('count', 25, { min: 1, max: 100 })
  if (start !== end && count < 2) throw invalidParameter('count')
  const endpoints = await songs(user.id, [{ id: start }, { id: end }])
  if (endpoints.length !== 2) throw notFound('Song')
  if (start === end) return { sonicMatch: [{ entry: endpoints[0], similarity: 1 }] }

  const index = await sonicIndex()
  const first = vectorOf(index, start)
  const last = vectorOf(index, end)
  if (!first || !last) {
    const related = count > 2 ? await similarSongs({ ...context, params: Params.from({ id: trackId(start), count: String(count - 1) }) }) : []
    const entries = related.filter((entry) => entry.id !== trackId(start) && entry.id !== trackId(end)).slice(0, count - 2)
    return { sonicMatch: [
      { entry: endpoints[0], similarity: 1 },
      ...entries.map((entry) => ({ entry, similarity: -1 })),
      { entry: endpoints[1], similarity: -1 },
    ] }
  }

  const midpoint = centroid([{ vector: first, weight: 1 }, { vector: last, weight: 1 }])!
  const { nearest } = await nearestVisible(index, user.id, midpoint, Math.max(64, count * 2), new Set([start, end]), false)
  const route = routeBetween(index, start, end, count, nearest)
  const near = neighbourhood(index, first, 1)
  const scores = new Map(route.map((id) => [trackId(id), 1 - near.percentile(distance(first, vectorOf(index, id)!))]))
  const waypoints = await songs(user.id, route.slice(1, -1).map((id) => ({ id })))
  return { sonicMatch: [endpoints[0]!, ...waypoints, endpoints[1]!].map((entry) => ({ entry, similarity: scores.get(String(entry.id))! })) }
}

export const sonicEndpoints: Record<string, Handler> = { getSonicSimilarTracks, findSonicPath }
