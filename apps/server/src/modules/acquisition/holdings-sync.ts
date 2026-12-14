/**
 * The holdings sync: makes the server's holdings of one provider (holdings.ts) follow what
 * the provider lists at `POST /holdings`.
 *
 * A run reads the listing page by page. Each page is applied in one transaction that also
 * saves the cursor, so a run that is interrupted continues where it stopped. A new item
 * becomes a `media_files` row with its tags (probe stage 1, as if a scan had read the file)
 * and is handed to `library.ingest` like any other file. An item whose version did not
 * change is only marked as seen: nothing of the file row is written. A changed one is
 * written again and matched again.
 *
 * Removal happens only when a listing was read to its end:
 * - a full listing removes the holdings it did not list;
 * - a changes-only listing removes the ids it named as removed.
 * A listing that fails, or that the provider answers busy to (its storage is away), removes
 * nothing. A run that would remove every holding the provider has is not believed either:
 * the rows stay, the reason is kept as the sync's error, and the next run asks for
 * everything again. Turning the option off is how an operator removes them all.
 *
 * An item with a `contentId` that appears under a new id while its old id is going away is
 * the same file moved: its row is kept and pointed at the new id, so its match stays. In a
 * changes-only listing the old id is named as removed, so this happens page by page. In a
 * full listing an id not listed yet may still come on a later page (a copy of a file is
 * listed before the file), so moves are reconnected only once the listing has ended.
 */
import path from 'node:path'
import { PROVIDER_HOLDINGS_PAGE, ProviderCapabilities, queryKeys, type ProviderHolding, type ProviderHoldingsResponse, type ProviderOffer } from '@squirmy/contracts'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db, type Transaction } from '../../database/client.js'
import { withSessionLock } from '../../database/locks.js'
import { acquisitionHoldings, acquisitionProviders, albums, libraryRoots, mediaFiles, type FileTags } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { enqueue } from '../../jobs/index.js'
import { invalidate } from '../../realtime/index.js'
import { lockCatalog, removeOrphans } from '../library/cleanup.js'
import { groupKeyFor } from '../library/grouping.js'
import { TAG_VERSION } from '../library/probe.js'
import { invalidateSoon } from '../library/progress.js'
import { containerFromExtension, normalizeCodec, normalizeDate, yearOf } from '../library/tags.js'
import { assignAlbumArtwork, storeImage } from '../artwork/store.js'
import { invalidateLibraryMedianGain } from '../loudness/normalization.js'
import { fetchHoldingArtwork, listHoldings, ProviderCallError, ProviderListingExpired } from './client.js'
import { holdingSource } from './holdings.js'
import { invalidateProviders, providerEndpoint } from './providers.js'

export type HoldingsSyncJob = { providerId: string }

/** `acquisition_holdings.seen_run` of a holding a changes-only listing named as removed. */
const REMOVED = -1

const REMOVAL_BATCH = 500

/** Path of the stand-in library root of a provider's holdings. */
export const holdingRootPath = (providerId: string) => `holding:${providerId}`

class SyncSuperseded extends Error {}

type Run = {
  providerId: string
  rootId: string
  run: number
  cursor: string | null
  /** The checkpoint the listing was asked to start from; null asks for everything. */
  since: string | null
  /** Whether the listing is everything (decided by its first page); null before the first page. */
  full: boolean | null
}

/** The stand-in root of a provider's holdings, created when missing. */
export async function ensureHoldingRoot(tx: Transaction, provider: { id: string; name: string }): Promise<string> {
  const rootPath = holdingRootPath(provider.id)
  await tx.insert(libraryRoots).values({ id: newId(), name: provider.name, path: rootPath, kind: 'provider', mode: 'read_only', enabled: false, watch: false })
    .onConflictDoUpdate({ target: libraryRoots.path, set: { name: provider.name } })
  const [root] = await tx.select({ id: libraryRoots.id }).from(libraryRoots).where(eq(libraryRoots.path, rootPath))
  return root!.id
}

/**
 * Starts a run, or picks up the one that was interrupted. Null when the provider's holdings
 * no longer count (it is gone, off, the option is off, or it stopped listing holdings).
 */
