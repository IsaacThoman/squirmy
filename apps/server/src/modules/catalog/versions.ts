/**
 * Editions and versions (docs/architecture.md, "Editions and versions").
 *
 * An album is a release group; its releases are editions. A file's edition is its release
 * when that release has a MusicBrainz id, else the album's display release (its canonical
 * release): a track list built from tags, a store or deliveries shows the album as it is
 * shown, and is not an edition of its own. A *version* is an edition and a quality tier the
 * server holds files of: present ones, or a provider's holdings (`heldFile`), which are in
 * the collection and play for everyone. Users pick which version of an album, or of one song,
 * plays by default (`version_picks`); the file choice of every playback path reads the
 * picks through `filePreferences` or `pickedFirst`.
 */
import { queryKeys, type AlbumVersion, type AudioTier, type TrackVersion, type TrackVersions, type VersionPickRequest, type VersionPickType } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { notFound } from '../../lib/errors.js'
import { invalidate } from '../../realtime/index.js'
import { activeProviders } from '../acquisition/providers.js'
import { syncVersionPick } from '../sessions/service.js'
import { codecFamily, dolbyDigitalPlusCodecs } from '../streaming/profiles.js'
import { fetchMissingOf } from '../userdata/library.js'
import { canonicalRelease, canonicalReleaseText, heldFile } from './availability.js'
import { resolveOne } from './redirects.js'
import { uuidArray } from './sql.js'

const tierRank: Record<AudioTier, number> = { hi_res_lossless: 0, lossless: 1, lossy: 2, dolby_atmos: 3 }

/** SQL condition for multichannel Dolby Digital Plus on a `media_files` alias. */
export function isDolbyAtmosFile(file: string): SQL {
  return sql`(lower(${sql.raw(`${file}.codec`)}) in (${sql.join(dolbyDigitalPlusCodecs.map((codec) => sql`${codec}`), sql`, `)})
    and coalesce(${sql.raw(`${file}.channels`)}, 0) > 2)`
}

/**
 * SQL for the tier of a `media_files` row (alias given): the line client-core's quality
 * badge draws, lossless above 48 kHz or 16 bits being hi-res.
 */
export function tierOf(file: string): SQL {
  const row = sql.raw(file)
  return sql`(case when ${row}.lossless and (coalesce(${row}.sample_rate, 0) > 48000 or coalesce(${row}.bit_depth, 0) > 16) then 'hi_res_lossless'
    when ${row}.lossless then 'lossless' when ${isDolbyAtmosFile(file)} then 'dolby_atmos' else 'lossy' end)`
}

export function tierMatchesFile(file: string, tier: AudioTier): SQL {
  return sql`${tierOf(file)} = ${tier}`
}

/**
 * SQL for the edition of a `media_files` row (alias given): its release when that has a
 * MusicBrainz id and is of the file's album, else the album's display release. Null for a
 * file on no album.
 */
export function editionOf(file: string): SQL {
  return sql.raw(`(case when exists (select 1 from releases own where own.id = ${file}.release_id and own.mbid is not null and own.album_id = ${file}.album_id)
    then ${file}.release_id
    else (select ${canonicalReleaseText('shown')} from albums shown where shown.id = ${file}.album_id) end)`)
}

export const versionId = (releaseId: string, tier: AudioTier) => `${releaseId}:${tier}`

export function parseVersionId(id: string): { releaseId: string; tier: AudioTier } {
  const [releaseId, tier] = id.split(':') as [string, AudioTier]
  return { releaseId, tier }
}

/**
 * SQL: whether a file (alias) is in the version the user picked for `kind`'s entity: the
 * song (`recording`, entity `entity`) or the file's own album (`album`).
 */
export function pickedBy(userId: string, kind: 'album' | 'recording', file: string, entity?: SQL): SQL {
  const entityId = kind === 'album' ? sql.raw(`${file}.album_id`) : entity!
  return sql`exists (select 1 from version_picks pick
    where pick.user_id = ${userId} and pick.entity_type = ${kind} and pick.entity_id = ${entityId}
      and pick.release_id = ${editionOf(file)} and pick.tier = ${tierOf(file)})`
}

