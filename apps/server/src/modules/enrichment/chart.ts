/**
 * Deezer's trending chart tracks as catalog rows, for the radio module's Trending custom mix source.
 *
 * Mirrors `enrichment/radio.ts`: chart tracks become catalog rows via `linkedRecordings` and
 * `deezerRadioTrackRow`, with a 1-hour in-memory reuse cache and concurrent-run deduplication.
 * When Deezer is off, fails, or returns empty, returns `[]` so the caller can fall back to
 * server/catalog popularity.
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { externalIds } from '../../database/schema.js'
import { getServerSettings } from '../../lib/settings.js'
import { matchKey } from '../../lib/text.js'
import { resolveMerged } from '../catalog/redirects.js'
import { deezer } from '../metadata/index.js'
import { deezerRadioTrackRow } from './deezer-rows.js'

const REUSE_MS = 60 * 60_000
const KEPT = 100

type Run = { written: (string | null)[]; done: Promise<string[]> }

const kept = new Map<string, { at: number; ids: string[] }>()
const running = new Map<string, Run>()

/** Clears the in-memory trending cache (for tests). */
export function clearTrendingCache() {
  kept.clear()
}

/** Recordings already carrying the Deezer track ids, after merges. */
async function linkedRecordings(trackIds: readonly number[]): Promise<Map<string, string>> {
  if (trackIds.length === 0) return new Map()
  const rows = await db.select({ externalId: externalIds.externalId, entityId: externalIds.entityId }).from(externalIds)
    .where(and(eq(externalIds.provider, 'deezer'), eq(externalIds.entityType, 'recording'), inArray(externalIds.externalId, trackIds.map(String))))
  const resolved = await resolveMerged('recordings', rows.map((row) => row.entityId))
  return new Map(rows.map((row) => [row.externalId, resolved.get(row.entityId) ?? row.entityId]))
}

/** Resolves an optional genre name to a Deezer genre id, or null when no Deezer genre matches. */
async function resolveGenreId(genre: string | null | undefined): Promise<number | null> {
  const target = genre ? matchKey(genre) : ''
  if (!target) return 0
  const genres = await deezer.getGenres()
  const nonGlobal = genres.filter((one) => one.id !== 0)
  const exact = nonGlobal.find((one) => matchKey(one.name) === target)
  if (exact) return exact.id
  const partial = nonGlobal.find((one) => {
    const key = matchKey(one.name)
    return key.length > 0 && (key.includes(target) || target.includes(key))
  })
  return partial ? partial.id : null
}

async function load(genre: string | null | undefined, limit: number, written: (string | null)[]): Promise<string[]> {
  if (!(await getServerSettings()).deezerEnabled) return []
  const genreId = await resolveGenreId(genre)
  if (genreId === null) return []
  const tracks = await deezer.getChartTracks({ genreId, limit })
  if (tracks.length === 0) return []
  const known = await linkedRecordings(tracks.map((track) => track.id))
  written.push(...tracks.map((track) => known.get(String(track.id)) ?? null))
  for (const [index, track] of tracks.entries()) written[index] ??= await deezerRadioTrackRow(track)
  return [...new Set(written.filter((one): one is string => one !== null))]
}

/**
 * Deezer's trending chart recordings in chart order, globally or for a named genre. Empty
 * when Deezer is off, has no matching genre chart, or returns no tracks. Concurrent callers
 * for the same chart share one run.
 */
export async function trendingChartRows(options: { genre?: string | null; limit?: number; waitMs?: number } = {}): Promise<string[]> {
  const limit = Math.max(1, Math.min(100, options.limit ?? 50))
  const genreKey = options.genre ? matchKey(options.genre) : ''
  const cacheKey = `${genreKey || 'global'}:${limit}`
  const reuse = kept.get(cacheKey)
  if (reuse && Date.now() - reuse.at < REUSE_MS) return reuse.ids
  let run = running.get(cacheKey)
  if (!run) {
    const written: (string | null)[] = []
    const done = load(options.genre, limit, written).then((ids) => {
      if (ids.length > 0) {
        kept.delete(cacheKey)
        kept.set(cacheKey, { at: Date.now(), ids })
        if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
      }
      return ids
    }).finally(() => running.delete(cacheKey))
    run = { written, done }
    running.set(cacheKey, run)
  }
  if (options.waitMs === undefined) return run.done
  const current = run
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), options.waitMs) })
  current.done.catch(() => {})
  const finished = await Promise.race([current.done, deadline]).finally(() => clearTimeout(timer))
  return finished ?? [...new Set(current.written.filter((one): one is string => one !== null))]
}