async function begin(providerId: string, { restart = false } = {}): Promise<Run | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(acquisitionProviders).where(eq(acquisitionProviders.id, providerId)).for('update')
    const capabilities = row ? ProviderCapabilities.safeParse(row.capabilities) : null
    if (!row || !row.enabled || !row.includeInCollection || !capabilities?.success || !capabilities.data.holdings) return null
    const rootId = await ensureHoldingRoot(tx, row)
    if (row.holdingsRunning && row.holdingsCursor !== null && !restart) {
      return { providerId, rootId, run: row.holdingsRun, cursor: row.holdingsCursor, since: row.holdingsCheckpoint, full: row.holdingsFull }
    }
    const run = row.holdingsRun + 1
    // The revision is the one the provider last reported: a change it makes from here on
    // shows as another revision at the next check, which queues the next run.
    await tx.update(acquisitionProviders).set({
      holdingsRun: run, holdingsCursor: null, holdingsRunning: true, holdingsFull: false, holdingsRevision: capabilities.data.holdings.revision,
    }).where(eq(acquisitionProviders.id, providerId))
    return { providerId, rootId, run, cursor: null, since: row.holdingsCheckpoint, full: null }
  })
}

function fileTags(item: ProviderHolding): FileTags {
  const date = normalizeDate(item.tags.date)
  const tags: FileTags = { ...item.tags, date, year: item.tags.year ?? yearOf(date) }
  for (const key of Object.keys(tags) as (keyof FileTags)[]) if (tags[key] === undefined) delete tags[key]
  return tags
}

function offerOf(item: ProviderHolding): ProviderOffer {
  return {
    offerId: item.offerId, format: item.format, lossless: item.lossless,
    bitrate: item.bitrate ?? null, sampleRate: item.sampleRate ?? null, bitDepth: item.bitDepth ?? null, channels: item.channels ?? null, bytes: item.bytes ?? null,
  }
}

/** The file columns a listing decides. */
function fileColumns(item: ProviderHolding, rootId: string, relPath: string) {
  const extension = path.posix.extname(relPath).slice(1) || item.format
  const tags = fileTags(item)
  const modified = item.modifiedAt ? new Date(item.modifiedAt) : new Date()
  return {
    relPath,
    size: item.bytes ?? 0,
    mtime: modified,
    container: containerFromExtension(extension),
    codec: normalizeCodec(item.format, extension),
    lossless: item.lossless,
    bitrate: item.bitrate ?? null,
    sampleRate: item.sampleRate ?? null,
    bitDepth: item.bitDepth ?? null,
    channels: item.channels ?? null,
    durationMs: item.durationMs,
    tags,
    groupKey: groupKeyFor(rootId, relPath, tags),
    tagVersion: TAG_VERSION,
  }
}

function holdingColumns(item: ProviderHolding, run: number) {
  return {
    itemId: item.id, version: item.version, contentId: item.contentId ?? null, offer: offerOf(item), artworkRef: item.artwork?.id ?? null, seenRun: run,
  }
}

/** A path that is unique in the root whatever the provider sent: its own, or its own with the item's id when that is taken. */
function freePath(item: ProviderHolding, taken: Set<string>): string {
  const wanted = item.path.replaceAll('\\', '/').replace(/^\/+/, '') || item.id
  if (!taken.has(wanted)) return wanted
  const extension = path.posix.extname(wanted)
  return `${wanted.slice(0, wanted.length - extension.length)} [${item.id}]${extension}`
}

type Known = { fileId: string; itemId: string; version: string | null; contentId: string | null; relPath: string; groupKey: string | null; matchLocked: boolean }

/**
 * In a changes-only listing, holdings a new item may be the moved copy of: those the listing
 * named as removed, by content id. Only a content id with exactly one such holding and one
 * new item counts. A full listing reconnects moves when it ends (`reconnectMoves`).
 */