type HeldFile = {
  id: string
  recordingId: string | null
  albumId: string | null
  releaseId: string | null
  edition: string | null
  tier: AudioTier
  codec: string
  container: string
  relPath: string
  sampleRate: number | null
  bitDepth: number | null
  bitrate: number | null
}

type EditionRow = {
  id: string
  mbid: string | null
  title: string
  disambiguation: string | null
  releaseDate: string | null
  country: string | null
  label: string | null
  catalogNumber: string | null
  format: string | null
  trackCount: number
}

async function editionRows(ids: readonly string[]): Promise<Map<string, EditionRow & { recordings: Set<string> }>> {
  if (ids.length === 0) return new Map()
  const [rows, tracks] = await Promise.all([
    db.execute<EditionRow>(sql`
      select id, mbid, title, disambiguation, release_date as "releaseDate", country, label, catalog_number as "catalogNumber", format,
        track_count as "trackCount"
      from releases where id = any(${uuidArray(ids)})`),
    db.execute<{ releaseId: string; recordingId: string }>(sql`
      select release_id as "releaseId", recording_id as "recordingId" from release_tracks where release_id = any(${uuidArray(ids)})`),
  ])
  const byRelease = new Map(rows.map((row) => [row.id, { ...row, recordings: new Set<string>() }]))
  for (const track of tracks) byRelease.get(track.releaseId)?.recordings.add(track.recordingId)
  return byRelease
}

/** The most common value, the first seen on a tie. */
function mode<T>(values: readonly T[]): T {
  const counts = new Map<T, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])[0]![0]
}

function quality(tier: AudioTier, files: readonly HeldFile[]) {
  const rates = files.flatMap((file) => (file.bitrate ? [file.bitrate] : []))
  return {
    tier,
    codec: mode(files.map((file) => codecFamily(file))),
    sampleRate: mode(files.map((file) => file.sampleRate)),
    bitDepth: mode(files.map((file) => file.bitDepth)),
    bitrate: rates.length > 0 ? Math.round(rates.reduce((sum, rate) => sum + rate, 0) / rates.length) : null,
  }
}

function facts(edition: EditionRow, files: readonly HeldFile[], tier: AudioTier) {
  return {
    id: versionId(edition.id, tier),
    title: edition.title,
    disambiguation: edition.disambiguation || null,
    releaseDate: edition.releaseDate,
    country: edition.country,
    label: edition.label,
    catalogNumber: edition.catalogNumber,
    format: edition.format,
    identified: edition.mbid !== null && files.some((file) => file.releaseId === edition.id),
    quality: quality(tier, files),
  }
}

const heldFileColumns = sql.raw(`f.id, f.recording_id as "recordingId", f.album_id as "albumId", f.release_id as "releaseId",
  f.codec, f.container, f.rel_path as "relPath", f.sample_rate as "sampleRate", f.bit_depth as "bitDepth", f.bitrate`)

export type AlbumVersions = {
  /** Oldest edition first, best tier first within one. */
  versions: AlbumVersion[]
  /** The album's display release (canonical, else the release with the most tracks), or null. */
  displayReleaseId: string | null
}

