import path from 'node:path'
import { queryKeys, type DuplicateGroup, type DuplicatePage, type QualityPage, type RemoveDuplicate } from '@squirmy/contracts'
import { and, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import { db, type Transaction } from '../../database/client.js'
import { albums, libraryRoots, mediaFiles, recordings } from '../../database/schema.js'
import { conflict } from '../../lib/errors.js'
import { invalidate } from '../../realtime/index.js'
import { announceAvailability } from '../acquisition/resolve.js'
import { deleteLibraryFile } from './delete.js'
import { collectionFile, describeFile, fileJoins, hygieneColumns, revision, unchangedFile, type FileRow } from './hygiene-files.js'

const limit = 25
const durationTolerance = 2000
const normalizedTitle = sql`lower(btrim(coalesce(nullif(tags->>'title', ''), recordings.title)))`
const normalizedArtist = sql`lower(btrim(coalesce(nullif(tags->>'artist', ''), recordings.artist_credit)))`
const mbid = sql`lower(coalesce(recordings.mbid::text, tags->>'mbRecordingId'))`

type GroupRow = { key: string; reason: DuplicateGroup['reason']; ids: string[] }

function displayOrder(a: FileRow, b: FileRow) {
  return Number(b.file.lossless) - Number(a.file.lossless) ||
    (b.file.bitDepth ?? 0) - (a.file.bitDepth ?? 0) ||
    (b.file.bitrate ?? 0) - (a.file.bitrate ?? 0) ||
    a.file.relPath.localeCompare(b.file.relPath) || a.file.id.localeCompare(b.file.id)
}

async function audioDuplicateGroups(cursor: string, remaining: number): Promise<GroupRow[]> {
  if (cursor.startsWith('recording:') || cursor.startsWith('tags:')) return []
  if (cursor !== '' && !cursor.startsWith('audio:')) {
    return db.execute<GroupRow>(sql`
      select 'audio:' || audio_hash as key, 'audio' as reason, array_agg(id) as ids
      from media_files
      where ${collectionFile} and probe_stage >= 1 and audio_hash is not null
        and ('audio:' || audio_hash) > ${cursor}
      group by audio_hash
      having count(*) > 1
      order by key
      limit ${remaining}
    `)
  }
  // Two-step lookup: scan only the `media_files_audio_hash` index (zero heap fetches for
  // singletons), then check collection visibility only for hashes with >1 row.
  const groups: GroupRow[] = []
  let afterHash = cursor.startsWith('audio:') ? cursor.slice('audio:'.length) : undefined
  let chunkSize = remaining
  while (groups.length < remaining) {
    const candidates = await db.execute<{ audioHash: string }>(sql`
      select audio_hash as "audioHash"
      from media_files
      where audio_hash is not null ${afterHash === undefined ? sql`` : sql`and audio_hash > ${afterHash}`}
      group by audio_hash
      having count(*) > 1
      order by audio_hash
      limit ${chunkSize}
    `)
    if (candidates.length === 0) break
    const hashes = candidates.map((row) => row.audioHash)
    const matched = await db.execute<GroupRow>(sql`
      select 'audio:' || audio_hash as key, 'audio' as reason, array_agg(id) as ids
      from media_files
      where ${inArray(mediaFiles.audioHash, hashes)} and ${collectionFile} and probe_stage >= 1
      group by audio_hash
      having count(*) > 1
      order by audio_hash
      limit ${remaining - groups.length}
    `)
    groups.push(...matched)
    if (candidates.length < chunkSize) break
    afterHash = hashes[hashes.length - 1]
    chunkSize = Math.min(chunkSize * 2, 200)
  }
  return groups
}

async function recordingDuplicateGroups(cursor: string, remaining: number): Promise<GroupRow[]> {
  if (cursor.startsWith('tags:')) return []
  const byMbid = cursor === '' || cursor.startsWith('audio:') || cursor.startsWith('recording:')
  const afterFilter = cursor === '' || cursor.startsWith('audio:')
    ? sql``
    : cursor.startsWith('recording:')
      ? sql`and ${mbid} > ${cursor.slice('recording:'.length)}`
      : sql`and ('recording:' || ${mbid}) > ${cursor}`
  // Hash-aggregate first without ORDER BY so Postgres never sorts all singletons, then
  // fetch file ids only for the page's winning MBIDs.
  return db.execute<GroupRow>(sql`
    with dup_mbids as materialized (
      select ${mbid} as mbid, bool_or(recordings.mbid is null) as from_tag
      from media_files
      left join recordings on recordings.id = media_files.recording_id
      where ${collectionFile} and media_files.probe_stage >= 1
        and (recordings.mbid is not null or media_files.tags ? 'mbRecordingId')
        and coalesce(recordings.mbid::text, media_files.tags->>'mbRecordingId') is not null
        ${afterFilter}
      group by 1
      having count(*) > 1
    ),
    page_mbids as materialized (
      select mbid, from_tag from dup_mbids
      order by ${byMbid ? sql`mbid` : sql`('recording:' || mbid)`}
      limit ${remaining}
    ),
    matched_files as (
      select recordings.mbid::text as mbid, media_files.id
      from recordings
      join media_files on media_files.recording_id = recordings.id
      where recordings.mbid = any(array(
        select mbid::uuid from page_mbids
        where mbid ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ))
        and ${collectionFile} and media_files.probe_stage >= 1
      union all
      select lower(media_files.tags->>'mbRecordingId') as mbid, media_files.id
      from media_files
      left join recordings on recordings.id = media_files.recording_id
      where exists (select 1 from page_mbids where from_tag)
        and recordings.mbid is null
        and media_files.tags ? 'mbRecordingId'
        and lower(media_files.tags->>'mbRecordingId') in (select mbid from page_mbids where from_tag)
        and ${collectionFile} and media_files.probe_stage >= 1
    )
    select 'recording:' || p.mbid as key, 'recording' as reason, array_agg(m.id) as ids
    from page_mbids p
    join matched_files m on m.mbid = p.mbid
    group by p.mbid
    order by ${byMbid ? sql`p.mbid` : sql`key`}
  `)
}

/** Each tag match spans at most two seconds. Adjacent overlapping matches remain distinct. */
async function tagDuplicateGroups(cursor: string, remaining: number): Promise<GroupRow[]> {
  const afterFilter = cursor === '' || cursor.startsWith('audio:') || cursor.startsWith('recording:')
    ? sql``
    : sql`where key > ${cursor}`
  return db.execute<GroupRow>(sql`
    with tagged as (
      select media_files.id, media_files.duration_ms,
        ${normalizedArtist} as artist, ${normalizedTitle} as title
      from media_files
      left join recordings on recordings.id = media_files.recording_id
      where ${collectionFile} and media_files.probe_stage >= 1 and media_files.duration_ms > 0
    ),
    dup_hashes as materialized (
      select hashtextextended(artist, hashtextextended(title, 0)) as h
      from tagged
      where artist <> '' and title <> ''
      group by 1
      having count(*) > 1
    ),
    files as materialized (
      select t.id, t.artist, t.title, t.duration_ms
      from tagged t
      where t.artist <> '' and t.title <> ''
        and hashtextextended(t.artist, hashtextextended(t.title, 0)) in (select h from dup_hashes)
    ),
    groups as (
      select 'tags:' || md5(json_build_array(f.artist, f.title, a.duration_ms)::text) as key, 'tags' as reason, f.id
      from files f
      join (
        select *, lag(last) over (partition by artist, title order by duration_ms) as previous_last
        from (
          select *, max(duration_ms) over (partition by artist, title order by duration_ms
            range between current row and ${durationTolerance} following) as last
          from (select distinct artist, title, duration_ms from files) durations
        ) ranges
      ) a on a.artist = f.artist and a.title = f.title and f.duration_ms between a.duration_ms and a.last
      where a.previous_last is null or a.last > a.previous_last
    )
    select key, reason, array_agg(id) as ids from groups
    ${afterFilter}
    group by key, reason having count(*) > 1 order by key limit ${remaining}
  `)
}

// Compare physical copies, distinguished by root and scan group. Album titles/artist identify
// a likely match across local editions; the UI leaves individual removal to the recording view.
async function albumDuplicateGroups(cursor: string, remaining: number): Promise<GroupRow[]> {
  // Pre-aggregate per album_id with min/max instead of count(distinct ...) so Postgres uses
  // HashAggregate with zero temp sort spill.
  return db.execute<GroupRow>(sql`
    with by_album as (
      select album_id,
        min(root_id::text) as min_r, max(root_id::text) as max_r,
        min(group_key) as min_g, max(group_key) as max_g
      from media_files
      where ${collectionFile} and media_files.probe_stage >= 1
        and media_files.group_key is not null and media_files.album_id is not null
      group by album_id
    ),
    dup_albums as (
      select albums.match_key as album_key
      from by_album b
      join albums on albums.id = b.album_id
      where ('album:' || md5(albums.match_key)) > ${cursor}
      group by albums.match_key
      having min(b.min_r) <> max(b.max_r) or min(b.min_g) <> max(b.max_g)
      order by ('album:' || md5(albums.match_key))
      limit ${remaining}
    )
    select 'album:' || md5(d.album_key) as key, 'album' as reason, array_agg(media_files.id) as ids
    from dup_albums d
    join albums on albums.match_key = d.album_key
    join media_files on media_files.album_id = albums.id
    where ${collectionFile} and media_files.probe_stage >= 1
    group by d.album_key
    having count(*) > 1
    order by key
  `)
}

export async function listDuplicates(kind: 'recordings' | 'albums', cursor = ''): Promise<DuplicatePage> {
  const needed = limit + 1
  const groups: GroupRow[] = []
  if (kind === 'albums') {
    groups.push(...await albumDuplicateGroups(cursor, needed))
  } else {
    // Cursor keys are strictly ordered by prefix ('audio:' < 'recording:' < 'tags:'), so run
    // each branch in prefix order and stop once a page + lookahead is filled.
    for (const fetchBranch of [audioDuplicateGroups, recordingDuplicateGroups, tagDuplicateGroups]) {
      const remaining = needed - groups.length
      if (remaining <= 0) break
      groups.push(...await fetchBranch(cursor, remaining))
    }
  }
  const page = groups.slice(0, limit)
  if (!page.length) return { items: [], nextCursor: null }
  const rows = await db.select(hygieneColumns).from(mediaFiles)
    .innerJoin(libraryRoots, fileJoins.root).leftJoin(albums, fileJoins.album).leftJoin(recordings, fileJoins.recording)
    .where(and(collectionFile, inArray(mediaFiles.id, [...new Set(page.flatMap(group => group.ids))])))
  const byId = new Map(rows.map(row => [row.file.id, row]))
  const items = page.flatMap(group => {
    const files = group.ids.flatMap(id => byId.get(id) ?? []).sort(group.reason === 'album'
      ? (a, b) => path.join(a.root.path, a.file.relPath).localeCompare(path.join(b.root.path, b.file.relPath))
      : displayOrder).map(describeFile)
    if (files.length < 2) return []
    const first = files[0]!
    return [{ id: group.key, reason: group.reason, label: group.reason === 'album' ? first.album ?? first.title : first.title,
      files, bestId: group.reason === 'album' ? null : first.id }]
  })
  return { items, nextCursor: groups.length > limit ? page.at(-1)!.key : null }
}

export async function listLowQuality(cursor?: string): Promise<QualityPage> {
  const rows = await db.select(hygieneColumns).from(mediaFiles)
    .innerJoin(libraryRoots, fileJoins.root).leftJoin(albums, fileJoins.album).leftJoin(recordings, fileJoins.recording)
    .where(and(collectionFile, eq(mediaFiles.lossless, false), lt(mediaFiles.bitrate, 192000),
      gt(mediaFiles.bitrate, 0), cursor ? gt(mediaFiles.id, cursor) : undefined))
    .orderBy(mediaFiles.id).limit(limit + 1)
  return { items: rows.slice(0, limit).map(describeFile), nextCursor: rows.length > limit ? rows[limit - 1]!.file.id : null }
}

async function loadPair(tx: Transaction, fileId: string, keepId: string) {
  return tx.select({
    file: mediaFiles, root: libraryRoots, mbid,
    title: normalizedTitle, artist: normalizedArtist,
  }).from(mediaFiles).innerJoin(libraryRoots, fileJoins.root).leftJoin(recordings, fileJoins.recording)
    .where(and(collectionFile, inArray(mediaFiles.id, [fileId, keepId])))
    .for('update', { of: [mediaFiles, libraryRoots] })
}

export async function removeDuplicate(fileId: string, request: RemoveDuplicate) {
  const removed = await deleteLibraryFile(fileId, {
    where: and(collectionFile, eq(libraryRoots.enabled, true)), tidy: false,
    async beforeUnlink(tx) {
      const pair = await loadPair(tx, fileId, request.keepId)
      const file = pair.find(row => row.file.id === fileId)
      const keep = pair.find(row => row.file.id === request.keepId)
      if (!file || !keep || keep === file || revision(file.file) !== request.revision) {
        throw conflict('The copies have changed. Refresh the list and choose again.', 'duplicate_changed')
      }
      const duplicate = request.reason === 'audio' ? file.file.audioHash && file.file.audioHash === keep.file.audioHash
        : request.reason === 'recording' ? file.mbid && file.mbid === keep.mbid
          : file.title && file.artist && file.title === keep.title && file.artist === keep.artist &&
            Math.min(file.file.durationMs, keep.file.durationMs) > 0 && Math.abs(file.file.durationMs - keep.file.durationMs) <= durationTolerance
      if (!duplicate) throw conflict('The files no longer match as duplicates', 'duplicate_changed')
      await unchangedFile(file.root, file.file)
      await unchangedFile(keep.root, keep.file)
    },
  })
  if (!removed) throw conflict('Only present copies in enabled managed folders can be deleted', 'duplicate_changed')
  if (removed.recordingId) await announceAvailability([removed.recordingId])
  await invalidate('all', [queryKeys.library(), queryKeys.home(), ...(removed.albumId ? [queryKeys.album(removed.albumId)] : [])])
}
