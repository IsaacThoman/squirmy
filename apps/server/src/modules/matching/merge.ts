/**
 * Merges of catalog rows. Used when a local-only row is matched to a MusicBrainz row that
 * already exists, and by other modules when MusicBrainz itself merges two ids.
 *
 * A merge re-points everything that refers to the losing row and leaves the row in place
 * with `merged_into_id` set, so old ids (in clients' caches, playback sessions, links)
 * still resolve. Collisions on unique keys keep the older like, rating, want or library save. Each merge
 * runs in one transaction (a savepoint when given one) and running it again changes
 * nothing.
 */
import { and, eq, sql, type SQL } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { db, type Executor, type Transaction } from '../../database/client.js'
import {
  albumArtists, albums, artists, externalIds, lyrics, mediaFiles, playlistItems, plays, recordingArtists, recordingCredits, recordings, recordingWorks, releases,
  releaseTracks, shares,
} from '../../database/schema.js'
import { conflict } from '../../lib/errors.js'
import { uuidArray } from '../catalog/sql.js'

type Mergeable = typeof recordings | typeof albums | typeof artists
type EntityType = 'recording' | 'album' | 'artist'

/** Follows `merged_into_id` to the row that finally holds the data. */
export async function resolveMerged(tx: Executor, table: Mergeable, id: string): Promise<string> {
  const seen = new Set<string>()
  let current = id
  for (;;) {
    if (seen.has(current)) throw new Error(`Merge cycle at ${current}`)
    seen.add(current)
    const [row] = await tx.select({ next: table.mergedIntoId }).from(table as PgTable).where(eq(table.id, current))
    if (!row?.next) return current
    current = row.next
  }
}

/**
 * Re-points per-user rows keyed on (user, entity type, entity id) from one entity to another.
 * Where the user has both, the older row wins: its values are copied onto the surviving
 * row, and the loser's row is deleted.
 */
async function moveUserRows(tx: Transaction, table: 'likes' | 'ratings' | 'wants' | 'cache_pins', type: EntityType, from: string, into: string) {
  const age = table === 'ratings' ? sql.raw('updated_at') : sql.raw('created_at')
  const copy: SQL = table === 'likes'
    ? sql`created_at = f.created_at, imported_heart = f.imported_heart`
    : table === 'ratings'
      ? sql`rating = f.rating, updated_at = f.updated_at`
      : table === 'wants'
        ? sql`created_at = f.created_at, fulfilled_at = f.fulfilled_at`
        : sql`created_at = f.created_at`
  const name = sql.raw(table)
  await tx.execute(sql`
    update ${name} t set ${copy} from ${name} f
    where f.entity_type = ${type} and f.entity_id = ${from}
      and t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = ${into}
      and f.${age} < t.${age}`)
  await tx.execute(sql`
    delete from ${name} f where f.entity_type = ${type} and f.entity_id = ${from}
      and exists (select 1 from ${name} t where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = ${into})`)
  await tx.execute(sql`update ${name} set entity_id = ${into} where entity_type = ${type} and entity_id = ${from}`)
}

/** Re-points plays of the collection (`collection_plays`); where the user played both, the later play is kept. */
async function moveCollectionPlays(tx: Transaction, type: 'album' | 'artist', from: string, into: string) {
  await tx.execute(sql`
    update collection_plays t set played_at = f.played_at from collection_plays f
    where f.entity_type = ${type} and f.entity_id = ${from}
      and t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = ${into}
      and f.played_at > t.played_at`)
  await tx.execute(sql`
    delete from collection_plays f where f.entity_type = ${type} and f.entity_id = ${from}
      and exists (select 1 from collection_plays t where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = ${into})`)
  await tx.execute(sql`update collection_plays set entity_id = ${into} where entity_type = ${type} and entity_id = ${from}`)
}