async function movedFrom(tx: Transaction, run: Run, added: ProviderHolding[], listed: readonly string[]): Promise<Map<string, Known>> {
  if (run.full) return new Map()
  const counts = new Map<string, number>()
  for (const item of added) if (item.contentId) counts.set(item.contentId, (counts.get(item.contentId) ?? 0) + 1)
  const contentIds = [...counts].filter(([, count]) => count === 1).map(([id]) => id)
  if (contentIds.length === 0) return new Map()
  const rows = await tx.select({
    fileId: acquisitionHoldings.fileId, itemId: acquisitionHoldings.itemId, version: acquisitionHoldings.version, contentId: acquisitionHoldings.contentId,
    relPath: mediaFiles.relPath, groupKey: mediaFiles.groupKey, matchLocked: mediaFiles.matchLocked,
  }).from(acquisitionHoldings).innerJoin(mediaFiles, eq(mediaFiles.id, acquisitionHoldings.fileId))
    .where(and(eq(acquisitionHoldings.providerId, run.providerId), inArray(acquisitionHoldings.contentId, contentIds), eq(acquisitionHoldings.seenRun, REMOVED)))
  const listedIds = new Set(listed)
  const byContent = new Map<string, Known[]>()
  for (const row of rows) {
    if (listedIds.has(row.itemId)) continue
    byContent.set(row.contentId!, [...byContent.get(row.contentId!) ?? [], row])
  }
  return new Map([...byContent].flatMap(([contentId, found]) => found.length === 1 ? [[contentId, found[0]!] as const] : []))
}

/** Applies one page and saves where the listing continues. Returns whether any file row was written. */
async function applyPage(run: Run, page: ProviderHoldingsResponse): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [provider] = await tx.select({ on: acquisitionProviders.includeInCollection, run: acquisitionProviders.holdingsRun })
      .from(acquisitionProviders).where(eq(acquisitionProviders.id, run.providerId)).for('update')
    // The option was turned off, or another run began: this one's pages no longer count.
    if (!provider?.on || provider.run !== run.run) throw new SyncSuperseded()

    if (page.removed.length > 0) {
      await tx.update(acquisitionHoldings).set({ seenRun: REMOVED })
        .where(and(eq(acquisitionHoldings.providerId, run.providerId), inArray(acquisitionHoldings.itemId, page.removed)))
    }

    // The last of an id listed twice in one page wins.
    const items = [...new Map(page.items.map((item) => [item.id, item])).values()]
    const ids = items.map((item) => item.id)
    const known = new Map<string, Known>()
    if (ids.length > 0) {
      const rows = await tx.select({
        fileId: acquisitionHoldings.fileId, itemId: acquisitionHoldings.itemId, version: acquisitionHoldings.version, contentId: acquisitionHoldings.contentId,
        relPath: mediaFiles.relPath, groupKey: mediaFiles.groupKey, matchLocked: mediaFiles.matchLocked,
      }).from(acquisitionHoldings).innerJoin(mediaFiles, eq(mediaFiles.id, acquisitionHoldings.fileId))
        .where(and(eq(acquisitionHoldings.providerId, run.providerId), inArray(acquisitionHoldings.itemId, ids)))
      for (const row of rows) known.set(row.itemId, row)
    }
    const unchanged = items.filter((item) => known.get(item.id)?.version === item.version)
    const changed = items.filter((item) => known.has(item.id) && known.get(item.id)!.version !== item.version)
    const added = items.filter((item) => !known.has(item.id))
    const moved = await movedFrom(tx, run, added, ids)

    if (unchanged.length > 0) {
      await tx.update(acquisitionHoldings).set({ seenRun: run.run })
        .where(and(eq(acquisitionHoldings.providerId, run.providerId), inArray(acquisitionHoldings.itemId, unchanged.map((item) => item.id)), sql`${acquisitionHoldings.seenRun} <> ${run.run}`))
    }

    // Paths other rows of the root hold. A row being rewritten gives its own up first.
    const rewritten = [...changed.map((item) => known.get(item.id)!), ...added.flatMap((item) => moved.get(item.contentId ?? '') ?? [])]
    const wanted = [...changed, ...added].map((item) => item.path.replaceAll('\\', '/').replace(/^\/+/, '') || item.id)
    const held = wanted.length === 0 ? [] : await tx.select({ id: mediaFiles.id, relPath: mediaFiles.relPath }).from(mediaFiles)
      .where(and(eq(mediaFiles.rootId, run.rootId), inArray(mediaFiles.relPath, wanted)))
    const own = new Set(rewritten.map((row) => row.fileId))
    const taken = new Set(held.filter((row) => !own.has(row.id)).map((row) => row.relPath))
    // Rows about to be rewritten must not collide with each other on the way: park them first.
    for (const row of rewritten) {
      await tx.update(mediaFiles).set({ relPath: `.moving/${row.fileId}` }).where(eq(mediaFiles.id, row.fileId))
    }

    const groups = new Set<string>()
    const rewrite = async (item: ProviderHolding, row: Known, { rematch }: { rematch: boolean }) => {
      const columns = fileColumns(item, run.rootId, freePath(item, taken))
      taken.add(columns.relPath)
      await tx.update(mediaFiles).set({
        ...columns,
        ...(rematch && !row.matchLocked ? { matchStatus: 'pending' as const, matchConfidence: null, matchSource: 'tags' as const } : {}),
        probeError: null,
        updatedAt: new Date(),
      }).where(eq(mediaFiles.id, row.fileId))
      // A new version is tried again at once, whatever an earlier fetch of the old one did.
      await tx.update(acquisitionHoldings).set({ ...holdingColumns(item, run.run), retryAfter: null }).where(eq(acquisitionHoldings.fileId, row.fileId))
      groups.add(columns.groupKey)
      if (row.groupKey) groups.add(row.groupKey)
    }
    for (const item of changed) await rewrite(item, known.get(item.id)!, { rematch: true })

    const fresh: ProviderHolding[] = []
    for (const item of added) {
      const from = item.contentId ? moved.get(item.contentId) : undefined
      // The same file under a new id: its row and what it is matched to stay.
      if (from) await rewrite(item, from, { rematch: false })
      else fresh.push(item)
    }
    if (fresh.length > 0) {
      const now = new Date()
      const rows = fresh.map((item) => {
        const columns = fileColumns(item, run.rootId, freePath(item, taken))
        taken.add(columns.relPath)
        groups.add(columns.groupKey)
        return { id: newId(), item, columns }
      })
      await tx.insert(mediaFiles).values(rows.map(({ id, columns }) => ({
        id, rootId: run.rootId, ...columns, probeStage: 1, source: holdingSource(run.providerId), missingSince: now,
        // When the operator got the file, as far as the provider knows; never in the future.
        addedAt: columns.mtime < now ? columns.mtime : now,
      })))
      await tx.insert(acquisitionHoldings).values(rows.map(({ id, item }) => ({ fileId: id, providerId: run.providerId, ...holdingColumns(item, run.run), addedRun: run.run })))
    }

    const full = run.full ?? page.full
    await tx.update(acquisitionProviders).set({ holdingsCursor: page.next, holdingsFull: full }).where(eq(acquisitionProviders.id, run.providerId))
    // Queued with the rows, so a group is never left without its ingest.
    for (const groupKey of groups) await enqueue('library.ingest', { rootId: run.rootId, groupKey }, { singletonKey: groupKey, tx })
    return groups.size > 0
  })
}

