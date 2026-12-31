/**
 * Album detail: a canonical MusicBrainz release with its full track list, reached from a
 * release-group MBID or bridged from a Deezer id, and a Deezer track list when there is
 * no MusicBrainz match.
 */
import { queryKeys, type AlbumType } from '@squirmy/contracts'
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { db, type Executor, type Transaction } from '../../database/client.js'
import { albumArtists, albums, externalIds, releases } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { lockUpserts, replaceCredits, upsertArtists, upsertRelease } from '../matching/apply.js'
import { mergeAlbum, resolveMerged } from '../matching/merge.js'
import { uuidArray } from '../catalog/sql.js'
import { editionFreeKey, labelFreeKey, releaseKey } from '../search/keys.js'
import { deezer, musicbrainz } from '../metadata/index.js'
import type { DeezerAlbum } from '../metadata/deezer.js'
import type { MbRelease, MbReleaseGroup } from '../metadata/musicbrainz.js'
import { bridgeAlbum, type BridgedAlbum } from './bridge.js'
import { chooseCanonicalRelease, standardRelease, type EditionHint } from './canonical.js'
import { buildFromDeezer, creditDeezerTracks, linkDeezerAlbum } from './deezer-rows.js'
import { fitStrayRecordings, standInsFor } from './fit.js'
import { reconcileAlbumByRecordings } from './reconcile.js'
import { adoptMbid, attempt, changed, currentId, day, linkExternalId } from './rows.js'

/** A complete album is refreshed after this long. */
const refreshAfterMs = 30 * day
/** An album built from Deezer tries the MusicBrainz bridge again after this long. */
const bridgeRetryMs = day
const maxGenres = 5

type AlbumRow = Pick<typeof albums.$inferSelect, 'id' | 'mbid' | 'title' | 'artistCredit' | 'type' | 'detailLevel' | 'fetchedAt' | 'canonicalReleaseId'>
  & { canonicalMbid: string | null }

/** Whether the album is as complete as a recent run could make it. */
function fresh(album: AlbumRow, now: number): boolean {
  const age = album.fetchedAt ? now - album.fetchedAt.getTime() : Infinity
  // A release group whose row shows a local or Deezer edition (a local album merged into
  // it, say) still needs a MusicBrainz track list.
  if (album.mbid && !album.canonicalMbid) return false
  if (album.detailLevel >= 2) return age < refreshAfterMs
  // Built from Deezer: the bridge found nothing a moment ago.
  return !album.mbid && album.canonicalReleaseId !== null && age < bridgeRetryMs
}

export const genreNames = (genres: { name: string }[]) => genres.slice(0, maxGenres).map((genre) => genre.name)

/**
 * Brings an album to `detail_level` 2 when its sources allow, following merges. Returns
 * the id of the row that holds the album afterwards (a stub may have been merged into an
 * existing MusicBrainz row), or null when there is no such album. Provider failures
 * propagate; whatever was written before them stays. Open pages are told only when a
 * source answered: a run that found nothing (sources off or failing) changed nothing.
 */
