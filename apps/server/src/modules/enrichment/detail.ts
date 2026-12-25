/**
 * Seam between the catalog read side and enrichment.
 *
 * Catalog rows start as stubs (`detail_level` 0 or 1) and are completed on demand: the
 * artist and album routes call these before reading. A row a page can already show in full
 * answers at once and is refreshed in the background when stale; only a stub waits, briefly
 * (`ensureDetail`). Nothing here throws: when sources are slow or down the page renders what
 * is known. A run still going when a page answers carries on in this process, and a delayed
 * job is queued as a safety net in case the process stops first (it finds the row complete
 * and does nothing otherwise). Concurrent callers for one row share one run.
 */
import { queryKeys } from '@squirmy/contracts'
import { getConfig } from '../../config.js'
import { enqueue } from '../../jobs/index.js'
import { albumIsStub, albumStubs, hydrateAlbum } from './album.js'
import { artistIsStub, hydrateArtist } from './artist.js'
import { fitStrayFilesNow } from './fit.js'
import { fetchLyrics } from './lyrics.js'
import { queueEditionCheck } from './named-editions.js'
import { trendingChartRows } from './chart.js'
import { artistRadioRows, artistTopTrackRows } from './radio.js'
import { changed } from './rows.js'
import { whenInvalidated } from '../../realtime/index.js'
import { blockingBudgetMs, holdRun, inBackground, joinRun, onBudget, runOf, shared, warn, type Outcome } from './runner.js'

/** Seconds before the safety-net job starts, so it does not race the run it backs up. */
const safetyNetDelaySec = 60

/**
 * Waits for the run of `key` within the budget; when it is not done, queues `job` for `id`
 * as the safety net. Returns whether the page shows the run's final result.
 */
async function onPage(key: string, work: (usable: () => void) => Promise<void>, job: string, id: string, data: object): Promise<boolean> {
  return settledOrQueued(await onBudget(key, work, job), job, id, data)
}

async function settledOrQueued(outcome: Outcome, job: string, id: string, data: object): Promise<boolean> {
  if (outcome === 'done') return true
  await enqueue(job, data, { singletonKey: id, startAfter: safetyNetDelaySec, priority: -5 })
    .catch((error: unknown) => warn(`Could not queue ${job}`, error))
  return false
}

/** `fitStrayFilesNow`, announced when it folded something. Never throws. */
async function foldStrayFiles(albumId: string) {
  try {
    if ((await fitStrayFilesNow(albumId)) > 0) await changed([queryKeys.album(albumId)])
  } catch (error) {
    warn(`Could not fit the files of album ${albumId}`, error)
  }
}

const albumWork = (albumId: string, { quick = false }: { quick?: boolean } = {}) => async (usable: () => void) => {
  const result = await hydrateAlbum(albumId, { usable, quick })
  // A file filed under an album that is already complete (a fetched track) may still be
  // on a stand-in recording; folding it in needs no provider. Writing the release fits
  // stand-ins itself, so this only runs when such a file is there.
  if (result && (await fitStrayFilesNow(result)) > 0) await changed([queryKeys.album(result)])
  // Editions with a title of their own ("SO CLOSE TO WHAT???") become rows of their own.
  if (result) await queueEditionCheck(result)
}

const artistWork = (artistId: string) => async (usable: () => void) => {
  await hydrateArtist(artistId, { usable })
}

/** The shared run that completes an album's detail; jobs and pages use the same one. */
export function albumDetailRun(albumId: string): Promise<void> {
  return shared(`album:${albumId}`, albumWork(albumId))
}

/** The shared run that completes an artist's detail. */
export function artistDetailRun(artistId: string): Promise<void> {
  return shared(`artist:${artistId}`, artistWork(artistId))
}

/** The longest a `wait` request holds on a run, below the idle timeouts of common proxies. */
export const maxDetailWaitMs = 20_000

export type DetailOptions = {
  /**
   * The client saw this page pending (`detailPending`) and asks to be answered when there is
   * more: the request holds on the run until it lands, says it is usable, the entity is
   * invalidated (a discography page written), or this long (at most `maxDetailWaitMs`).
   */
  waitMs?: number
}

/**
 * Completes an album's or artist's detail for a page, stale-while-revalidate:
 * - a row the page can show in full (an album with a track list, an artist with a
 *   discography or music in the library) answers at once, and a stale one is refreshed in
 *   the background, which invalidates the page when something changed;
 * - a stub (an album with no track list, an artist never filled in) waits at most the
 *   stub budget (`stubBudgetMs`) for its run, or with `waitMs` holds on it as described.
 * Resolves false when the page answers before the stub's run is done (it is then
 * `detailPending`). Never throws.
 */