/**
 * The listing ended: removes what it says is gone and records the run. Returns the number
 * of holdings removed, or null when the removal was not believed.
 */
async function finish(run: Run, checkpoint: string | null): Promise<number | null> {
  const going = run.full
    ? sql`h.seen_run <> ${run.run}`
    : sql`h.seen_run = ${REMOVED}`
  const [counts] = await db.execute<{ total: number; going: number }>(sql`
    select count(*)::int as total, count(*) filter (where ${going})::int as going
    from acquisition_holdings h where h.provider_id = ${run.providerId}`)
  if (counts && counts.going > 0 && counts.going === counts.total) {
    // Asking for everything next time also clears the removal marks of a changes-only listing.
    await db.update(acquisitionProviders).set({
      holdingsRunning: false, holdingsCursor: null, holdingsCheckpoint: null, holdingsSyncedAt: new Date(),
      holdingsError: 'The provider listed nothing it holds, so what it held before was kept. Turn the option off to remove it.',
    }).where(and(eq(acquisitionProviders.id, run.providerId), eq(acquisitionProviders.holdingsRun, run.run)))
    return null
  }
  if (run.full) await reconnectMoves(run)

  let removed = 0
  for (;;) {
    const batch = await db.transaction(async (tx) => {
      // Ingest and matching relink the same rows; take their lock first.
      await lockCatalog(tx)
      const [provider] = await tx.select({ run: acquisitionProviders.holdingsRun }).from(acquisitionProviders).where(eq(acquisitionProviders.id, run.providerId)).for('update')
      if (provider?.run !== run.run) throw new SyncSuperseded()
      const rows = await tx.execute<{ id: string; albumId: string | null; releaseId: string | null; recordingId: string | null }>(sql`
        select f.id, f.album_id as "albumId", f.release_id as "releaseId", f.recording_id as "recordingId"
        from acquisition_holdings h join media_files f on f.id = h.file_id
        where h.provider_id = ${run.providerId} and ${going} and f.remote
        limit ${REMOVAL_BATCH}`)
      if (rows.length === 0) return 0
      await tx.delete(mediaFiles).where(inArray(mediaFiles.id, rows.map((row) => row.id)))
      await removeOrphans(tx, {
        albumIds: rows.map((row) => row.albumId), releaseIds: rows.map((row) => row.releaseId), recordingIds: rows.map((row) => row.recordingId),
      })
      return rows.length
    })
    removed += batch
    if (batch < REMOVAL_BATCH) break
  }

  // A full listing that was asked for while a changes-only one ran is still owed: the
  // checkpoint someone cleared stays cleared.
  await db.update(acquisitionProviders).set({
    holdingsRunning: false, holdingsCursor: null, holdingsSyncedAt: new Date(), holdingsError: null,
    holdingsCheckpoint: run.full
      ? checkpoint
      : sql`case when ${acquisitionProviders.holdingsCheckpoint} is not distinct from ${run.since} then ${checkpoint} else null end`,
  }).where(and(eq(acquisitionProviders.id, run.providerId), eq(acquisitionProviders.holdingsRun, run.run)))
  return removed
}

