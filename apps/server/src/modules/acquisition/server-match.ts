/**
 * Matches protocol v1 `ProviderRecordingQuery` and `ProviderAlbumQuery` items against
 * present local files in Postgres.
 *
 * Recording matching runs in specificity order:
 * 1. Exact MusicBrainz recording id (following `catalog_redirects`).
 * 2. Overlapping ISRC (`recordings.isrcs`).
 * 3. Normalized title (`editionFreeKey`) and artist (`sameArtist`) with duration within
 *    {@link DURATION_TOLERANCE_MS} (or album title / unique match when no duration is given).
 *    Two recordings with different non-null MBIDs never match.
 */
import path from 'node:path'
import type { ProviderAlbumQuery, ProviderOffer, ProviderRecordingQuery } from '@squirmy/contracts'
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { albums, mediaFiles, recordings, releases } from '../../database/schema.js'
import { matchKey } from '../../lib/text.js'
import { uuidArray } from '../catalog/sql.js'
import { editionFreeKey, textArray } from '../search/keys.js'

export const DURATION_TOLERANCE_MS = 5_000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type LocalMatchFile = {
  id: string
  recordingId: string
  albumId: string | null
  relPath: string
  size: number
  container: string
  lossless: boolean
  bitrate: number | null
  sampleRate: number | null
  bitDepth: number | null
  durationMs: number
  addedAt: Date
  recordingMbid: string | null
  recordingIsrcs: string[]
  recordingTitle: string
  recordingArtist: string
  recordingMatchKey: string
  albumTitle: string | null
}

const lowerUuid = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim().toLowerCase() ?? ''
  return UUID_PATTERN.test(trimmed) ? trimmed : null
}

const artistOf = (key: string) => key.split('|')[0] ?? ''
/** One credit is the other with more names after it ("artist" and "artist feat other"). */
const sameArtist = (a: string, b: string) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)

/** Container/extension name advertised on a `ProviderOffer`. */
export function formatOf(file: Pick<LocalMatchFile, 'relPath' | 'container'>): string {
  const ext = path.extname(file.relPath).slice(1).toLowerCase()
  return ext || file.container.toLowerCase()
}

/** Converts a local media file into a `ProviderOffer` with an inline `local:file:<id>` offerId. */
export function fileOffer(file: LocalMatchFile): ProviderOffer {
  return {
    offerId: `local:file:${file.id}`,
    format: formatOf(file),
    lossless: file.lossless,
    bitrate: file.lossless ? null : file.bitrate,
    sampleRate: file.sampleRate,
    bitDepth: file.bitDepth,
    bytes: file.size,
    etaSeconds: 1,
  }
}

/** Quality score matching `chooseOffer` in jobs.ts. */
function quality(file: Pick<LocalMatchFile, 'lossless' | 'sampleRate' | 'bitDepth' | 'bitrate'>): number {
  return file.lossless ? (file.sampleRate ?? 44_100) * (file.bitDepth ?? 16) : file.bitrate ?? 0
}

/**
 * Picks up to one best lossless and one best lossy file from matched candidates so the
 * downstream server's `preferLossless` policy selects whichever tier it wants.
 */
function offersFromFiles(files: readonly LocalMatchFile[], durationMs: number | null, preferAlbumIds?: ReadonlySet<string>): ProviderOffer[] {
  if (files.length === 0) return []
  const distance = (file: LocalMatchFile) => durationMs === null || file.durationMs <= 0 ? 0 : Math.abs(file.durationMs - durationMs)
  const compare = (a: LocalMatchFile, b: LocalMatchFile) => {
    if (preferAlbumIds && preferAlbumIds.size > 0) {
      const aIn = a.albumId !== null && preferAlbumIds.has(a.albumId) ? 0 : 1
      const bIn = b.albumId !== null && preferAlbumIds.has(b.albumId) ? 0 : 1
      if (aIn !== bIn) return aIn - bIn
    }
    return distance(a) - distance(b)
      || quality(b) - quality(a)
      || b.addedAt.getTime() - a.addedAt.getTime()
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  }
  const lossless = files.filter((file) => file.lossless).sort(compare)[0]
  const lossy = files.filter((file) => !file.lossless).sort(compare)[0]
  const picked = [lossless, lossy].filter((file): file is LocalMatchFile => file !== undefined)
  return picked.map(fileOffer)
}