export async function hydrateAlbum(id: string, { force = false, usable, quick = false }: {
  force?: boolean
  usable?: () => void
  /**
   * Stop once Deezer's track list is written (a warm-up, `warmAlbums`): the MusicBrainz edition
   * waits for the album's first visit, which refreshes it in the background. An album Deezer
   * has no track list for goes on to MusicBrainz.
   */
  quick?: boolean
} = {}): Promise<string | null> {
  const albumId = await currentId('album', id)
  if (!albumId) return null
  const [album] = await db.select({
    id: albums.id, mbid: albums.mbid, title: albums.title, artistCredit: albums.artistCredit, type: albums.type,
    detailLevel: albums.detailLevel, fetchedAt: albums.fetchedAt, canonicalReleaseId: albums.canonicalReleaseId, canonicalMbid: releases.mbid,
    editionOfId: albums.editionOfId,
  }).from(albums).leftJoin(releases, eq(releases.id, albums.canonicalReleaseId)).where(eq(albums.id, albumId))
  if (!album || (!force && fresh(album, Date.now()))) return albumId

  let deezerId = await deezerAlbumOf(albumId)
  if (!album.mbid && !deezerId) return albumId
  // A release group only MusicBrainz listed (an artist page's discography) has no track
  // list for minutes while MusicBrainz is busy: Deezer's copy of it stands in meanwhile.
  if (!deezerId && !(await hasTrackList(albumId))) deezerId = await deezerStandIn(albumId, album)
  let dz: DeezerAlbum | null | undefined
  let result = albumId
  let editionOfId = album.editionOfId
  // Whether a source answered, so the run may have written something pages show. Announcing
  // a run that wrote nothing had every open page refetch, and the read ran it again.
  let answered = false
  // Announced even when a later step fails: what earlier steps committed (a merge into
  // the MusicBrainz album, stand-in recordings folded into it) is already visible.
  try {
    if (deezerId && !(await hasTrackList(albumId))) {
      // MusicBrainz takes a request a second and a bridge or release several, more than a
      // page waits; Deezer's track list stands in meanwhile and becomes the release later.
      // Leave `fetched_at` unset so `quick` warm-ups (or a failed bridge) do not suppress
      // MusicBrainz bridging for `bridgeRetryMs`.
      await attempt('Deezer track list', async () => {
        dz = await deezer.getAlbum(Number(deezerId))
        if (!dz) return
        answered = true
        await buildFromDeezer(albumId, dz, { markFetched: false })
        usable?.()
      })
      if (!album.mbid && !editionOfId && dz) {
        const reconciled = await reconcileAlbumByRecordings(albumId)
        if (reconciled.merged) {
          result = reconciled.albumId
          await linkDeezerAlbum(result, dz)
          return result
        }
        if (reconciled.attachedEdition) {
          const [updated] = await db.select({ editionOfId: albums.editionOfId }).from(albums).where(eq(albums.id, albumId))
          editionOfId = updated?.editionOfId ?? null
        }
      }
      if (quick && await hasTrackList(albumId)) return result
    }
    // An edition row already knows its group; a store album is bridged to one.
    const parentMbid = editionOfId ? await groupMbidOf(editionOfId) : null
    const bridged: BridgedAlbum | null = album.mbid || parentMbid || !deezerId ? null
      : await bridgeAlbum(deezerId, { title: album.title, artist: album.artistCredit, type: album.type as AlbumType })
    const groupMbid = album.mbid ?? parentMbid ?? bridged?.group ?? null
    if (groupMbid) {
      const group = await musicbrainz.getReleaseGroup(groupMbid)
      if (group) answered = true
      if (dz === undefined && !album.mbid && deezerId) dz = await deezer.getAlbum(Number(deezerId))
      // A store album is one edition of the group, as far as the store says which; a row
      // that is the group itself shows the group's own choice.
      let edition: EditionHint | null = album.mbid || !dz ? null : { releaseMbid: bridged?.release ?? null, barcode: dz.upc, trackCount: dz.tracks.length }
      // Unless the album holds files that fit the group's own edition: the store album led
      // to the group, and says nothing about which edition the files are.
      let dropStore: { deezerId: string; coverUrl: string | null } | null = null
      let standardMatch: MbRelease | null = null
      if (group && edition && dz && deezerId) {
        standardMatch = await filesFitStandard(albumId, album.title, group, dz)
        if (standardMatch) {
          dropStore = { deezerId, coverUrl: dz.coverUrl }
          edition = null
          editionOfId = null
          dz = null
        }
      }
      if (group && (edition || !editionOfId)) {
        result = await fromMusicBrainz(albumId, group, edition && { ...edition, title: album.title }, { dropStore, prefetchedRelease: standardMatch })
      }
    }
    const [after] = await db.select({ detailLevel: albums.detailLevel }).from(albums).where(eq(albums.id, result))
    if (dz === undefined) dz = deezerId ? await deezer.getAlbum(Number(deezerId)) : null
    if (dz) answered = true
    if (dz && (after?.detailLevel ?? 0) < 2) {
      const built = dz
      await buildFromDeezer(result, built)
      // A track list only Deezer has: its guests come from each track's own entry.
      await attempt('featured artists', () => creditDeezerTracks(built))
    }
    if (dz) await linkDeezerAlbum(result, dz)
  } finally {
    const [current] = album.editionOfId === null
      ? await db.select({ editionOfId: albums.editionOfId }).from(albums).where(eq(albums.id, result))
      : []
    const attachedParent = album.editionOfId === null ? (current?.editionOfId ?? null) : null
    const mergedOrAttached = result !== albumId || attachedParent !== null
    if (answered || mergedOrAttached) {
      const artistKeys = mergedOrAttached
        ? (await db.execute<{ id: string }>(sql`
            select distinct id from (
              select primary_artist_id as id from albums where id in (${albumId}, ${result})
              union select artist_id as id from album_artists where album_id in (${albumId}, ${result})
            ) affected where id is not null`)).map((row) => queryKeys.artist(row.id))
        : []
      await changed([
        queryKeys.album(result),
        ...(result === albumId ? [] : [queryKeys.album(albumId)]),
        ...(attachedParent && attachedParent !== result ? [queryKeys.album(attachedParent)] : []),
        ...artistKeys,
      ])
    }
  }
  return result
}

