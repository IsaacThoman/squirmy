/**
 * The extras music the user owns gets in the background, on top of album detail: a real
 * stored cover, a description, Deezer ids for search to match against, and lyrics.
 */
import { eq, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { albums, assets } from '../../database/schema.js'
import { enqueueMany } from '../../jobs/index.js'
import { matchKey } from '../../lib/text.js'
import { assignAlbumArtwork, storeImage } from '../artwork/index.js'
import { canonicalRelease } from '../catalog/availability.js'
import { coverart, deezer, fetchImage, musicbrainz, wikidata } from '../metadata/index.js'
import type { DeezerAlbum } from '../metadata/deezer.js'
import { linkDeezerAlbum } from './deezer-rows.js'
import { albumDetailRun } from './detail.js'
import { albumChanged, albumOwned, attempt, currentId, externalIdOf, linkExternalId } from './rows.js'

/** Covers at least this many pixels on their short side are kept. */
const goodCoverPx = 500
/** ISRC lookups per album for recordings the album's Deezer page did not cover. */
const isrcLookups = 30
/** A `releases.format` summary whose media are all Digital Media (single or multi-disc). */
export const digitalReleaseFormat = /^(?:\d+×)?digital media$/i
const releaseCoverUrl = /^https?:\/\/coverartarchive\.org\/release\/[0-9a-f-]{36}\//i

export type CoverSources = {
  releaseMbid: string | null
  releaseFormat: string | null
  groupMbid: string | null
  deezerCover: string | null
}

/**
 * Album detail first, then for an album with present files: the cover, a description,
 * Deezer ids, and a lyrics lookup for each owned recording without lyrics. Marks the
 * album `enriched_at` when every step succeeded. Tells pages, Home and the library only
 * when a step found something: the sweep retries an album whose source failed every half
 * hour, and each retry refetched every holder's Home and library.
 */
export async function enrichAlbum(id: string): Promise<void> {
  await albumDetailRun(id)
  const albumId = await currentId('album', id)
  if (!albumId || !(await albumOwned(albumId))) return
  const [album] = await db.execute<{ mbid: string | null; releaseMbid: string | null; releaseFormat: string | null; barcode: string | null; description: string | null; genres: string[]; primaryArtistId: string | null; artistName: string | null }>(sql`
    select a.mbid, rl.mbid as "releaseMbid", rl.format as "releaseFormat", rl.barcode, a.description, a.genres, a.primary_artist_id as "primaryArtistId", ar.name as "artistName"
    from albums a left join releases rl on rl.id = ${canonicalRelease('a')} left join artists ar on ar.id = a.primary_artist_id
    where a.id = ${albumId}`)
  if (!album) return

  const found: { deezer: DeezerAlbum | null; shown: boolean } = { deezer: null, shown: false }
  const steps = [
    await attempt('Deezer ids', async () => {
      found.deezer = await linkDeezer(albumId, album.barcode)
      const dz = found.deezer
      if (dz && album.primaryArtistId && album.artistName && matchKey(dz.artist.name) === matchKey(album.artistName)) {
        await linkExternalId('deezer', 'artist', String(dz.artist.id), album.primaryArtistId)
      }
    }),
    await attempt('cover', async () => {
      if (await ownedCover(albumId, { releaseMbid: album.releaseMbid, releaseFormat: album.releaseFormat, groupMbid: album.mbid, deezerCover: found.deezer?.coverUrl ?? null })) found.shown = true
    }),
    await attempt('description', async () => {
      if (await addDescription(albumId, album, found.deezer)) found.shown = true
    }),
  ]
  await queueLyrics(albumId)
  if (steps.every(Boolean)) await db.update(albums).set({ enrichedAt: new Date() }).where(eq(albums.id, albumId))
  // Deezer's page links the songs and their explicit flags, which the page shows.
  if (found.deezer || found.shown) await albumChanged(albumId)
}

/**
 * Links the album and its owned recordings to Deezer: the album by the id it carries or
 * its barcode (UPC), its recordings by that page's track list, and the recordings left
 * by ISRC. When neither id nor barcode finds the album, the page most of the ISRC
 * matches belong to is taken, if at least half of them agree. Returns the Deezer album.
 */
async function linkDeezer(albumId: string, barcode: string | null): Promise<DeezerAlbum | null> {
  const known = await externalIdOf('deezer', 'album', albumId)
  // Deezer keys UPC-A codes; an EAN-13 of the same product only adds a leading zero.
  const upcs = barcode ? [barcode, ...(barcode.length === 13 && barcode.startsWith('0') ? [barcode.slice(1)] : [])] : []
  let dz = known ? await deezer.getAlbum(Number(known)) : null
  for (const upc of upcs) dz ??= await deezer.getAlbumByUpc(upc)
  if (dz) await linkDeezerAlbum(albumId, dz)

  const votes = await linkTracksByIsrc(albumId)
  const [best] = [...votes].sort((a, b) => b[1] - a[1])
  const total = [...votes.values()].reduce((sum, count) => sum + count, 0)
  if (!dz && best && best[1] * 2 >= total) {
    dz = await deezer.getAlbum(best[0])
    if (dz) await linkDeezerAlbum(albumId, dz)
  }
  return dz
}

/**
 * Deezer ids by ISRC for owned recordings on the album that still have none. Returns how
 * many of the matched tracks sit on each Deezer album.
 */
async function linkTracksByIsrc(albumId: string): Promise<Map<number, number>> {
  const missing = await db.execute<{ id: string; isrc: string }>(sql`
    select distinct on (r.id) r.id, r.isrcs[1] as isrc
    from media_files f join recordings r on r.id = f.recording_id
    where f.album_id = ${albumId} and (f.missing_since is null or f.remote) and cardinality(r.isrcs) > 0
      and not exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'recording' and e.entity_id = r.id)
    order by r.id limit ${isrcLookups}`)
  const votes = new Map<number, number>()
  for (const row of missing) {
    const track = await deezer.getTrackByIsrc(row.isrc)
    if (!track) continue
    await linkExternalId('deezer', 'recording', String(track.id), row.id)
    if (track.album) votes.set(track.album.id, (votes.get(track.album.id) ?? 0) + 1)
  }
  return votes
}

/**
 * Keeps a stored cover that is at least 500 px on its short side (folder or embedded art,
 * usually). Otherwise downloads candidates until one is 500 px, stores them, and uses the
 * largest when it beats what the album has. A digital release's own Cover Art Archive front
 * comes first (edition-exact digital artwork); for physical or unknown pressings, the
 * release-group front and Deezer come ahead of the pressing's own cover, because physical
 * pressings on the Cover Art Archive often hold camera photos or scans of a jewel case.
 * Returns whether it gave the album a cover.
 */
async function ownedCover(albumId: string, sources: CoverSources): Promise<boolean> {
  const [current] = await db.select({
    locked: albums.artworkLocked,
    status: assets.status,
    width: assets.width,
    height: assets.height,
    remoteUrl: assets.remoteUrl,
  }).from(albums)
    .leftJoin(assets, eq(assets.id, albums.artworkAssetId))
    .where(eq(albums.id, albumId))
  if (!current || current.locked) return false
  const side = (asset: { width: number | null; height: number | null } | undefined) => Math.min(asset?.width ?? 0, asset?.height ?? 0)
  let best = { id: null as string | null, side: current.status === 'ready' ? side(current) : 0 }
  if (best.side >= goodCoverPx) return false

  const isDigital = digitalReleaseFormat.test(sources.releaseFormat ?? '')
  // A clean lazy remote cover already on the album (Deezer search, release-group discography)
  // beats falling back to a physical pressing's Cover Art Archive photo.
  const cleanRemote = current.status === 'remote' && current.remoteUrl && !releaseCoverUrl.test(current.remoteUrl)
    ? current.remoteUrl
    : null
  const release = () => (sources.releaseMbid ? coverart.getReleaseCover(sources.releaseMbid) : null)
  const group = () => (sources.groupMbid ? coverart.getReleaseGroupCover(sources.groupMbid) : null)
  const deezerCover = () => sources.deezerCover
  const candidates = isDigital
    ? [release, group, deezerCover, ...(cleanRemote ? [() => cleanRemote] : [])]
    : [group, deezerCover, ...(cleanRemote ? [() => cleanRemote] : []), release]

  const tried = new Set<string>()
  for (const candidate of candidates) {
    if (best.side >= goodCoverPx) break
    const url = await candidate()
    if (!url || tried.has(url)) continue
    tried.add(url)
    const image = await fetchImage(url)
    const asset = image ? await storeImage(image.bytes, { kind: 'cover', source: url }).catch(() => null) : null
    if (asset && side(asset) > best.side) best = { id: asset.id, side: side(asset) }
  }
  if (!best.id) return false
  await assignAlbumArtwork(albumId, best.id, { onlyIfEmpty: false })
  return true
}

/**
 * Replaces an album's physical-pressing Cover Art Archive cover with a clean digital one
 * when available: a digital canonical release's own front, else the release-group front,
 * else Deezer. Skips candidates whose stored bytes match `currentAssetId` and never clears
 * the existing cover if no better one is at least 500 px.
 */
export async function replacePhysicalCover(albumId: string, currentAssetId: string, sources: CoverSources): Promise<boolean> {
  const isDigital = digitalReleaseFormat.test(sources.releaseFormat ?? '')
  const candidates = [
    ...(isDigital && sources.releaseMbid ? [() => coverart.getReleaseCover(sources.releaseMbid!)] : []),
    ...(sources.groupMbid ? [() => coverart.getReleaseGroupCover(sources.groupMbid!)] : []),
    ...(sources.deezerCover ? [() => sources.deezerCover] : []),
  ]
  const tried = new Set<string>()
  for (const candidate of candidates) {
    const url = await candidate()
    if (!url || tried.has(url)) continue
    tried.add(url)
    const image = await fetchImage(url)
    if (!image) continue
    const asset = await storeImage(image.bytes, { kind: 'cover', source: url }).catch(() => null)
    if (!asset || asset.id === currentAssetId) continue
    if (Math.min(asset.width ?? 0, asset.height ?? 0) < goodCoverPx) continue
    if (await assignAlbumArtwork(albumId, asset.id, { onlyIfEmpty: false })) {
      await albumChanged(albumId)
      return true
    }
  }
  return false
}

/** The English Wikipedia summary linked from the release group, and Deezer's genres when MusicBrainz has none. Returns whether it wrote either. */
async function addDescription(albumId: string, album: { mbid: string | null; description: string | null; genres: string[] }, dz: DeezerAlbum | null): Promise<boolean> {
  const update: Partial<typeof albums.$inferInsert> = {}
  if (album.genres.length === 0 && dz && dz.genres.length > 0) update.genres = dz.genres
  if (!album.description && album.mbid) {
    const group = await musicbrainz.getReleaseGroup(album.mbid)
    const qid = group?.urls.find((link) => link.type === 'wikidata')?.url.match(/(Q\d+)$/)?.[1]
    const summary = qid ? await wikidata.getWikipediaSummary(qid) : null
    if (summary) Object.assign(update, { description: summary.text, descriptionSource: 'wikipedia' })
  }
  if (Object.keys(update).length === 0) return false
  await db.update(albums).set({ ...update, updatedAt: new Date() }).where(eq(albums.id, albumId))
  return true
}

/** Queues a lyrics lookup for each owned recording of the album that has no lyrics row. */
async function queueLyrics(albumId: string) {
  const rows = await db.execute<{ id: string }>(sql`
    select distinct f.recording_id as id from media_files f
    where f.album_id = ${albumId} and (f.missing_since is null or f.remote) and f.recording_id is not null
      and not exists (select 1 from lyrics l where l.recording_id = f.recording_id)`)
  await enqueueMany('enrichment.lyrics', rows.map((row) => ({ data: { recordingId: row.id }, singletonKey: row.id, priority: -5 })))
}
