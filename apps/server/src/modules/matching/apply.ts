/**
 * Turns a chosen MusicBrainz release into catalog rows and links a group's files to them.
 * `upsertRelease` is the one writer of MusicBrainz releases; enrichment uses it too.
 *
 * Adopt, don't duplicate: when no row carries a MusicBrainz id yet, the local-only row the
 * files were linked to is updated in place, so ids that likes, playlists and sessions
 * already point at keep working. When a row with the id exists, the local-only row is
 * merged into it.
 */
import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm'
import type { Transaction } from '../../database/client.js'
import {
  albumArtists, albums, artists, mediaFiles, recordingArtists, recordingCredits, recordings, recordingWorks, releases, releaseTracks, works, type MatchSource,
} from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { enqueue, enqueueMany } from '../../jobs/index.js'
import type { MbArtistCredit, MbRelease } from '../metadata/musicbrainz.js'
import { uuidArray } from '../catalog/sql.js'
import { deleteOrphanLocalReleases } from './local.js'
import { mergeAlbum, mergeArtists, mergeRecordings, resolveMerged, type MergePair } from './merge.js'
import { formatSummary, type Evaluation } from './score.js'

export type ApplyInput = {
  release: MbRelease
  /** The files being matched; `evaluation` assigns some of them to tracks. */
  fileIds: string[]
  evaluation: Evaluation
  source: MatchSource
  /** Lock the files against automatic rematching (manual matches). */
  locked: boolean
  /**
   * Attach files that fit no track to the album and release (bonus tracks of an album).
   * Off for loose tracks, which only happen to share a group.
   */
  attachExtras: boolean
  /**
   * Skip per-artist transactional `enqueue` calls so callers can bulk-enqueue via
   * {@link enqueueEnrichment} right after the transaction commits.
   */
  deferEnrichment?: boolean
}

export type ApplyResult = {
  albumId: string
  releaseId: string
  /** Albums that changed, including local-only ones merged away. */
  albumIds: string[]
  /** Every artist the release credits, songwriters, producers and engineers included. */
  artistIds: string[]
  /** Those an album or song is credited to. Only these are enriched ahead of a visit. */
  performerIds: string[]
}

/** Queues album and artist enrichment jobs in bulk after `applyMatch` commits. */
export async function enqueueEnrichment(results: readonly ApplyResult[]): Promise<void> {
  if (results.length === 0) return
  const albumIds = [...new Set(results.map((result) => result.albumId))]
  const artistIds = [...new Set(results.flatMap((result) => result.performerIds))]
  await enqueueMany('enrichment.album', albumIds.map((albumId) => ({ data: { albumId }, singletonKey: albumId })))
  await enqueueMany('enrichment.artist', artistIds.map((artistId) => ({ data: { artistId }, singletonKey: artistId })))
}

/** Who the album and its songs are credited to, as their pages show it. */
function performerCredits(release: MbRelease): MbArtistCredit[] {
  return [
    ...release.releaseGroup.artistCredit,
    ...release.artistCredit,
    ...release.mediums.flatMap((medium) => medium.tracks.flatMap((track) => [...track.artistCredit, ...track.recording.artistCredit])),
  ]
}

function allCredits(release: MbRelease): MbArtistCredit[] {
  return [
    ...performerCredits(release),
    ...release.mediums.flatMap((medium) => medium.tracks.flatMap((track) => track.recording.relationshipCredits ?? [])),
  ]
}

async function byMbid(tx: Transaction, table: typeof artists | typeof albums | typeof recordings, mbid: string): Promise<string | null> {
  const [row] = await tx.select({ id: table.id }).from(table).where(eq(table.mbid, mbid))
  return row ? resolveMerged(tx, table, row.id) : null
}

/** Bulk MBID lookup with merge-redirect resolution in one recursive query. */
async function byMbids(
  tx: Transaction,
  table: 'artists' | 'recordings',
  mbids: readonly string[],
): Promise<Map<string, { ownId: string; resolvedId: string; redirected: boolean }>> {
  const unique = [...new Set(mbids)]
  const result = new Map<string, { ownId: string; resolvedId: string; redirected: boolean }>()
  if (unique.length === 0) return result
  const name = sql.raw(table)
  const rows = await tx.execute<{ ownId: string; mbid: string; resolvedId: string; cycle: boolean }>(sql`
    with recursive direct as (
      select id as own_id, mbid, merged_into_id
      from ${name}
      where mbid = any(${uuidArray(unique)})
    ),
    walk(own_id, mbid, current_id, next_id, path) as (
      select own_id, mbid, own_id, merged_into_id, array[own_id]
      from direct
      union all
      select w.own_id, w.mbid, t.id, t.merged_into_id, w.path || t.id
      from walk w
      join ${name} t on t.id = w.next_id
      where not (t.id = any(w.path))
    )
    select own_id as "ownId", mbid, current_id as "resolvedId", (next_id is not null) as cycle
    from walk
    where next_id is null or next_id = any(path)`)
  for (const row of rows) {
    if (row.cycle) throw new Error(`Merge cycle at ${row.resolvedId}`)
    result.set(row.mbid, { ownId: row.ownId, resolvedId: row.resolvedId, redirected: row.ownId !== row.resolvedId })
  }
  return result
}