/** Re-points pins of the Library (`library_pins`); where the user pinned both, the earlier pin is kept. */
async function moveLibraryPins(tx: Transaction, type: 'album' | 'artist', from: string, into: string) {
  await tx.execute(sql`
    update library_pins t set pinned_at = f.pinned_at from library_pins f
    where f.entity_type = ${type} and f.entity_id = ${from}
      and t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = ${into}
      and f.pinned_at < t.pinned_at`)
  await tx.execute(sql`
    delete from library_pins f where f.entity_type = ${type} and f.entity_id = ${from}
      and exists (select 1 from library_pins t where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = ${into})`)
  await tx.execute(sql`update library_pins set entity_id = ${into} where entity_type = ${type} and entity_id = ${from}`)
}

/**
 * Re-points blocks (`blocked_artists`, `blocked_tracks`); where the user blocked both, the
 * earlier block is kept.
 */
async function moveBlocks(tx: Transaction, kind: 'artist' | 'track', from: string, into: string) {
  const table = sql.raw(kind === 'artist' ? 'blocked_artists' : 'blocked_tracks')
  const column = sql.raw(kind === 'artist' ? 'artist_id' : 'recording_id')
  await tx.execute(sql`
    update ${table} t set created_at = f.created_at from ${table} f
    where f.${column} = ${from} and t.user_id = f.user_id and t.${column} = ${into}
      and f.created_at < t.created_at`)
  await tx.execute(sql`
    delete from ${table} f where f.${column} = ${from}
      and exists (select 1 from ${table} t where t.user_id = f.user_id and t.${column} = ${into})`)
  await tx.execute(sql`update ${table} set ${column} = ${into} where ${column} = ${from}`)
}

/** Re-points version picks (`version_picks`); where the user picked for both, the later pick is kept. */
async function moveVersionPicks(tx: Transaction, type: 'album' | 'recording', from: string, into: string) {
  await tx.execute(sql`
    update version_picks t set release_id = f.release_id, tier = f.tier, picked_at = f.picked_at from version_picks f
    where f.entity_type = ${type} and f.entity_id = ${from}
      and t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = ${into}
      and f.picked_at > t.picked_at`)
  await tx.execute(sql`
    delete from version_picks f where f.entity_type = ${type} and f.entity_id = ${from}
      and exists (select 1 from version_picks t where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = ${into})`)
  await tx.execute(sql`update version_picks set entity_id = ${into} where entity_type = ${type} and entity_id = ${from}`)
}

async function moveExternalIds(tx: Transaction, type: EntityType, from: string, into: string) {
  await tx.update(externalIds).set({ entityId: into }).where(sql`${externalIds.entityType} = ${type} and ${externalIds.entityId} = ${from}`)
}

/** Re-points acquisition misses (`acquisition_misses`); where both exist for a provider, the newer epoch/miss wins. */
async function moveAcquisitionMisses(tx: Transaction, type: 'album' | 'recording', from: string, into: string) {
  await tx.execute(sql`
    update acquisition_misses t
    set reason = f.reason, provider_epoch = f.provider_epoch, provider_identity = f.provider_identity, created_at = f.created_at
    from acquisition_misses f
    where f.entity_type = ${type} and f.entity_id = ${from}
      and t.provider_id = f.provider_id and t.entity_type = ${type} and t.entity_id = ${into}
      and (f.provider_epoch > t.provider_epoch or (f.provider_epoch = t.provider_epoch and f.created_at > t.created_at))`)
  await tx.execute(sql`
    delete from acquisition_misses f where f.entity_type = ${type} and f.entity_id = ${from}
      and exists (
        select 1 from acquisition_misses t
        where t.provider_id = f.provider_id and t.entity_type = ${type} and t.entity_id = ${into}
      )`)
  await tx.execute(sql`update acquisition_misses set entity_id = ${into} where entity_type = ${type} and entity_id = ${from}`)
}