/** The versions of an album the server holds files of. The id must already be redirect-resolved. */
export async function albumVersions(albumId: string): Promise<AlbumVersions> {
  const [[album], files] = await Promise.all([
    db.execute<{ displayReleaseId: string | null }>(sql`select ${canonicalRelease('a')} as "displayReleaseId" from albums a where a.id = ${albumId}`),
    db.execute<HeldFile>(sql`
      select ${heldFileColumns}, ${editionOf('f')} as edition, ${tierOf('f')} as tier
      from media_files f where f.album_id = ${albumId} and ${heldFile('f')}
      order by f.rel_path collate "C"`),
  ])
  const groups = new Map<string, { edition: string; tier: AudioTier; files: HeldFile[] }>()
  for (const file of files) {
    if (!file.edition) continue
    const key = versionId(file.edition, file.tier)
    const group = groups.get(key) ?? { edition: file.edition, tier: file.tier, files: [] }
    group.files.push(file)
    groups.set(key, group)
  }
  const editions = await editionRows([...new Set([...groups.values()].map((group) => group.edition))])
  const versions = [...groups.values()].flatMap(({ edition, tier, files: held }) => {
    const row = editions.get(edition)
    if (!row) return []
    const owned = new Set(held.flatMap((file) => (file.recordingId && row.recordings.has(file.recordingId) ? [file.recordingId] : [])))
    return [{ ...facts(row, held, tier), trackCount: row.trackCount, ownedTrackCount: owned.size, date: row.releaseDate }]
  })
  versions.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999')
    || parseVersionId(a.id).releaseId.localeCompare(parseVersionId(b.id).releaseId)
    || tierRank[a.quality.tier] - tierRank[b.quality.tier])
  return { versions: versions.map(({ date: _date, ...version }) => version), displayReleaseId: album?.displayReleaseId ?? null }
}

/** Which of two versions is the better copy: complete, then tier, then more songs, then bitrate. */
function betterVersion(a: AlbumVersion, b: AlbumVersion): number {
  const complete = (version: AlbumVersion) => (version.trackCount > 0 && version.ownedTrackCount >= version.trackCount ? 0 : 1)
  return complete(a) - complete(b)
    || tierRank[a.quality.tier] - tierRank[b.quality.tier]
    || b.ownedTrackCount - a.ownedTrackCount
    || (b.quality.bitrate ?? 0) - (a.quality.bitrate ?? 0)
    || a.id.localeCompare(b.id)
}

async function pickOf(userId: string, kind: 'album' | 'recording', entityId: string): Promise<string | null> {
  const [row] = await db.execute<{ releaseId: string; tier: AudioTier }>(sql`
    select release_id as "releaseId", tier from version_picks where user_id = ${userId} and entity_type = ${kind} and entity_id = ${entityId}`)
  return row ? versionId(row.releaseId, row.tier) : null
}

export type ShownVersion = AlbumVersions & {
  /** The viewer's pick, when it names a version the server holds. */
  pickedId: string | null
  /** The edition whose track list the page lists, or null for the display release with nothing held. */
  editionId: string | null
}

/**
 * The album's versions and the edition its page lists for `userId`: the edition of their
 * pick, else the display release, else (no file is of the display release, but files of
 * other editions are) the best version's edition.
 */
export async function shownVersion(userId: string, albumId: string, options: { canAcquire?: boolean } = {}): Promise<ShownVersion> {
  const [held, picked] = await Promise.all([albumVersions(albumId), pickOf(userId, 'album', albumId)])
  const pick = held.versions.find((version) => version.id === picked)
  if (pick) return { ...held, pickedId: pick.id, editionId: parseVersionId(pick.id).releaseId }
  if (picked && options.canAcquire) {
    const { releaseId } = parseVersionId(picked)
    const [exists] = await db.execute<{ id: string }>(sql`select id from releases where id = ${releaseId} and album_id = ${albumId}`)
    if (exists) return { ...held, pickedId: picked, editionId: releaseId }
  }
  const displayHeld = held.versions.some((version) => parseVersionId(version.id).releaseId === held.displayReleaseId)
  const best = displayHeld || held.versions.length === 0 ? null : [...held.versions].sort(betterVersion)[0]!
  return { ...held, pickedId: null, editionId: best ? parseVersionId(best.id).releaseId : held.displayReleaseId }
}

export type ShownVersionWithFiles = ShownVersion & {
  /** Held recording ids (present or a holding) on the chosen edition, ordered by `rel_path collate "C", recording_id`. */
  editionRecordings: string[]
}