/** Fetches present local files linked to any of `recordingIds`, joined with recording/album metadata. */
async function loadFilesByRecordingIds(recordingIds: readonly string[], includeCachedFiles: boolean): Promise<LocalMatchFile[]> {
  if (recordingIds.length === 0) return []
  const unique = [...new Set(recordingIds)]
  const rows = await db.select({
    id: mediaFiles.id,
    recordingId: mediaFiles.recordingId,
    albumId: mediaFiles.albumId,
    relPath: mediaFiles.relPath,
    size: mediaFiles.size,
    container: mediaFiles.container,
    lossless: mediaFiles.lossless,
    bitrate: mediaFiles.bitrate,
    sampleRate: mediaFiles.sampleRate,
    bitDepth: mediaFiles.bitDepth,
    durationMs: mediaFiles.durationMs,
    addedAt: mediaFiles.addedAt,
    recordingMbid: recordings.mbid,
    recordingIsrcs: recordings.isrcs,
    recordingTitle: recordings.title,
    recordingArtist: recordings.artistCredit,
    recordingMatchKey: recordings.matchKey,
    albumTitle: albums.title,
  }).from(mediaFiles)
    .innerJoin(recordings, eq(recordings.id, mediaFiles.recordingId))
    .leftJoin(albums, eq(albums.id, mediaFiles.albumId))
    .where(and(
      inArray(mediaFiles.recordingId, unique),
      isNull(mediaFiles.missingSince),
      gte(mediaFiles.probeStage, 1),
      includeCachedFiles ? undefined : eq(mediaFiles.cached, false),
    ))
    .orderBy(desc(mediaFiles.lossless), sql`${mediaFiles.bitrate} desc nulls last`, desc(mediaFiles.addedAt), mediaFiles.id)
  return rows.map((row) => ({ ...row, recordingId: row.recordingId! }))
}

/**
 * Batch-matches up to 100 recording queries against local files. Returns a map of `ref` →
 * matched `ProviderOffer[]` (only refs with at least one local offer are included).
 */
export async function matchLocalRecordings(
  items: readonly { ref: string; query: ProviderRecordingQuery }[],
  options: { includeCachedFiles: boolean; preferAlbumIds?: ReadonlySet<string> },
): Promise<Map<string, ProviderOffer[]>> {
  const result = new Map<string, ProviderOffer[]>()
  if (items.length === 0) return result

  // 1. Collect all MBIDs, ISRCs and title keys across the batch for 3 bounded SQL queries.
  const mbids = [...new Set(items.map((item) => lowerUuid(item.query.mbid)).filter((mbid): mbid is string => mbid !== null))]
  const isrcs = [...new Set(items.flatMap((item) => item.query.isrcs.map((isrc) => isrc.trim().toUpperCase())).filter(Boolean))]
  const titleKeys = [...new Set(items.map((item) => editionFreeKey(item.query.title)).filter(Boolean))]

  const [mbidRows, isrcRows, titleRows] = await Promise.all([
    mbids.length === 0 ? [] : db.execute<{ id: string; mbid: string }>(sql`
      select r.id, r.mbid from recordings r
      where r.mbid = any(${uuidArray(mbids)})
        and exists (
          select 1 from media_files f
          where f.recording_id = r.id and f.missing_since is null and f.probe_stage >= 1
            ${options.includeCachedFiles ? sql`` : sql`and not f.cached`}
        )`),
    isrcs.length === 0 ? [] : db.execute<{ id: string; isrcs: string[] }>(sql`
      select r.id, r.isrcs from recordings r
      where r.isrcs && ${textArray(isrcs)}
        and exists (
          select 1 from media_files f
          where f.recording_id = r.id and f.missing_since is null and f.probe_stage >= 1
            ${options.includeCachedFiles ? sql`` : sql`and not f.cached`}
        )`),
    titleKeys.length === 0 ? [] : db.execute<{ id: string }>(sql`
      select r.id from recordings r
      where r.title_key = any(${textArray(titleKeys)})
        and exists (
          select 1 from media_files f
          where f.recording_id = r.id and f.missing_since is null and f.probe_stage >= 1
            ${options.includeCachedFiles ? sql`` : sql`and not f.cached`}
        )`),
  ])

  // Also check recordings whose raw title starts with a requested edition-free title (e.g. "Song (Remastered 2009)").
  const candidateIds = new Set<string>([
    ...mbidRows.map((row) => row.id),
    ...isrcRows.map((row) => row.id),
    ...titleRows.map((row) => row.id),
  ])

  // For queries without MBID/ISRC hits, include prefix matches on title_key for edition-suffixed local titles.
  const unmatchedTitles = items
    .filter((item) => {
      const mbid = lowerUuid(item.query.mbid)
      if (mbid && mbidRows.some((row) => row.mbid === mbid)) return false
      return true
    })
    .map((item) => editionFreeKey(item.query.title))
    .filter(Boolean)
  if (unmatchedTitles.length > 0) {
    const uniquePrefixes = [...new Set(unmatchedTitles)]
    const extra = await db.execute<{ id: string }>(sql`
      select distinct r.id from recordings r
      join unnest(${textArray(uniquePrefixes)}) as q(k)
        on r.title_key >= q.k and r.title_key < (q.k || ' ') || chr(1114111)
        and (r.title_key = q.k or starts_with(r.title_key, q.k || ' '))
      where exists (
        select 1 from media_files f
        where f.recording_id = r.id and f.missing_since is null and f.probe_stage >= 1
          ${options.includeCachedFiles ? sql`` : sql`and not f.cached`}
      )
      limit 500`)
    for (const row of extra) candidateIds.add(row.id)
  }

  if (candidateIds.size === 0) return result

  const files = await loadFilesByRecordingIds([...candidateIds], options.includeCachedFiles)
  const byMbid = new Map<string, LocalMatchFile[]>()
  const byIsrc = new Map<string, LocalMatchFile[]>()
  const byEditionTitle = new Map<string, LocalMatchFile[]>()

  const push = (map: Map<string, LocalMatchFile[]>, key: string, file: LocalMatchFile) => {
    const bucket = map.get(key)
    if (bucket) bucket.push(file)
    else map.set(key, [file])
  }

  for (const file of files) {
    if (file.recordingMbid) push(byMbid, file.recordingMbid.toLowerCase(), file)
    for (const isrc of file.recordingIsrcs) push(byIsrc, isrc.trim().toUpperCase(), file)
    const key = editionFreeKey(file.recordingTitle)
    if (key) push(byEditionTitle, key, file)
  }

  for (const { ref, query } of items) {
    const matched = pickFilesForRecording(query, byMbid, byIsrc, byEditionTitle)
    const offers = offersFromFiles(matched, query.durationMs, options.preferAlbumIds)
    if (offers.length > 0) result.set(ref, offers)
  }
  return result
}