/**
 * After a full listing: a holding it did not list, whose content id is that of exactly one
 * item this run added (and of no other unlisted holding), moved. Its row keeps its match and
 * takes the new item's place; the row the run made for that item goes.
 */
async function reconnectMoves(run: Run): Promise<void> {
  for (;;) {
    const count = await db.transaction(async (tx) => {
      await lockCatalog(tx)
      const [provider] = await tx.select({ run: acquisitionProviders.holdingsRun }).from(acquisitionProviders).where(eq(acquisitionProviders.id, run.providerId)).for('update')
      if (provider?.run !== run.run) throw new SyncSuperseded()
      const pairs = await tx.execute<{ going: string; fresh: string }>(sql`
        select (array_agg(distinct g.file_id))[1] as going, (array_agg(distinct n.file_id))[1] as fresh
        from acquisition_holdings g
        join acquisition_holdings n on n.provider_id = g.provider_id and n.content_id = g.content_id and n.added_run = ${run.run}
        where g.provider_id = ${run.providerId} and g.content_id is not null and g.seen_run <> ${run.run}
        group by g.content_id
        having count(distinct g.file_id) = 1 and count(distinct n.file_id) = 1
        limit ${REMOVAL_BATCH}`)
      const groups = new Set<string>()
      for (const { going, fresh } of pairs) {
        const [file] = await tx.select().from(mediaFiles).where(eq(mediaFiles.id, fresh))
        const [holding] = await tx.select().from(acquisitionHoldings).where(eq(acquisitionHoldings.fileId, fresh))
        const [old] = await tx.select({ groupKey: mediaFiles.groupKey }).from(mediaFiles).where(eq(mediaFiles.id, going))
        if (!file || !holding || !old) continue
        // The new row goes first, so its path and item id are free for the old one.
        await tx.delete(mediaFiles).where(eq(mediaFiles.id, fresh))
        await removeOrphans(tx, { albumIds: [file.albumId], releaseIds: [file.releaseId], recordingIds: [file.recordingId] })
        await tx.update(mediaFiles).set({
          relPath: file.relPath, size: file.size, mtime: file.mtime, container: file.container, codec: file.codec, lossless: file.lossless,
          bitrate: file.bitrate, sampleRate: file.sampleRate, bitDepth: file.bitDepth, channels: file.channels, durationMs: file.durationMs,
          tags: file.tags, groupKey: file.groupKey, tagVersion: file.tagVersion, probeError: null, updatedAt: new Date(),
        }).where(eq(mediaFiles.id, going))
        await tx.update(acquisitionHoldings).set({
          itemId: holding.itemId, version: holding.version, contentId: holding.contentId, offer: holding.offer, artworkRef: holding.artworkRef,
          seenRun: run.run, retryAfter: null,
        }).where(eq(acquisitionHoldings.fileId, going))
        if (file.groupKey) groups.add(file.groupKey)
        if (old.groupKey) groups.add(old.groupKey)
      }
      for (const groupKey of groups) await enqueue('library.ingest', { rootId: run.rootId, groupKey }, { singletonKey: groupKey, tx })
      return pairs.length
    })
    if (count < REMOVAL_BATCH) return
  }
}