const shortForm = (type: string) => type === 'single' || type === 'ep'

/**
 * Deezer's album for a release group that has no Deezer id: a search for its credit and
 * title, taking the first hit by the same artist of the same release (the same title
 * first, else the same `releaseKey`) and of a like length (single or EP, else longer).
 * Its id is recorded on the album, so the Deezer track list stands in and later links
 * its tracks to MusicBrainz's. Null when none is sure or Deezer is off or failing.
 */
async function deezerStandIn(albumId: string, album: Pick<AlbumRow, 'title' | 'artistCredit' | 'type'>): Promise<string | null> {
  let found: string | null = null
  await attempt('Deezer album search', async () => {
    const { albums: hits } = await deezer.search(`${album.artistCredit} ${album.title}`, { types: ['album'], limit: 10 })
    const credit = matchKey(album.artistCredit)
    const candidates = hits.filter((hit) => {
      const artist = matchKey(hit.artist.name)
      return artist && (credit === artist || credit.startsWith(`${artist} `)) && shortForm(hit.type) === shortForm(album.type)
    })
    const hit = candidates.find((one) => matchKey(one.title) === matchKey(album.title))
      ?? candidates.find((one) => releaseKey(one.title) === releaseKey(album.title))
    if (hit && await linkExternalId('deezer', 'album', String(hit.id), albumId)) found = String(hit.id)
  })
  return found
}

/**
 * The Deezer album to build an album from: its one Deezer id, or of several (the explicit
 * and the clean version of one album, or two copies), the explicit one, so the page shows
 * the songs as released rather than the radio edit.
 */
export async function deezerAlbumOf(albumId: string): Promise<string | null> {
  const rows = await db.select({ id: externalIds.externalId }).from(externalIds)
    .where(and(eq(externalIds.provider, 'deezer'), eq(externalIds.entityType, 'album'), eq(externalIds.entityId, albumId)))
    .orderBy(externalIds.createdAt, externalIds.externalId)
  if (rows.length <= 1) return rows[0]?.id ?? null
  for (const row of rows) {
    const one = await deezer.getAlbum(Number(row.id)).catch(() => null)
    if (one?.explicit) return row.id
  }
  return rows[0]!.id
}

async function groupMbidOf(albumId: string): Promise<string | null> {
  const [row] = await db.select({ mbid: albums.mbid }).from(albums).where(eq(albums.id, albumId))
  return row?.mbid ?? null
}

/**
 * Whether a page of the album has to wait for its run: it has no track list yet. An album
 * with one (from files, a store or MusicBrainz) is shown at once and refreshed behind it.
 */
export async function albumIsStub(albumId: string): Promise<boolean> {
  return !(await hasTrackList(albumId))
}

/**
 * Of `ids`, in their order, the albums a warm-up could give a track list: none yet, and an
 * MBID or a Deezer id to look one up by.
 */
export async function albumStubs(ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return []
  const rows = await db.execute<{ id: string }>(sql`
    select a.id from albums a
    where a.id = any(${uuidArray([...ids])}) and a.merged_into_id is null
      and (a.mbid is not null or exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id))
      and not exists (select 1 from releases rl join release_tracks rt on rt.release_id = rl.id where rl.album_id = a.id)`)
  const found = new Set(rows.map((row) => row.id))
  return ids.filter((id) => found.has(id))
}

/** Whether the album has any edition with tracks yet. */
async function hasTrackList(albumId: string): Promise<boolean> {
  const [row] = await db.execute<{ found: boolean }>(sql`
    select exists (select 1 from releases rl join release_tracks rt on rt.release_id = rl.id where rl.album_id = ${albumId}) as found`)
  return Boolean(row?.found)
}

