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
  albumArtists, albums, artists, externalIds, mediaFiles, playlistItems, plays, recordings, releases, shares,
} from '../../database/schema.js'
import { conflict } from '../../lib/errors.js'
import { uuidArray } from '../catalog/sql.js'

type Mergeable = typeof recordings | typeof albums | typeof artists
type EntityType = 'recording' | 'album' | 'artist'
export type MergePair = { fromId: string; intoId: string }

function tableSqlName(table: Mergeable): SQL {
  if (table === recordings) return sql.raw('recordings')
  if (table === albums) return sql.raw('albums')
  return sql.raw('artists')
}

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

/** Follows `merged_into_id` for many ids in a single recursive query. */
async function resolveMergedMany(tx: Executor, table: Mergeable, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)]
  const resolved = new Map<string, string>()
  if (unique.length === 0) return resolved
  const name = tableSqlName(table)
  const rows = await tx.execute<{ rootId: string; resolvedId: string; cycle: boolean }>(sql`
    with recursive walk(root_id, current_id, next_id, path) as (
      select id, id, merged_into_id, array[id]
      from ${name}
      where id = any(${uuidArray(unique)})
      union all
      select w.root_id, t.id, t.merged_into_id, w.path || t.id
      from walk w
      join ${name} t on t.id = w.next_id
      where not (t.id = any(w.path))
    )
    select root_id as "rootId", current_id as "resolvedId", (next_id is not null) as cycle
    from walk
    where next_id is null or next_id = any(path)`)
  for (const row of rows) {
    if (row.cycle) throw new Error(`Merge cycle at ${row.resolvedId}`)
    resolved.set(row.rootId, row.resolvedId)
  }
  return resolved
}

/**
 * Re-points per-user rows keyed on (user, entity type, entity id) from one entity to another.
 * Where the user has both, the older row wins: its values are copied onto the surviving
 * row, and the loser's row is deleted.
 */