/** Re-points cached acquisition offers (`acquisition_offers`); where both exist for a provider, the newer resolve wins. */
async function moveAcquisitionOffers(tx: Transaction, from: string, into: string) {
  await tx.execute(sql`
    update acquisition_offers t set offers = f.offers, resolved_at = f.resolved_at from acquisition_offers f
    where f.recording_id = ${from} and t.provider_id = f.provider_id and t.recording_id = ${into}
      and f.resolved_at > t.resolved_at`)
  await tx.execute(sql`
    delete from acquisition_offers f where f.recording_id = ${from}
      and exists (select 1 from acquisition_offers t where t.provider_id = f.provider_id and t.recording_id = ${into})`)
  await tx.execute(sql`update acquisition_offers set recording_id = ${into} where recording_id = ${from}`)
}

async function mergeMixReferences(tx: Transaction, collisions: { fromMixId: string; intoMixId: string }[]) {
  for (const { fromMixId, intoMixId } of collisions) {
    await tx.execute(sql`
      update likes t set created_at = f.created_at, imported_heart = f.imported_heart from likes f
      where f.entity_type = 'mix' and f.entity_id = ${fromMixId}
        and t.user_id = f.user_id and t.entity_type = 'mix' and t.entity_id = ${intoMixId}
        and f.created_at < t.created_at`)
    await tx.execute(sql`
      delete from likes f where f.entity_type = 'mix' and f.entity_id = ${fromMixId}
        and exists (select 1 from likes t where t.user_id = f.user_id and t.entity_type = 'mix' and t.entity_id = ${intoMixId})`)
    await tx.execute(sql`update likes set entity_id = ${intoMixId} where entity_type = 'mix' and entity_id = ${fromMixId}`)

    await tx.execute(sql`
      update library_pins t set pinned_at = f.pinned_at from library_pins f
      where f.entity_type = 'mix' and f.entity_id = ${fromMixId}
        and t.user_id = f.user_id and t.entity_type = 'mix' and t.entity_id = ${intoMixId}
        and f.pinned_at < t.pinned_at`)
    await tx.execute(sql`
      delete from library_pins f where f.entity_type = 'mix' and f.entity_id = ${fromMixId}
        and exists (select 1 from library_pins t where t.user_id = f.user_id and t.entity_type = 'mix' and t.entity_id = ${intoMixId})`)
    await tx.execute(sql`update library_pins set entity_id = ${intoMixId} where entity_type = 'mix' and entity_id = ${fromMixId}`)

    await tx.execute(sql`
      update collection_plays t set played_at = f.played_at from collection_plays f
      where f.entity_type = 'mix' and f.entity_id = ${fromMixId}
        and t.user_id = f.user_id and t.entity_type = 'mix' and t.entity_id = ${intoMixId}
        and f.played_at > t.played_at`)
    await tx.execute(sql`
      delete from collection_plays f where f.entity_type = 'mix' and f.entity_id = ${fromMixId}
        and exists (select 1 from collection_plays t where t.user_id = f.user_id and t.entity_type = 'mix' and t.entity_id = ${intoMixId})`)
    await tx.execute(sql`update collection_plays set entity_id = ${intoMixId} where entity_type = 'mix' and entity_id = ${fromMixId}`)
  }
}

async function moveArtistSongMixes(tx: Transaction, from: string, into: string) {
  const collisions = await tx.execute<{ fromMixId: string; intoMixId: string }>(sql`
    select f.id as "fromMixId", t.id as "intoMixId" from artist_song_mixes f
    join artist_song_mixes t on t.user_id = f.user_id and t.kind = f.kind and t.artist_id = ${into}
    where f.artist_id = ${from}`)
  if (collisions.length) {
    await mergeMixReferences(tx, collisions)
    await tx.execute(sql`delete from artist_song_mixes where id = any(${uuidArray(collisions.map(row => row.fromMixId))})`)
  }
  await tx.execute(sql`update artist_song_mixes set artist_id = ${into} where artist_id = ${from}`)
}

/**
 * Re-points Similar songs mixes (`similar_mixes.seed_id`). When a user already has a mix
 * seeded on `into`, its saves, pins and collection plays absorb the losing mix's before the
 * duplicate row is dropped.
 */