/**
 * Batched `shownVersion` for sync (`canAcquire: false`): resolves held versions, viewer
 * picks, display editions, and ordered edition files for every album in `albumIds` in a
 * fixed number of queries. Every id must already be redirect-resolved.
 */
export async function shownVersions(userId: string, albumIds: readonly string[]): Promise<Map<string, ShownVersionWithFiles>> {
  const unique = [...new Set(albumIds)]
  const result = new Map<string, ShownVersionWithFiles>()
  if (unique.length === 0) return result
  const idArray = uuidArray(unique)
  const [albums, files, picks] = await Promise.all([
    db.execute<{ id: string; displayReleaseId: string | null }>(sql`
      select a.id, ${canonicalRelease('a')} as "displayReleaseId" from albums a where a.id = any(${idArray})`),
    db.execute<Omit<HeldFile, 'edition'> & { ownEdition: string | null }>(sql`
      select ${heldFileColumns}, own.id as "ownEdition", ${tierOf('f')} as tier
      from media_files f
      left join releases own on own.id = f.release_id and own.mbid is not null and own.album_id = f.album_id
      where f.album_id = any(${idArray}) and ${heldFile('f')}
      order by f.album_id, f.rel_path collate "C", f.recording_id`),
    db.execute<{ albumId: string; releaseId: string; tier: AudioTier }>(sql`
      select entity_id as "albumId", release_id as "releaseId", tier from version_picks
      where user_id = ${userId} and entity_type = 'album' and entity_id = any(${idArray})`),
  ])
  const displayByAlbum = new Map(albums.map((album) => [album.id, album.displayReleaseId]))
  const groupsByAlbum = new Map<string, Map<string, { edition: string; tier: AudioTier; files: HeldFile[] }>>()
  const recordingsByAlbumEdition = new Map<string, string[]>()
  const allEditions = new Set<string>()
  for (const row of files) {
    if (!row.albumId) continue
    const edition = row.ownEdition ?? displayByAlbum.get(row.albumId) ?? null
    if (!edition) continue
    const file: HeldFile = { ...row, edition }
    allEditions.add(edition)
    if (file.recordingId) {
      const key = `${row.albumId}|${edition}`
      const list = recordingsByAlbumEdition.get(key)
      if (list) list.push(file.recordingId)
      else recordingsByAlbumEdition.set(key, [file.recordingId])
    }
    let groups = groupsByAlbum.get(row.albumId)
    if (!groups) {
      groups = new Map()
      groupsByAlbum.set(row.albumId, groups)
    }
    const key = versionId(edition, file.tier)
    const group = groups.get(key) ?? { edition, tier: file.tier, files: [] }
    group.files.push(file)
    groups.set(key, group)
  }
  const editions = await editionRows([...allEditions])
  const pickByAlbum = new Map(picks.map((row) => [row.albumId, versionId(row.releaseId, row.tier)]))
  for (const album of albums) {
    const groups = groupsByAlbum.get(album.id)
    const versions = groups
      ? [...groups.values()].flatMap(({ edition, tier, files: held }) => {
          const row = editions.get(edition)
          if (!row) return []
          const owned = new Set(held.flatMap((file) => (file.recordingId && row.recordings.has(file.recordingId) ? [file.recordingId] : [])))
          return [{ ...facts(row, held, tier), trackCount: row.trackCount, ownedTrackCount: owned.size, date: row.releaseDate }]
        })
      : []
    versions.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999')
      || parseVersionId(a.id).releaseId.localeCompare(parseVersionId(b.id).releaseId)
      || tierRank[a.quality.tier] - tierRank[b.quality.tier])
    const cleanVersions = versions.map(({ date: _date, ...version }) => version)
    const picked = pickByAlbum.get(album.id) ?? null
    const pick = cleanVersions.find((version) => version.id === picked)
    let pickedId: string | null = null
    let editionId: string | null
    if (pick) {
      pickedId = pick.id
      editionId = parseVersionId(pick.id).releaseId
    } else {
      const displayHeld = cleanVersions.some((version) => parseVersionId(version.id).releaseId === album.displayReleaseId)
      const best = displayHeld || cleanVersions.length === 0 ? null : [...cleanVersions].sort(betterVersion)[0]!
      editionId = best ? parseVersionId(best.id).releaseId : album.displayReleaseId
    }
    result.set(album.id, {
      versions: cleanVersions,
      displayReleaseId: album.displayReleaseId,
      pickedId,
      editionId,
      editionRecordings: editionId ? recordingsByAlbumEdition.get(`${album.id}|${editionId}`) ?? [] : [],
    })
  }
  return result
}

