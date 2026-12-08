/**
 * Explicit cache pins (`cache_pins`): albums, songs and playlists a user marked to keep in
 * the server's provider cache so eviction never deletes their cached files while
 * `cachePinsEnabled` is on (docs/architecture.md, "Acquisition").
 *
 * Separate from library pins (`library-pins.ts`, which put items at the top of Library's All)
 * and from library saves (`likes.ts`). While `cachePinsEnabled` is off, reads answer empty
 * and writes fail with 404 `cache_pins_disabled`, leaving stored pins intact if it is turned
 * back on.
 */
import { queryKeys, type CachePinEntityType, type CachePinsResponse } from '@squirmy/contracts'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { cachePins } from '../../database/schema.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { invalidate } from '../../realtime/index.js'
import { evictWhenOver } from '../acquisition/evict.js'
import { getAcquisitionPolicy } from '../acquisition/policy.js'
import { resolveMerged } from '../catalog/redirects.js'
import { entityTable, resolveEntity } from './entities.js'
import { fetchMissingPinned } from './library.js'
import { playlistVisibleTo } from './playlist-access.js'

const storedPinType: Record<CachePinEntityType, 'album' | 'recording' | 'playlist'> = {
  album: 'album',
  track: 'recording',
  playlist: 'playlist',
}

async function resolvePinTarget(userId: string, type: CachePinEntityType, id: string): Promise<string> {
  if (type !== 'playlist') return resolveEntity(type, id)
  const [row] = await db.execute<{ id: string; smart: boolean }>(sql`
    select p.id, (p.rules is not null) as smart from playlists p
    where p.id = ${id} and ${playlistVisibleTo(userId, 'p')}`)
  if (!row) throw notFound('No such playlist', 'playlist_not_found')
  if (row.smart) throw badRequest('Smart playlists cannot be pinned in the cache', 'smart_playlist_cannot_cache_pin')
  return row.id
}

/** Ids this user pinned in the server cache, grouped by entity type. Empty while the feature is off. */
export async function listCachePins(userId: string): Promise<CachePinsResponse> {
  if (!(await getAcquisitionPolicy()).cachePinsEnabled) return { albumIds: [], trackIds: [], playlistIds: [] }
  const rows = await db.select({ entityType: cachePins.entityType, entityId: cachePins.entityId })
    .from(cachePins).where(eq(cachePins.userId, userId))
  const albumIds: string[] = []
  const trackIds: string[] = []
  const playlistIds: string[] = []
  for (const row of rows) {
    if (row.entityType === 'album') albumIds.push(row.entityId)
    else if (row.entityType === 'recording') trackIds.push(row.entityId)
    else if (row.entityType === 'playlist') playlistIds.push(row.entityId)
  }
  return { albumIds, trackIds, playlistIds }
}

/**
 * Pins an album, track or playlist in the provider cache (idempotent). Follows merges for
 * albums and tracks; 404 when unknown or when `cachePinsEnabled` is off. For an album or
 * track, asks for missing files in the background when the user may fetch music.
 */
export async function pinCacheEntity(userId: string, type: CachePinEntityType, id: string): Promise<string> {
  if (!(await getAcquisitionPolicy()).cachePinsEnabled) {
    throw notFound('Cache pinning is switched off on this server', 'cache_pins_disabled')
  }
  const entityId = await resolvePinTarget(userId, type, id)
  await db.insert(cachePins).values({ userId, entityType: storedPinType[type], entityId }).onConflictDoNothing()
  await invalidate({ user: userId }, [queryKeys.cachePins()])
  await invalidate('admins', [queryKeys.admin()])
  if (type === 'album' || type === 'track') await fetchMissingPinned(userId, type, entityId)
  return entityId
}

/**
 * Removes a cache pin (idempotent), under the given id and wherever merges lead. Eviction
 * may then reclaim cached files if nothing else holds them.
 */
export async function unpinCacheEntity(userId: string, type: CachePinEntityType, id: string): Promise<void> {
  if (!(await getAcquisitionPolicy()).cachePinsEnabled) {
    throw notFound('Cache pinning is switched off on this server', 'cache_pins_disabled')
  }
  const ids = new Set([id])
  if (type !== 'playlist') {
    const resolved = (await resolveMerged(entityTable[type], [id])).get(id)
    if (resolved) ids.add(resolved)
  }
  await db.delete(cachePins).where(and(
    eq(cachePins.userId, userId),
    eq(cachePins.entityType, storedPinType[type]),
    inArray(cachePins.entityId, [...ids]),
  ))
  await invalidate({ user: userId }, [queryKeys.cachePins()])
  await invalidate('admins', [queryKeys.admin()])
  await evictWhenOver()
}