async function moveSimilarMixes(tx: Transaction, seedType: 'track' | 'album' | 'artist', from: string, into: string) {
  const collisions = await tx.execute<{ fromMixId: string; intoMixId: string }>(sql`
    select f.id as "fromMixId", t.id as "intoMixId"
    from similar_mixes f
    join similar_mixes t on t.user_id = f.user_id and t.seed_type = f.seed_type and t.seed_id = ${into}
    where f.seed_type = ${seedType} and f.seed_id = ${from}`)
  if (collisions.length > 0) {
    await tx.execute(sql`
      update similar_mixes t set opened_at = greatest(t.opened_at, f.opened_at) from similar_mixes f
      where f.seed_type = ${seedType} and f.seed_id = ${from}
        and t.user_id = f.user_id and t.seed_type = ${seedType} and t.seed_id = ${into}`)
    await mergeMixReferences(tx, collisions)
    await tx.execute(sql`
      delete from similar_mixes f where f.seed_type = ${seedType} and f.seed_id = ${from}
        and exists (
          select 1 from similar_mixes t
          where t.user_id = f.user_id and t.seed_type = ${seedType} and t.seed_id = ${into}
        )`)
  }
  await tx.execute(sql`update similar_mixes set seed_id = ${into} where seed_type = ${seedType} and seed_id = ${from}`)
}

/** Resolves both ids and refuses a merge that would close a cycle. Null means nothing to do. */
async function target(tx: Transaction, table: Mergeable, fromId: string, intoId: string): Promise<string | null> {
  const into = await resolveMerged(tx, table, intoId)
  if (into === fromId) {
    if (intoId === fromId) return null
    throw conflict('That merge would make a row redirect to itself', 'merge_cycle')
  }
  const [from] = await tx.select({ id: table.id }).from(table as PgTable).where(eq(table.id, fromId)).for('update')
  if (!from) throw new Error(`No row ${fromId} to merge`)
  return into
}

/** Marks the loser merged, and points rows that redirected to it straight at the winner. */
async function redirect(tx: Transaction, table: Mergeable, from: string, into: string) {
  const now = new Date()
  await tx.update(table).set({ mergedIntoId: into, updatedAt: now }).where(and(eq(table.id, from), sql`${table.mergedIntoId} is distinct from ${into}`))
  await tx.update(table).set({ mergedIntoId: into, updatedAt: now }).where(eq(table.mergedIntoId, from))
}

/**
 * Merges recording `fromId` into `intoId`: files, release tracks, external ids, lyrics
 * (the winner's are kept), library saves (likes), ratings, playlist items, plays, wants, version picks, blocks,
 * and its ISRCs and explicit flag. The winner keeps its own artist credits; the loser's
 * move only when the winner has none.
 */