/**
 * Serializes writes of MusicBrainz-backed rows until the transaction ends: concurrent
 * upserts share artists and adopt rows by MBID.
 */
export async function lockUpserts(tx: Transaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('squirmy:matching:apply'))`)
}

/**
 * Artists by MBID for every credit: existing rows, else a local-only row among
 * `localArtistIds` with the same name (which takes the MBID), else a new row. Returns
 * MBID → row id. Call it under `lockUpserts`.
 */
export async function upsertArtists(tx: Transaction, credits: readonly MbArtistCredit[], localArtistIds: readonly string[] = []): Promise<Map<string, string>> {
  const uniqueCredits: MbArtistCredit[] = []
  const seenMbids = new Set<string>()
  for (const credit of credits) {
    if (seenMbids.has(credit.mbid)) continue
    seenMbids.add(credit.mbid)
    uniqueCredits.push(credit)
  }
  const ids = new Map<string, string>()
  if (uniqueCredits.length === 0) return ids

  const locals = localArtistIds.length === 0 ? [] : await tx.select({ id: artists.id, nameKey: artists.nameKey }).from(artists)
    .where(and(inArray(artists.id, [...localArtistIds]), isNull(artists.mbid), isNull(artists.mergedIntoId)))
  const localsByKey = new Map<string, string[]>()
  for (const local of locals) {
    const list = localsByKey.get(local.nameKey)
    if (list) list.push(local.id)
    else localsByKey.set(local.nameKey, [local.id])
  }

  const existing = await byMbids(tx, 'artists', uniqueCredits.map((credit) => credit.mbid))
  const toMerge: MergePair[] = []
  const toAdopt: { id: string; mbid: string; name: string; nameKey: string }[] = []
  const toInsert: { id: string; mbid: string; name: string; sortName: string; nameKey: string }[] = []

  for (const credit of uniqueCredits) {
    const nameKey = matchKey(credit.name)
    const localId = localsByKey.get(nameKey)?.shift()
    const found = existing.get(credit.mbid)?.resolvedId
    if (found) {
      if (localId) toMerge.push({ fromId: localId, intoId: found })
      ids.set(credit.mbid, found)
    } else if (localId) {
      toAdopt.push({ id: localId, mbid: credit.mbid, name: credit.name, nameKey })
      ids.set(credit.mbid, localId)
    } else {
      const id = newId()
      toInsert.push({ id, mbid: credit.mbid, name: credit.name, sortName: credit.name, nameKey })
      ids.set(credit.mbid, id)
    }
  }

  if (toMerge.length > 0) await mergeArtists(toMerge, tx)
  if (toAdopt.length > 0) {
    const now = new Date().toISOString()
    await tx.execute(sql`
      update artists a set mbid = v.mbid, name = v.name, name_key = v."nameKey", updated_at = ${now}::timestamptz
      from jsonb_to_recordset(${JSON.stringify(toAdopt)}::jsonb) as v(id uuid, mbid uuid, name text, "nameKey" text)
      where a.id = v.id`)
  }
  if (toInsert.length > 0) {
    const inserted = await tx.insert(artists).values(toInsert).onConflictDoNothing().returning({ id: artists.id, mbid: artists.mbid })
    if (inserted.length < toInsert.length) {
      const insertedMbids = new Set(inserted.map((row) => row.mbid!))
      const conflicted = toInsert.filter((row) => !insertedMbids.has(row.mbid)).map((row) => row.mbid)
      const resolved = await byMbids(tx, 'artists', conflicted)
      for (const [mbid, row] of resolved) ids.set(mbid, row.resolvedId)
    }
  }
  return ids
}

/** Replaces an album's or recording's credit rows. Every credit's MBID must be in `artistIds`. */
export async function replaceCredits(tx: Transaction, table: typeof albumArtists | typeof recordingArtists, ownerId: string, credits: readonly MbArtistCredit[], artistIds: Map<string, string>) {
  if (table === albumArtists) {
    await tx.delete(albumArtists).where(eq(albumArtists.albumId, ownerId))
    if (credits.length > 0) {
      await tx.insert(albumArtists).values(credits.map((credit, position) => ({
        albumId: ownerId, position, artistId: artistIds.get(credit.mbid)!, creditedName: credit.name, joinPhrase: credit.joinPhrase,
      })))
    }
    return
  }
  await tx.delete(recordingArtists).where(eq(recordingArtists.recordingId, ownerId))
  if (credits.length > 0) {
    await tx.insert(recordingArtists).values(credits.map((credit, position) => ({
      recordingId: ownerId, position, artistId: artistIds.get(credit.mbid)!, creditedName: credit.name, joinPhrase: credit.joinPhrase,
    })))
  }
}

/** Rows `upsertRelease` may take over instead of creating new ones. Ids that carry an MBID are ignored. */
export type Adoption = {
  /** Local-only artists credited on the rows being replaced; one with a credit's name takes its MBID. */
  artistIds?: readonly string[]
  /**
   * Album rows that stand for this release group. When no row has the group's MBID the
   * first one takes it; every other one is merged into the album that does.
   */
  albumIds?: readonly string[]
  /** Local-only editions that may become this release (their tracks are replaced) when no row has its MBID. */
  releaseIds?: readonly string[]
  /** Local-only recordings to take each track's MBID, keyed `disc:position` of that track. */
  recordings?: ReadonlyMap<string, { id: string; isrcs: string[] }>
}

export type UpsertOptions = {
  /**
   * `always` makes the release the album's canonical one. `unless-owned` leaves an album
   * that has present files with the canonical release it has. `unless-held` leaves it a
   * canonical release with a MusicBrainz id that present files other than `movingFileIds`
   * are on: another edition the server holds stays the one the album is shown as, whatever
   * order the editions are matched in (docs/architecture.md, "Editions and versions").
   */
  canonical: 'always' | 'unless-owned' | 'unless-held'
  /** For `unless-held`: the files being matched, which leave whatever release they were on. */
  movingFileIds?: readonly string[]
  /**
   * Writes the release under this album row instead of the release group's row: an
   * edition row (`albums.edition_of_id`) that shows one release of the group. The row
   * keeps its title and has no MBID; it takes the group's type, date and credits.
   */
  editionAlbumId?: string
}

export type UpsertedRelease = {
  albumId: string
  releaseId: string
  /** Albums merged into `albumId`. */
  mergedAlbumIds: string[]
  /** MBID → artist row id for everyone credited. */
  artistIds: Map<string, string>
  /** `disc:position` → the rows written for that track. */
  tracks: Map<string, { recordingId: string; releaseTrackId: string }>
}

/**
 * Writes a MusicBrainz release as catalog rows in the caller's transaction: its artists,
 * album (the release group, at least `detail_level` 1), the release with every medium's
 * tracks, recordings with their ISRCs, and all credits. Rows are found by MBID, else
 * adopted from `adoption`, else created; running it twice changes nothing.
 */
export async function upsertRelease(tx: Transaction, release: MbRelease, adoption: Adoption = {}, options: UpsertOptions = { canonical: 'always' }): Promise<UpsertedRelease> {
  await lockUpserts(tx)
  const group = release.releaseGroup
  const now = new Date()
  const artistIds = await upsertArtists(tx, allCredits(release), adoption.artistIds)
  const primaryArtist = (credits: MbArtistCredit[]) => (credits[0] ? artistIds.get(credits[0].mbid)! : null)

  // The album is the release group.
  const albumValues = {
    mbid: group.mbid,
    title: group.title,
    artistCredit: group.artistName,
    primaryArtistId: primaryArtist(group.artistCredit),
    type: group.type,
    typeGuessed: false,
    secondaryTypes: group.secondaryTypes,
    releaseDate: group.date,
    year: group.year,
    titleKey: matchKey(group.title),
    matchKey: creditKey(group.artistName, group.title),
    detailLevel: sql`greatest(${albums.detailLevel}, 1)`,
    fetchedAt: now,
    updatedAt: now,
  }
  const candidates = adoption.albumIds?.length ? (await tx.select({ id: albums.id }).from(albums)
    .where(and(inArray(albums.id, [...adoption.albumIds]), isNull(albums.mbid), isNull(albums.mergedIntoId)))).map((row) => row.id) : []
  const localAlbums = options.editionAlbumId ? [] : (adoption.albumIds ?? []).filter((id) => candidates.includes(id))
  const mergedAlbumIds: string[] = []
  let albumId: string
  const existingAlbumId = options.editionAlbumId ? undefined : await byMbid(tx, albums, group.mbid) ?? localAlbums[0]
  if (options.editionAlbumId) {
    // The edition keeps its own name ("SOS Deluxe: LANA") and has no MBID of its own.
    const { mbid: _mbid, title: _title, titleKey: _titleKey, matchKey: _matchKey, artistCredit: _artistCredit, ...editionValues } = albumValues
    albumId = options.editionAlbumId
    await tx.update(albums).set(editionValues).where(eq(albums.id, albumId))
  } else if (existingAlbumId) {
    albumId = existingAlbumId
    await tx.update(albums).set(albumValues).where(eq(albums.id, albumId))
  } else {
    albumId = newId()
    await tx.insert(albums).values({ id: albumId, ...albumValues, detailLevel: 1 })
  }
  for (const local of localAlbums) {
    if (local === albumId) continue
    await mergeAlbum(local, albumId, tx)
    mergedAlbumIds.push(local)
  }
  await replaceCredits(tx, albumArtists, albumId, group.artistCredit, artistIds)

  // The release: the existing row, else an adoptable local edition, else a new row.
  const releaseValues = {
    mbid: release.mbid,
    albumId,
    title: release.title,
    releaseDate: release.date,
    country: release.country,
    label: release.labels[0]?.name ?? null,
    catalogNumber: release.labels[0]?.catalogNumber ?? null,
    barcode: release.barcode,
    format: formatSummary(release),
    status: release.status,
    disambiguation: release.disambiguation || null,
    trackCount: release.mediums.reduce((sum, medium) => sum + medium.tracks.length, 0),
    discCount: Math.max(1, release.mediums.length),
    detailLevel: 2,
    fetchedAt: now,
    updatedAt: now,
  }
  const [existingRelease] = await tx.select({ id: releases.id }).from(releases).where(eq(releases.mbid, release.mbid))
  const adoptable = existingRelease || !adoption.releaseIds?.length ? [] : await tx.select({ id: releases.id }).from(releases)
    .where(and(inArray(releases.id, [...adoption.releaseIds]), isNull(releases.mbid)))
  let releaseId = existingRelease?.id ?? adoptable[0]?.id
  if (releaseId) {
    if (!existingRelease) await tx.delete(releaseTracks).where(eq(releaseTracks.releaseId, releaseId))
    await tx.update(releases).set(releaseValues).where(eq(releases.id, releaseId))
  } else {
    releaseId = newId()
    await tx.insert(releases).values({ id: releaseId, ...releaseValues })
  }
  const owned = sql`exists (select 1 from ${mediaFiles} f where f.album_id = ${albums.id} and (f.missing_since is null or f.remote))`
  const moving = options.movingFileIds?.length ? sql`and not (f.id = any(${uuidArray([...options.movingFileIds])}))` : sql``
  const held = sql`exists (
    select 1 from ${releases} current join ${mediaFiles} f on f.release_id = current.id
    where current.id = ${albums.canonicalReleaseId} and current.id <> ${releaseId} and current.mbid is not null
      and (f.missing_since is null or f.remote) ${moving})`
  await tx.update(albums).set({ canonicalReleaseId: releaseId })
    .where(and(eq(albums.id, albumId), options.canonical === 'unless-owned' ? sql`not ${owned}` : options.canonical === 'unless-held' ? sql`not ${held}` : undefined))

  // Recordings and tracks (batched in set-based SQL).
  const localRecordingIds = [...(adoption.recordings?.values() ?? [])].map((recording) => recording.id)
  const adoptableRecordings = new Set(localRecordingIds.length === 0 ? [] : (await tx.select({ id: recordings.id }).from(recordings)
    .where(and(inArray(recordings.id, localRecordingIds), isNull(recordings.mbid), isNull(recordings.mergedIntoId)))).map((row) => row.id))

  type FlatEntry = {
    medium: MbRelease['mediums'][number]
    track: MbRelease['mediums'][number]['tracks'][number]
    key: string
    local: { id: string; isrcs: string[] } | undefined
    recordingId: string
    redirected: boolean
  }
  const flatEntries: FlatEntry[] = []
  for (const medium of release.mediums) {
    for (const track of medium.tracks) {
      const key = `${medium.position}:${track.position}`
      const candidate = adoption.recordings?.get(key)
      const local = candidate && adoptableRecordings.delete(candidate.id) ? candidate : undefined
      flatEntries.push({ medium, track, key, local, recordingId: '', redirected: false })
    }
  }

  const tracks = new Map<string, { recordingId: string; releaseTrackId: string }>()
  const related = new Map<string, MbRelease['mediums'][number]['tracks'][number]['recording']>()

  if (flatEntries.length > 0) {
    const existingRecordings = await byMbids(tx, 'recordings', flatEntries.map((entry) => entry.track.recording.mbid))
    const stateByMbid = new Map<string, { recordingId: string; redirected: boolean }>()
    for (const [mbid, row] of existingRecordings) {
      stateByMbid.set(mbid, { recordingId: row.resolvedId, redirected: row.redirected })
    }

    type RecordingValues = {
      id: string
      mbid: string
      title: string
      artistCredit: string
      primaryArtistId: string | null
      durationMs: number | null
      titleKey: string
      matchKey: string
      isrcs: string[]
    }
    const toAdopt: RecordingValues[] = []
    const toInsert: (typeof recordings.$inferInsert)[] = []
    const toMerge: MergePair[] = []
    const toUpdateFull = new Map<string, RecordingValues>()
    const toUpdateRedirected = new Map<string, { id: string; isrcs: string[] }>()
    const creditsByRecording = new Map<string, MbArtistCredit[]>()

    for (const entry of flatEntries) {
      const { track, local } = entry
      const mb = track.recording
      const values = {
        mbid: mb.mbid,
        title: mb.title,
        artistCredit: mb.artistName,
        primaryArtistId: primaryArtist(mb.artistCredit),
        durationMs: mb.durationMs ?? track.durationMs,
        titleKey: matchKey(mb.title),
        matchKey: creditKey(mb.artistName, mb.title),
      }
      const known = stateByMbid.get(mb.mbid)
      if (known) {
        entry.recordingId = known.recordingId
        entry.redirected = known.redirected
        if (local) toMerge.push({ fromId: local.id, intoId: known.recordingId })
        if (known.redirected) {
          // The row with this MBID was merged into another recording of the same song;
          // it keeps its own MBID and title and only learns this recording's ISRCs.
          const prev = toUpdateRedirected.get(known.recordingId)
          toUpdateRedirected.set(known.recordingId, {
            id: known.recordingId,
            isrcs: prev ? [...new Set([...prev.isrcs, ...mb.isrcs])] : [...mb.isrcs],
          })
        } else {
          const prev = toUpdateFull.get(known.recordingId)
          toUpdateFull.set(known.recordingId, {
            id: known.recordingId,
            ...values,
            isrcs: prev ? [...new Set([...prev.isrcs, ...mb.isrcs])] : [...mb.isrcs],
          })
        }
      } else if (local) {
        entry.recordingId = local.id
        entry.redirected = false
        stateByMbid.set(mb.mbid, { recordingId: local.id, redirected: false })
        toAdopt.push({ id: local.id, ...values, isrcs: [...new Set([...local.isrcs, ...mb.isrcs])] })
      } else {
        const id = newId()
        entry.recordingId = id
        entry.redirected = false
        stateByMbid.set(mb.mbid, { recordingId: id, redirected: false })
        toInsert.push({ id, ...values, isrcs: mb.isrcs, updatedAt: now })
      }
      if (!entry.redirected) {
        creditsByRecording.set(entry.recordingId, mb.artistCredit)
        if (mb.relationshipCredits || mb.works) related.set(entry.recordingId, mb)
      }
    }

    const nowIso = now.toISOString()
    if (toAdopt.length > 0) {
      await tx.execute(sql`
        update recordings r set
          mbid = v.mbid,
          title = v.title,
          artist_credit = v."artistCredit",
          primary_artist_id = v."primaryArtistId",
          duration_ms = v."durationMs",
          title_key = v."titleKey",
          match_key = v."matchKey",
          isrcs = coalesce(array(select jsonb_array_elements_text(v.isrcs)), '{}'::text[]),
          updated_at = ${nowIso}::timestamptz
        from jsonb_to_recordset(${JSON.stringify(toAdopt)}::jsonb) as v(
          id uuid, mbid uuid, title text, "artistCredit" text, "primaryArtistId" uuid,
          "durationMs" integer, "titleKey" text, "matchKey" text, isrcs jsonb
        )
        where r.id = v.id`)
    }
    if (toInsert.length > 0) {
      const insertedMbids = new Set<string>()
      for (let i = 0; i < toInsert.length; i += 2000) {
        const rows = await tx.insert(recordings).values(toInsert.slice(i, i + 2000)).onConflictDoNothing().returning({ mbid: recordings.mbid })
        for (const row of rows) if (row.mbid) insertedMbids.add(row.mbid)
      }
      if (insertedMbids.size < toInsert.length) {
        const conflicted = toInsert.filter((row) => !insertedMbids.has(row.mbid!))
        const resolved = await byMbids(tx, 'recordings', conflicted.map((row) => row.mbid!))
        const remap = new Map<string, { resolvedId: string; redirected: boolean }>()
        for (const row of conflicted) {
          const hit = resolved.get(row.mbid!)
          if (hit) remap.set(row.id!, { resolvedId: hit.resolvedId, redirected: hit.redirected })
        }
        for (const entry of flatEntries) {
          const hit = remap.get(entry.recordingId)
          if (!hit) continue
          const oldId = entry.recordingId
          entry.recordingId = hit.resolvedId
          entry.redirected = hit.redirected
          if (hit.redirected) {
            creditsByRecording.delete(oldId)
            related.delete(oldId)
          } else {
            const credits = creditsByRecording.get(oldId)
            if (credits) {
              creditsByRecording.delete(oldId)
              creditsByRecording.set(hit.resolvedId, credits)
            }
            const rel = related.get(oldId)
            if (rel) {
              related.delete(oldId)
              related.set(hit.resolvedId, rel)
            }
          }
        }
        for (const pair of toMerge) {
          const hit = remap.get(pair.intoId)
          if (hit) pair.intoId = hit.resolvedId
        }
      }
    }
    if (toMerge.length > 0) await mergeRecordings(toMerge, tx)
    if (toUpdateFull.size > 0) {
      await tx.execute(sql`
        update recordings r set
          mbid = v.mbid,
          title = v.title,
          artist_credit = v."artistCredit",
          primary_artist_id = v."primaryArtistId",
          duration_ms = v."durationMs",
          title_key = v."titleKey",
          match_key = v."matchKey",
          isrcs = array(
            select x from unnest(r.isrcs || coalesce(array(select jsonb_array_elements_text(v.isrcs)), '{}'::text[])) with ordinality as u(x, ord)
            group by x order by min(ord)
          ),
          updated_at = ${nowIso}::timestamptz
        from jsonb_to_recordset(${JSON.stringify([...toUpdateFull.values()])}::jsonb) as v(
          id uuid, mbid uuid, title text, "artistCredit" text, "primaryArtistId" uuid,
          "durationMs" integer, "titleKey" text, "matchKey" text, isrcs jsonb
        )
        where r.id = v.id`)
    }
    if (toUpdateRedirected.size > 0) {
      await tx.execute(sql`
        update recordings r set
          isrcs = array(
            select x from unnest(r.isrcs || coalesce(array(select jsonb_array_elements_text(v.isrcs)), '{}'::text[])) with ordinality as u(x, ord)
            group by x order by min(ord)
          ),
          updated_at = ${nowIso}::timestamptz
        from jsonb_to_recordset(${JSON.stringify([...toUpdateRedirected.values()])}::jsonb) as v(id uuid, isrcs jsonb)
        where r.id = v.id`)
    }

    if (creditsByRecording.size > 0) {
      const creditRecIds = [...creditsByRecording.keys()]
      await tx.execute(sql`delete from recording_artists where recording_id = any(${uuidArray(creditRecIds)})`)
      const creditRows: (typeof recordingArtists.$inferInsert)[] = []
      for (const [recordingId, credits] of creditsByRecording) {
        for (let position = 0; position < credits.length; position++) {
          const credit = credits[position]!
          creditRows.push({
            recordingId,
            position,
            artistId: artistIds.get(credit.mbid)!,
            creditedName: credit.name,
            joinPhrase: credit.joinPhrase,
          })
        }
      }
      for (let i = 0; i < creditRows.length; i += 4000) {
        await tx.insert(recordingArtists).values(creditRows.slice(i, i + 4000))
      }
    }

    // Deduplicate by (disc, position) keeping last, matching sequential upsert semantics.
    const uniqueTracks = new Map<string, typeof releaseTracks.$inferInsert>()
    for (const entry of flatEntries) {
      const { medium, track, key, recordingId } = entry
      uniqueTracks.set(key, {
        id: newId(),
        releaseId,
        disc: medium.position,
        position: track.position,
        mbid: track.mbid,
        recordingId,
        title: track.title,
        artistCredit: track.artistName,
        durationMs: track.durationMs ?? track.recording.durationMs,
        discTitle: medium.title || null,
      })
    }
    const trackValuesList = [...uniqueTracks.values()]
    for (let i = 0; i < trackValuesList.length; i += 2000) {
      const rows = await tx.insert(releaseTracks).values(trackValuesList.slice(i, i + 2000))
        .onConflictDoUpdate({
          target: [releaseTracks.releaseId, releaseTracks.disc, releaseTracks.position],
          set: {
            mbid: sql`excluded.mbid`,
            recordingId: sql`excluded.recording_id`,
            title: sql`excluded.title`,
            artistCredit: sql`excluded.artist_credit`,
            durationMs: sql`excluded.duration_ms`,
            discTitle: sql`excluded.disc_title`,
          },
        })
        .returning({ id: releaseTracks.id, disc: releaseTracks.disc, position: releaseTracks.position, recordingId: releaseTracks.recordingId })
      for (const row of rows) {
        tracks.set(`${row.disc}:${row.position}`, { recordingId: row.recordingId, releaseTrackId: row.id })
      }
    }
  }
  // A track MusicBrainz no longer lists on this release.
  const kept = [...tracks.values()].map((track) => track.releaseTrackId)
  await tx.delete(releaseTracks).where(and(eq(releaseTracks.releaseId, releaseId), kept.length > 0 ? notInArray(releaseTracks.id, kept) : undefined))
  await writeRecordingRelationships(tx, related, artistIds)
  return { albumId, releaseId, mergedAlbumIds, artistIds, tracks }
}

async function writeRecordingRelationships(
  tx: Transaction,
  related: ReadonlyMap<string, MbRelease['mediums'][number]['tracks'][number]['recording']>,
  artistIds: ReadonlyMap<string, string>,
) {
  if (related.size === 0) return
  const ids = [...related.keys()]
  await tx.delete(recordingCredits).where(inArray(recordingCredits.recordingId, ids))
  await tx.delete(recordingWorks).where(inArray(recordingWorks.recordingId, ids))
  const workRows = new Map([...related.values()].flatMap((recording) => (recording.works ?? []).map((work) => [work.mbid, work] as const)))
  const storedWorks = workRows.size > 0
    ? await tx.insert(works).values([...workRows.values()].map(({ mbid, title }) => ({ id: newId(), mbid, title })))
      .onConflictDoUpdate({ target: works.mbid, set: { title: sql`excluded.title` } }).returning({ id: works.id, mbid: works.mbid })
    : []
  const workIds = new Map(storedWorks.map(({ mbid, id }) => [mbid, id]))
  const credits = [...related].flatMap(([recordingId, recording]) => (recording.relationshipCredits ?? []).map(({ mbid, role, instrument }) => ({
    recordingId, artistId: artistIds.get(mbid)!, role, instrument,
  })))
  const links = [...related].flatMap(([recordingId, recording]) => (recording.works ?? []).map(({ mbid, movementName, movementNumber }) => ({
    recordingId, workId: workIds.get(mbid)!, movementName, movementNumber,
  })))
  if (credits.length > 0) await tx.insert(recordingCredits).values(credits).onConflictDoNothing()
  if (links.length > 0) await tx.insert(recordingWorks).values(links).onConflictDoNothing()
}

/**
 * Applies `input.release` to the files in the caller's transaction: upserts its artists,
 * album (release group), release, recordings and every medium's tracks, links assigned
 * files as `matched`, and attaches extras (when asked) as `unmatched` with no track.
 * Queues enrichment for the album and the artists it and its songs are credited to with
 * the transaction unless `deferEnrichment` is set. People only credited as songwriters,
 * producers or engineers are left for a visit to their page: an album has dozens, and each
 * costs a profile and a whole discography at MusicBrainz's one request a second.
 */
export async function applyMatch(tx: Transaction, input: ApplyInput): Promise<ApplyResult> {
  await lockUpserts(tx)
  const { release, evaluation } = input
  const now = new Date()

  const files = await tx.select({ id: mediaFiles.id, recordingId: mediaFiles.recordingId, releaseId: mediaFiles.releaseId, albumId: mediaFiles.albumId })
    .from(mediaFiles).where(inArray(mediaFiles.id, input.fileIds))
  const fileIds = new Set(files.map((file) => file.id))
  const linkedAlbumIds = [...new Set(files.flatMap((file) => (file.albumId ? [file.albumId] : [])))]
  const linkedRecordingIds = [...new Set(files.flatMap((file) => (file.recordingId ? [file.recordingId] : [])))]
  const linkedReleaseIds = [...new Set(files.flatMap((file) => (file.releaseId ? [file.releaseId] : [])))]

  const localAlbums = linkedAlbumIds.length === 0 ? [] : await tx.select({ id: albums.id, primaryArtistId: albums.primaryArtistId }).from(albums)
    .where(and(inArray(albums.id, linkedAlbumIds), isNull(albums.mbid), isNull(albums.mergedIntoId)))
  const localRecordings = linkedRecordingIds.length === 0 ? [] : await tx.select({ id: recordings.id, isrcs: recordings.isrcs }).from(recordings)
    .where(and(inArray(recordings.id, linkedRecordingIds), isNull(recordings.mbid), isNull(recordings.mergedIntoId)))
  const localReleaseIds = linkedReleaseIds.length === 0 ? [] : (await tx.select({ id: releases.id }).from(releases)
    .where(and(inArray(releases.id, linkedReleaseIds), isNull(releases.mbid)))).map((row) => row.id)
  // Adopting an edition replaces its tracks, so only one no other file (a locked one) uses.
  const sharedReleaseIds = new Set(localReleaseIds.length === 0 ? [] : (await tx.selectDistinct({ id: mediaFiles.releaseId }).from(mediaFiles)
    .where(and(inArray(mediaFiles.releaseId, localReleaseIds), notInArray(mediaFiles.id, input.fileIds)))).map((row) => row.id))

  // Artists credited on the local rows are the ones that may be adopted.
  const tagArtists = await tx.selectDistinct({ id: recordingCredits.artistId }).from(recordingCredits).where(inArray(recordingCredits.fileId, input.fileIds))
  const localArtistIds = new Set([...tagArtists.map(({ id }) => id), ...localAlbums.flatMap((album) => (album.primaryArtistId ? [album.primaryArtistId] : []))])
  if (localAlbums.length > 0) {
    for (const row of await tx.select({ id: albumArtists.artistId }).from(albumArtists).where(inArray(albumArtists.albumId, localAlbums.map((album) => album.id)))) localArtistIds.add(row.id)
  }
  if (localRecordings.length > 0) {
    for (const row of await tx.select({ id: recordingArtists.artistId }).from(recordingArtists).where(inArray(recordingArtists.recordingId, localRecordings.map((recording) => recording.id)))) localArtistIds.add(row.id)
  }

  // The album most of the files sit on is the one user data most likely points at.
  const counts = new Map<string, number>()
  for (const file of files) if (file.albumId) counts.set(file.albumId, (counts.get(file.albumId) ?? 0) + 1)
  const albumOrder = localAlbums.map((album) => album.id).sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))

  // Each track adopts the local recording of the file assigned to it.
  const pairs = new Map(evaluation.pairs.filter((pair) => fileIds.has(pair.fileId)).map((pair) => [`${pair.disc}:${pair.position}`, pair]))
  const recordingOf = new Map(files.map((file) => [file.id, file.recordingId]))
  const local = new Map(localRecordings.map((recording) => [recording.id, recording]))
  const adoptRecordings = new Map<string, { id: string; isrcs: string[] }>()
  for (const [key, pair] of pairs) {
    const recording = local.get(recordingOf.get(pair.fileId) ?? '')
    if (recording) adoptRecordings.set(key, recording)
  }

  // Each file keeps its own edition: a second edition of an album the server holds does not
  // take the album over from the first.
  const upserted = await upsertRelease(tx, release, {
    artistIds: [...localArtistIds],
    albumIds: albumOrder,
    releaseIds: localReleaseIds.filter((id) => !sharedReleaseIds.has(id)),
    recordings: adoptRecordings,
  }, { canonical: 'unless-held', movingFileIds: input.fileIds })
  const { albumId, releaseId } = upserted
  const links = new Map([...pairs].flatMap(([key, pair]) => {
    const track = upserted.tracks.get(key)
    return track ? [[pair.fileId, track] as const] : []
  }))

  const matchedFileIds: string[] = []
  const matchedRecordingIds: string[] = []
  const matchedTrackIds: string[] = []
  const unmatchedFileIds: string[] = []
  for (const file of files) {
    const link = links.get(file.id)
    if (link) {
      matchedFileIds.push(file.id)
      matchedRecordingIds.push(link.recordingId)
      matchedTrackIds.push(link.releaseTrackId)
    } else {
      unmatchedFileIds.push(file.id)
    }
  }
  const nowIso = now.toISOString()
  if (matchedFileIds.length > 0) {
    await tx.execute(sql`
      update media_files f set
        recording_id = v.recording_id,
        release_track_id = v.release_track_id,
        release_id = ${releaseId},
        album_id = ${albumId},
        match_status = 'matched',
        match_confidence = ${evaluation.score},
        match_locked = ${input.locked},
        match_source = ${input.source},
        updated_at = ${nowIso}::timestamptz
      from unnest(
        ${uuidArray(matchedFileIds)},
        ${uuidArray(matchedRecordingIds)},
        ${uuidArray(matchedTrackIds)}
      ) as v(id, recording_id, release_track_id)
      where f.id = v.id`)
  }
  if (unmatchedFileIds.length > 0) {
    const common = { matchLocked: input.locked, matchSource: input.source, updatedAt: now, matchStatus: 'unmatched' as const, matchConfidence: null }
    await tx.update(mediaFiles).set(input.attachExtras ? { ...common, releaseTrackId: null, releaseId, albumId } : common)
      .where(inArray(mediaFiles.id, unmatchedFileIds))
  }
  await deleteOrphanLocalReleases(tx, localReleaseIds.filter((id) => id !== releaseId))

  const artistIds = [...new Set(upserted.artistIds.values())]
  const performerIds = [...new Set(performerCredits(release).map((credit) => upserted.artistIds.get(credit.mbid)!))]
  if (!input.deferEnrichment) {
    await enqueue('enrichment.album', { albumId }, { singletonKey: albumId, tx })
    for (const artistId of performerIds) await enqueue('enrichment.artist', { artistId }, { singletonKey: artistId, tx })
  }
  return { albumId, releaseId, albumIds: [albumId, ...upserted.mergedAlbumIds], artistIds, performerIds }
}
