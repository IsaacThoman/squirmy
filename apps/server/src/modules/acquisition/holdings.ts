/**
 * Holdings: files a provider keeps for the operator that count as part of the collection.
 *
 * A holding is a `media_files` row with `source = 'holding:<providerId>'` (`remote`), never
 * present, plus its `acquisition_holdings` row: the provider's id for the item, the offer
 * to send back in `/acquire`, and a `retry_after` set when a fetch of it failed. The row
 * makes its album and recording members of the collection like a file on disk would
 * (`collectionFile`), without any audio on the server.
 *
 * A holding is *covered* while its provider is active with the option on and no fetch of it
 * failed in the last few minutes. A covered holding plays for everyone who can play the
 * collection, not only for users who may fetch music: the operator already owns the file.
 * Its track is `remote` (catalog/availability.ts) and a fetch of it is a holding job
 * (jobs.ts): it goes to the holding's provider with the stored offer, asks no other
 * provider, and records no miss when it fails. The delivered file is an ordinary cached
 * file linked to the same recording; the holding row stays, so the track is still in the
 * collection after the cache evicts the file, and is fetched again when played.
 *
 * With no provider that has the option on, nothing here touches the database.
 */
import type { ProviderOffer } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db, type Executor } from '../../database/client.js'
import { uuidArray } from '../catalog/sql.js'
import { activeProviders, isCollectionProvider } from './providers.js'

/** How long a holding is left alone after a fetch of it failed for a reason that is not an outage. */
export const HOLDING_RETRY_MS = 10 * 60_000

/** `media_files.source` of a provider's holdings. */
export const holdingSource = (providerId: string) => `holding:${providerId}`

export type CoveredHolding = {
  fileId: string
  providerId: string
  recordingId: string
  albumId: string | null
  durationMs: number
  offer: ProviderOffer
}

/** Ids of the active providers whose holdings count as part of the collection, in priority order. */
export async function collectionProviderIds(executor: Executor = db): Promise<string[]> {
  return (await activeProviders(executor)).filter((provider) => provider.collection).map((provider) => provider.id)
}

/** SQL condition: the holding's failure backoff (if any) has expired. */
const holdingReady = (alias: string) => sql`(${sql.raw(alias)}.retry_after is null or ${sql.raw(alias)}.retry_after <= now())`

/**
 * SQL condition: the recording id expression has a covered holding at one of the providers.
 * `false` when there are none, so a server without holdings pays nothing for it.
 */
export function holdingCovers(recording: string, providerIds: readonly string[]): SQL {
  if (providerIds.length === 0) return sql`false`
  return sql`exists (
    select 1 from media_files held join acquisition_holdings holding on holding.file_id = held.id
    where held.recording_id = ${sql.raw(recording)} and held.remote
      and holding.provider_id = any(${uuidArray(providerIds)})
      and ${holdingReady('holding')})`
}

/**
 * The covered holding of each of the given recordings (ids already redirect-resolved) that
 * has one. Of several, the one on `albumId` first, then the highest-priority provider's.
 */
export async function coveredHoldings(
  recordingIds: readonly string[],
  { albumId = null, executor = db }: { albumId?: string | null; executor?: Executor } = {},
): Promise<Map<string, CoveredHolding>> {
  const ids = [...new Set(recordingIds)]
  if (ids.length === 0) return new Map()
  const providerIds = await collectionProviderIds(executor)
  if (providerIds.length === 0) return new Map()
  const rows = await executor.execute<CoveredHolding>(sql`
    select distinct on (f.recording_id)
      f.id as "fileId", h.provider_id as "providerId", f.recording_id as "recordingId", f.album_id as "albumId",
      f.duration_ms as "durationMs", h.offer
    from media_files f join acquisition_holdings h on h.file_id = f.id
    where f.recording_id = any(${uuidArray(ids)}) and f.remote
      and h.provider_id = any(${uuidArray(providerIds)})
      and ${holdingReady('h')}
    order by f.recording_id, (f.album_id is not distinct from ${albumId}::uuid) desc,
      array_position(${uuidArray(providerIds)}, h.provider_id), f.id`)
  return new Map(rows.map((row) => [row.recordingId, row]))
}

/**
 * Revalidates a specific holding against live transactional state without touching the
 * provider cache or opening another pool connection: the holding and its remote file still
 * match the provider and recording, no backoff is active, and the provider is still active
 * with `include_in_collection` on.
 */
export async function isHoldingCovered(
  executor: Executor,
  target: { fileId: string; providerId: string; recordingId: string },
): Promise<boolean> {
  const [provider] = await executor.execute<{
    enabled: boolean
    includeInCollection: boolean
    capabilities: Record<string, unknown> | null
  }>(sql`
    select p.enabled, p.include_in_collection as "includeInCollection", p.capabilities
    from acquisition_holdings h
    join media_files f on f.id = h.file_id
    join acquisition_providers p on p.id = h.provider_id
    where h.file_id = ${target.fileId}
      and h.provider_id = ${target.providerId}
      and f.recording_id = ${target.recordingId}
      and f.remote
      and f.source = ${holdingSource(target.providerId)}
      and p.enabled
      and p.include_in_collection
      and p.capabilities is not null
      and ${holdingReady('h')}
    limit 1`)
  return provider !== undefined && isCollectionProvider(provider)
}

/** Of the given recordings (ids already redirect-resolved), those with a covered holding. */
export async function remoteRecordings(recordingIds: readonly string[], executor: Executor = db): Promise<Set<string>> {
  return new Set((await coveredHoldings(recordingIds, { executor })).keys())
}

/** A listing answers a speculative resolve even while a failed fetch is waiting for retry. */
export async function listedHoldings(recordingIds: readonly string[], providerIds: readonly string[], executor: Executor = db) {
  if (!recordingIds.length || !providerIds.length) return []
  return executor.execute<{ id: string; providerId: string; waiting: boolean }>(sql`
    select f.recording_id as id, h.provider_id as "providerId",
      h.retry_after is not null and h.retry_after > now() as waiting
    from media_files f join acquisition_holdings h on h.file_id = f.id
    where f.recording_id = any(${uuidArray(recordingIds)}) and f.remote
      and h.provider_id = any(${uuidArray(providerIds)})`)
}

/**
 * A fetch of a holding failed for a reason that is not an outage: it is left alone for
 * {@link HOLDING_RETRY_MS}, so its track is not asked for over and over. Its version stays:
 * only a listing that reports another version writes the item again and ends the wait.
 */
export async function backOffHolding(executor: Executor, fileId: string): Promise<void> {
  await executor.execute(sql`
    update acquisition_holdings set retry_after = now() + ${`${HOLDING_RETRY_MS} milliseconds`}::interval
    where file_id = ${fileId}`)
}