async function ensureDetail(type: 'album' | 'artist', id: string, { waitMs = 0 }: DetailOptions): Promise<boolean> {
  const key = `${type}:${id}`
  const work = type === 'album' ? albumWork(id) : artistWork(id)
  const job = `enrichment.${type}`
  const data = type === 'album' ? { albumId: id } : { artistId: id }
  const stub = await (type === 'album' ? albumIsStub(id) : artistIsStub(id)).catch((error: unknown) => {
    warn(`Could not read ${key}`, error)
    return false
  })
  if (!stub) {
    // Folding a fetched file into the track it stands in for needs no provider, so the page
    // shows the song once from the start; a run in flight does it itself.
    if (type === 'album' && !runOf(key)) await foldStrayFiles(id)
    // The run reads the row again and does nothing when it is fresh.
    inBackground(key, work, job)
    return true
  }
  if (waitMs <= 0) return onPage(key, work, job, id, data)
  const run = joinRun(key, work)
  const change = whenInvalidated(type === 'album' ? queryKeys.album(id) : queryKeys.artist(id))
  let outcome: Outcome
  try {
    outcome = await holdRun(run, Math.min(waitMs, maxDetailWaitMs), job, { next: true, until: change.promise })
  } finally {
    change.cancel()
  }
  // A run that finished as the hold ended has nothing more to send.
  return settledOrQueued(runOf(key) === run ? outcome : 'done', job, id, data)
}

/** Fetch an album's canonical edition and track list if they are missing or stale (`ensureDetail`). */
export async function ensureAlbumDetail(albumId: string, options: DetailOptions = {}): Promise<boolean> {
  return ensureDetail('album', albumId, options)
}

/** Fetch an artist's profile and discography if they are missing or stale (`ensureDetail`). */
export async function ensureArtistDetail(artistId: string, options: DetailOptions = {}): Promise<boolean> {
  return ensureDetail('artist', artistId, options)
}

/**
 * For work that needs the album's track list before it goes on (placing a delivered file,
 * starting an artist's radio), not a page: waits up to the longer blocking budget for the
 * run, whether the album is a stub or only stale. Never throws.
 */
export async function completeAlbumDetail(albumId: string): Promise<boolean> {
  return settledOrQueued(await onBudget(`album:${albumId}`, albumWork(albumId), 'enrichment.album', blockingBudgetMs()), 'enrichment.album', albumId, { albumId })
}

/** Artist warm-ups at a time; more are skipped, so a burst of searches cannot queue up provider calls. */
const maxArtistWarming = 2
const warmingArtists = new Set<string>()
/** Albums warmed at once. */
const albumWarmConcurrency = 2
/**
 * Albums waiting to be warmed. A newer page's go first, and past this many the oldest
 * requests are dropped: the page just opened is the likeliest to be used next.
 */
const albumWarmQueueMax = 64
/** An album warmed this recently is not queued again (it had no match, say). */
const warmAgainAfterMs = 30 * 60_000
const albumWarmQueue: string[] = []
const albumsWarmedAt = new Map<string, number>()
let albumsWarming = 0
let warmInTests = false

/** Tests turn warming on where they record the provider calls it makes. Off, it forgets what it queued. */
export function setDetailWarming(enabled: boolean) {
  warmInTests = enabled
  if (!enabled) {
    albumWarmQueue.length = 0
    albumsWarmedAt.clear()
  }
}

const warmingOff = () => getConfig().NODE_ENV === 'test' && !warmInTests

/**
 * Starts completing an artist's detail in the background, for the page a user is likely
 * to open next (a search's top result), so the page does not wait for providers. Joins a
 * run already in flight; does nothing for a complete row, as the run itself checks; never
 * throws. Its provider requests take the background lane.
 */
export function warmArtist(id: string) {
  if (warmingOff()) return
  const key = `artist:${id}`
  if (warmingArtists.has(key) || warmingArtists.size >= maxArtistWarming) return
  warmingArtists.add(key)
  void artistDetailRun(id)
    .catch((error: unknown) => warn(`Warming ${key} failed`, error))
    .finally(() => warmingArtists.delete(key))
}