/** One run. Returns whether another is owed straight away. */
async function syncOnce(providerId: string): Promise<boolean> {
  let run = await begin(providerId)
  if (!run) return false
  let restarts = 0
  let changed = false
  for (;;) {
    let page: ProviderHoldingsResponse
    try {
      page = await listHoldings(await providerEndpoint(providerId), { cursor: run.cursor, since: run.cursor === null ? run.since : null, limit: PROVIDER_HOLDINGS_PAGE })
    } catch (error) {
      // The provider forgot the listing (it restarted, or what it holds changed too much): start over.
      if (!(error instanceof ProviderListingExpired) || run.cursor === null || restarts >= 2) throw error
      restarts += 1
      run = await begin(providerId, { restart: true })
      if (!run) return false
      continue
    }
    // Every page of a listing says the same; one that does not cannot be trusted to remove anything.
    if (run.full !== null && page.full !== run.full) throw new ProviderCallError('The provider changed what kind of listing this is halfway through')
    run.full ??= page.full
    if (await applyPage(run, page)) changed = true
    run.cursor = page.next
    if (page.next !== null) continue

    const removed = await finish(run, page.checkpoint)
    if (removed) invalidateLibraryMedianGain()
    // Removed tracks are no longer in anyone's lists; what was added is announced by its ingest.
    if (removed) await invalidate('all', [queryKeys.library(), queryKeys.home(), ['album'], ['artist'], ['track'], queryKeys.search()])
    else if (changed) invalidateSoon([queryKeys.library(), queryKeys.home()])
    await invalidate('admins', [queryKeys.admin()])
    invalidateProviders()
    const [after] = await db.select({ checkpoint: acquisitionProviders.holdingsCheckpoint }).from(acquisitionProviders).where(eq(acquisitionProviders.id, providerId))
    return removed !== null && !run.full && after?.checkpoint === null
  }
}

/**
 * The `acquisition.holdings-sync` job. A provider that cannot be reached or is busy keeps
 * its holdings and its place in the listing; the reason is kept for the admin page, and the
 * next provider check queues the sync again.
 */
export async function runHoldingsSync({ providerId }: HoldingsSyncJob): Promise<void> {
  const held = await withSessionLock(`squirmy.acquisition:holdings:${providerId}`, async () => {
    try {
      for (let pass = 0; pass < 3; pass += 1) if (!await syncOnce(providerId)) break
    } catch (error) {
      if (error instanceof SyncSuperseded) return
      const message = error instanceof Error ? error.message : String(error)
      // No revision: the next check sees a difference and tries again.
      await db.update(acquisitionProviders).set({ holdingsError: message.slice(0, 500), holdingsRevision: null }).where(eq(acquisitionProviders.id, providerId))
      await invalidate('admins', [queryKeys.admin()])
      if (error instanceof ProviderCallError) return
      if (getConfig().LOG_LEVEL !== 'silent') console.error('[acquisition] The holdings sync failed', error)
      throw error
    } finally {
      await removeWhenOff(providerId)
    }
  })
  // Another worker is on this provider. It may be past noticing what this job was queued for
  // (the option going off), so the job comes back rather than counting on it.
  if (!held.locked) await enqueue('acquisition.holdings-sync', { providerId }, { singletonKey: `${providerId}:again`, startAfter: 5 })
}

