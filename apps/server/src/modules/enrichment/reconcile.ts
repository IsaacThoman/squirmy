/**
 * One row per release on an artist's page. Album rows for one release arrive from several
 * places that cannot always see each other: search stubs from Deezer (sometimes credited
 * to a second row of the same artist, merged later), stubs made from a track's album
 * reference (no type), rows built from a delivered file's tags, and the MusicBrainz
 * discography. Each writer adopts what it can see; this pass catches what they missed
 * (a stub written while the discography ran, an artist merged after it, a store's type
 * that disagrees with MusicBrainz's).
 *
 * Within one artist (primary artist), rows whose titles share a `labelFreeKey` are one
 * edition of one release; titles that differ by edition words ("(Deluxe Edition)", "3am
 * Edition") are distinct editions and never merge. "Anchors" are rows with an MBID or
 * files, and edition rows (`edition_of_id`); "loose" rows have none of those. A loose row
 * merges into the anchor that fits it, else into the best loose row of the same release.
 * Anchors are never merged here: two MusicBrainz groups stay two rows (the artist page
 * shows one of them, `catalog/pages.ts`). Merges leave redirects and move files, editions,
 * likes, library saves, playlist items, plays and wants (`matching/merge.ts`), so nothing
 * that pointed at a loose row breaks. Running it again changes nothing.
 */
import { albumTitleKey } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db, type Transaction } from '../../database/client.js'
import { enqueueMany } from '../../jobs/index.js'
import { getServerSettings } from '../../lib/settings.js'
import { matchKey } from '../../lib/text.js'
import { lockUpserts } from '../matching/apply.js'
import { lockCatalog } from '../library/cleanup.js'
import { mergeAlbum, mergeArtist } from '../matching/merge.js'
import { labelFreeKey, releaseKey } from '../search/keys.js'
import { changed } from './rows.js'
import { warn } from './runner.js'

export type ReleaseRow = {
  id: string
  title: string
  type: string
  typeGuessed: boolean
  mbid: string | null
  year: number | null
  detailLevel: number
  hasFiles: boolean
  hasArtwork: boolean
  /** A store album kept as one edition of a release group (`albums.edition_of_id`). */
  isEdition?: boolean
  /** Whether the artist being reconciled is the album's primary artist (false for credited MB anchors). */
  led?: boolean
}

export type TrackedReleaseRow = ReleaseRow & {
  trackCount: number
  recordingIds: string[]
}

export type OverlapRow = {
  id: string
  title: string
  type: string
  typeGuessed: boolean
  mbid: string | null
  year: number | null
  releaseDate: string | null
  hasFiles: boolean
  hasDeezerId: boolean
  isEdition: boolean
  /** Already tried MusicBrainz bridging recently (`fetched_at` within the retry window). */
  recentlyChecked: boolean
  led?: boolean
}

/** Store and MusicBrainz types of one release often disagree within these families (Deezer's "ep" is MusicBrainz's "single"). */
const family = (type: string) => (type === 'single' || type === 'ep' ? 'short' : 'long')

/** Years more than this apart are different releases, whatever their titles. */
const yearSlack = 1
const yearsAgree = (a: Pick<ReleaseRow, 'year'>, b: Pick<ReleaseRow, 'year'>) => a.year === null || b.year === null || Math.abs(a.year - b.year) <= yearSlack

/**
 * The anchor a loose row is the same release as, or null when none or several fit equally.
 * A guessed type fits any anchor; a stated type fits its own type, else its family. Led
 * anchors win over `appears_on` anchors (`led === false`).
 */