export async function mergeRecording(fromId: string, intoId: string, executor: Executor = db): Promise<void> {
  await executor.transaction(async (tx) => {
    const into = await target(tx, recordings, fromId, intoId)
    if (!into) return
    await tx.update(mediaFiles).set({ recordingId: into, updatedAt: new Date() }).where(eq(mediaFiles.recordingId, fromId))
    await tx.update(releaseTracks).set({ recordingId: into }).where(eq(releaseTracks.recordingId, fromId))
    await tx.update(playlistItems).set({ recordingId: into }).where(eq(playlistItems.recordingId, fromId))
    await tx.update(plays).set({ recordingId: into }).where(eq(plays.recordingId, fromId))
    await tx.update(shares).set({ recordingId: into }).where(eq(shares.recordingId, fromId))
    await tx.execute(sql`
      update ${lyrics} set recording_id = ${into} where recording_id = ${fromId}
        and not exists (select 1 from ${lyrics} l where l.recording_id = ${into})`)
    await tx.delete(lyrics).where(eq(lyrics.recordingId, fromId))
    await tx.execute(sql`
      update ${recordingArtists} set recording_id = ${into} where recording_id = ${fromId}
        and not exists (select 1 from ${recordingArtists} r where r.recording_id = ${into})`)
    await tx.execute(sql`
      insert into ${recordingCredits} (recording_id, artist_id, role, instrument)
      select ${into}, artist_id, role, instrument from ${recordingCredits} where recording_id = ${fromId}
      on conflict do nothing`)
    await tx.delete(recordingCredits).where(eq(recordingCredits.recordingId, fromId))
    await tx.execute(sql`
      insert into ${recordingWorks} (recording_id, work_id, movement_name, movement_number, movement_total)
      select ${into}, work_id, movement_name, movement_number, movement_total from ${recordingWorks} where recording_id = ${fromId}
      on conflict do nothing`)
    await tx.delete(recordingWorks).where(eq(recordingWorks.recordingId, fromId))
    await moveExternalIds(tx, 'recording', fromId, into)
    for (const table of ['likes', 'ratings', 'wants', 'cache_pins'] as const) await moveUserRows(tx, table, 'recording', fromId, into)
    await moveVersionPicks(tx, 'recording', fromId, into)
    await moveBlocks(tx, 'track', fromId, into)
    await moveAcquisitionMisses(tx, 'recording', fromId, into)
    await moveAcquisitionOffers(tx, fromId, into)
    await moveSimilarMixes(tx, 'track', fromId, into)
    await tx.execute(sql`
      insert into scrobble_hearts (user_id, connection, recording_id, remote_at, exported_heart_at, exported_at)
      select user_id, connection, ${into}, remote_at, exported_heart_at, exported_at
      from scrobble_hearts where recording_id = ${fromId}
      on conflict (user_id, connection, recording_id) do update
      set remote_at = greatest(scrobble_hearts.remote_at, excluded.remote_at),
        exported_heart_at = greatest(scrobble_hearts.exported_heart_at, excluded.exported_heart_at),
        exported_at = greatest(scrobble_hearts.exported_at, excluded.exported_at)`)
    await tx.execute(sql`delete from scrobble_hearts where recording_id = ${fromId}`)
    // ISRCs and the explicit flag are facts about the sound, so the winner learns the
    // loser's (MusicBrainz rows have no explicit flag; the Deezer rows they absorb do).
    await tx.execute(sql`
      update ${recordings} r set isrcs = array(select distinct unnest(r.isrcs || f.isrcs))
      from ${recordings} f where r.id = ${into} and f.id = ${fromId} and not (f.isrcs <@ r.isrcs)`)
    await tx.execute(sql`
      update ${recordings} r set explicit = f.explicit
      from ${recordings} f where r.id = ${into} and f.id = ${fromId} and r.explicit is null and f.explicit is not null`)
    await redirect(tx, recordings, fromId, into)
  })
}

/**
 * Merges album `fromId` into `intoId`: files, editions (releases), external ids, likes,
 * ratings, wants, library saves, playlist items, plays, collection plays, version picks and album hints. The winner keeps its own credits, and takes
 * the loser's artwork, canonical release, year and date only when it has none.
 */