function pickFilesForRecording(
  query: ProviderRecordingQuery,
  byMbid: ReadonlyMap<string, LocalMatchFile[]>,
  byIsrc: ReadonlyMap<string, LocalMatchFile[]>,
  byEditionTitle: ReadonlyMap<string, LocalMatchFile[]>,
): LocalMatchFile[] {
  const queryMbid = lowerUuid(query.mbid)
  if (queryMbid) {
    const exact = byMbid.get(queryMbid)
    if (exact && exact.length > 0) return exact
  }
  if (query.isrcs.length > 0) {
    const hits = new Map<string, LocalMatchFile>()
    for (const raw of query.isrcs) {
      const code = raw.trim().toUpperCase()
      for (const file of byIsrc.get(code) ?? []) {
        if (queryMbid && file.recordingMbid && file.recordingMbid.toLowerCase() !== queryMbid) continue
        hits.set(file.id, file)
      }
    }
    if (hits.size > 0) return [...hits.values()]
  }
  const title = editionFreeKey(query.title)
  const artist = matchKey(query.artist)
  if (!title || !artist) return []
  const named = (byEditionTitle.get(title) ?? []).filter((file) => {
    if (queryMbid && file.recordingMbid && file.recordingMbid.toLowerCase() !== queryMbid) return false
    return sameArtist(artistOf(file.recordingMatchKey), artist)
  })
  if (named.length === 0) return []
  if (query.durationMs !== null) {
    return named.filter((file) => file.durationMs > 0 && Math.abs(file.durationMs - query.durationMs!) <= DURATION_TOLERANCE_MS)
  }
  const albumKey = query.album ? editionFreeKey(query.album.title) : null
  if (albumKey) {
    const onAlbum = named.filter((file) => file.albumTitle !== null && editionFreeKey(file.albumTitle) === albumKey)
    if (onAlbum.length > 0) return onAlbum
  }
  // Without a duration or album match, accept only when all matched files belong to one recording.
  const distinctRecordings = new Set(named.map((file) => file.recordingId))
  return distinctRecordings.size === 1 ? named : []
}

export type LocalAlbumMatch = {
  fileIds: string[]
  offer: Omit<ProviderOffer, 'offerId'>
}

/**
 * Matches a whole `ProviderAlbumQuery` against local files. Returns offers (lossless and/or
 * best available) only when every wanted track (`wanted !== false`) is available locally.
 */