/**
 * The versions of one song the server holds: an edition of an album it is on, in a tier,
 * described by the best file of it. The requested album's first, then best tier, then
 * higher bitrate. The id must already be redirect-resolved.
 */
export async function trackVersions(userId: string, recordingId: string, albumId?: string): Promise<TrackVersions> {
  const files = await db.execute<HeldFile & { albumTitle: string }>(sql`
    select ${heldFileColumns}, ${editionOf('f')} as edition, ${tierOf('f')} as tier, a.title as "albumTitle"
    from media_files f join albums a on a.id = f.album_id
    where f.recording_id = ${recordingId} and ${heldFile('f')}
    order by (f.album_id = ${albumId ?? null}::uuid) is true desc, f.lossless desc, f.bitrate desc nulls last, f.added_at desc, f.id`)
  const groups = new Map<string, HeldFile & { albumTitle: string }>()
  for (const file of files) {
    if (!file.edition) continue
    const key = versionId(file.edition, file.tier)
    if (!groups.has(key)) groups.set(key, file)
  }
  const editions = await editionRows([...new Set([...groups.values()].map((file) => file.edition!))])
  const versions: TrackVersion[] = [...groups.values()].flatMap((file) => {
    const row = editions.get(file.edition!)
    return row ? [{ ...facts(row, [file], file.tier), albumId: file.albumId!, albumTitle: file.albumTitle }] : []
  })
  versions.sort((a, b) => Number(b.albumId === albumId) - Number(a.albumId === albumId) || tierRank[a.quality.tier] - tierRank[b.quality.tier])
  const [songPick, albumPick] = await Promise.all([
    pickOf(userId, 'recording', recordingId),
    albumId ? pickOf(userId, 'album', albumId) : null,
  ])
  const held = new Set(versions.map((version) => version.id))
  return {
    trackId: recordingId,
    versions,
    versionId: songPick && held.has(songPick) ? songPick : null,
    albumVersionId: albumPick && versions.some((version) => version.id === albumPick && version.albumId === albumId) ? albumPick : null,
  }
}

const entityOf = { album: { table: 'albums', kind: 'album', what: 'album' }, track: { table: 'recordings', kind: 'recording', what: 'track' } } as const

/** The user's picked quality tier for an album, or null for Automatic. */
export async function albumPickedTier(userId: string, albumId: string): Promise<AudioTier | null> {
  const resolved = await resolveOne('albums', albumId)
  if (!resolved) return null
  const [row] = await db.execute<{ tier: AudioTier }>(sql`
    select tier from version_picks where user_id = ${userId} and entity_type = 'album' and entity_id = ${resolved}`)
  return row?.tier ?? null
}

/**
 * The user's picked quality tier for a recording in `albumId`: the song's own pick takes
 * precedence over the album's pick. Null for Automatic.
 */
export async function pickedTierFor(userId: string, recordingId: string, albumId: string | null): Promise<AudioTier | null> {
  const map = await pickedTiersFor(userId, [{ recordingId, albumId }])
  return map.get(`${recordingId}:${albumId ?? ''}`) ?? null
}

export type PickedTierDetail = { tier: AudioTier; pickedAt: Date }

/**
 * Batch lookup of the user's picked quality tier and pick timestamp for `(recordingId, albumId)`
 * pairs (ids already redirect-resolved). Keyed by `${recordingId}:${albumId ?? ''}`.
 */