async function moveUserRowsMany(tx: Transaction, table: 'likes' | 'ratings' | 'wants' | 'cache_pins', type: EntityType, fromArr: SQL, intoArr: SQL) {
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
    update ${name} t set ${copy}
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join ${name} f on f.entity_type = ${type} and f.entity_id = m.from_id
    where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = m.into_id
      and f.${age} < t.${age}`)
  await tx.execute(sql`
    delete from ${name} f
    using unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id
      and exists (select 1 from ${name} t where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = m.into_id)`)
  await tx.execute(sql`
    update ${name} f set entity_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id`)
}

/** Re-points plays of the collection (`collection_plays`); where the user played both, the later play is kept. */
async function moveCollectionPlaysMany(tx: Transaction, type: 'album' | 'artist', fromArr: SQL, intoArr: SQL) {
  await tx.execute(sql`
    update collection_plays t set played_at = f.played_at
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join collection_plays f on f.entity_type = ${type} and f.entity_id = m.from_id
    where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = m.into_id
      and f.played_at > t.played_at`)
  await tx.execute(sql`
    delete from collection_plays f
    using unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id
      and exists (select 1 from collection_plays t where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = m.into_id)`)
  await tx.execute(sql`
    update collection_plays f set entity_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id`)
}

/** Re-points pins of the Library (`library_pins`); where the user pinned both, the earlier pin is kept. */
async function moveLibraryPinsMany(tx: Transaction, type: 'album' | 'artist', fromArr: SQL, intoArr: SQL) {
  await tx.execute(sql`
    update library_pins t set pinned_at = f.pinned_at
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join library_pins f on f.entity_type = ${type} and f.entity_id = m.from_id
    where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = m.into_id
      and f.pinned_at < t.pinned_at`)
  await tx.execute(sql`
    delete from library_pins f
    using unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id
      and exists (select 1 from library_pins t where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = m.into_id)`)
  await tx.execute(sql`
    update library_pins f set entity_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id`)
}

/**
 * Re-points blocks (`blocked_artists`, `blocked_tracks`); where the user blocked both, the
 * earlier block is kept.
 */
async function moveBlocksMany(tx: Transaction, kind: 'artist' | 'track', fromArr: SQL, intoArr: SQL) {
  const table = sql.raw(kind === 'artist' ? 'blocked_artists' : 'blocked_tracks')
  const column = sql.raw(kind === 'artist' ? 'artist_id' : 'recording_id')
  await tx.execute(sql`
    update ${table} t set created_at = f.created_at
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join ${table} f on f.${column} = m.from_id
    where t.user_id = f.user_id and t.${column} = m.into_id
      and f.created_at < t.created_at`)
  await tx.execute(sql`
    delete from ${table} f
    using unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.${column} = m.from_id
      and exists (select 1 from ${table} t where t.user_id = f.user_id and t.${column} = m.into_id)`)
  await tx.execute(sql`
    update ${table} f set ${column} = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.${column} = m.from_id`)
}

/** Re-points version picks (`version_picks`); where the user picked for both, the later pick is kept. */
async function moveVersionPicksMany(tx: Transaction, type: 'album' | 'recording', fromArr: SQL, intoArr: SQL) {
  await tx.execute(sql`
    update version_picks t set release_id = f.release_id, tier = f.tier, picked_at = f.picked_at
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join version_picks f on f.entity_type = ${type} and f.entity_id = m.from_id
    where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = m.into_id
      and f.picked_at > t.picked_at`)
  await tx.execute(sql`
    delete from version_picks f
    using unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id
      and exists (select 1 from version_picks t where t.user_id = f.user_id and t.entity_type = ${type} and t.entity_id = m.into_id)`)
  await tx.execute(sql`
    update version_picks f set entity_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id`)
}

async function moveExternalIdsMany(tx: Transaction, type: EntityType, fromArr: SQL, intoArr: SQL) {
  await tx.execute(sql`
    update external_ids t set entity_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where t.entity_type = ${type} and t.entity_id = m.from_id`)
}

/** Re-points acquisition misses (`acquisition_misses`); where both exist for a provider, the newer epoch/miss wins. */
async function moveAcquisitionMissesMany(tx: Transaction, type: 'album' | 'recording', fromArr: SQL, intoArr: SQL) {
  await tx.execute(sql`
    update acquisition_misses t
    set reason = f.reason, provider_epoch = f.provider_epoch, provider_identity = f.provider_identity, created_at = f.created_at
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join acquisition_misses f on f.entity_type = ${type} and f.entity_id = m.from_id
    where t.provider_id = f.provider_id and t.entity_type = ${type} and t.entity_id = m.into_id
      and (f.provider_epoch > t.provider_epoch or (f.provider_epoch = t.provider_epoch and f.created_at > t.created_at))`)
  await tx.execute(sql`
    delete from acquisition_misses f
    using unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id
      and exists (
        select 1 from acquisition_misses t
        where t.provider_id = f.provider_id and t.entity_type = ${type} and t.entity_id = m.into_id
      )`)
  await tx.execute(sql`
    update acquisition_misses f set entity_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.entity_type = ${type} and f.entity_id = m.from_id`)
}

/** Re-points cached acquisition offers (`acquisition_offers`); where both exist for a provider, the newer resolve wins. */
async function moveAcquisitionOffersMany(tx: Transaction, fromArr: SQL, intoArr: SQL) {
  await tx.execute(sql`
    update acquisition_offers t set offers = f.offers, resolved_at = f.resolved_at
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join acquisition_offers f on f.recording_id = m.from_id
    where t.provider_id = f.provider_id and t.recording_id = m.into_id
      and f.resolved_at > t.resolved_at`)
  await tx.execute(sql`
    delete from acquisition_offers f
    using unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.recording_id = m.from_id
      and exists (select 1 from acquisition_offers t where t.provider_id = f.provider_id and t.recording_id = m.into_id)`)
  await tx.execute(sql`
    update acquisition_offers f set recording_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.recording_id = m.from_id`)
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

async function moveArtistSongMixesMany(tx: Transaction, fromArr: SQL, intoArr: SQL) {
  const collisions = await tx.execute<{ fromMixId: string; intoMixId: string }>(sql`
    select f.id as "fromMixId", t.id as "intoMixId"
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join artist_song_mixes f on f.artist_id = m.from_id
    join artist_song_mixes t on t.user_id = f.user_id and t.kind = f.kind and t.artist_id = m.into_id`)
  if (collisions.length) {
    await mergeMixReferences(tx, collisions)
    await tx.execute(sql`delete from artist_song_mixes where id = any(${uuidArray(collisions.map(row => row.fromMixId))})`)
  }
  await tx.execute(sql`
    update artist_song_mixes f set artist_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.artist_id = m.from_id`)
}

/**
 * Re-points Similar songs mixes (`similar_mixes.seed_id`). When a user already has a mix
 * seeded on `into`, its saves, pins and collection plays absorb the losing mix's before the
 * duplicate row is dropped.
 */
async function moveSimilarMixesMany(tx: Transaction, seedType: 'track' | 'album' | 'artist', fromArr: SQL, intoArr: SQL) {
  const collisions = await tx.execute<{ fromMixId: string; intoMixId: string }>(sql`
    select f.id as "fromMixId", t.id as "intoMixId"
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join similar_mixes f on f.seed_type = ${seedType} and f.seed_id = m.from_id
    join similar_mixes t on t.user_id = f.user_id and t.seed_type = f.seed_type and t.seed_id = m.into_id`)
  if (collisions.length > 0) {
    await tx.execute(sql`
      update similar_mixes t set opened_at = greatest(t.opened_at, f.opened_at)
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      join similar_mixes f on f.seed_type = ${seedType} and f.seed_id = m.from_id
      where t.user_id = f.user_id and t.seed_type = ${seedType} and t.seed_id = m.into_id`)
    await mergeMixReferences(tx, collisions)
    await tx.execute(sql`delete from similar_mixes where id = any(${uuidArray(collisions.map(row => row.fromMixId))})`)
  }
  await tx.execute(sql`
    update similar_mixes f set seed_id = m.into_id
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where f.seed_type = ${seedType} and f.seed_id = m.from_id`)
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

/** Marks losers merged, and points rows that redirected to them straight at the winners. */
async function redirectMany(tx: Transaction, table: Mergeable, fromArr: SQL, intoArr: SQL) {
  const now = new Date().toISOString()
  const name = tableSqlName(table)
  await tx.execute(sql`
    update ${name} t set merged_into_id = m.into_id, updated_at = ${now}::timestamptz
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where t.id = m.from_id and t.merged_into_id is distinct from m.into_id`)
  await tx.execute(sql`
    update ${name} t set merged_into_id = m.into_id, updated_at = ${now}::timestamptz
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    where t.merged_into_id = m.from_id`)
}

/**
 * Splits a batch into conflict-free rounds where every `intoId` is unique within a round.
 * Returns `null` when pairs form a chain or reuse a `fromId`, which run sequentially.
 */
function partitionRounds(pairs: readonly MergePair[]): MergePair[][] | null {
  const seenFrom = new Set<string>()
  const intoSet = new Set<string>()
  for (const pair of pairs) {
    if (seenFrom.has(pair.fromId)) return null
    seenFrom.add(pair.fromId)
    intoSet.add(pair.intoId)
  }
  for (const fromId of seenFrom) {
    if (intoSet.has(fromId)) return null
  }
  const rounds: MergePair[][] = []
  for (const pair of pairs) {
    let placed = false
    for (const round of rounds) {
      if (!round.some((item) => item.intoId === pair.intoId)) {
        round.push(pair)
        placed = true
        break
      }
    }
    if (!placed) rounds.push([pair])
  }
  return rounds
}

async function lockFromRows(tx: Transaction, table: Mergeable, fromIds: readonly string[]) {
  const name = tableSqlName(table)
  const sorted = [...fromIds].sort()
  const rows = await tx.execute<{ id: string }>(sql`
    select id from ${name} where id = any(${uuidArray(sorted)}) order by id for update`)
  if (rows.length !== sorted.length) {
    const found = new Set(rows.map((row) => row.id))
    const missing = sorted.find((id) => !found.has(id))!
    throw new Error(`No row ${missing} to merge`)
  }
}

async function mergeRecordingsRound(tx: Transaction, pairs: readonly MergePair[]) {
  const fromIds = pairs.map((pair) => pair.fromId)
  const intoIds = pairs.map((pair) => pair.intoId)
  await lockFromRows(tx, recordings, fromIds)
  const fromArr = uuidArray(fromIds)
  const intoArr = uuidArray(intoIds)
  const now = new Date().toISOString()

  const [has] = await tx.execute<{
    mediaFiles: boolean
    releaseTracks: boolean
    playlistItems: boolean
    plays: boolean
    shares: boolean
    lyrics: boolean
    recordingArtists: boolean
    recordingCredits: boolean
    recordingWorks: boolean
    externalIds: boolean
    likes: boolean
    ratings: boolean
    wants: boolean
    cachePins: boolean
    versionPicks: boolean
    blockedTracks: boolean
    acquisitionMisses: boolean
    acquisitionOffers: boolean
    similarMixes: boolean
    scrobbleHearts: boolean
  }>(sql`select
    exists (select 1 from media_files where recording_id = any(${fromArr})) as "mediaFiles",
    exists (select 1 from release_tracks where recording_id = any(${fromArr})) as "releaseTracks",
    exists (select 1 from playlist_items where recording_id = any(${fromArr})) as "playlistItems",
    exists (select 1 from plays where recording_id = any(${fromArr})) as "plays",
    exists (select 1 from shares where recording_id = any(${fromArr})) as "shares",
    exists (select 1 from lyrics where recording_id = any(${fromArr})) as "lyrics",
    exists (select 1 from recording_artists where recording_id = any(${fromArr})) as "recordingArtists",
    exists (select 1 from recording_credits where recording_id = any(${fromArr})) as "recordingCredits",
    exists (select 1 from recording_works where recording_id = any(${fromArr})) as "recordingWorks",
    exists (select 1 from external_ids where entity_type = 'recording' and entity_id = any(${fromArr})) as "externalIds",
    exists (select 1 from likes where entity_type = 'recording' and entity_id = any(${fromArr})) as "likes",
    exists (select 1 from ratings where entity_type = 'recording' and entity_id = any(${fromArr})) as "ratings",
    exists (select 1 from wants where entity_type = 'recording' and entity_id = any(${fromArr})) as "wants",
    exists (select 1 from cache_pins where entity_type = 'recording' and entity_id = any(${fromArr})) as "cachePins",
    exists (select 1 from version_picks where entity_type = 'recording' and entity_id = any(${fromArr})) as "versionPicks",
    exists (select 1 from blocked_tracks where recording_id = any(${fromArr})) as "blockedTracks",
    exists (select 1 from acquisition_misses where entity_type = 'recording' and entity_id = any(${fromArr})) as "acquisitionMisses",
    exists (select 1 from acquisition_offers where recording_id = any(${fromArr})) as "acquisitionOffers",
    exists (select 1 from similar_mixes where seed_type = 'track' and seed_id = any(${fromArr})) as "similarMixes",
    exists (select 1 from scrobble_hearts where recording_id = any(${fromArr})) as "scrobbleHearts"`)

  if (has?.mediaFiles) {
    await tx.execute(sql`
      update media_files t set recording_id = m.into_id, updated_at = ${now}::timestamptz
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.recording_id = m.from_id`)
  }
  if (has?.releaseTracks) {
    await tx.execute(sql`
      update release_tracks t set recording_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.recording_id = m.from_id`)
  }
  if (has?.playlistItems) {
    await tx.execute(sql`
      update playlist_items t set recording_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.recording_id = m.from_id`)
  }
  if (has?.plays) {
    await tx.execute(sql`
      update plays t set recording_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.recording_id = m.from_id`)
  }
  if (has?.shares) {
    await tx.execute(sql`
      update shares t set recording_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.recording_id = m.from_id`)
  }
  if (has?.lyrics) {
    await tx.execute(sql`
      update lyrics t set recording_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.recording_id = m.from_id
        and not exists (select 1 from lyrics l where l.recording_id = m.into_id)`)
    await tx.execute(sql`delete from lyrics where recording_id = any(${fromArr})`)
  }
  if (has?.recordingArtists) {
    await tx.execute(sql`
      update recording_artists t set recording_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.recording_id = m.from_id
        and not exists (select 1 from recording_artists r where r.recording_id = m.into_id)`)
  }
  if (has?.recordingCredits) {
    await tx.execute(sql`
      insert into recording_credits (recording_id, artist_id, role, instrument)
      select m.into_id, c.artist_id, c.role, c.instrument
      from recording_credits c
      join unnest(${fromArr}, ${intoArr}) as m(from_id, into_id) on c.recording_id = m.from_id
      on conflict do nothing`)
    await tx.execute(sql`delete from recording_credits where recording_id = any(${fromArr})`)
  }
  if (has?.recordingWorks) {
    await tx.execute(sql`
      insert into recording_works (recording_id, work_id, movement_name, movement_number, movement_total)
      select m.into_id, w.work_id, w.movement_name, w.movement_number, w.movement_total
      from recording_works w
      join unnest(${fromArr}, ${intoArr}) as m(from_id, into_id) on w.recording_id = m.from_id
      on conflict do nothing`)
    await tx.execute(sql`delete from recording_works where recording_id = any(${fromArr})`)
  }
  if (has?.externalIds) await moveExternalIdsMany(tx, 'recording', fromArr, intoArr)
  if (has?.likes) await moveUserRowsMany(tx, 'likes', 'recording', fromArr, intoArr)
  if (has?.ratings) await moveUserRowsMany(tx, 'ratings', 'recording', fromArr, intoArr)
  if (has?.wants) await moveUserRowsMany(tx, 'wants', 'recording', fromArr, intoArr)
  if (has?.cachePins) await moveUserRowsMany(tx, 'cache_pins', 'recording', fromArr, intoArr)
  if (has?.versionPicks) await moveVersionPicksMany(tx, 'recording', fromArr, intoArr)
  if (has?.blockedTracks) await moveBlocksMany(tx, 'track', fromArr, intoArr)
  if (has?.acquisitionMisses) await moveAcquisitionMissesMany(tx, 'recording', fromArr, intoArr)
  if (has?.acquisitionOffers) await moveAcquisitionOffersMany(tx, fromArr, intoArr)
  if (has?.similarMixes) await moveSimilarMixesMany(tx, 'track', fromArr, intoArr)
  if (has?.scrobbleHearts) {
    await tx.execute(sql`
      insert into scrobble_hearts (user_id, connection, recording_id, remote_at, exported_heart_at, exported_at)
      select h.user_id, h.connection, m.into_id, h.remote_at, h.exported_heart_at, h.exported_at
      from scrobble_hearts h
      join unnest(${fromArr}, ${intoArr}) as m(from_id, into_id) on h.recording_id = m.from_id
      on conflict (user_id, connection, recording_id) do update
      set remote_at = greatest(scrobble_hearts.remote_at, excluded.remote_at),
        exported_heart_at = greatest(scrobble_hearts.exported_heart_at, excluded.exported_heart_at),
        exported_at = greatest(scrobble_hearts.exported_at, excluded.exported_at)`)
    await tx.execute(sql`delete from scrobble_hearts where recording_id = any(${fromArr})`)
  }
  // ISRCs and the explicit flag are facts about the sound, so the winner learns the
  // loser's (MusicBrainz rows have no explicit flag; the Deezer rows they absorb do).
  await tx.execute(sql`
    update recordings r set isrcs = array(select distinct unnest(r.isrcs || f.isrcs))
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join recordings f on f.id = m.from_id
    where r.id = m.into_id and not (f.isrcs <@ r.isrcs)`)
  await tx.execute(sql`
    update recordings r set explicit = f.explicit
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join recordings f on f.id = m.from_id
    where r.id = m.into_id and r.explicit is null and f.explicit is not null`)
  await redirectMany(tx, recordings, fromArr, intoArr)
}

/** Batch version of {@link mergeRecording}: merges many recording pairs in set-based SQL. */
export async function mergeRecordings(pairs: readonly MergePair[], executor: Executor = db): Promise<void> {
  if (pairs.length === 0) return
  await executor.transaction(async (tx) => {
    const resolvedMap = await resolveMergedMany(tx, recordings, pairs.map((pair) => pair.intoId))
    const active: MergePair[] = []
    const seen = new Set<string>()
    for (const pair of pairs) {
      const into = resolvedMap.get(pair.intoId) ?? pair.intoId
      if (into === pair.fromId) {
        if (pair.intoId === pair.fromId) continue
        throw conflict('That merge would make a row redirect to itself', 'merge_cycle')
      }
      const key = `${pair.fromId}:${into}`
      if (seen.has(key)) continue
      seen.add(key)
      active.push({ fromId: pair.fromId, intoId: into })
    }
    if (active.length === 0) return
    const rounds = partitionRounds(active)
    if (!rounds) {
      for (const pair of pairs) {
        const into = await target(tx, recordings, pair.fromId, pair.intoId)
        if (into) await mergeRecordingsRound(tx, [{ fromId: pair.fromId, intoId: into }])
      }
      return
    }
    for (const round of rounds) await mergeRecordingsRound(tx, round)
  })
}

/**
 * Merges recording `fromId` into `intoId`: files, release tracks, external ids, lyrics
 * (the winner's are kept), library saves (likes), ratings, playlist items, plays, wants, version picks, blocks,
 * and its ISRCs and explicit flag. The winner keeps its own artist credits; the loser's
 * move only when the winner has none.
 */
export async function mergeRecording(fromId: string, intoId: string, executor: Executor = db): Promise<void> {
  await mergeRecordings([{ fromId, intoId }], executor)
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
    const fromArr = uuidArray([fromId])
    const intoArr = uuidArray([into])
    const [has] = await tx.execute<{
      playlistItems: boolean
      plays: boolean
      shares: boolean
      externalIds: boolean
      likes: boolean
      ratings: boolean
      wants: boolean
      cachePins: boolean
      collectionPlays: boolean
      libraryPins: boolean
      versionPicks: boolean
      acquisitionMisses: boolean
      similarMixes: boolean
    }>(sql`select
      exists (select 1 from playlist_items where album_id = ${fromId}) as "playlistItems",
      exists (select 1 from plays where album_id = ${fromId}) as "plays",
      exists (select 1 from shares where album_id = ${fromId}) as "shares",
      exists (select 1 from external_ids where entity_type = 'album' and entity_id = ${fromId}) as "externalIds",
      exists (select 1 from likes where entity_type = 'album' and entity_id = ${fromId}) as "likes",
      exists (select 1 from ratings where entity_type = 'album' and entity_id = ${fromId}) as "ratings",
      exists (select 1 from wants where entity_type = 'album' and entity_id = ${fromId}) as "wants",
      exists (select 1 from cache_pins where entity_type = 'album' and entity_id = ${fromId}) as "cachePins",
      exists (select 1 from collection_plays where entity_type = 'album' and entity_id = ${fromId}) as "collectionPlays",
      exists (select 1 from library_pins where entity_type = 'album' and entity_id = ${fromId}) as "libraryPins",
      exists (select 1 from version_picks where entity_type = 'album' and entity_id = ${fromId}) as "versionPicks",
      exists (select 1 from acquisition_misses where entity_type = 'album' and entity_id = ${fromId}) as "acquisitionMisses",
      exists (select 1 from similar_mixes where seed_type = 'album' and seed_id = ${fromId}) as "similarMixes"`)

    await tx.update(mediaFiles).set({ albumId: into, updatedAt: new Date() }).where(eq(mediaFiles.albumId, fromId))
    await tx.update(releases).set({ albumId: into, updatedAt: new Date() }).where(eq(releases.albumId, fromId))
    if (has?.playlistItems) await tx.update(playlistItems).set({ albumId: into }).where(eq(playlistItems.albumId, fromId))
    if (has?.plays) await tx.update(plays).set({ albumId: into }).where(eq(plays.albumId, fromId))
    if (has?.shares) await tx.update(shares).set({ albumId: into }).where(eq(shares.albumId, fromId))
    await tx.update(albums).set({ editionOfId: null, updatedAt: new Date() }).where(and(eq(albums.id, into), eq(albums.editionOfId, fromId)))
    await tx.update(albums).set({ editionOfId: into, updatedAt: new Date() }).where(and(eq(albums.editionOfId, fromId), sql`${albums.id} <> ${into}`))
    // Search cleanup keeps an album that a recording hints at, so a hint left on the loser
    // would keep the redirect row alive for nothing.
    await tx.update(recordings).set({ albumHintId: into }).where(eq(recordings.albumHintId, fromId))
    await tx.execute(sql`
      update ${albumArtists} set album_id = ${into} where album_id = ${fromId}
        and not exists (select 1 from ${albumArtists} a where a.album_id = ${into})`)
    if (has?.externalIds) await tx.update(externalIds).set({ entityId: into }).where(sql`${externalIds.entityType} = 'album' and ${externalIds.entityId} = ${fromId}`)
    if (has?.likes) await moveUserRowsMany(tx, 'likes', 'album', fromArr, intoArr)
    if (has?.ratings) await moveUserRowsMany(tx, 'ratings', 'album', fromArr, intoArr)
    if (has?.wants) await moveUserRowsMany(tx, 'wants', 'album', fromArr, intoArr)
    if (has?.cachePins) await moveUserRowsMany(tx, 'cache_pins', 'album', fromArr, intoArr)
    if (has?.collectionPlays) await moveCollectionPlaysMany(tx, 'album', fromArr, intoArr)
    if (has?.libraryPins) await moveLibraryPinsMany(tx, 'album', fromArr, intoArr)
    if (has?.versionPicks) await moveVersionPicksMany(tx, 'album', fromArr, intoArr)
    if (has?.acquisitionMisses) await moveAcquisitionMissesMany(tx, 'album', fromArr, intoArr)
    if (has?.similarMixes) await moveSimilarMixesMany(tx, 'album', fromArr, intoArr)
    await tx.execute(sql`
      update ${albums} a set
        artwork_asset_id = case when f.artwork_locked and not a.artwork_locked then f.artwork_asset_id
          else coalesce(a.artwork_asset_id, f.artwork_asset_id) end,
        artwork_locked = a.artwork_locked or f.artwork_locked,
        canonical_release_id = coalesce(a.canonical_release_id, f.canonical_release_id),
        year = coalesce(a.year, f.year),
        release_date = coalesce(a.release_date, f.release_date)
      from ${albums} f where a.id = ${into} and f.id = ${fromId}`)
    await redirectMany(tx, albums, fromArr, intoArr)
  })
}

async function mergeArtistsRound(tx: Transaction, pairs: readonly MergePair[]) {
  const fromIds = pairs.map((pair) => pair.fromId)
  const intoIds = pairs.map((pair) => pair.intoId)
  await lockFromRows(tx, artists, fromIds)
  const fromArr = uuidArray(fromIds)
  const intoArr = uuidArray(intoIds)

  const [has] = await tx.execute<{
    albumArtists: boolean
    recordingArtists: boolean
    albums: boolean
    recordings: boolean
    recordingCredits: boolean
    externalIds: boolean
    likes: boolean
    ratings: boolean
    collectionPlays: boolean
    libraryPins: boolean
    blockedArtists: boolean
    similarMixes: boolean
    artistSongMixes: boolean
  }>(sql`select
    exists (select 1 from album_artists where artist_id = any(${fromArr})) as "albumArtists",
    exists (select 1 from recording_artists where artist_id = any(${fromArr})) as "recordingArtists",
    exists (select 1 from albums where primary_artist_id = any(${fromArr})) as "albums",
    exists (select 1 from recordings where primary_artist_id = any(${fromArr})) as "recordings",
    exists (select 1 from recording_credits where artist_id = any(${fromArr})) as "recordingCredits",
    exists (select 1 from external_ids where entity_type = 'artist' and entity_id = any(${fromArr})) as "externalIds",
    exists (select 1 from likes where entity_type = 'artist' and entity_id = any(${fromArr})) as "likes",
    exists (select 1 from ratings where entity_type = 'artist' and entity_id = any(${fromArr})) as "ratings",
    exists (select 1 from collection_plays where entity_type = 'artist' and entity_id = any(${fromArr})) as "collectionPlays",
    exists (select 1 from library_pins where entity_type = 'artist' and entity_id = any(${fromArr})) as "libraryPins",
    exists (select 1 from blocked_artists where artist_id = any(${fromArr})) as "blockedArtists",
    exists (select 1 from similar_mixes where seed_type = 'artist' and seed_id = any(${fromArr})) as "similarMixes",
    exists (select 1 from artist_song_mixes where artist_id = any(${fromArr})) as "artistSongMixes"`)

  if (has?.albumArtists) {
    await tx.execute(sql`
      update album_artists t set artist_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.artist_id = m.from_id`)
  }
  if (has?.recordingArtists) {
    await tx.execute(sql`
      update recording_artists t set artist_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.artist_id = m.from_id`)
  }
  if (has?.albums) {
    await tx.execute(sql`
      update albums t set primary_artist_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.primary_artist_id = m.from_id`)
  }
  if (has?.recordings) {
    await tx.execute(sql`
      update recordings t set primary_artist_id = m.into_id
      from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
      where t.primary_artist_id = m.from_id`)
  }
  if (has?.recordingCredits) {
    await tx.execute(sql`
      insert into recording_credits (recording_id, file_id, artist_id, role, instrument)
      select c.recording_id, c.file_id, m.into_id, c.role, c.instrument
      from recording_credits c
      join unnest(${fromArr}, ${intoArr}) as m(from_id, into_id) on c.artist_id = m.from_id
      on conflict do nothing`)
    await tx.execute(sql`delete from recording_credits where artist_id = any(${fromArr})`)
  }
  if (has?.externalIds) await moveExternalIdsMany(tx, 'artist', fromArr, intoArr)
  if (has?.likes) await moveUserRowsMany(tx, 'likes', 'artist', fromArr, intoArr)
  if (has?.ratings) await moveUserRowsMany(tx, 'ratings', 'artist', fromArr, intoArr)
  if (has?.collectionPlays) await moveCollectionPlaysMany(tx, 'artist', fromArr, intoArr)
  if (has?.libraryPins) await moveLibraryPinsMany(tx, 'artist', fromArr, intoArr)
  if (has?.blockedArtists) await moveBlocksMany(tx, 'artist', fromArr, intoArr)
  if (has?.similarMixes) await moveSimilarMixesMany(tx, 'artist', fromArr, intoArr)
  if (has?.artistSongMixes) await moveArtistSongMixesMany(tx, fromArr, intoArr)
  await tx.execute(sql`
    update artists a set image_asset_id = coalesce(a.image_asset_id, f.image_asset_id),
      disambiguation = coalesce(a.disambiguation, f.disambiguation),
      -- Either row's picture may be a namesake's (search links Deezer pages by name), so
      -- the merged artist's is chosen again (enrichment/artist.ts).
      image_picked_at = null
    from unnest(${fromArr}, ${intoArr}) as m(from_id, into_id)
    join artists f on f.id = m.from_id
    where a.id = m.into_id`)
  await redirectMany(tx, artists, fromArr, intoArr)
}

/** Batch version of {@link mergeArtist}: merges many artist pairs in set-based SQL. */
export async function mergeArtists(pairs: readonly MergePair[], executor: Executor = db): Promise<void> {
  if (pairs.length === 0) return
  await executor.transaction(async (tx) => {
    const resolvedMap = await resolveMergedMany(tx, artists, pairs.map((pair) => pair.intoId))
    const active: MergePair[] = []
    const seen = new Set<string>()
    for (const pair of pairs) {
      const into = resolvedMap.get(pair.intoId) ?? pair.intoId
      if (into === pair.fromId) {
        if (pair.intoId === pair.fromId) continue
        throw conflict('That merge would make a row redirect to itself', 'merge_cycle')
      }
      const key = `${pair.fromId}:${into}`
      if (seen.has(key)) continue
      seen.add(key)
      active.push({ fromId: pair.fromId, intoId: into })
    }
    if (active.length === 0) return
    const rounds = partitionRounds(active)
    if (!rounds) {
      for (const pair of pairs) {
        const into = await target(tx, artists, pair.fromId, pair.intoId)
        if (into) await mergeArtistsRound(tx, [{ fromId: pair.fromId, intoId: into }])
      }
      return
    }
    for (const round of rounds) await mergeArtistsRound(tx, round)
  })
}

/**
 * Merges artist `fromId` into `intoId`: album and recording credits, primary artists,
 * external ids, likes, ratings and collection plays. The winner takes the loser's image and disambiguation
 * only when it has none.
 */
export async function mergeArtist(fromId: string, intoId: string, executor: Executor = db): Promise<void> {
  await mergeArtists([{ fromId, intoId }], executor)
}