export async function matchLocalAlbum(
  query: ProviderAlbumQuery,
  options: { includeCachedFiles: boolean },
): Promise<LocalAlbumMatch[]> {
  const wanted = query.tracks.filter((track) => track.wanted !== false)
  if (wanted.length === 0) return []

  // Find candidate album IDs on this server so files belonging to the right album edition win ties.
  const albumIds = new Set<string>()
  const albumMbid = lowerUuid(query.mbid)
  if (albumMbid) {
    const rows = await db.select({ id: albums.id }).from(albums).where(eq(albums.mbid, albumMbid))
    for (const row of rows) albumIds.add(row.id)
  }
  if (query.barcode?.trim()) {
    const rows = await db.select({ albumId: releases.albumId }).from(releases).where(eq(releases.barcode, query.barcode.trim()))
    for (const row of rows) albumIds.add(row.albumId)
  }
  if (albumIds.size === 0) {
    const title = editionFreeKey(query.title)
    const artist = matchKey(query.artist)
    if (title && artist) {
      const rows = await db.select({ id: albums.id, matchKey: albums.matchKey, title: albums.title }).from(albums)
        .where(eq(albums.titleKey, title)).limit(20)
      for (const row of rows) {
        if (sameArtist(artistOf(row.matchKey), artist)) albumIds.add(row.id)
      }
    }
  }

  const trackQueries = wanted.map((track, index) => ({
    ref: String(index),
    query: {
      mbid: track.recordingMbid,
      isrcs: track.isrcs,
      title: track.title,
      artist: query.artist,
      durationMs: track.durationMs,
      album: { title: query.title, mbid: query.mbid, year: query.year, disc: track.disc, position: track.position },
    } satisfies ProviderRecordingQuery,
  }))

  const matched = await matchLocalRecordings(trackQueries, {
    includeCachedFiles: options.includeCachedFiles,
    preferAlbumIds: albumIds,
  })
  if (matched.size < wanted.length) return []

  const extractId = (offerId: string) => offerId.startsWith('local:file:') ? offerId.slice('local:file:'.length) : null
  const losslessOffers: { fileId: string; offer: ProviderOffer }[] = []
  const lossyOffers: { fileId: string; offer: ProviderOffer }[] = []
  const bestOffers: { fileId: string; offer: ProviderOffer }[] = []

  for (let i = 0; i < wanted.length; i += 1) {
    const offers = matched.get(String(i)) ?? []
    const ll = offers.find((o) => o.lossless)
    const ly = offers.find((o) => !o.lossless)
    const any = ll ?? ly
    if (!any) return []
    const anyId = extractId(any.offerId)
    if (!anyId) return []
    bestOffers.push({ fileId: anyId, offer: any })
    if (ll) {
      const id = extractId(ll.offerId)
      if (id) losslessOffers.push({ fileId: id, offer: ll })
    }
    if (ly) {
      const id = extractId(ly.offerId)
      if (id) lossyOffers.push({ fileId: id, offer: ly })
    }
  }

  const summarize = (entries: readonly { fileId: string; offer: ProviderOffer }[]): LocalAlbumMatch => {
    const first = entries[0]!.offer
    const lossless = entries.every((entry) => entry.offer.lossless)
    return {
      fileIds: entries.map((entry) => entry.fileId),
      offer: {
        format: first.format,
        lossless,
        bitrate: lossless ? null : first.bitrate ?? null,
        sampleRate: first.sampleRate ?? null,
        bitDepth: first.bitDepth ?? null,
        bytes: entries.reduce((sum, entry) => sum + (entry.offer.bytes ?? 0), 0),
        etaSeconds: Math.max(1, Math.ceil(entries.length / 2)),
      },
    }
  }

  const results: LocalAlbumMatch[] = []
  if (losslessOffers.length === wanted.length) results.push(summarize(losslessOffers))
  if (lossyOffers.length === wanted.length) results.push(summarize(lossyOffers))
  if (results.length === 0) results.push(summarize(bestOffers))
  return results
}

/** Loads a local file row by id, ensuring it is still present and permitted by `includeCachedFiles`. */
export async function loadDeliverableFiles(fileIds: readonly string[], includeCachedFiles: boolean) {
  if (fileIds.length === 0) return []
  const unique = [...new Set(fileIds)]
  const rows = await db.select().from(mediaFiles).where(and(
    inArray(mediaFiles.id, unique),
    isNull(mediaFiles.missingSince),
    gte(mediaFiles.probeStage, 1),
    includeCachedFiles ? undefined : eq(mediaFiles.cached, false),
  ))
  const byId = new Map(rows.map((row) => [row.id, row]))
  return fileIds.map((id) => byId.get(id)).filter((row): row is typeof mediaFiles.$inferSelect => row !== undefined)
}