/** With the option off (or the provider gone) nothing it holds is part of the collection. */
async function removeWhenOff(providerId: string): Promise<void> {
  const [row] = await db.select({ on: acquisitionProviders.includeInCollection }).from(acquisitionProviders).where(eq(acquisitionProviders.id, providerId))
  if (row?.on) return
  const removed = await removeHoldings(providerId)
  if (removed === 0) return
  await invalidate('all', [queryKeys.library(), queryKeys.home(), ['album'], ['artist'], ['track'], queryKeys.search(), queryKeys.admin()])
}

/**
 * Removes every holding of a provider and their stand-in root: the option was turned off.
 * Files it delivered are ordinary cached files and stay until the cache evicts them.
 */
export async function removeHoldings(providerId: string): Promise<number> {
  const [root] = await db.select({ id: libraryRoots.id }).from(libraryRoots)
    .where(and(eq(libraryRoots.path, holdingRootPath(providerId)), eq(libraryRoots.kind, 'provider')))
  // Every holding hangs from the stand-in root, which goes with the last of them.
  if (!root) return 0
  let removed = 0
  for (;;) {
    const batch = await db.transaction(async (tx) => {
      await lockCatalog(tx)
      // By root, which an index leads with; nothing indexes `source`, so it alone would read every file each batch.
      const rows = await tx.select({ id: mediaFiles.id, albumId: mediaFiles.albumId, releaseId: mediaFiles.releaseId, recordingId: mediaFiles.recordingId })
        .from(mediaFiles).where(and(eq(mediaFiles.rootId, root.id), eq(mediaFiles.source, holdingSource(providerId)))).limit(REMOVAL_BATCH)
      if (rows.length > 0) {
        await tx.delete(mediaFiles).where(inArray(mediaFiles.id, rows.map((row) => row.id)))
        await removeOrphans(tx, {
          albumIds: rows.map((row) => row.albumId), releaseIds: rows.map((row) => row.releaseId), recordingIds: rows.map((row) => row.recordingId),
        })
      }
      if (rows.length < REMOVAL_BATCH) {
        await tx.delete(libraryRoots).where(eq(libraryRoots.id, root.id))
      }
      return rows.length
    })
    removed += batch
    if (batch < REMOVAL_BATCH) break
  }
  if (removed > 0) invalidateLibraryMedianGain()
  return removed
}

export type HoldingArtworkJob = { albumId: string }

/**
 * The `acquisition.holding-artwork` job, queued by the ingest of an album group that is all
 * holdings: gives an album without artwork the cover its provider lists for its items. There
 * is no folder or file here to read one from. An album that has artwork keeps it, and
 * enrichment may still find a better one once the album is matched.
 */
export async function fetchHoldingCover({ albumId }: HoldingArtworkJob): Promise<void> {
  const [album] = await db.select({ artworkAssetId: albums.artworkAssetId, artworkLocked: albums.artworkLocked }).from(albums).where(eq(albums.id, albumId))
  if (!album || album.artworkAssetId || album.artworkLocked) return
  const refs = await db.execute<{ providerId: string; ref: string }>(sql`
    select h.provider_id as "providerId", h.artwork_ref as ref
    from media_files f join acquisition_holdings h on h.file_id = f.id
    join acquisition_providers p on p.id = h.provider_id and p.enabled and p.include_in_collection
    where f.album_id = ${albumId} and f.remote and h.artwork_ref is not null
    group by h.provider_id, h.artwork_ref
    order by count(*) desc, min(f.rel_path)
    limit 3`)
  for (const { providerId, ref } of refs) {
    const bytes = await fetchHoldingArtwork(await providerEndpoint(providerId), ref)
    if (!bytes) continue
    // Not an image, or one too small or too large to keep: the next one may be fine.
    const asset = await storeImage(bytes, { kind: 'cover', source: holdingSource(providerId) }).catch((error: unknown) => {
      if (error instanceof AppError) return null
      throw error
    })
    if (!asset) continue
    if (await assignAlbumArtwork(albumId, asset.id, { onlyIfEmpty: true })) {
      invalidateSoon([queryKeys.album(albumId), queryKeys.library(), queryKeys.home()])
    }
    return
  }
}
