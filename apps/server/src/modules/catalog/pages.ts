/** Artist, album and track pages. Ids from clients may be stale; each page follows merge redirects. */
import {
  ARTIST_SECTION_KEYS, ARTIST_SECTION_PREVIEW,
  type AlbumDetail, type AlbumDisc, type AlbumPage, type AlbumSummary, type ArtistDetail, type ArtistReleasesQuery, type ArtistSection, type ArtistSectionKey, type Lyrics, type TrackSummary,
} from '@squirmy/contracts'
import { relatedAlbums } from '@squirmy/client-core'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { getConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { getServerSettings } from '../../lib/settings.js'
import { albumDolbyAtmosAvailable, hasActiveAcquisitionProvider, queueAlbumResolve } from '../acquisition/coverage.js'
import { ensureAlbumDetail, ensureArtistDetail, ensureLyrics, warmAlbums, type DetailOptions } from '../enrichment/detail.js'
import { servedLyrics } from '../library/lyrics.js'
import { specialPurposeArtists } from '../metadata/musicbrainz.js'
import { similarArtists } from '../radio/index.js'
import { editionFreeTitle, labelFreeKey, prefixEnd, printedTitleKey, releaseKey } from '../search/keys.js'
import { canonicalRelease, collectionFile } from './availability.js'
import { cleanTrackList, cleanTrackLists, viewerFlags, withViewerFlags } from './explicit.js'
import { editionOf, shownVersion, shownVersions } from './versions.js'
import { resolveMerged, resolveOne } from './redirects.js'
import { topTrackIds } from './artist-songs.js'
import { uuidArray } from './sql.js'
import { alignedTrackSummaries, albumSummaries, artistSummaries, trackSummaries } from './summaries.js'

const SIMILAR = 10

type DiscographyRow = {
  id: string
  title: string
  type: string
  typeGuessed: boolean
  secondaryTypes: string[]
  hasMbid: boolean
  detailLevel: number
  year: number | null
  hasArtwork: boolean
  owned: boolean
  led: boolean
  /** No artist but the page's is credited on it. */
  soleCredit: boolean
  /** For an edition row (`albums.edition_of_id`), its release group's title: the two are one release. */
  releaseTitle?: string
}

/** Which of two rows of one release stands for it on the page: owned, MusicBrainz, a stated type, detail, a cover, the earlier year. */
function standsBefore(a: DiscographyRow, b: DiscographyRow): number {
  const score = (row: DiscographyRow) => [row.owned ? 0 : 1, row.hasMbid ? 0 : 1, row.typeGuessed ? 1 : 0, -row.detailLevel, row.hasArtwork ? 0 : 1, row.year ?? 9999]
  const left = score(a)
  const right = score(b)
  for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return left[index]! - right[index]!
  return a.id < b.id ? -1 : 1
}

const releaseFamily = (type: string) => (type === 'single' || type === 'ep' ? 'short' : 'long')
const yearsClose = (a: number | null, b: number | null) => a === null || b === null || Math.abs(a - b) <= 1

/**
 * An artist's discography with each release once, in the given order. Rows of one release
 * (the same `releaseKey` and type: two MusicBrainz groups of one title, a deluxe group
 * beside the standard one) show as the row that stands for it; a row whose type is only a
 * guess gives way to any row of its title, and an un-anchored stub (`!hasMbid && !owned`)
 * gives way to an anchored row of the same release and compatible type family (`single`/`ep`
 * or long-form, within a year), matching `enrichment/reconcile.ts`. The enrichment module
 * merges such rows where it can; this keeps the page right meanwhile, and where two
 * MusicBrainz groups stay two rows.
 *
 * With `fromMusicBrainz` (the artist has an MBID, so its discography is MusicBrainz's
 * official one) a row known only as a popular song's album, with a guessed type and no
 * files, is left out altogether: it is a release MusicBrainz does not list for the artist,
 * mostly another artist's compilation or soundtrack. Its songs still show it. A loose
 * Deezer stub that duplicates an MB `appears_on` release of the same title, family and year
 * also gives way to it.
 */
export function standingRows(rows: readonly DiscographyRow[], { fromMusicBrainz = false } = {}): DiscographyRow[] {
  const best = new Map<string, DiscographyRow>()
  const stated = new Set<string>()
  const baseKey = (row: DiscographyRow) => releaseKey(row.releaseTitle ?? row.title) || row.id
  const keyOf = (row: DiscographyRow) => `${row.led}|${baseKey(row)}`
  for (const row of rows) {
    if (!row.typeGuessed) stated.add(keyOf(row))
    const key = `${keyOf(row)}|${row.typeGuessed ? '?' : row.type}`
    const current = best.get(key)
    if (!current || standsBefore(row, current) < 0) best.set(key, row)
  }
  const survivors = [...best.values()]
    .filter((row) => !row.typeGuessed || (!stated.has(keyOf(row)) && !(fromMusicBrainz && !row.hasMbid && !row.owned)))
  const anchorsByTitle = new Map<string, DiscographyRow[]>()
  for (const row of survivors) {
    if (!row.hasMbid && !row.owned) continue
    const key = baseKey(row)
    const list = anchorsByTitle.get(key)
    if (list) list.push(row)
    else anchorsByTitle.set(key, [row])
  }
  const shown = new Set(survivors.filter((row) => {
    if (row.hasMbid || row.owned) return true
    const anchors = anchorsByTitle.get(baseKey(row))
    if (!anchors) return true
    const family = releaseFamily(row.type)
    return !anchors.some((anchor) => releaseFamily(anchor.type) === family && yearsClose(row.year, anchor.year)
      && (anchor.led === row.led || (fromMusicBrainz && row.led && !anchor.led && anchor.hasMbid)))
  }).map((row) => row.id))
  return rows.filter((row) => shown.has(row.id))
}

async function resolveOrThrow(table: 'artists' | 'albums' | 'recordings', id: string, what: 'artist' | 'album' | 'track') {
  const resolved = await resolveOne(table, id)
  if (!resolved) throw notFound(`No such ${what}`, `${what}_not_found`)
  return resolved
}

export type AlbumTrack = { recordingId: string; disc: number; position: number | null; discTitle: string | null }

/**
 * The album's track list, the one every view of an album uses: the tracks of `editionId`
 * (the edition the viewer's version is of, `shownVersion`), else of the album's display
 * release, in disc and track order, then owned recordings of files of that edition that
 * it does not list (bonus tracks of a pressing, files matching attached with no track), in
 * path order on the last disc. Those have no position: the release does not number them,
 * and a number from their tags could repeat one of its own. Recordings only another
 * edition holds are not listed: they are that edition's (docs/architecture.md, "Editions
 * and versions").
 */
export async function albumTrackList(albumId: string, editionId?: string | null): Promise<AlbumTrack[]> {
  return db.execute<AlbumTrack>(albumTrackListQuery(sql`${albumId}`, editionId))
}

/** Also used laterally when Subsonic needs counts for several catalog albums. */
export function albumTrackListQuery(albumId: SQL, editionId?: string | null): SQL {
  return sql`
    with shown as (
      select coalesce(${editionId ?? null}::uuid, ${canonicalRelease('a')}) as id from albums a where a.id = ${albumId}
    ),
    canonical as (
      select rt.recording_id, rt.disc, rt.position, rt.disc_title
      from release_tracks rt where rt.release_id = (select id from shown)
    ),
    extras as (
      select f.recording_id, min(f.rel_path collate "C") as first_path from media_files f
      where f.album_id = ${albumId} and f.recording_id is not null and (f.missing_since is null or f.remote)
        and f.recording_id not in (select recording_id from canonical)
        and ${editionOf('f')} = (select id from shown)
      group by f.recording_id
    )
    select "recordingId", disc, position, "discTitle" from (
      select recording_id as "recordingId", disc, position, disc_title as "discTitle", 0 as part, null as first_path from canonical
      union all
      select recording_id, coalesce((select max(disc) from canonical), 1), null, null, 1, first_path from extras
    ) list
    order by part, disc, position, first_path, "recordingId"`
}

/** At most this many other versions on an album page. */
const VERSIONS = 20

type VersionRow = DiscographyRow & { sameGroup: boolean; trackCount: number }

/** Types two rows of one release can have: the same, or either a guess. */
const sameKind = (a: Pick<DiscographyRow, 'type' | 'typeGuessed'>, b: Pick<DiscographyRow, 'type' | 'typeGuessed'>) =>
  a.type === b.type || a.typeGuessed || b.typeGuessed

/**
 * Other versions of an album: the other editions of its release group (edition rows,
 * `albums.edition_of_id`: "SO CLOSE TO WHAT???" beside "So Close to What", and the group's
 * own row from one of them), and other rows of its lead artist that are the same release
 * by `releaseKey` and kind (a deluxe MusicBrainz lists as a group of its own, a store's
 * deluxe found by search). The artist page shows each release once (`standingRows`), so
 * clients cannot find these in the discography.
 *
 * Each edition once: of rows with the same name (`labelFreeKey`), kind and track count
 * (or no track list yet), the one that stands for it (`standsBefore`), and a row with no
 * track list yet gives way to an edition row titled as it is without edition words; the
 * album itself stands for its own. The group's own row first, then by date.
 */
type VersionStub = { id: string; title: string; year: number | null; type: string }

async function albumVersionRows(albumId: string): Promise<VersionStub[]> {
  const [self] = await db.execute<{ group: string; groupTitle: string; title: string; primaryArtistId: string | null }>(sql`
    select coalesce(g.id, a.id) as group, coalesce(g.title, a.title) as "groupTitle", a.title, a.primary_artist_id as "primaryArtistId"
    from albums a left join albums g on g.id = a.edition_of_id and g.merged_into_id is null where a.id = ${albumId}`)
  if (!self) return []
  const key = releaseKey(self.groupTitle)
  const byArtist = self.primaryArtistId && key
    ? sql`or (a.primary_artist_id = ${self.primaryArtistId} and a.title_key collate "C" >= ${key} and a.title_key collate "C" < ${prefixEnd(key)})`
    : sql``
  const rows = await db.execute<VersionRow>(sql`
    select a.id, a.title, g.title as "releaseTitle", a.type, a.type_guessed as "typeGuessed", a.secondary_types as "secondaryTypes",
      a.mbid is not null as "hasMbid", a.detail_level as "detailLevel", a.year, a.artwork_asset_id is not null as "hasArtwork",
      exists (select 1 from media_files f where f.album_id = a.id and (f.missing_since is null or f.remote)) as owned, true as led, true as "soleCredit",
      coalesce(a.edition_of_id, a.id) = ${self.group} as "sameGroup",
      coalesce((select rl.track_count from releases rl where rl.id = ${canonicalRelease('a')}), 0) as "trackCount"
    from albums a left join albums g on g.id = a.edition_of_id
    where a.merged_into_id is null and (a.id = ${self.group} or a.edition_of_id = ${self.group} or a.id = ${albumId} ${byArtist})
    order by coalesce(a.release_date, a.year::text) nulls last, a.title_key, a.id
    limit 500`)
  const album = rows.find((row) => row.id === albumId)
  if (!album) return []
  const candidates = rows.filter((row) => row.id !== albumId
    && (row.sameGroup || (releaseKey(row.releaseTitle ?? row.title) === key && sameKind(row, album))))
  const kept: VersionRow[] = [album]
  // A row with no track list yet is the edition row of its title less edition words: a
  // store's "SO CLOSE TO WHAT??? (deluxe)" found by search is "SO CLOSE TO WHAT???".
  const editionTitle = (row: VersionRow) => printedTitleKey(editionFreeTitle(row.title))
  const sameEdition = (row: VersionRow, kept: VersionRow) => sameKind(row, kept) && (
    (labelFreeKey(row.title) === labelFreeKey(kept.title) && (row.trackCount === kept.trackCount || row.trackCount === 0 || kept.trackCount === 0))
    || (row.trackCount === 0 && kept.releaseTitle != null && editionTitle(row) === editionTitle(kept)))
  for (const row of [...candidates].sort(standsBefore)) {
    if (!kept.some((other) => sameEdition(row, other))) kept.push(row)
  }
  const shown = new Set(kept.slice(1).map((row) => row.id))
  return candidates.filter((row) => shown.has(row.id))
    .sort((a, b) => Number(b.id === self.group) - Number(a.id === self.group))
    .slice(0, VERSIONS)
    .map(({ id, title, year, type }) => ({ id, title, year, type }))
}

export async function albumVersionIds(albumId: string): Promise<string[]> {
  return (await albumVersionRows(albumId)).map((row) => row.id)
}

/**
 * The album page: its summary plus the album's track list (`albumTrackList`, of the
 * edition the viewer picked, else the album's own) grouped by disc, every track with its
 * own availability, whether and why the album is in the user's library, the versions the
 * server holds (`shownVersion`) and its other versions (`albumVersionIds`). Fetches missing
 * detail first.
 */
export async function albumDetail(userId: string, id: string, options: DetailOptions = {}): Promise<AlbumDetail> {
  const settled = await ensureAlbumDetail(await resolveOrThrow('albums', id, 'album'), options)
  return withViewerFlags(() => albumPage(userId, id, { online: true, settled }))
}

/** Sync reads the same page without starting enrichment or acquisition. */
export async function syncAlbumDetail(userId: string, id: string): Promise<AlbumDetail> {
  return withViewerFlags(() => albumPage(userId, id, { online: false, settled: true }))
}

/**
 * Batched `syncAlbumDetail` for sync snapshots and row fetches: resolves every live,
 * non-redirected album in `ids` in a fixed number of queries instead of per-album loops.
 */
export async function syncAlbumDetails(userId: string, ids: readonly string[]): Promise<AlbumDetail[]> {
  return withViewerFlags(() => loadSyncAlbumDetails(userId, ids))
}

async function loadSyncAlbumDetails(userId: string, ids: readonly string[]): Promise<AlbumDetail[]> {
  if (ids.length === 0) return []
  const unique = [...new Set(ids)]
  const [resolved, viewer] = await Promise.all([
    resolveMerged('albums', unique),
    viewerFlags(userId),
  ])
  const liveIds = unique.filter((id) => resolved.get(id) === id)
  if (liveIds.length === 0) return []

  const shownByAlbum = await shownVersions(userId, liveIds)
  const idArray = uuidArray(liveIds)
  const editionArray = uuidArray(liveIds.map((id) => shownByAlbum.get(id)?.editionId ?? null))
  const releaseIds = [...new Set(liveIds.flatMap((id) => {
    const editionId = shownByAlbum.get(id)?.editionId
    return editionId ? [editionId] : []
  }))]

  const [summaries, extras, canonicalTracks, { wantlistEnabled }] = await Promise.all([
    albumSummaries(liveIds),
    db.execute<{
      id: string; releaseDate: string | null; genres: string[]; description: string | null; label: string | null
      liked: boolean; wanted: boolean; library: 'collection' | 'saved' | null
    }>(sql`
      select a.id, coalesce(rl.release_date, a.release_date) as "releaseDate", a.genres, a.description, rl.label,
        exists (select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'album' and l.entity_id = a.id) as liked,
        exists (select 1 from wants w where w.user_id = ${userId} and w.entity_type = 'album' and w.entity_id = a.id and w.fulfilled_at is null) as wanted,
        case
          when ${viewer.libraryIncludesServerMusic} and exists (select 1 from media_files f where f.album_id = a.id and ${collectionFile('f')}) then 'collection'
          when exists (select 1 from likes li where li.user_id = ${userId} and li.entity_type = 'album' and li.entity_id = a.id) then 'saved'
        end as library
      from unnest(${idArray}, ${editionArray}) as req(id, edition_id)
      join albums a on a.id = req.id
      left join releases rl on rl.id = coalesce(req.edition_id, ${canonicalRelease('a')})
      where a.id = any(${idArray})`),
    releaseIds.length === 0
      ? []
      : db.execute<AlbumTrack & { releaseId: string }>(sql`
          select rt.release_id as "releaseId", rt.recording_id as "recordingId", rt.disc, rt.position, rt.disc_title as "discTitle"
          from release_tracks rt
          where rt.release_id = any(${uuidArray(releaseIds)})
          order by rt.release_id, rt.disc, rt.position, rt.recording_id`),
    getServerSettings(),
  ])

  const summaryById = new Map(summaries.map((summary) => [summary.id, summary]))
  const extraById = new Map(extras.map(({ id: albumId, ...details }) => [albumId, details]))
  const tracksByRelease = new Map<string, AlbumTrack[]>()
  for (const { releaseId, ...track } of canonicalTracks) {
    const list = tracksByRelease.get(releaseId)
    if (list) list.push(track)
    else tracksByRelease.set(releaseId, [track])
  }
  const tracksByAlbum = new Map<string, AlbumTrack[]>()
  for (const albumId of liveIds) {
    const shown = shownByAlbum.get(albumId)
    if (!shown) continue
    const canonical = shown.editionId ? tracksByRelease.get(shown.editionId) ?? [] : []
    const canonicalIds = new Set(canonical.map((track) => track.recordingId))
    const maxDisc = canonical.reduce((max, track) => Math.max(max, track.disc), 1)
    const seenExtra = new Set<string>()
    const bonus: AlbumTrack[] = []
    for (const recordingId of shown.editionRecordings) {
      if (canonicalIds.has(recordingId) || seenExtra.has(recordingId)) continue
      seenExtra.add(recordingId)
      bonus.push({ recordingId, disc: maxDisc, position: null, discTitle: null })
    }
    tracksByAlbum.set(albumId, bonus.length ? [...canonical, ...bonus] : canonical)
  }

  const readyIds = liveIds.filter((id) => summaryById.has(id) && extraById.has(id) && shownByAlbum.has(id))
  const refs: { id: string; albumId: string }[] = []
  const ranges: { albumId: string; start: number; count: number }[] = []
  for (const albumId of readyIds) {
    const list = tracksByAlbum.get(albumId) ?? []
    ranges.push({ albumId, start: refs.length, count: list.length })
    for (const track of list) refs.push({ id: track.recordingId, albumId })
  }
  const allSummaries = await alignedTrackSummaries(userId, refs)
  const cleaned = await cleanTrackLists(userId, ranges.map(({ albumId, start, count }) => ({
    albumId,
    tracks: allSummaries.slice(start, start + count),
  })))

  const detailById = new Map<string, AlbumDetail>()
  for (const [albumIndex, { albumId }] of ranges.entries()) {
    const summary = summaryById.get(albumId)!
    const details = extraById.get(albumId)!
    const shown = shownByAlbum.get(albumId)!
    const tracks = tracksByAlbum.get(albumId) ?? []
    const trackRows = cleaned[albumIndex]!
    const discs: AlbumDisc[] = []
    for (const [index, track] of tracks.entries()) {
      const row = trackRows[index]
      if (!row) continue
      let disc = discs.at(-1)
      if (disc?.disc !== track.disc) {
        disc = { disc: track.disc, title: null, tracks: [] }
        discs.push(disc)
      }
      disc.title ??= track.discTitle
      disc.tracks.push({ ...row, disc: track.disc, position: track.position })
    }
    const durationMs = discs.reduce((total, disc) => total + disc.tracks.reduce((sum, track) => sum + track.durationMs, 0), 0)
    detailById.set(albumId, {
      ...summary, ...details, wanted: wantlistEnabled && details.wanted, durationMs, discs,
      versions: [], moreBy: null, ownedVersions: shown.versions, versionId: shown.pickedId,
    })
  }
  return ids.flatMap((id) => detailById.get(id) ?? [])
}

async function albumPage(userId: string, id: string, { online, settled }: { online: boolean; settled: boolean }): Promise<AlbumDetail> {
  // Completing a stub may merge it into the album's existing row.
  const [albumId, viewer, hasProviders] = await Promise.all([
    resolveOrThrow('albums', id, 'album'),
    viewerFlags(userId),
    online ? hasActiveAcquisitionProvider() : Promise.resolve(false),
  ])
  const canAcquireFormats = online && viewer.mayAcquire && hasProviders
  const summaries = albumSummaries([albumId])
  // The sync reads no other versions: its rows leave them to the page's own request.
  const relatedPromise = online
    ? Promise.all([summaries, albumVersionRows(albumId)])
      .then(([[album], named]) => album ? relatedTo(album, named) : { versions: [], moreBy: null })
    : Promise.resolve({ versions: [] as AlbumSummary[], moreBy: null as AlbumDetail['moreBy'] })
  void relatedPromise.catch(() => {})
  // The edition whose songs the page lists: the viewer's pick, else the album's own.
  const [shown, [summary], { wantlistEnabled }] = await Promise.all([
    shownVersion(userId, albumId, { canAcquire: canAcquireFormats }),
    summaries,
    getServerSettings(),
  ])
  const [[extra], tracks, related] = await Promise.all([
    db.execute<{
      releaseDate: string | null; genres: string[]; description: string | null; label: string | null; liked: boolean; wanted: boolean
      library: 'collection' | 'saved' | null
    }>(sql`
      select coalesce(rl.release_date, a.release_date) as "releaseDate", a.genres, a.description, rl.label,
        exists (select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'album' and l.entity_id = a.id) as liked,
        exists (select 1 from wants w where w.user_id = ${userId} and w.entity_type = 'album' and w.entity_id = a.id and w.fulfilled_at is null) as wanted,
        -- A collection album is in the library of everyone the collection counts for; the
        -- heart (liked) shows the viewer's own save.
        case
          when ${viewer.libraryIncludesServerMusic} and exists (select 1 from media_files f where f.album_id = a.id and ${collectionFile('f')}) then 'collection'
          when exists (select 1 from likes li where li.user_id = ${userId} and li.entity_type = 'album' and li.entity_id = a.id) then 'saved'
        end as library
      from albums a left join releases rl on rl.id = coalesce(${shown.editionId}::uuid, ${canonicalRelease('a')})
      where a.id = ${albumId}`),
    albumTrackList(albumId, shown.editionId),
    relatedPromise,
  ])
  if (!summary || !extra) throw notFound('No such album', 'album_not_found')
  const details = extra
  const hasCompleteAtmos = shown.versions.some((version) => version.quality.tier === 'dolby_atmos'
    && version.trackCount > 0 && version.ownedTrackCount >= version.trackCount)
  // Its other versions are a tap away.
  if (online) void warmAlbums(related.versions.map((version) => version.id))

  const [dolbyAtmosAvailable, rawTrackRows] = await Promise.all([
    canAcquireFormats && !hasCompleteAtmos
      ? albumDolbyAtmosAvailable(tracks.map((track) => track.recordingId))
      : false,
    alignedTrackSummaries(userId, tracks.map((track) => ({ id: track.recordingId, albumId }))),
  ])
  // Clean versions stand in for explicit songs for a user who has explicit content off.
  const trackRows = await cleanTrackList(userId, rawTrackRows, albumId)
  // Resolve on-demand availability in the background so opening an album doesn't block on offer/miss queries.
  if (online) void queueAlbumResolve(trackRows.flatMap((track) => track?.availability === 'on_demand' ? [track.id] : []), albumId).catch(() => {})
  const discs: AlbumDisc[] = []
  for (const [index, track] of tracks.entries()) {
    const summary = trackRows[index]
    if (!summary) continue
    let disc = discs.at(-1)
    if (disc?.disc !== track.disc) {
      disc = { disc: track.disc, title: null, tracks: [] }
      discs.push(disc)
    }
    disc.title ??= track.discTitle
    // A recording can appear twice on one release; each row keeps its own place.
    disc.tracks.push({ ...summary, disc: track.disc, position: track.position })
  }
  const durationMs = discs.reduce((total, disc) => total + disc.tracks.reduce((sum, track) => sum + track.durationMs, 0), 0)
  // A switched-off wantlist keeps its rows but marks nothing as wanted.
  return {
    ...summary, ...details, wanted: wantlistEnabled && details.wanted, durationMs, discs, ...related,
    ownedVersions: shown.versions, versionId: shown.pickedId,
    ...(dolbyAtmosAvailable ? { dolbyAtmosAvailable } : {}),
    ...(canAcquireFormats ? { canAcquireFormats } : {}),
    ...(settled ? {} : { detailPending: true as const }),
  }
}

/** Headings of the artist page's sections, for clients that do not know a key. */
const sectionTitles: Record<ArtistSectionKey, string> = {
  album: 'Albums', mixtape: 'Mixtapes', ep: 'EPs', single: 'Singles', live: 'Live albums', compilation: 'Compilations',
  soundtrack: 'Soundtracks', other: 'Other releases', appears_on: 'Appears on',
}

/** The artist page's sections of a discography: the first `ARTIST_SECTION_PREVIEW` releases of each, and how many it has. */
async function artistSections(rows: readonly DiscographyRow[], section: (row: DiscographyRow) => ArtistSectionKey): Promise<ArtistSection[]> {
  const bySection = new Map<ArtistSectionKey, DiscographyRow[]>()
  for (const row of rows) {
    const key = section(row)
    const list = bySection.get(key)
    if (list) list.push(row)
    else bySection.set(key, [row])
  }
  const keys = ARTIST_SECTION_KEYS.filter((key) => bySection.has(key))
  const previewed = new Set(keys.flatMap((key) => bySection.get(key)!.slice(0, ARTIST_SECTION_PREVIEW).map((row) => row.id)))
  const summaries = await albumSummaries(rows.filter((row) => previewed.has(row.id)).map((row) => row.id))
  const byId = new Map(summaries.map((album) => [album.id, album]))
  return keys.map((key) => ({
    key,
    title: sectionTitles[key],
    total: bySection.get(key)!.length,
    items: bySection.get(key)!.slice(0, ARTIST_SECTION_PREVIEW).flatMap((row) => byId.get(row.id) ?? []),
  }))
}

const VARIOUS_ARTISTS_MBID = '89ad4ac3-39f7-470e-963a-56509c546377'
const albumSummaryTypes = new Set<AlbumSummary['type']>(['album', 'ep', 'single', 'compilation', 'live', 'soundtrack', 'other'])
/**
 * Maximum raw led releases read per section bucket for album-page `relatedTo`: leaves
 * headroom past `ARTIST_SECTION_PREVIEW` (12) for duplicate-title deduping in `standingRows`
 * without shipping or checking ownership on a prolific artist's entire discography.
 */
const RELATED_BUCKET_LIMIT = ARTIST_SECTION_PREVIEW * 4

function albumStub(row: VersionStub, artistName = ''): AlbumSummary {
  return {
    id: row.id,
    mbid: null,
    title: row.title,
    artistCredit: artistName,
    artists: [],
    year: row.year,
    type: albumSummaryTypes.has(row.type as AlbumSummary['type']) ? row.type as AlbumSummary['type'] : 'other',
    artwork: null,
    availability: 'none',
    trackCount: 0,
    ownedTrackCount: 0,
  }
}

/**
 * Bounded preview of the releases an artist leads (skipping `appears_on`, track feature joins,
 * non-soundtrack `soleCredit` probes, and per-row `media_files` ownership probes except for
 * rows that actually collide in `standingRows`), for album-page "More by" and related-version
 * selection.
 */
async function ledDiscography(artistId: string, mbid: string | null): Promise<{ rows: DiscographyRow[]; section: (row: DiscographyRow) => ArtistSectionKey }> {
  const rawRows = await db.execute<Omit<DiscographyRow, 'owned' | 'led'>>(sql`
    with led_albums as (
      select a.id, a.title, g.title as "releaseTitle", a.edition_of_id as "editionOfId",
        a.type, a.type_guessed as "typeGuessed", a.secondary_types as "secondaryTypes",
        a.mbid is not null as "hasMbid", a.detail_level as "detailLevel", a.year,
        a.artwork_asset_id is not null as "hasArtwork", a.release_date, a.title_key,
        case
          when a.type = 'album' and exists (
            select 1 from unnest(a.secondary_types) st where lower(st) = 'mixtape/street'
          ) then 'mixtape'
          when a.type in ('album', 'ep', 'single', 'live', 'compilation', 'soundtrack') then a.type
          else 'other'
        end as bucket
      from albums a
      left join albums g on g.id = a.edition_of_id
      where a.merged_into_id is null
        and a.id in (
          select aa.album_id from album_artists aa where aa.artist_id = ${artistId} and aa.position = 0
          union select led.id from albums led where led.primary_artist_id = ${artistId}
        )
    ),
    ranked as (
      select *,
        row_number() over (
          partition by bucket
          order by coalesce(release_date, year::text) desc nulls last, year desc nulls last, title_key, id
        ) as rn
      from led_albums
    ),
    selected as (
      select id from ranked where rn <= ${RELATED_BUCKET_LIMIT}
      union
      select "editionOfId" as id from ranked where rn <= ${RELATED_BUCKET_LIMIT} and "editionOfId" is not null
    )
    select r.id, r.title, r."releaseTitle", r.type, r."typeGuessed", r."secondaryTypes",
      r."hasMbid", r."detailLevel", r.year, r."hasArtwork",
      (r.type = 'soundtrack'
        and not exists (select 1 from unnest(r."secondaryTypes") st where lower(st) <> 'soundtrack')
        and not exists (select 1 from album_artists other where other.album_id = r.id and other.artist_id <> ${artistId})
      ) as "soleCredit"
    from ranked r
    where r.id in (select id from selected)
    order by coalesce(r.release_date, r.year::text) desc nulls last, r.year desc nulls last, r.title_key, r.id`)

  const fromMusicBrainz = Boolean(mbid)
  const dedupeKey = (row: Pick<DiscographyRow, 'id' | 'title' | 'releaseTitle' | 'type' | 'typeGuessed'>) =>
    `${releaseKey(row.releaseTitle ?? row.title) || row.id}|${row.typeGuessed ? '?' : releaseFamily(row.type)}`
  const counts = new Map<string, number>()
  for (const row of rawRows) {
    const key = dedupeKey(row)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const needsOwnedIds = rawRows
    .filter((row) => (counts.get(dedupeKey(row)) ?? 0) > 1 || (fromMusicBrainz && row.typeGuessed && !row.hasMbid))
    .map((row) => row.id)
  const ownedIds = needsOwnedIds.length > 0
    ? new Set((await db.execute<{ id: string }>(sql`
        select distinct f.album_id as id from media_files f
        where f.album_id = any(${uuidArray(needsOwnedIds)}) and (f.missing_since is null or f.remote)`)).map((row) => row.id))
    : new Set<string>()
  const rows: DiscographyRow[] = rawRows.map((row) => ({
    ...row,
    releaseTitle: row.releaseTitle ?? undefined,
    owned: ownedIds.has(row.id),
    led: true,
  }))
  const standing = standingRows(rows, { fromMusicBrainz })
  return { rows: standing, section: sectionOf(standing, { placeholder: Boolean(mbid && specialPurposeArtists.has(mbid)) }) }
}

/**
 * What an album page shows after its songs (client-core's `relatedAlbums`): its other versions,
 * and more by its lead artist, from that artist's bounded led releases only, hydrating summaries
 * once for the small candidate set actually returned.
 */
async function relatedTo(album: AlbumSummary, named: VersionStub[]): Promise<Pick<AlbumDetail, 'versions' | 'moreBy'>> {
  const lead = album.artists[0]
  if (!lead) return { versions: named.length ? await albumSummaries(named.map((row) => row.id)) : [], moreBy: null }
  const [artist] = await db.execute<{ name: string; mbid: string | null }>(sql`select name, mbid::text as mbid from artists where id = ${lead.id}`)
  if (!artist) return { versions: named.length ? await albumSummaries(named.map((row) => row.id)) : [], moreBy: null }
  if (artist.mbid === VARIOUS_ARTISTS_MBID) {
    const otherIds = named.filter((other) => other.id !== album.id).map((other) => other.id)
    return { versions: otherIds.length ? await albumSummaries(otherIds) : [], moreBy: null }
  }
  const { rows, section } = await ledDiscography(lead.id, artist.mbid)
  const bySection = new Map<ArtistSectionKey, DiscographyRow[]>()
  for (const row of rows) {
    const key = section(row)
    const list = bySection.get(key)
    if (list) list.push(row)
    else bySection.set(key, [row])
  }
  const sections: ArtistSection[] = ARTIST_SECTION_KEYS
    .filter((key) => bySection.has(key))
    .map((key) => ({
      key,
      title: sectionTitles[key],
      total: bySection.get(key)!.length,
      items: bySection.get(key)!.slice(0, ARTIST_SECTION_PREVIEW).map((row) => albumStub(row, artist.name)),
    }))
  const { versions: pickedVersions, more: pickedMore } = relatedAlbums(
    { ...album, versions: named.map((row) => albumStub(row)) },
    { mbid: artist.mbid, sections },
  )
  const neededIds = [...new Set([
    ...pickedVersions.map((other) => other.id),
    ...pickedMore.map((other) => other.id),
  ])]
  const hydrated = neededIds.length ? await albumSummaries(neededIds) : []
  const byId = new Map(hydrated.map((other) => [other.id, other] as const))
  const versions = pickedVersions.flatMap((other) => byId.get(other.id) ?? [])
  const more = pickedMore.flatMap((other) => byId.get(other.id) ?? [])
  return { versions, moreBy: more.length ? { artist: { id: lead.id, name: artist.name }, albums: more } : null }
}

const hasSecondary = (row: DiscographyRow, type: string) => row.secondaryTypes.some((one) => one.toLowerCase() === type)

/**
 * A soundtrack that is a studio album of the artist alone: no secondary type but
 * Soundtrack (not a compilation, remix or live record of a film's music) and no other
 * artist credited (not The Lion King for Elton John, shared with Tim Rice and Hans Zimmer).
 */
const studioSoundtrack = (row: DiscographyRow) =>
  row.type === 'soundtrack' && row.soleCredit && row.secondaryTypes.every((one) => one.toLowerCase() === 'soundtrack')

/**
 * The section each release of the page is listed under: its type's, with these exceptions.
 * Releases of others are "Appears on". Mixtapes (MusicBrainz's "Mixtape/Street") are
 * albums by type but listed apart, as stores do. A studio soundtrack of the artist alone
 * (`studioSoundtrack`) is listed under Albums when the artist's albums outnumber such
 * soundtracks: The Beatles' Help! and Yellow Submarine are among their albums, Hans
 * Zimmer's scores are his soundtracks. Never for a placeholder artist (Various Artists): its
 * releases credit it alone only because MusicBrainz has no one to name, so its soundtracks
 * (GTA, Cyberpunk 2077, Sing) are soundtracks. Every other soundtrack is under Soundtracks. A
 * single or EP from a film is typed single or EP to begin with (`musicbrainz.albumType`).
 */
export function sectionOf(rows: readonly DiscographyRow[], { placeholder = false }: { placeholder?: boolean } = {}): (row: DiscographyRow) => ArtistSectionKey {
  const led = rows.filter((row) => row.led)
  const studio = led.filter(studioSoundtrack).length
  const albums = led.filter((row) => row.type === 'album').length
  const studioSoundtracksAreAlbums = !placeholder && studio > 0 && studio < albums
  return (row) => {
    if (!row.led) return 'appears_on'
    if (row.type === 'album' && hasSecondary(row, 'mixtape/street')) return 'mixtape'
    if (studioSoundtracksAreAlbums && studioSoundtrack(row)) return 'album'
    return (ARTIST_SECTION_KEYS as readonly string[]).includes(row.type) ? row.type as ArtistSectionKey : 'other'
  }
}

/**
 * An artist's discography as the page lists it: the releases the artist leads (primary
 * artist or first credit) and those of others that credit it, on the release or on a track
 * of one of its editions ("Appears on"), newest first, each release once (`standingRows`),
 * with the section of each.
 */
export async function discography(artistId: string, knownMbid?: string | null): Promise<{ rows: DiscographyRow[]; section: (row: DiscographyRow) => ArtistSectionKey }> {
  const mbid = knownMbid !== undefined
    ? knownMbid
    : (await db.execute<{ mbid: string | null }>(sql`select mbid::text as mbid from artists where id = ${artistId}`))[0]?.mbid ?? null
  const rows = await db.execute<DiscographyRow>(sql`
    select a.id, a.title, g.title as "releaseTitle",
      a.type, a.type_guessed as "typeGuessed", a.secondary_types as "secondaryTypes", a.mbid is not null as "hasMbid",
      a.detail_level as "detailLevel", a.year, a.artwork_asset_id is not null as "hasArtwork",
      exists (select 1 from media_files f where f.album_id = a.id and (f.missing_since is null or f.remote)) as owned,
      a.primary_artist_id = ${artistId} or exists (
        select 1 from album_artists lead where lead.album_id = a.id and lead.position = 0 and lead.artist_id = ${artistId}) as led,
      (a.type = 'soundtrack' and not exists (select 1 from album_artists other where other.album_id = a.id and other.artist_id <> ${artistId})) as "soleCredit"
    from albums a
    left join albums g on g.id = a.edition_of_id
    where a.merged_into_id is null
      -- Credited, or led without credit rows (the summary then credits the primary artist),
      -- or featured on a track of one of its editions.
      and a.id in (
        select aa.album_id from album_artists aa where aa.artist_id = ${artistId}
        union select led.id from albums led where led.primary_artist_id = ${artistId}
        union select rl.album_id from recording_artists ra
          join release_tracks rt on rt.recording_id = ra.recording_id
          join releases rl on rl.id = rt.release_id
          where ra.artist_id = ${artistId}
      )
    -- Many rows know only a year (catalog stubs, tags with a year). A full date and a
    -- bare year compare as text, so '2020' still sorts above '2001-05-01'.
    order by coalesce(a.release_date, a.year::text) desc nulls last, a.year desc nulls last, a.title_key, a.id`)
  const standing = standingRows(rows, { fromMusicBrainz: Boolean(mbid) })
  return { rows: standing, section: sectionOf(standing, { placeholder: Boolean(mbid && specialPurposeArtists.has(mbid)) }) }
}

/**
 * The artist page: profile, the release sections (the first `ARTIST_SECTION_PREVIEW` of
 * each, with counts; `artistReleases` pages the rest), top tracks, and similar artists
 * from the radio module, which also says whether an artist radio would start. Fetches
 * missing detail first.
 *
 * Top tracks are the artist's stored list (`artist_top_tracks`) in its order; an artist
 * without one (music only in the library) ranks its tracks by completed plays on this
 * server, then popularity. MusicBrainz's placeholders (Various Artists) have none, no
 * radio, no similar artists and no profile beyond the name: they stand for no one in particular.
 */
const SIMILAR_INTERACTIVE_MS = 800

function boundedSimilarArtists(artistId: string, userId: string): Promise<ArtistDetail['similar']> {
  const work = similarArtists(artistId, { limit: SIMILAR })
    .then((found) => artistSummaries(found.map((row) => row.artistId), userId))
    .catch((): ArtistDetail['similar'] => [])
  // Keep tests deterministic; in production bound external Deezer/ListenBrainz calls so
  // opening an artist page never stalls 15–60s while letting `work` finish warming caches.
  if (getConfig().NODE_ENV === 'test') return work
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve([]), SIMILAR_INTERACTIVE_MS)
    timer.unref()
    void work.then((result) => {
      clearTimeout(timer)
      resolve(result)
    })
  })
}