/**
 * Whether an album keeps the canonical release it has: one from MusicBrainz that files of
 * the collection are on. An album whose files sit on a local edition (a local album merged
 * into the group's row) takes the group's canonical release, and its files' recordings are
 * fitted to its tracks. Fetched files (cache) say nothing about the edition: they were
 * filed on whichever one the page showed, so they never hold it in place.
 */
async function keepsCanonical(albumId: string, executor: Executor = db): Promise<boolean> {
  const [row] = await executor.execute<{ keeps: boolean }>(sql`
    select exists (select 1 from albums a join releases rl on rl.id = a.canonical_release_id
      where a.id = ${albumId} and rl.mbid is not null)
      and exists (select 1 from media_files f where f.album_id = ${albumId} and f.collected) as keeps`)
  return Boolean(row?.keeps)
}

/**
 * Whether an album of the collection's files is the group's own edition although the store
 * album linked to it is another one. Returns the fetched standard MusicBrainz release when
 * the files fit it, or null otherwise. A song's store page names whichever edition the store
 * files it under ("Nevermind (Deluxe Edition)", 40 songs), and six files tagged
 * "Nevermind" became that edition. The smaller standard edition stands unless the files say
 * otherwise: a title that names an edition, a release id or barcode in their tags, or a
 * song only the store album lists.
 */
async function filesFitStandard(albumId: string, title: string, group: MbReleaseGroup, store: DeezerAlbum): Promise<MbRelease | null> {
  const standard = standardRelease(group)
  if (!standard || store.tracks.length <= standard.trackCount || labelFreeKey(title) !== labelFreeKey(group.title)) return null
  const tracks = await db.execute<{ recordingId: string; title: string; named: boolean }>(sql`
    select r.id as "recordingId", r.title,
      bool_or(coalesce(f.tags->>'mbReleaseId', f.tags->>'barcode') is not null) as named
    from media_files f join recordings r on r.id = f.recording_id
    where f.album_id = ${albumId} and f.collected and (f.missing_since is null or f.remote)
    group by r.id, r.title`)
  if (tracks.length === 0 || tracks.length > standard.trackCount || tracks.some((track) => track.named)) return null
  const release = await musicbrainz.getRelease(standard.mbid)
  if (!release) return null
  const listed = new Set(release.mediums.flatMap((medium) => medium.tracks.map((track) => editionFreeKey(track.title))))
  const extra = new Set(store.tracks.map((track) => editionFreeKey(track.title)).filter((key) => !listed.has(key)))
  return tracks.some((track) => extra.has(editionFreeKey(track.title))) ? null : release
}

/**
 * Checks whether an owned edition row fits its release group's standard edition and, only if
 * it does, moves it onto the standard edition in one transaction. Returns true when changed.
 * Legitimate larger editions are left untouched (no DB writes or cache invalidations).
 */
export async function restoreStandardEditionIfFit(id: string): Promise<boolean> {
  const albumId = await currentId('album', id)
  if (!albumId) return false
  const [album] = await db.select({
    id: albums.id, mbid: albums.mbid, title: albums.title, editionOfId: albums.editionOfId,
  }).from(albums).where(eq(albums.id, albumId))
  if (!album || album.mbid || !album.editionOfId) return false
  const [parentMbid, deezerId] = await Promise.all([groupMbidOf(album.editionOfId), deezerAlbumOf(albumId)])
  if (!parentMbid || !deezerId) return false
  const [group, dz] = await Promise.all([musicbrainz.getReleaseGroup(parentMbid), deezer.getAlbum(Number(deezerId))])
  if (!group || !dz) return false
  const standardMatch = await filesFitStandard(albumId, album.title, group, dz)
  if (!standardMatch) return false
  const result = await fromMusicBrainz(albumId, group, null, {
    dropStore: { deezerId, coverUrl: dz.coverUrl },
    prefetchedRelease: standardMatch,
  })
  const artistKeys = (await db.execute<{ id: string }>(sql`
    select distinct id from (
      select primary_artist_id as id from albums where id in (${albumId}, ${result})
      union select artist_id as id from album_artists where album_id in (${albumId}, ${result})
    ) affected where id is not null`)).map((row) => queryKeys.artist(row.id))
  await changed([
    queryKeys.album(result),
    ...(result === albumId ? [] : [queryKeys.album(albumId)]),
    ...(album.editionOfId !== result ? [queryKeys.album(album.editionOfId)] : []),
    ...artistKeys,
  ])
  return true
}

