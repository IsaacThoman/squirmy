/**
 * Short-lived burst cache and in-flight coalescer for the server-wide distinct genre prefilter
 * used by cold mix searches. Retention is capped at 3 seconds so newly imported genres appear
 * quickly without holding full catalog signals or repeating identical table scans during typing.
 */
export const DISTINCT_GENRES_MAX_TTL_MS = 3_000
export const MAX_CACHED_DISTINCT_GENRES = 2_000
export const MAX_CACHED_DISTINCT_GENRES_CHARS = 128 * 1024

export type DistinctGenreCacheOptions = {
  load: () => Promise<string[]>
  ttlMs: () => number
  now?: () => number
  maxRows?: number
  maxChars?: number
}

export type DistinctGenreCache = {
  get: () => Promise<readonly string[]>
  clear: () => void
}

function fitsBudget(genres: readonly string[], maxRows: number, maxChars: number): boolean {
  if (genres.length > maxRows) return false
  let totalChars = 0
  for (const genre of genres) {
    totalChars += genre.length
    if (totalChars > maxChars) return false
  }
  return true
}

export function createDistinctGenreCache(options: DistinctGenreCacheOptions): DistinctGenreCache {
  const {
    load,
    ttlMs,
    now = () => Date.now(),
    maxRows = MAX_CACHED_DISTINCT_GENRES,
    maxChars = MAX_CACHED_DISTINCT_GENRES_CHARS,
  } = options

  let cache: { value: readonly string[]; expiresAt: number } | null = null
  let inFlight: Promise<string[]> | null = null
  let generation = 0

  const effectiveTtl = () => Math.min(ttlMs(), DISTINCT_GENRES_MAX_TTL_MS)

  return {
    get(): Promise<readonly string[]> {
      const ttl = effectiveTtl()
      if (!(ttl > 0)) {
        cache = null
        return load()
      }
      if (cache) {
        if (cache.expiresAt > now()) return Promise.resolve(cache.value)
        cache = null
      }
      if (inFlight) return inFlight
      const epoch = generation
      const run = load()
        .then((genres) => {
          const currentTtl = effectiveTtl()
          if (epoch === generation && currentTtl > 0 && fitsBudget(genres, maxRows, maxChars)) {
            cache = { value: genres, expiresAt: now() + currentTtl }
          }
          return genres
        })
        .finally(() => {
          if (inFlight === run) inFlight = null
        })
      inFlight = run
      return run
    },

    clear(): void {
      cache = null
      inFlight = null
      generation += 1
    },
  }
}
