import { sql, type SQL } from 'drizzle-orm'
import type { Executor } from '../../database/client.js'
import { uuidArray } from '../catalog/sql.js'

/**
 * Serializes the jobs that create, relink and delete local catalog rows (ingest, move
 * detection, purge, root removal), so two of them never create the same artist twice or
 * delete a row the other is linking. Held until the transaction ends.
 */
export async function lockCatalog(tx: Executor) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('squirmy:library-catalog'))`)
}

export type OrphanCandidates = {
  albumIds?: readonly (string | null)[]
  releaseIds?: readonly (string | null)[]
  recordingIds?: readonly (string | null)[]
  artistIds?: readonly (string | null)[]
}

const ids = (values: readonly (string | null)[] | undefined) => [...new Set((values ?? []).filter((value): value is string => Boolean(value)))]

/** `true` for a full sweep, otherwise membership in the candidate ids. */
function within(column: SQL, values: string[] | undefined): SQL {
  if (values === undefined) return sql`true`
  if (values.length === 0) return sql`false`
  return sql`${column} = any(${uuidArray(values)})`
}

const noUserData = (type: 'album' | 'recording' | 'artist', column: SQL) => sql`
  not exists (select 1 from likes where entity_type = ${type} and entity_id = ${column})
  and not exists (select 1 from ratings where entity_type = ${type} and entity_id = ${column})
  ${type === 'artist'
    ? sql`and not exists (select 1 from blocked_artists where artist_id = ${column})`
    : sql`and not exists (select 1 from wants where entity_type = ${type} and entity_id = ${column})
  and not exists (select 1 from playlist_items where ${sql.raw(`${type}_id`)} = ${column})
  and not exists (select 1 from plays where ${sql.raw(`${type}_id`)} = ${column})
  and not exists (select 1 from shares where ${sql.raw(`${type}_id`)} = ${column})
  ${type === 'recording' ? sql`and not exists (select 1 from blocked_tracks where recording_id = ${column})` : sql``}`}`

async function column(tx: Executor, query: SQL): Promise<string[]> {
  const rows = await tx.execute<{ id: string }>(query)
  return rows.map((row) => row.id)
}

/**
 * Deletes local-only catalog rows (no MusicBrainz id, not a merge redirect) that no file
 * links and no user data (library saves, ratings, wants, playlist items, plays) points at. Stubs
 * from catalog searches (albums and artists at `detail_level` 0, recordings with an
 * external id) are left to the search module's own cleanup:
 *
 * - release tracks of file-built releases that still have files, when no file is on them;
 * - albums, with their releases and tracks;
 * - releases without files when their album has another release;
 * - recordings on no release track;
 * - artists credited nowhere.
 *
 * With `scope`, only those rows (and rows their deletion frees) are considered; without
 * it the whole catalog is swept. Run it inside the transaction that unlinked the files.
 */
export async function removeOrphans(tx: Executor, scope?: OrphanCandidates) {
  const sweep = scope === undefined
  const albumIds = sweep ? undefined : ids(scope.albumIds)
  const releaseIds = sweep ? undefined : ids(scope.releaseIds)
  const recordingIds = sweep ? undefined : ids(scope.recordingIds)
  const artistIds = sweep ? undefined : ids(scope.artistIds)
  const freedRecordings: string[] = []
  const freedArtists: string[] = []

  if (sweep || releaseIds!.length > 0) {
    freedRecordings.push(...await column(tx, sql`
      delete from release_tracks rt using releases r
      where rt.release_id = r.id and r.fetched_at is null and ${within(sql`r.id`, releaseIds)}
        and not exists (select 1 from media_files f where f.release_track_id = rt.id)
        and exists (select 1 from media_files f where f.release_id = r.id)
      returning rt.recording_id as id`))
  }

  const albums = !sweep && albumIds!.length === 0 ? [] : await column(tx, sql`
    select a.id from albums a
    where a.mbid is null and a.merged_into_id is null and a.detail_level > 0 and ${within(sql`a.id`, albumIds)}
      and not exists (select 1 from media_files f where f.album_id = a.id)
      and not exists (select 1 from releases r join media_files f on f.release_id = r.id where r.album_id = a.id)
      and not exists (select 1 from external_ids e where e.entity_type = 'album' and e.entity_id = a.id)
      and not exists (select 1 from releases r where r.album_id = a.id and (r.mbid is not null or r.fetched_at is not null))
      and not exists (select 1 from albums merged where merged.merged_into_id = a.id)
      and not exists (select 1 from recordings hinted where hinted.album_hint_id = a.id)
      and not exists (select 1 from acquisition_jobs j where j.album_id = a.id and j.status not in ('completed', 'failed', 'rejected'))
      and ${noUserData('album', sql`a.id`)}`)
  if (albums.length > 0) {
    const albumArr = uuidArray(albums)
    freedRecordings.push(...await column(tx, sql`
      select rt.recording_id as id from release_tracks rt join releases r on r.id = rt.release_id where r.album_id = any(${albumArr})`))
    freedArtists.push(...await column(tx, sql`
      select artist_id as id from album_artists where album_id = any(${albumArr})
      union select primary_artist_id from albums where id = any(${albumArr}) and primary_artist_id is not null`))
    await tx.execute(sql`delete from albums where id = any(${albumArr})`)
  }

  const releaseRows = !sweep && releaseIds!.length === 0 ? [] : await tx.execute<{ id: string; albumId: string }>(sql`
    select r.id, r.album_id as "albumId" from releases r
    where r.mbid is null and ${within(sql`r.id`, releaseIds)}
      and not exists (select 1 from media_files f where f.release_id = r.id)
      and exists (select 1 from releases other where other.album_id = r.album_id and other.id <> r.id)`)
  if (releaseRows.length > 0) {
    const deletedReleaseIds = releaseRows.map((row) => row.id)
    const releaseAlbumIds = [...new Set(releaseRows.map((row) => row.albumId))]
    const releaseArr = uuidArray(deletedReleaseIds)
    freedRecordings.push(...await column(tx, sql`select recording_id as id from release_tracks where release_id = any(${releaseArr})`))
    await tx.execute(sql`delete from releases where id = any(${releaseArr})`)
    await tx.execute(sql`
      update albums a set canonical_release_id = (select r.id from releases r where r.album_id = a.id order by r.created_at limit 1)
      where a.id = any(${uuidArray(releaseAlbumIds)}) and a.canonical_release_id = any(${releaseArr})`)
  }

  const recordingCandidates = sweep ? undefined : ids([...recordingIds!, ...freedRecordings])
  const recordings = !sweep && recordingCandidates!.length === 0 ? [] : await column(tx, sql`
    select rec.id from recordings rec
    where rec.mbid is null and rec.merged_into_id is null
      and ${within(sql`rec.id`, recordingCandidates)}
      and not exists (select 1 from media_files f where f.recording_id = rec.id)
      and not exists (select 1 from release_tracks rt where rt.recording_id = rec.id)
      and not exists (select 1 from external_ids e where e.entity_type = 'recording' and e.entity_id = rec.id)
      and not exists (select 1 from recordings merged where merged.merged_into_id = rec.id)
      and not exists (select 1 from acquisition_jobs j where (j.recording_id = rec.id or rec.id = any(j.recording_ids)) and j.status not in ('completed', 'failed', 'rejected'))
      and ${noUserData('recording', sql`rec.id`)}`)
  if (recordings.length > 0) {
    const recArr = uuidArray(recordings)
    freedArtists.push(...await column(tx, sql`
      select artist_id as id from recording_artists where recording_id = any(${recArr})
      union select primary_artist_id from recordings where id = any(${recArr}) and primary_artist_id is not null`))
    await tx.execute(sql`delete from recordings where id = any(${recArr})`)
  }

  if (sweep) {
    await tx.execute(sql`delete from works w where not exists (select 1 from recording_works rw where rw.work_id = w.id)`)
  }

  const artistCandidates = sweep ? undefined : ids([...artistIds!, ...freedArtists])
  if (sweep || artistCandidates!.length > 0) {
    await tx.execute(sql`
      delete from artists ar
      where ar.mbid is null and ar.merged_into_id is null and ar.detail_level > 0
        and ${within(sql`ar.id`, artistCandidates)}
        and not exists (select 1 from external_ids e where e.entity_type = 'artist' and e.entity_id = ar.id)
        and not exists (select 1 from artists merged where merged.merged_into_id = ar.id)
        and not exists (select 1 from album_artists aa where aa.artist_id = ar.id)
        and not exists (select 1 from recording_artists ra where ra.artist_id = ar.id)
        and not exists (select 1 from recording_credits rc where rc.artist_id = ar.id)
        and not exists (select 1 from albums a where a.primary_artist_id = ar.id)
        and not exists (select 1 from recordings rec where rec.primary_artist_id = ar.id)
        and ${noUserData('artist', sql`ar.id`)}`)
  }
}