/**
 * Writes the group's canonical release under the album row, merging the row into the
 * group's own row when one exists (a bridged stub) or MusicBrainz answered with another
 * id (a merge on their side), then folds recordings that stood in for its tracks into
 * them (`fit.ts`). An album with files of the collection on a MusicBrainz edition keeps it.
 *
 * A store album is another edition ("SOS Deluxe: LANA", the 3am edition of "Midnights", a
 * deluxe "Watch the Throne") when its track count differs from the group's own edition's
 * and either a release of the group has its track count or its title names an edition the
 * group's does not. It stays a row of its own (`asEdition`), so the page opened for it
 * keeps its songs instead of turning into the standard album a few seconds later. A store
 * copy that only lacks a track (a song not licensed there) is the group's own edition.
 */
async function fromMusicBrainz(
  albumId: string,
  group: MbReleaseGroup,
  edition: (EditionHint & { title: string }) | null,
  { dropStore = null, prefetchedRelease = null }: {
    dropStore?: { deezerId: string; coverUrl: string | null } | null
    prefetchedRelease?: MbRelease | null
  } = {},
): Promise<string> {
  const standard = standardRelease(group)
  if (edition?.trackCount && standard && edition.trackCount !== standard.trackCount) {
    const own = chooseCanonicalRelease(group.releases, edition)
    const counted = own && own.trackCount === edition.trackCount ? own : null
    if (counted || labelFreeKey(edition.title) !== labelFreeKey(group.title)) return asEdition(albumId, group, counted?.mbid ?? null)
  }
  const chosen = (!dropStore && await keepsCanonical(albumId)) ? null : standard
  const release = chosen
    ? (prefetchedRelease && prefetchedRelease.mbid === chosen.mbid ? prefetchedRelease : await musicbrainz.getRelease(chosen.mbid))
    : null
  return db.transaction(async (tx) => {
    await lockUpserts(tx)
    if (dropStore) {
      await tx.delete(externalIds).where(and(eq(externalIds.provider, 'deezer'), eq(externalIds.entityType, 'album'),
        eq(externalIds.externalId, dropStore.deezerId), eq(externalIds.entityId, albumId)))
      await tx.update(albums).set({ editionOfId: null, canonicalReleaseId: null, updatedAt: new Date() })
        .where(and(eq(albums.id, albumId), isNotNull(albums.editionOfId)))
      // The sweep then finds the album a cover of its own.
      if (dropStore.coverUrl) {
        await tx.execute(sql`
          update albums a set artwork_asset_id = null, enriched_at = null from assets s
          where a.id = ${albumId} and s.id = a.artwork_asset_id and ${dropStore.coverUrl} in (s.remote_url, s.source)`)
      }
    }
    let target = await adoptMbid(tx, 'album', albumId, group.mbid)
    if (release && !(await keepsCanonical(target, tx))) {
      // A track list built from Deezer becomes this release; an edition files are on stays.
      const providerReleases = (await tx.select({ id: releases.id }).from(releases)
        .where(and(eq(releases.albumId, target), isNull(releases.mbid),
          sql`not exists (select 1 from media_files f where f.release_id = ${releases.id})`))).map((row) => row.id)
      // The songs the album already lists (Deezer's track list, a delivery's) keep their rows.
      const recordings = await standInsFor(tx, target, release)
      const upserted = await upsertRelease(tx, release, { releaseIds: providerReleases, recordings }, { canonical: 'always' })
      if (upserted.albumId !== target) {
        await mergeAlbum(target, upserted.albumId, tx)
        target = upserted.albumId
      }
    }
    await fitStrayRecordings(tx, target)
    await refileFetched(tx, target)
    await tx.update(albums).set({ genres: genreNames(group.genres), detailLevel: 2, fetchedAt: new Date(), updatedAt: new Date() }).where(eq(albums.id, target))
    return target
  })
}

/**
 * Moves fetched files of the album onto its canonical release where it lists their song.
 * They were filed on the edition the page showed when they arrived; left on an edition the
 * page no longer shows, they would make it a version the server holds (catalog/versions.ts).
 */
async function refileFetched(tx: Transaction, albumId: string) {
  await tx.execute(sql`
    update media_files f set release_id = rt.release_id, release_track_id = rt.id, updated_at = now()
    from albums a join release_tracks rt on rt.release_id = a.canonical_release_id
    where a.id = ${albumId} and f.album_id = a.id and f.cached and f.missing_since is null and not f.match_locked
      and rt.recording_id = f.recording_id and f.release_id is distinct from rt.release_id`)
}