export async function pickedTierDetailsFor(
  userId: string,
  pairs: readonly { recordingId: string; albumId: string | null }[],
): Promise<Map<string, PickedTierDetail>> {
  if (pairs.length === 0) return new Map()
  const recordingIds = [...new Set(pairs.map((pair) => pair.recordingId))]
  const albumIds = [...new Set(pairs.flatMap((pair) => (pair.albumId ? [pair.albumId] : [])))]
  const rows = await db.execute<{ entityType: 'album' | 'recording'; entityId: string; tier: AudioTier; pickedAt: Date }>(sql`
    select entity_type as "entityType", entity_id as "entityId", tier, picked_at as "pickedAt" from version_picks
    where user_id = ${userId} and (
      (entity_type = 'recording' and entity_id = any(${uuidArray(recordingIds)}))
      ${albumIds.length > 0 ? sql`or (entity_type = 'album' and entity_id = any(${uuidArray(albumIds)}))` : sql``}
    )`)
  if (rows.length === 0) return new Map()
  const songPicks = new Map<string, PickedTierDetail>()
  const albumPicks = new Map<string, PickedTierDetail>()
  for (const row of rows) {
    const detail = { tier: row.tier, pickedAt: new Date(row.pickedAt) }
    if (row.entityType === 'recording') songPicks.set(row.entityId, detail)
    else albumPicks.set(row.entityId, detail)
  }
  const result = new Map<string, PickedTierDetail>()
  for (const { recordingId, albumId } of pairs) {
    const picked = songPicks.get(recordingId) ?? (albumId ? albumPicks.get(albumId) : undefined)
    if (picked) result.set(`${recordingId}:${albumId ?? ''}`, picked)
  }
  return result
}

/**
 * Batch lookup of the user's picked quality tier for `(recordingId, albumId)` pairs
 * (ids already redirect-resolved). Keyed by `${recordingId}:${albumId ?? ''}`.
 */
export async function pickedTiersFor(
  userId: string,
  pairs: readonly { recordingId: string; albumId: string | null }[],
): Promise<Map<string, AudioTier>> {
  const details = await pickedTierDetailsFor(userId, pairs)
  return new Map([...details].map(([key, { tier }]) => [key, tier]))
}

async function userCanAcquire(userId: string): Promise<boolean> {
  if ((await activeProviders()).length === 0) return false
  const [user] = await db.execute<{ ok: boolean }>(sql`
    select (disabled_at is null and (role = 'admin' or can_acquire)) as ok from users where id = ${userId}`)
  return Boolean(user?.ok)
}

/**
 * Makes a version (or, for an album with an active acquisition provider, a quality tier)
 * the one that plays by default for the user, or goes back to Automatic with null. Follows
 * merges; 404 for an unknown album or song, and `version_not_found` for a version the
 * server neither holds nor can acquire.
 */
