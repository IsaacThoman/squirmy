import type { Normalization } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import { db, type Executor } from '../../database/client.js'
import { mediaFiles, releaseLoudness } from '../../database/schema.js'

/** ReplayGain 2.0 reference level. Gains bring a track to this loudness. */
export const REFERENCE_LUFS = -18

/**
 * Stored for files and albums with no measurable loudness (silence, or shorter than one
 * 400 ms gating block). It is ebur128's absolute gate, so it never yields a gain, and it is
 * not null, so the sweep does not measure the file again.
 */
export const SILENT_LUFS = -70

type FileLoudness = Pick<typeof mediaFiles.$inferSelect,
  'releaseId' | 'loudnessLufs' | 'truePeakDb' | 'tagTrackGainDb' | 'tagTrackPeak' | 'tagAlbumGainDb' | 'tagAlbumPeak'>

const measured = (lufs: number | null): lufs is number => lufs !== null && lufs > SILENT_LUFS
const gainFor = (lufs: number) => round(REFERENCE_LUFS - lufs)
const linearPeak = (db: number) => round(10 ** (db / 20), 6)
const round = (value: number, digits = 2) => Number(value.toFixed(digits))

/** Bounds staleness when a separate worker process changes the library. */
const MEDIAN_CACHE_TTL_MS = 30_000

type MedianCache = { key: string; value: number; expiresAt: number }
let medianCache: MedianCache | null = null
let medianPending: { key: string; promise: Promise<number | null> } | null = null
let medianCacheInTests = false

/** Clears the cached library median gain (e.g. after a file measurement updates loudness). */
export function invalidateLibraryMedianGain() {
  medianCache = null
  medianPending = null
}

/** Enables or disables the median gain cache under `NODE_ENV=test` (disabled by default, matching `read-cache.ts`). */
export function setMedianCacheInTests(enabled: boolean) {
  medianCacheInTests = enabled
  invalidateLibraryMedianGain()
}

async function queryLibraryMedianGain(executor: Executor): Promise<number | null> {
  const [library] = await executor.execute<{ gain: number | null }>(sql`
    select percentile_cont(0.5) within group (order by
      case when loudness_lufs > ${SILENT_LUFS} and true_peak_db is not null then ${REFERENCE_LUFS} - loudness_lufs
        else tag_track_gain_db end
    ) as gain
    from media_files where missing_since is null and not cached`)
  return library?.gain ?? null
}

async function libraryMedianGain(executor: Executor): Promise<number | null> {
  if (executor !== db || (process.env.NODE_ENV === 'test' && !medianCacheInTests)) {
    return queryLibraryMedianGain(executor)
  }
  const key = process.env.DATABASE_URL ?? ''
  const now = Date.now()
  if (medianCache && medianCache.key === key && now < medianCache.expiresAt) return medianCache.value
  if (medianPending && medianPending.key === key) return medianPending.promise
  const promise = queryLibraryMedianGain(executor).then((value) => {
    if (medianPending?.promise === promise) {
      medianCache = value === null ? null : { key, value, expiresAt: Date.now() + MEDIAN_CACHE_TTL_MS }
      medianPending = null
    }
    return value
  }, (error) => {
    if (medianPending?.promise === promise) medianPending = null
    throw error
  })
  medianPending = { key, promise }
  return promise
}

/**
 * Normalization values for one file: gains in dB relative to -18 LUFS and linear peaks.
 * Measured loudness wins over the file's ReplayGain tags; album values come from
 * `release_loudness`, else the tags' album values. Until a file without gain tags is
 * measured, the track gain can use the library's median. Null when nothing is known.
 */
export async function normalizationFor(file: FileLoudness, executor: Executor = db): Promise<Normalization | null> {
  const [album] = file.releaseId
    ? await executor.select().from(releaseLoudness).where(eq(releaseLoudness.releaseId, file.releaseId))
    : []
  const values = normalizationValues(file, album ?? null)
  if (file.loudnessLufs !== null || file.tagTrackGainDb !== null || file.tagAlbumGainDb !== null) return values

  const gain = await libraryMedianGain(executor)
  if (gain == null) return values
  return {
    trackGainDb: round(gain),
    trackPeak: null,
    albumGainDb: values?.albumGainDb ?? null,
    albumPeak: values?.albumPeak ?? null,
    estimated: true,
  }
}

/** `normalizationFor` with the release's loudness row already loaded, for callers that batch. */
export function normalizationValues(
  file: Omit<FileLoudness, 'releaseId'>,
  album: Pick<typeof releaseLoudness.$inferSelect, 'loudnessLufs' | 'truePeakDb'> | null,
): Normalization | null {
  const track = measured(file.loudnessLufs) && file.truePeakDb !== null
    ? { gain: gainFor(file.loudnessLufs), peak: linearPeak(file.truePeakDb) }
    : { gain: file.tagTrackGainDb, peak: file.tagTrackPeak }
  const whole = album && measured(album.loudnessLufs)
    ? { gain: gainFor(album.loudnessLufs), peak: linearPeak(album.truePeakDb) }
    : { gain: file.tagAlbumGainDb, peak: file.tagAlbumPeak }
  const result = { trackGainDb: track.gain, trackPeak: track.peak, albumGainDb: whole.gain, albumPeak: whole.peak }
  return Object.values(result).every((value) => value === null) ? null : result
}