/**
 * The row of a release group, by MBID, else a new one at `detail_level` 1 (as the
 * discography writes them) with its credits. Its track list is fetched when it is opened.
 */
async function groupRow(tx: Transaction, group: MbReleaseGroup): Promise<string> {
  const [known] = await tx.select({ id: albums.id }).from(albums).where(eq(albums.mbid, group.mbid))
  if (known) return resolveMerged(tx, albums, known.id)
  const artistIds = await upsertArtists(tx, group.artistCredit)
  const id = newId()
  await tx.insert(albums).values({
    id,
    mbid: group.mbid,
    title: group.title,
    artistCredit: group.artistName,
    primaryArtistId: group.artistCredit[0] ? artistIds.get(group.artistCredit[0].mbid)! : null,
    type: group.type,
    secondaryTypes: group.secondaryTypes,
    releaseDate: group.date,
    year: group.year,
    titleKey: matchKey(group.title),
    matchKey: creditKey(group.artistName, group.title),
    detailLevel: 1,
  })
  await replaceCredits(tx, albumArtists, id, group.artistCredit, artistIds)
  return id
}

/**
 * Keeps a store album as one edition of a release group: no MBID of its own, `edition_of_id`
 * set to the group's row, the group's type, year and credits, and as its track list the
 * MusicBrainz release `releaseMbid` when one has its track count, else the store's.
 *
 * A release the group's row had shown (written before editions were kept apart) moves here
 * and the group's row picks its own again when next opened; one that files are on stays.
 */
async function asEdition(albumId: string, group: MbReleaseGroup, releaseMbid: string | null): Promise<string> {
  const release = releaseMbid ? await musicbrainz.getRelease(releaseMbid) : null
  return db.transaction(async (tx) => {
    await lockUpserts(tx)
    const parent = await groupRow(tx, group)
    await tx.update(albums).set({ editionOfId: parent, updatedAt: new Date() }).where(eq(albums.id, albumId))
    // An edition row made from MusicBrainz's titles (named-editions.ts) of this release or
    // its track count is this edition: it joins the store album, which shows the release,
    // rather than staying beside it, or being left without a track list.
    const made = release ? await tx.execute<{ id: string }>(sql`
      select a.id from albums a join releases rl on rl.id = a.canonical_release_id and rl.mbid is not null
      where a.id <> ${albumId} and a.edition_of_id = ${parent} and a.merged_into_id is null
        and (rl.mbid = ${release.mbid} or rl.track_count = ${release.trackCount})
        and not exists (select 1 from media_files f where f.album_id = a.id)
        and not exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id)`) : []
    for (const row of made) await mergeAlbum(row.id, albumId, tx)
    const [filedElsewhere] = release ? await tx.execute<{ found: boolean }>(sql`
      select exists (select 1 from releases rl join media_files f on f.release_id = rl.id
        where rl.mbid = ${release.mbid} and f.album_id is distinct from ${albumId}) as found`) : []
    if (release && !filedElsewhere?.found) {
      await tx.execute(sql`
        update albums set canonical_release_id = null, detail_level = least(detail_level, 1), fetched_at = null, updated_at = now()
        where id <> ${albumId} and canonical_release_id = (select id from releases where mbid = ${release.mbid})`)
      const providerReleases = (await tx.select({ id: releases.id }).from(releases)
        .where(and(eq(releases.albumId, albumId), isNull(releases.mbid),
          sql`not exists (select 1 from media_files f where f.release_id = ${releases.id})`))).map((row) => row.id)
      const recordings = await standInsFor(tx, albumId, release)
      await upsertRelease(tx, release, { releaseIds: providerReleases, recordings }, { canonical: 'always', editionAlbumId: albumId })
      await fitStrayRecordings(tx, albumId)
    } else {
      await tx.update(albums).set({
        type: group.type, typeGuessed: false, secondaryTypes: group.secondaryTypes, year: group.year, releaseDate: group.date,
      }).where(eq(albums.id, albumId))
    }
    await tx.update(albums).set({
      genres: genreNames(group.genres), detailLevel: release ? 2 : sql`greatest(${albums.detailLevel}, 1)`, fetchedAt: new Date(), updatedAt: new Date(),
    }).where(eq(albums.id, albumId))
    return albumId
  })
}