export async function mergeAlbum(fromId: string, intoId: string, executor: Executor = db): Promise<void> {
  await executor.transaction(async (tx) => {
    const into = await target(tx, albums, fromId, intoId)
    if (!into) return
    await tx.update(mediaFiles).set({ albumId: into, updatedAt: new Date() }).where(eq(mediaFiles.albumId, fromId))
    await tx.update(releases).set({ albumId: into, updatedAt: new Date() }).where(eq(releases.albumId, fromId))
    await tx.update(playlistItems).set({ albumId: into }).where(eq(playlistItems.albumId, fromId))
    await tx.update(plays).set({ albumId: into }).where(eq(plays.albumId, fromId))
    await tx.update(shares).set({ albumId: into }).where(eq(shares.albumId, fromId))
    await tx.update(albums).set({ editionOfId: null, updatedAt: new Date() }).where(and(eq(albums.id, into), eq(albums.editionOfId, fromId)))
    await tx.update(albums).set({ editionOfId: into, updatedAt: new Date() }).where(and(eq(albums.editionOfId, fromId), sql`${albums.id} <> ${into}`))
    // Search cleanup keeps an album that a recording hints at, so a hint left on the loser
    // would keep the redirect row alive for nothing.
    await tx.update(recordings).set({ albumHintId: into }).where(eq(recordings.albumHintId, fromId))
    await tx.execute(sql`
      update ${albumArtists} set album_id = ${into} where album_id = ${fromId}
        and not exists (select 1 from ${albumArtists} a where a.album_id = ${into})`)
    await moveExternalIds(tx, 'album', fromId, into)
    for (const table of ['likes', 'ratings', 'wants', 'cache_pins'] as const) await moveUserRows(tx, table, 'album', fromId, into)
    await moveCollectionPlays(tx, 'album', fromId, into)
    await moveLibraryPins(tx, 'album', fromId, into)
    await moveVersionPicks(tx, 'album', fromId, into)
    await moveAcquisitionMisses(tx, 'album', fromId, into)
    await moveSimilarMixes(tx, 'album', fromId, into)
    await tx.execute(sql`
      update ${albums} a set
        artwork_asset_id = case when f.artwork_locked and not a.artwork_locked then f.artwork_asset_id
          else coalesce(a.artwork_asset_id, f.artwork_asset_id) end,
        artwork_locked = a.artwork_locked or f.artwork_locked,
        canonical_release_id = coalesce(a.canonical_release_id, f.canonical_release_id),
        year = coalesce(a.year, f.year),
        release_date = coalesce(a.release_date, f.release_date)
      from ${albums} f where a.id = ${into} and f.id = ${fromId}`)
    await redirect(tx, albums, fromId, into)
  })
}

/**
 * Merges artist `fromId` into `intoId`: album and recording credits, primary artists,
 * external ids, likes, ratings and collection plays. The winner takes the loser's image and disambiguation
 * only when it has none.
 */
export async function mergeArtist(fromId: string, intoId: string, executor: Executor = db): Promise<void> {
  await executor.transaction(async (tx) => {
    const into = await target(tx, artists, fromId, intoId)
    if (!into) return
    await tx.update(albumArtists).set({ artistId: into }).where(eq(albumArtists.artistId, fromId))
    await tx.update(recordingArtists).set({ artistId: into }).where(eq(recordingArtists.artistId, fromId))
    await tx.update(albums).set({ primaryArtistId: into }).where(eq(albums.primaryArtistId, fromId))
    await tx.update(recordings).set({ primaryArtistId: into }).where(eq(recordings.primaryArtistId, fromId))
    await tx.execute(sql`
      insert into ${recordingCredits} (recording_id, file_id, artist_id, role, instrument)
      select recording_id, file_id, ${into}, role, instrument from ${recordingCredits} where artist_id = ${fromId}
      on conflict do nothing`)
    await tx.delete(recordingCredits).where(eq(recordingCredits.artistId, fromId))
    await moveExternalIds(tx, 'artist', fromId, into)
    for (const table of ['likes', 'ratings'] as const) await moveUserRows(tx, table, 'artist', fromId, into)
    await moveCollectionPlays(tx, 'artist', fromId, into)
    await moveLibraryPins(tx, 'artist', fromId, into)
    await moveBlocks(tx, 'artist', fromId, into)
    await moveSimilarMixes(tx, 'artist', fromId, into)
    await moveArtistSongMixes(tx, fromId, into)
    await tx.execute(sql`
      update ${artists} a set image_asset_id = coalesce(a.image_asset_id, f.image_asset_id),
        disambiguation = coalesce(a.disambiguation, f.disambiguation),
        -- Either row's picture may be a namesake's (search links Deezer pages by name), so
        -- the merged artist's is chosen again (enrichment/artist.ts).
        image_picked_at = null
      from ${artists} f where a.id = ${into} and f.id = ${fromId}`)
    await redirect(tx, artists, fromId, into)
  })
}