function anchorFor(loose: ReleaseRow, anchors: readonly ReleaseRow[]): ReleaseRow | null {
  const pick = (pool: readonly ReleaseRow[]): ReleaseRow | null => {
    const fitting = pool.filter((anchor) => yearsAgree(loose, anchor))
    const tiers = [
      fitting.filter((anchor) => anchor.type === loose.type),
      fitting.filter((anchor) => family(anchor.type) === family(loose.type)),
      loose.typeGuessed || fitting.every((anchor) => anchor.typeGuessed) ? fitting : [],
    ]
    for (const tier of tiers) {
      if (tier.length === 0) continue
      // Two MusicBrainz groups of one title and type ("Violence" twice): either is the
      // release, so the loose row joins the one the page shows (`catalog/pages.ts`).
      return [...tier].sort(compareRows)[0]!
    }
    return null
  }
  return pick(anchors.filter((anchor) => anchor.led !== false)) ?? pick(anchors.filter((anchor) => anchor.led === false))
}

/** Which of two rows of one release should stand for it: files, an MBID, a stated type, detail, artwork, the earlier year, then age. */
function compareRows(a: ReleaseRow, b: ReleaseRow): number {
  const score = (row: ReleaseRow) => [row.hasFiles ? 0 : 1, row.mbid ? 0 : 1, row.typeGuessed ? 1 : 0, -row.detailLevel, row.hasArtwork ? 0 : 1, row.year ?? 9999]
  const left = score(a)
  const right = score(b)
  for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return left[index]! - right[index]!
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Plans the merges for one artist's rows: [loser, winner] pairs, winners never losers. */
export function planReleaseMerges(rows: readonly ReleaseRow[]): [from: ReleaseRow, into: ReleaseRow][] {
  const groups = new Map<string, ReleaseRow[]>()
  for (const row of rows) {
    // The same edition only: "Miss Anthropocene (Deluxe Edition)" is another edition of
    // "Miss Anthropocene", whose songs its page must keep (the artist page lists the two
    // once, `catalog/pages.ts`).
    const key = labelFreeKey(row.title)
    if (!key) continue
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  const merges: [ReleaseRow, ReleaseRow][] = []
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const anchored = (row: ReleaseRow) => Boolean(row.mbid || row.hasFiles || row.isEdition)
    const anchors = group.filter(anchored)
    const loose = group.filter((row) => row.led !== false && !anchored(row))
    const left: ReleaseRow[] = []
    for (const row of loose) {
      const into = anchorFor(row, anchors)
      if (into) merges.push([row, into])
      else left.push(row)
    }
    // Stubs of one release that no anchor took: the best one stands for the others it fits.
    const sorted = left.sort(compareRows)
    const kept: ReleaseRow[] = []
    for (const row of sorted) {
      const into = kept.find((one) => yearsAgree(one, row)
        && (one.type === row.type || one.typeGuessed || row.typeGuessed || family(one.type) === family(row.type)))
      if (into) merges.push([row, into])
      else kept.push(row)
    }
  }
  return merges
}

const wordPrefixMatch = (a: string, b: string) => {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  return shorter.length > 0 && longer.startsWith(`${shorter} `)
}

function titlesShareBase(a: string, b: string): boolean {
  const keyA = albumTitleKey(a)
  const keyB = albumTitleKey(b)
  if (keyA && keyA === keyB) return true
  return wordPrefixMatch(matchKey(a), matchKey(b))
}

/**
 * Plans zero-network reconciliations for hydrated loose stubs against MusicBrainz anchors
 * using shared recordings (`deezerRecordingRow` already reuses recordings by ISRC):
 * - exact same recording set and track count (same family, years agree) -> merge into the MB row;
 * - strict superset of an MB album's recordings (same family, non-compilation, years agree or
 *   shared base title, unique MB anchor) -> attach `edition_of_id` to the MB row.
 */
export function planRecordingReconciliations(rows: readonly TrackedReleaseRow[]): {
  merges: [from: TrackedReleaseRow, into: TrackedReleaseRow][]
  editions: [edition: TrackedReleaseRow, parent: TrackedReleaseRow][]
} {
  const anchors = rows.filter((row) => Boolean(row.mbid) && !row.isEdition && row.recordingIds.length > 0)
  if (anchors.length === 0) return { merges: [], editions: [] }
  const anchorSets = new Map(anchors.map((row) => [row.id, new Set(row.recordingIds)]))
  const loose = rows.filter((row) => row.led !== false && !row.mbid && !row.hasFiles && !row.isEdition && row.recordingIds.length > 0)
  const merges: [TrackedReleaseRow, TrackedReleaseRow][] = []
  const editions: [TrackedReleaseRow, TrackedReleaseRow][] = []

  const pickAnchor = (candidates: TrackedReleaseRow[]) => {
    const led = candidates.filter((row) => row.led !== false)
    const pool = led.length > 0 ? led : candidates
    return [...pool].sort(compareRows)[0] ?? null
  }

  for (const row of loose) {
    const rowSet = new Set(row.recordingIds)
    const compatible = anchors.filter((anchor) => row.typeGuessed || anchor.typeGuessed || family(row.type) === family(anchor.type))
    const exact = compatible.filter((anchor) => {
      if (!yearsAgree(row, anchor) || anchor.trackCount !== row.trackCount) return false
      const set = anchorSets.get(anchor.id)!
      return set.size === rowSet.size && row.recordingIds.every((id) => set.has(id))
    })
    const exactMatch = pickAnchor(exact)
    if (exactMatch) {
      merges.push([row, exactMatch])
      continue
    }
    if (row.type === 'compilation') continue
    const supersets = compatible.filter((anchor) => {
      const set = anchorSets.get(anchor.id)!
      if (set.size < 2 || rowSet.size <= set.size) return false
      if (!yearsAgree(row, anchor) && !titlesShareBase(row.title, anchor.title)) return false
      return anchor.recordingIds.every((id) => rowSet.has(id))
    })
    const ledSupersets = supersets.filter((anchor) => anchor.led !== false)
    const pool = ledSupersets.length > 0 ? ledSupersets : supersets
    if (pool.length === 1) editions.push([row, pool[0]!])
  }
  return { merges, editions }
}

const editionHintWord = /\b(deluxe|edition|version|expanded|anniversary|anthology|complete|extended|reissue|remaster(?:ed)?|bonus|special)\b/i
const maxSuspectedPerArtist = 10
const suspectedRepairBatch = 50

/**
 * Un-bridged Deezer stubs on an artist that has MusicBrainz release groups and that look
 * like duplicates or named editions of an existing group: same `albumTitleKey` (any trailing
 * parenthetical/edition suffix), same `releaseKey` across a compatible type family, or a
 * word-prefix title with the exact same release date or an edition keyword.
 */
export function suspectedDuplicateStubs(rows: readonly OverlapRow[]): string[] {
  const anchors = rows.filter((row) => Boolean(row.mbid) && !row.isEdition)
  if (anchors.length === 0) return []
  const loose = rows.filter((row) => row.led !== false && !row.mbid && !row.hasFiles && !row.isEdition && row.hasDeezerId && !row.recentlyChecked)
  const overlaps = (stub: OverlapRow, anchor: OverlapRow): boolean => {
    if (!stub.typeGuessed && !anchor.typeGuessed && family(stub.type) !== family(anchor.type)) return false
    const stubTitle = albumTitleKey(stub.title)
    const anchorTitle = albumTitleKey(anchor.title)
    if (stubTitle && stubTitle === anchorTitle) return true
    const stubRelease = releaseKey(stub.title)
    const anchorRelease = releaseKey(anchor.title)
    if (stubRelease && stubRelease === anchorRelease && yearsAgree(stub, anchor)) return true
    const sameDate = Boolean(stub.releaseDate && stub.releaseDate.length === 10 && stub.releaseDate === anchor.releaseDate)
    return wordPrefixMatch(matchKey(stub.title), matchKey(anchor.title)) && (sameDate || editionHintWord.test(stub.title))
  }
  return loose.filter((stub) => anchors.some((anchor) => overlaps(stub, anchor))).slice(0, maxSuspectedPerArtist).map((row) => row.id)
}

async function artistRows(tx: Transaction, artistId: string): Promise<ReleaseRow[]> {
  return tx.execute<ReleaseRow>(sql`
    select a.id, a.title, a.type, a.type_guessed as "typeGuessed", a.mbid, a.year, a.detail_level as "detailLevel",
      exists (select 1 from media_files f where f.album_id = a.id) as "hasFiles",
      a.artwork_asset_id is not null as "hasArtwork", a.edition_of_id is not null as "isEdition",
      (a.primary_artist_id = ${artistId}) as led
    from albums a
    where a.merged_into_id is null
      and (a.primary_artist_id = ${artistId}
        or (a.mbid is not null and exists (select 1 from album_artists aa where aa.album_id = a.id and aa.artist_id = ${artistId})))`)
}

async function trackedArtistRows(tx: Transaction, artistId: string): Promise<TrackedReleaseRow[]> {
  return tx.execute<TrackedReleaseRow>(sql`
    select a.id, a.title, a.type, a.type_guessed as "typeGuessed", a.mbid, a.year, a.detail_level as "detailLevel",
      exists (select 1 from media_files f where f.album_id = a.id) as "hasFiles",
      a.artwork_asset_id is not null as "hasArtwork", a.edition_of_id is not null as "isEdition",
      (a.primary_artist_id = ${artistId}) as led,
      count(rt.id)::int as "trackCount",
      array_agg(distinct rt.recording_id)::text[] as "recordingIds"
    from albums a
    join release_tracks rt on rt.release_id = a.canonical_release_id
    where a.merged_into_id is null and a.canonical_release_id is not null
      and (a.primary_artist_id = ${artistId}
        or (a.mbid is not null and exists (select 1 from album_artists aa where aa.album_id = a.id and aa.artist_id = ${artistId})))
    group by a.id`)
}

async function attachEdition(tx: Transaction, edition: ReleaseRow, parent: ReleaseRow) {
  await tx.execute(sql`
    update albums set edition_of_id = ${parent.id},
      type = case when type_guessed then ${parent.type} else type end,
      type_guessed = case when type_guessed then false else type_guessed end,
      updated_at = now()
    where id = ${edition.id} and edition_of_id is null and merged_into_id is null`)
}

/**
 * Checks whether a freshly built Deezer album (`mbid is null`, `edition_of_id is null`)
 * shares its exact recordings or is a strict superset edition of an already-hydrated
 * MusicBrainz album of the same artist. Zero external calls.
 */
export async function reconcileAlbumByRecordings(albumId: string): Promise<{ albumId: string; merged: boolean; attachedEdition: boolean }> {
  return db.transaction(async (tx) => {
    await lockUpserts(tx)
    const [row] = await tx.execute<{ id: string; primaryArtistId: string | null }>(sql`
      select id, primary_artist_id as "primaryArtistId" from albums
      where id = ${albumId} and merged_into_id is null and mbid is null and edition_of_id is null`)
    if (!row?.primaryArtistId) return { albumId, merged: false, attachedEdition: false }
    const { merges, editions } = planRecordingReconciliations(await trackedArtistRows(tx, row.primaryArtistId))
    const merge = merges.find(([from]) => from.id === albumId)
    if (merge) {
      await mergeAlbum(merge[0].id, merge[1].id, tx)
      return { albumId: merge[1].id, merged: true, attachedEdition: false }
    }
    const edition = editions.find(([ed]) => ed.id === albumId)
    if (edition) {
      await attachEdition(tx, edition[0], edition[1])
      return { albumId, merged: false, attachedEdition: true }
    }
    return { albumId, merged: false, attachedEdition: false }
  })
}

/**
 * Merges an artist's duplicate album rows (see the file comment) and attaches any hydrated
 * loose stubs whose recordings match or extend an MB release group. Returns the ids of the
 * rows merged away. Takes the catalog lock, so it never interleaves with an upsert.
 */
export async function reconcileArtistAlbums(artistId: string): Promise<string[]> {
  const { merged, editions } = await db.transaction(async (tx) => {
    await lockUpserts(tx)
    const merges = planReleaseMerges(await artistRows(tx, artistId))
    for (const [from, into] of merges) {
      await mergeAlbum(from.id, into.id, tx)
      // A row from tags or a track reference learns the type a source stated for the release.
      if (into.typeGuessed && !from.typeGuessed && !into.mbid) {
        await tx.execute(sql`update albums set type = ${from.type}, type_guessed = false, updated_at = now() where id = ${into.id} and type_guessed`)
      }
    }
    const byTracks = planRecordingReconciliations(await trackedArtistRows(tx, artistId))
    for (const [from, into] of byTracks.merges) {
      await mergeAlbum(from.id, into.id, tx)
    }
    for (const [edition, parent] of byTracks.editions) {
      await attachEdition(tx, edition, parent)
    }
    return { merged: [...merges, ...byTracks.merges], editions: byTracks.editions }
  })
  if (merged.length > 0 || editions.length > 0) {
    await changed([
      queryKeys.artist(artistId),
      ...merged.flatMap(([from, into]) => [queryKeys.album(from.id), queryKeys.album(into.id)]),
      ...editions.flatMap(([edition, parent]) => [queryKeys.album(edition.id), queryKeys.album(parent.id)]),
    ])
  }
  return merged.map(([from]) => from.id)
}

/**
 * Queues low-priority `enrichment.album` jobs for an artist's un-bridged Deezer stubs that
 * look like duplicates or named editions of an existing MusicBrainz release group, so
 * MusicBrainz's URL/UPC bridge resolves them authoritatively without waiting for a visit.
 * Never throws.
 */
export async function queueSuspectedBridges(artistId: string): Promise<number> {
  if (!(await getServerSettings()).musicBrainzEnabled) return 0
  try {
    const rows = await db.execute<OverlapRow>(sql`
      select a.id, a.title, a.type, a.type_guessed as "typeGuessed", a.mbid, a.year,
        a.release_date as "releaseDate",
        exists (select 1 from media_files f where f.album_id = a.id) as "hasFiles",
        exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id) as "hasDeezerId",
        a.edition_of_id is not null as "isEdition",
        (a.fetched_at is not null and a.fetched_at > now() - interval '7 days') as "recentlyChecked",
        (a.primary_artist_id = ${artistId}) as led
      from albums a
      where a.merged_into_id is null
        and (a.primary_artist_id = ${artistId}
          or (a.mbid is not null and exists (select 1 from album_artists aa where aa.album_id = a.id and aa.artist_id = ${artistId})))`)
    const ids = suspectedDuplicateStubs(rows)
    if (ids.length === 0) return 0
    await enqueueMany('enrichment.album', ids.map((albumId) => ({ data: { albumId }, singletonKey: albumId, priority: -5 })))
    return ids.length
  } catch (error) {
    warn(`Could not queue suspected duplicate bridges for artist ${artistId}`, error)
    return 0
  }
}

/**
 * Bounded repair sweep: queues `enrichment.album` for suspected duplicate/edition Deezer
 * stubs across artists that already have MusicBrainz release groups.
 */
export async function queueAllSuspectedBridges(): Promise<number> {
  if (!(await getServerSettings()).musicBrainzEnabled) return 0
  const artists = await db.execute<{ id: string }>(sql`
    select a.primary_artist_id as id from albums a
    where a.primary_artist_id is not null and a.merged_into_id is null and a.mbid is null and a.edition_of_id is null
      and (a.fetched_at is null or a.fetched_at <= now() - interval '7 days')
      and not exists (select 1 from media_files f where f.album_id = a.id)
      and exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id)
      and exists (select 1 from albums mb where mb.primary_artist_id = a.primary_artist_id and mb.mbid is not null and mb.merged_into_id is null)
    group by a.primary_artist_id
    order by md5(a.primary_artist_id::text || current_date::text) limit ${repairBatch}`)
  let queued = 0
  for (const artist of artists) {
    if (queued >= suspectedRepairBatch) break
    queued += await queueSuspectedBridges(artist.id)
  }
  return queued
}

/** Artists per repair page. */
const repairBatch = 200

/**
 * Runs `reconcileArtistAlbums` for every artist that has a loose album row beside another
 * row, in pages of artist ids. Idempotent: the repair for rows written before this pass
 * existed, run at worker start and daily. Returns how many rows it merged.
 */
export async function reconcileAllArtists(): Promise<number> {
  let after = '00000000-0000-0000-0000-000000000000'
  let total = 0
  for (;;) {
    const page = await db.execute<{ id: string }>(sql`
      select distinct a.primary_artist_id as id from albums a
      where a.primary_artist_id > ${after}::uuid and a.merged_into_id is null and a.mbid is null
        and not exists (select 1 from media_files f where f.album_id = a.id)
        and exists (select 1 from albums other where other.primary_artist_id = a.primary_artist_id
          and other.id <> a.id and other.merged_into_id is null)
      order by a.primary_artist_id limit ${repairBatch}`)
    for (const row of page) total += (await reconcileArtistAlbums(row.id)).length
    if (page.length < repairBatch) return total
    after = page.at(-1)!.id
  }
}

/**
 * An artist row built from a delivery's tags that only rows merged away still credit: no
 * MBID, no provider id, no live album or recording. Ingest made it from the file's tags
 * ("Mira Vale" beside the catalog's, or a whole credit like "Grimes, VADAKIN" as one artist)
 * before the file was placed on the requested rows, and it stayed listed in search.
 */
const tagBuiltLeftover = sql.raw(`
  a.merged_into_id is null and a.mbid is null
  and not exists (select 1 from external_ids e where e.entity_type = 'artist' and e.entity_id = a.id)
  and not exists (select 1 from album_artists aa join albums al on al.id = aa.album_id where aa.artist_id = a.id and al.merged_into_id is null)
  and not exists (select 1 from recording_artists ra join recordings r on r.id = ra.recording_id where ra.artist_id = a.id and r.merged_into_id is null)
  and not exists (select 1 from albums al where al.primary_artist_id = a.id and al.merged_into_id is null)
  and not exists (select 1 from recordings r where r.primary_artist_id = a.id and r.merged_into_id is null)
  and (exists (select 1 from album_artists aa where aa.artist_id = a.id) or exists (select 1 from recording_artists ra where ra.artist_id = a.id))`)

/**
 * Folds tag-built artist leftovers (see `tagBuiltLeftover`) into the one other artist of
 * the same name, keeping likes and ratings (`mergeArtist`), or removes one no other artist
 * shares a name with when nothing of a user's points at it. Returns how many rows went.
 * Takes the library's catalog lock per row, so it never races an ingest. Idempotent.
 */
export async function foldTagBuiltArtists(): Promise<number> {
  const candidates = await db.execute<{ id: string }>(sql`select a.id from artists a where ${tagBuiltLeftover} order by a.id`)
  let folded = 0
  for (const { id } of candidates) {
    const done = await db.transaction(async (tx) => {
      await lockCatalog(tx)
      const [still] = await tx.execute<{ id: string; nameKey: string }>(sql`
        select a.id, a.name_key as "nameKey" from artists a where a.id = ${id} and ${tagBuiltLeftover}`)
      if (!still) return false
      const namesakes = await tx.execute<{ id: string }>(sql`
        select id from artists where name_key = ${still.nameKey} and id <> ${id} and merged_into_id is null limit 2`)
      if (namesakes.length === 1) {
        await mergeArtist(id, namesakes[0]!.id, tx)
        return true
      }
      if (namesakes.length > 1) return false
      const [kept] = await tx.execute<{ found: boolean }>(sql`
        select exists (select 1 from likes where entity_type = 'artist' and entity_id = ${id})
          or exists (select 1 from ratings where entity_type = 'artist' and entity_id = ${id})
          or exists (select 1 from artists m where m.merged_into_id = ${id}) as found`)
      if (kept?.found) return false
      // Its credits are on rows merged away, whose pages show the rows they redirect to.
      await tx.execute(sql`delete from artists where id = ${id}`)
      return true
    })
    if (done) folded++
  }
  return folded
}