export async function artistDetail(userId: string, id: string, options: DetailOptions = {}): Promise<ArtistDetail> {
  const settled = await ensureArtistDetail(await resolveOrThrow('artists', id, 'artist'), options)
  const artistId = await resolveOrThrow('artists', id, 'artist')
  const [artist] = await db.execute<{ mbid: string | null }>(sql`select mbid::text as mbid from artists where id = ${artistId}`)
  const placeholder = Boolean(artist?.mbid && specialPurposeArtists.has(artist.mbid))
  const [[summary], [profile], { rows, section }, top, similar, composed] = await Promise.all([
    artistSummaries([artistId], userId),
    db.execute<{ sortName: string | null; disambiguation: string | null; bio: string | null; bioUrl: string | null; genres: string[]; liked: boolean }>(sql`
      select a.sort_name as "sortName", a.disambiguation, a.bio, a.bio_url as "bioUrl", a.genres,
        exists (select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'artist' and l.entity_id = a.id) as liked
      from artists a where a.id = ${artistId}`),
    discography(artistId, artist?.mbid ?? null),
    placeholder ? [] : topTrackIds(artistId),
    placeholder ? [] : boundedSimilarArtists(artistId, userId),
    placeholder ? [] : composedOrProducedIds(artistId),
  ])
  if (!summary || !profile) throw notFound('No such artist', 'artist_not_found')
  // Nor a bio, genres or disambiguation: MusicBrainz's is a note to its editors ("add
  // compilations to this artist") and Wikipedia's article is about compilation albums.
  if (placeholder) Object.assign(profile, { disambiguation: null, bio: null, bioUrl: null, genres: [] })

  const [sections, topTracks, composedOrProduced] = await Promise.all([
    artistSections(rows, section),
    trackSummaries(userId, top.map((trackId) => ({ id: trackId }))),
    trackSummaries(userId, composed.map((id) => ({ id }))),
  ])
  // What the page shows is a tap away: its releases (an album page's "More by" is this page
  // too) and its similar artists' lead albums; the first section and the leads go first.
  const ids = (list: readonly ArtistSection[]) => list.flatMap((one) => one.items.map((album) => album.id))
  void similarLeadAlbums(similar.map((artist) => artist.id))
    .then((leads) => warmAlbums([...ids(sections.slice(0, 1)), ...leads, ...ids(sections.slice(1))]))
    .catch(() => {})
  const led = rows.filter((row) => row.led)
  return {
    ...summary,
    ...profile,
    topTracks,
    ...(composedOrProduced.length ? { composedOrProduced } : {}),
    sections,
    releaseCount: led.length,
    ownedReleaseCount: led.filter((row) => row.owned).length,
    similar,
    ...(settled ? {} : { detailPending: true as const }),
  }
}