/**
 * Queues albums a page shows, which the user may open next (an artist's previewed releases,
 * its similar artists' lead albums, an album's other versions), to get a track list before
 * they are opened. Only stubs are queued (an album with a track list answers at once and
 * refreshes when opened), each at most once per `warmAgainAfterMs`, two at a time, in the
 * background lane of the rate limits. A warm-up stops at Deezer's track list
 * (`hydrateAlbum`'s `quick`); MusicBrainz is asked only for an album Deezer has no match
 * for, and the canonical edition waits for the album's first visit. Never throws.
 */
export async function warmAlbums(ids: readonly string[]): Promise<void> {
  if (warmingOff() || ids.length === 0) return
  try {
    const now = Date.now()
    for (const [id, at] of albumsWarmedAt) if (now - at >= warmAgainAfterMs) albumsWarmedAt.delete(id)
    const candidates = [...new Set(ids)].filter((id) => !albumsWarmedAt.has(id) && !runOf(`album:${id}`))
    if (candidates.length === 0) return
    const stubs = await albumStubs(candidates)
    // Newest first, in the page's order; one already queued moves up with them.
    const queued = new Set(stubs)
    const rest = albumWarmQueue.filter((id) => !queued.has(id))
    albumWarmQueue.splice(0, albumWarmQueue.length, ...[...stubs, ...rest].slice(0, albumWarmQueueMax))
    pumpAlbumWarming()
  } catch (error) {
    warn('Could not queue albums to warm', error)
  }
}

function pumpAlbumWarming() {
  while (albumsWarming < albumWarmConcurrency && albumWarmQueue.length > 0) {
    const id = albumWarmQueue.shift()!
    albumsWarmedAt.set(id, Date.now())
    albumsWarming++
    // Joins a page's run when one started meanwhile.
    void shared(`album:${id}`, albumWork(id, { quick: true }))
      .catch((error: unknown) => warn(`Warming album ${id} failed`, error))
      .finally(() => {
        albumsWarming--
        pumpAlbumWarming()
      })
  }
}

/** The shared run that looks a recording's lyrics up. */
export function lyricsRun(recordingId: string): Promise<void> {
  return shared(`lyrics:${recordingId}`, () => fetchLyrics(recordingId))
}

/**
 * Look a track's lyrics up once when it has no lyrics row yet, waiting at most the stub
 * budget, or with `waitMs` (the client saw the lyrics `pending`) holding on the lookup until
 * it ends or that long (at most `maxDetailWaitMs`). Resolves false while the lookup is still
 * running. Never throws.
 */
export async function ensureLyrics(recordingId: string, { waitMs = 0 }: DetailOptions = {}): Promise<boolean> {
  const key = `lyrics:${recordingId}`
  const work = () => fetchLyrics(recordingId)
  const job = 'enrichment.lyrics'
  if (waitMs <= 0) return onPage(key, work, job, recordingId, { recordingId })
  const run = joinRun(key, work)
  const outcome = await holdRun(run, Math.min(waitMs, maxDetailWaitMs), job)
  return settledOrQueued(outcome, job, recordingId, { recordingId })
}

/**
 * The recordings Deezer's radio of the artist plays (a few of its own tracks and popular
 * ones by artists like it), in that order, as catalog rows: rows the catalog has, else
 * provider-only stubs (radio.ts). For the radio module's suggestions. Empty when Deezer
 * is off, does not know the artist, or fails; never throws. With `waitMs`, answers by then
 * with the rows written so far while the rest are written in the background.
 */
export async function artistRadioTracks(artistId: string, options: { waitMs?: number } = {}): Promise<string[]> {
  try {
    return await artistRadioRows(artistId, options)
  } catch (error) {
    warn(`Deezer radio of artist ${artistId} failed`, error)
    return []
  }
}

/**
 * Popular Deezer tracks of an artist as catalog rows, for populating newly discovered
 * similar artists in discovery-oriented mixes. Never throws.
 */
export async function artistTopTracks(artistId: string, options: { limit?: number; waitMs?: number } = {}): Promise<string[]> {
  try {
    return await artistTopTrackRows(artistId, options)
  } catch (error) {
    warn(`Deezer top tracks of artist ${artistId} failed`, error)
    return []
  }
}

/**
 * Deezer's trending chart recordings in chart order, globally or for a genre, as catalog rows.
 * Empty when Deezer is off, has no matching genre, or fails; never throws.
 */
export async function trendingTrackRows(options: { genre?: string | null; limit?: number; waitMs?: number } = {}): Promise<string[]> {
  try {
    return await trendingChartRows(options)
  } catch (error) {
    warn('Deezer chart lookup failed', error)
    return []
  }
}