export async function setVersionPick(userId: string, type: VersionPickType, id: string, pick: VersionPickRequest | string | null): Promise<void> {
  const entity = entityOf[type]
  const entityId = await resolveOne(entity.table, id)
  if (!entityId) throw notFound(`No such ${entity.what}`, `${entity.what}_not_found`)
  if (pick === null) {
    await db.execute(sql`delete from version_picks where user_id = ${userId} and entity_type = ${entity.kind} and entity_id = ${entityId}`)
  } else {
    let releaseId: string
    let tier: AudioTier
    if (type === 'album') {
      const held = await albumVersions(entityId)
      if (typeof pick === 'string') {
        ({ releaseId, tier } = parseVersionId(pick))
      } else if ('versionId' in pick) {
        ({ releaseId, tier } = parseVersionId(pick.versionId))
      } else {
        if (!held.displayReleaseId) throw notFound('The server holds no such version', 'version_not_found')
        releaseId = held.displayReleaseId
        tier = pick.tier
      }
      const key = versionId(releaseId, tier)
      if (!held.versions.some((one) => one.id === key)) {
        const [release] = await db.execute<{ id: string }>(sql`select id from releases where id = ${releaseId} and album_id = ${entityId}`)
        if (!release || !(await userCanAcquire(userId))) throw notFound('The server holds no such version', 'version_not_found')
      }
    } else {
      const target = typeof pick === 'string' ? pick : 'versionId' in pick ? pick.versionId : null
      if (!target) throw notFound('The server holds no such version', 'version_not_found')
      const held = (await trackVersions(userId, entityId)).versions.some((one) => one.id === target)
      if (!held) throw notFound('The server holds no such version', 'version_not_found')
      ;({ releaseId, tier } = parseVersionId(target))
    }
    await db.execute(sql`
      insert into version_picks (user_id, entity_type, entity_id, release_id, tier) values (${userId}, ${entity.kind}, ${entityId}, ${releaseId}, ${tier})
      on conflict (user_id, entity_type, entity_id) do update set release_id = excluded.release_id, tier = excluded.tier, picked_at = now()`)
  }
  // The album page lists the picked edition; Track info marks the pick.
  await invalidate({ user: userId }, [type === 'album' ? queryKeys.album(entityId) : queryKeys.track(entityId)])
  // Re-evaluate queued tracks in any loaded playback session so upcoming tracks prepare in the chosen format.
  await syncVersionPick(userId, type, entityId)
  // If the user already hearted this album, queue any missing tracks in the newly picked format.
  if (type === 'album' && pick !== null) {
    const [saved] = await db.execute<{ ok: boolean }>(sql`
      select true as ok from likes where user_id = ${userId} and entity_type = 'album' and entity_id = ${entityId}`)
    if (saved?.ok) await fetchMissingOf(userId, 'album', entityId)
  }
}

export type FilePreference = {
  songPick: boolean
  albumPick: boolean
  albumTierPick: boolean
  requestedAlbumTierPick: boolean
  versionId: string | null
}

/**
 * For each of a recording's files: whether it is in the user's pick for the song, for
 * the file's own album (exact edition+tier, or matching tier on that album), or matching
 * the tier picked for `albumId` even when the file lives on another album, plus its version id.
 * One query; none for a single file without a user.
 */
export async function filePreferences(
  userId: string | undefined,
  recordingId: string,
  fileIds: readonly string[],
  albumId?: string,
): Promise<Map<string, FilePreference>> {
  if (fileIds.length === 0 || (!userId && fileIds.length === 1)) return new Map()
  const picks = userId
    ? sql`${pickedBy(userId, 'recording', 'f', sql`${recordingId}::uuid`)} as "songPick",
      ${pickedBy(userId, 'album', 'f')} as "albumPick",
      exists (select 1 from version_picks pick where pick.user_id = ${userId} and pick.entity_type = 'album' and pick.entity_id = f.album_id and pick.tier = ${tierOf('f')}) as "albumTierPick",
      ${albumId
        ? sql`exists (select 1 from version_picks pick where pick.user_id = ${userId} and pick.entity_type = 'album' and pick.entity_id = ${albumId}::uuid and pick.tier = ${tierOf('f')})`
        : sql`false`} as "requestedAlbumTierPick"`
    : sql`false as "songPick", false as "albumPick", false as "albumTierPick", false as "requestedAlbumTierPick"`
  const rows = await db.execute<{
    id: string
    edition: string | null
    tier: AudioTier
    songPick: boolean
    albumPick: boolean
    albumTierPick: boolean
    requestedAlbumTierPick: boolean
  }>(sql`
    select f.id, ${editionOf('f')} as edition, ${tierOf('f')} as tier, ${picks}
    from media_files f where f.id = any(${uuidArray(fileIds)})`)
  return new Map(rows.map((row) => [row.id, {
    songPick: row.songPick,
    albumPick: row.albumPick,
    albumTierPick: row.albumTierPick,
    requestedAlbumTierPick: row.requestedAlbumTierPick,
    versionId: row.edition ? versionId(row.edition, row.tier) : null,
  }]))
}
