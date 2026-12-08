/** The catalog facts acquisition needs: ownership after merges, and an album's track list. */
import type { AudioTier, ProviderAlbumQuery } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db, type Executor } from '../../database/client.js'
import { canonicalRelease, recordingOwned } from '../catalog/availability.js'
import { resolveMerged } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { tierMatchesFile, tierOf } from '../catalog/versions.js'

/** Of the given recording ids, those whose recording (after merges) has a present file. */
export async function ownedRecordings(
  ids: readonly string[],
  tier?: AudioTier | null,
  { stereoOnly = false, executor = db }: { stereoOnly?: boolean; executor?: Executor } = {},
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const resolved = await resolveMerged('recordings', ids, executor)
  const targets = [...new Set(resolved.values())]
  if (targets.length === 0) return new Set()
  const rows = await executor.execute<{ id: string }>(sql`
    select distinct f.recording_id as id from media_files f where f.recording_id = any(${uuidArray(targets)}) and f.missing_since is null
      ${tier ? sql`and ${tierMatchesFile('f', tier)}` : stereoOnly ? sql`and coalesce(f.channels, 2) <= 2` : sql``}`)
  const owned = new Set(rows.map((row) => row.id))
  return new Set(ids.filter((id) => owned.has(resolved.get(id) ?? '')))
}

/** All tiers held for the recordings of an already resolved album. */
export async function ownedTiersByRecording(ids: readonly string[]): Promise<Map<string, Set<AudioTier>>> {
  if (ids.length === 0) return new Map()
  const rows = await db.execute<{ id: string; tier: AudioTier }>(sql`
    select distinct f.recording_id as id, ${tierOf('f')} as tier
    from media_files f where f.recording_id = any(${uuidArray(ids)}) and f.missing_since is null`)
  const byRecording = new Map<string, Set<AudioTier>>()
  for (const { id, tier } of rows) {
    const tiers = byRecording.get(id) ?? new Set<AudioTier>()
    tiers.add(tier)
    byRecording.set(id, tiers)
  }
  return byRecording
}

export type AlbumInfo = { id: string; title: string; artist: string; mbid: string | null; year: number | null; barcode: string | null }
export type AlbumTrack = {
  recordingId: string; disc: number; position: number; title: string; durationMs: number | null
  mbid: string | null; isrcs: string[]; owned: boolean
}
type AlbumWithTracks = { album: AlbumInfo; releaseId: string | null; tracks: AlbumTrack[] }

/** An album (already redirect-resolved) and the tracks of the release that stands for it. Null when it does not exist. */
export async function albumWithTracks(albumId: string, tier?: AudioTier | null): Promise<AlbumWithTracks | null> {
  const [album] = await db.execute<AlbumInfo & { releaseId: string | null }>(sql`
    select a.id, a.title, a.artist_credit as artist, a.mbid, a.year, rel.barcode, rel.id as "releaseId"
    from albums a left join releases rel on rel.id = ${canonicalRelease('a')}
    where a.id = ${albumId}`)
  if (!album) return null
  const owned = tier
    ? sql`exists (select 1 from media_files f where f.recording_id = rt.recording_id and f.missing_since is null and ${tierMatchesFile('f', tier)})`
    : recordingOwned('rt.recording_id')
  const tracks = album.releaseId ? await db.execute<AlbumTrack>(sql`
    select rt.recording_id as "recordingId", rt.disc, rt.position, rt.title, coalesce(rt.duration_ms, r.duration_ms) as "durationMs",
      r.mbid, r.isrcs, ${owned} as owned
    from release_tracks rt join recordings r on r.id = rt.recording_id
    where rt.release_id = ${album.releaseId}
    order by rt.disc, rt.position`) : []
  const { releaseId, ...info } = album
  return { album: info, releaseId, tracks: [...tracks] }
}

export function providerAlbumQuery({ album, tracks }: AlbumWithTracks, wantsTrack: (track: AlbumTrack) => boolean | undefined): ProviderAlbumQuery {
  return {
    mbid: album.mbid, title: album.title, artist: album.artist, year: album.year, barcode: album.barcode,
    tracks: tracks.map((track) => ({
      disc: track.disc, position: track.position, title: track.title, durationMs: track.durationMs, recordingMbid: track.mbid, isrcs: track.isrcs,
      wanted: wantsTrack(track),
    })),
  }
}