/**
 * Each artist's lead album: the newest album (by type) it leads, which its page lists first
 * under Albums. In the artists' order; an artist with none is left out.
 */
async function similarLeadAlbums(artistIds: readonly string[]): Promise<string[]> {
  if (artistIds.length === 0) return []
  const rows = await db.execute<{ id: string; artistId: string }>(sql`
    select distinct on (a.primary_artist_id) a.id, a.primary_artist_id as "artistId" from albums a
    where a.primary_artist_id = any(${uuidArray([...artistIds])}) and a.merged_into_id is null and a.edition_of_id is null and a.type = 'album'
    order by a.primary_artist_id, coalesce(a.release_date, a.year::text) desc nulls last, a.id`)
  const byArtist = new Map(rows.map((row) => [row.artistId, row.id]))
  return artistIds.flatMap((artistId) => byArtist.get(artistId) ?? [])
}

async function composedOrProducedIds(artistId: string): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    with contributions as (
      select rc.recording_id, rc.role from recording_credits rc
      where rc.artist_id = ${artistId} and rc.recording_id is not null
      union all
      select f.recording_id, rc.role from recording_credits rc
      join media_files f on f.id = rc.file_id
      where rc.artist_id = ${artistId} and f.recording_id is not null and (f.missing_since is null or f.remote)
    )
    select r.id from recordings r
    join (
      select recording_id from contributions group by recording_id
      having bool_or(role in ('composer', 'producer')) and not bool_or(role in ('performer', 'ensemble'))
    ) c on c.recording_id = r.id
    where r.merged_into_id is null and r.primary_artist_id is distinct from ${artistId}
      and not exists (select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id = ${artistId})
    order by exists (select 1 from media_files f where f.recording_id = r.id and (f.missing_since is null or f.remote)) desc,
      r.title_key, r.id
    limit ${ARTIST_SECTION_PREVIEW}`)
  return rows.map(({ id }) => id)
}

/** A cursor into one section of an artist page: the id of the last release listed. */
const ReleasesCursor = z.object({ s: z.string(), id: z.uuid() })

function invalidCursor() {
  return badRequest('The cursor is not valid for this list', 'invalid_cursor')
}

/**
 * One section of an artist page, paged ("See all"): `limit` releases newest first, in the
 * page's order. The cursor names the last release listed, so a page continues after it
 * however many releases the discography gained meanwhile; one merged away since is
 * followed to the row it became. Does not fetch detail: the artist page did.
 */
export async function artistReleases(id: string, query: ArtistReleasesQuery): Promise<AlbumPage> {
  const artistId = await resolveOrThrow('artists', id, 'artist')
  const { rows, section } = await discography(artistId)
  const listed = rows.filter((row) => section(row) === query.section)
  let start = 0
  if (query.cursor) {
    let cursor: z.infer<typeof ReleasesCursor>
    try {
      cursor = ReleasesCursor.parse(JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8')))
    } catch {
      throw invalidCursor()
    }
    if (cursor.s !== query.section) throw invalidCursor()
    const last = await resolveOne('albums', cursor.id)
    const index = listed.findIndex((row) => row.id === last)
    // A release that left the section (retyped, merged elsewhere) ends the list rather than restarting it.
    start = index === -1 ? listed.length : index + 1
  }
  const slice = listed.slice(start, start + query.limit)
  const items = await albumSummaries(slice.map((row) => row.id))
  const more = start + query.limit < listed.length
  const nextCursor = more ? Buffer.from(JSON.stringify({ s: query.section, id: slice.at(-1)!.id })).toString('base64url') : null
  return { items, nextCursor }
}

/** One track, in the given album's context when there is one. */
export async function trackDetail(userId: string, id: string, albumId?: string): Promise<TrackSummary> {
  const [track] = await trackSummaries(userId, [{ id, albumId }])
  if (!track) throw notFound('No such track', 'track_not_found')
  return track
}

type StoredLyrics = Omit<Lyrics, 'lines' | 'pending'>

/**
 * Stored lyrics, looked up first when the track has none yet: null when there are none, or
 * `pending` when the lookup is still running once the budget (or the client's `wait`) is spent.
 */
async function lookedUpLyrics(recordingId: string, options: DetailOptions = {}): Promise<StoredLyrics | null | 'pending'> {
  const settled = await ensureLyrics(recordingId, options)
  const [row] = await db.execute<StoredLyrics & { known: boolean }>(sql`
    select recording_id as "trackId", synced, plain, translation, romanized, instrumental, source,
      synced is not null or plain is not null or instrumental as known
    from lyrics where recording_id = ${recordingId}`)
  if (row?.known) {
    const { known: _known, ...lyrics } = row
    return lyrics
  }
  // A run that has not ended has not found nothing yet; only a row written for an earlier
  // lookup (a `none` marker being checked again) is an answer of its own.
  return settled || row ? null : 'pending'
}

/** Stored lyrics, looked up first when the track has none yet (Subsonic). 404 `lyrics_not_found` when there are none, or not yet. */
export async function storedTrackLyrics(id: string): Promise<StoredLyrics> {
  const lyrics = await lookedUpLyrics(await resolveOrThrow('recordings', id, 'track'))
  if (!lyrics || lyrics === 'pending') throw notFound('No lyrics for this track', 'lyrics_not_found')
  return lyrics
}

/**
 * A track's lyrics, `pending` while they are still being looked up (`Lyrics.pending`); with
 * `waitMs` it holds on the lookup (`ensureLyrics`). 404 `lyrics_not_found` when there are none.
 */
export async function trackLyrics(id: string, options: DetailOptions = {}): Promise<Lyrics> {
  const recordingId = await resolveOrThrow('recordings', id, 'track')
  const lyrics = await lookedUpLyrics(recordingId, options)
  if (lyrics === 'pending') {
    return { trackId: recordingId, synced: null, plain: null, instrumental: false, source: 'lrclib', lines: [], pending: true }
  }
  if (!lyrics) throw notFound('No lyrics for this track', 'lyrics_not_found')
  return servedLyrics(lyrics)
}
