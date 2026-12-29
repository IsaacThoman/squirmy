import { createHash } from 'node:crypto'
import {
  Id, ProviderCapabilities, queryKeys,
  type AcquisitionProvider, type AudioTier, type ClearProviderMissesResponse, type CreateAcquisitionProviderRequest, type CreateCustomProviderRequest,
  type CreateManagedProviderRequest, type ManagedProviderStatus, type ProviderCollectionState, type ProviderCoverage, type ProviderSettingValues, type UpdateAcquisitionProviderRequest,
} from '@squirmy/contracts'
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db, type Executor } from '../../database/client.js'
import { acquisitionHoldings, acquisitionProviders } from '../../database/schema.js'
import { AppError, conflict, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { dropCachedReads } from '../../lib/read-cache.js'
import { enqueue } from '../../jobs/index.js'
import { invalidate } from '../../realtime/index.js'
import { isSupervised } from '../admin/host.js'
import { codecFamily, dolbyDigitalPlusCodecs } from '../streaming/profiles.js'
import { fetchCapabilities, ProviderCallError, pushStoredSettings, putSettings, type ProviderEndpoint } from './client.js'
import { adoptInstance, catalogAdapter, deleteInstance, ensureInstance, managedStatuses, restartInstance } from './managed.js'
import { removeHoldings } from './holdings-sync.js'
import { forgetMisses, unavailableCounts } from './misses.js'
import { announceAvailability, forgetAsked } from './resolve.js'
import { mergeSettings, openSecret, ProviderSettingsRejected, sealSecret, shownSettings } from './settings.js'

type ProviderRow = typeof acquisitionProviders.$inferSelect

/** An enabled provider that has answered `capabilities` at least once. */
export type ActiveProvider = ProviderEndpoint & {
  id: string
  name: string
  coverage: ProviderCoverage
  missEpoch: number
  priority: number
  capabilities: ProviderCapabilities
  /** Run by the desktop app on this machine: it delivers over loopback (policy.ts). */
  managed: boolean
  /** The operator counts what it holds as part of the collection, and it can list it (holdings.ts). */
  collection: boolean
}

const atmosFormats = new Set([...dolbyDigitalPlusCodecs, 'dolby_atmos', 'atmos'])

export function supportsDolbyAtmos(provider: ActiveProvider): boolean {
  return provider.capabilities.formats.some((format) => atmosFormats.has(format.toLowerCase()))
}

const losslessFormats = new Set(['flac', 'alac', 'wav', 'aiff', 'aif', 'aifc', 'wv', 'ape', 'dsf', 'dff'])
const lossyFormats = new Set(['m4a', 'aac', 'mp3', 'opus', 'ogg', 'vorbis', 'wma', 'ac3'])

export function providerSupportsTier(provider: ActiveProvider, tier: AudioTier): boolean {
  if (tier === 'dolby_atmos') return supportsDolbyAtmos(provider)
  const { formats } = provider.capabilities
  const allowed = tier === 'lossy' ? lossyFormats : losslessFormats
  return formats.length === 0 || formats.some((format) => allowed.has(codecFamily({ codec: format, container: format, relPath: `.${format}` })))
}

/** Different recordings that fail at a provider, with nothing delivered in between, before it is failing (health.ts). */
export const FAILING_AFTER = 3
/** Other processes see provider changes within this long. */
const cacheMs = 30_000

let cache: { value: ActiveProvider[]; at: number } | undefined

/** Whether a provider is failing, from its streak of failed recordings (health.ts). */
export function isFailing(row: Pick<ProviderRow, 'failingSince' | 'failingRecordings'>): boolean {
  return row.failingSince !== null && row.failingRecordings.length >= FAILING_AFTER
}

/** The coverage that counts: the admin's override, else what the provider declared. */
function coverageOf(row: Pick<ProviderRow, 'coverage' | 'coverageOverride'>): ProviderCoverage {
  return (row.coverageOverride ?? row.coverage) as ProviderCoverage
}

/** Sorted keys all the way down, so the same answer always hashes the same. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, canonical(item)]))
  return value
}

/**
 * Which build of a provider answered: its declared version (the protocol has none of its
 * own, and the field is optional) and a hash of everything it declared. A provider that
 * declares no version still changes identity when an update changes what it declares.
 */
export function providerIdentity(capabilities: ProviderCapabilities): string {
  // Whether it holds its settings right now is not part of what it is: a restart that
  // loses them must not look like a new build and clear its misses.
  // Nor is what it holds: `holdings.revision` changes with every file added or removed, and
  // a new identity would stop counting its misses each time.
  const declared = {
    ...capabilities,
    ...(capabilities.settings ? { settings: { fields: capabilities.settings.fields } } : {}),
    ...(capabilities.holdings ? { holdings: {} } : {}),
  }
  const hash = createHash('sha256').update(JSON.stringify(canonical(declared))).digest('hex').slice(0, 16)
  return `${capabilities.version ?? 'unversioned'}#${hash}`
}

type HoldingsStatus = { items: number; queued: boolean }

export function toProvider(
  row: ProviderRow,
  unavailableTracks = 0,
  managed: ManagedProviderStatus | null = null,
  { items: holdings, queued }: HoldingsStatus = { items: 0, queued: false },
): AcquisitionProvider {
  const capabilities = ProviderCapabilities.safeParse(row.capabilities)
  const supported = capabilities.success && capabilities.data.holdings !== undefined
  const collectionError = row.holdingsError ?? (supported || !row.capabilities ? null : 'The provider no longer lists what it holds')
  let state: ProviderCollectionState = 'synced'
  if (!row.includeInCollection) state = holdings > 0 ? 'removing' : 'off'
  // A sync that is queued or running comes before the error of the one before it.
  else if (queued || (!collectionError && (row.holdingsRunning || !row.holdingsSyncedAt))) state = 'syncing'
  else if (collectionError) state = 'error'
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    enabled: row.enabled,
    coverage: coverageOf(row),
    priority: row.priority,
    capabilities: row.capabilities && capabilities.success ? capabilities.data : null,
    lastOkAt: row.lastOkAt?.toISOString() ?? null,
    lastError: row.lastError,
    failingSince: isFailing(row) ? row.failingSince!.toISOString() : null,
    unavailableTracks,
    managed,
    settings: shownSettings(row, row.capabilities && capabilities.success ? capabilities.data : null),
    collection: {
      supported,
      enabled: row.includeInCollection,
      state,
      items: holdings,
      lastSyncedAt: row.includeInCollection ? row.holdingsSyncedAt?.toISOString() ?? null : null,
      error: row.includeInCollection ? collectionError : null,
    },
  }
}

/** For each provider with holdings or a sync on its way: how many it has in the collection, and whether a sync is queued or running. */
async function holdingStatuses(): Promise<Map<string, HoldingsStatus>> {
  const counts = await db.select({ providerId: acquisitionHoldings.providerId, count: sql<number>`count(*)::int` }).from(acquisitionHoldings).groupBy(acquisitionHoldings.providerId)
  // Before the job system has made its tables there is nothing queued.
  const queued = await db.execute<{ id: string }>(sql`
    select distinct j.data->>'providerId' as id from pgboss.job j
    where j.name = 'acquisition.holdings-sync' and j.state in ('created', 'retry', 'active')`).catch(() => [])
  const statuses = new Map<string, HoldingsStatus>(counts.map((row) => [row.providerId, { items: row.count, queued: false }]))
  for (const { id } of queued) statuses.set(id, { items: statuses.get(id)?.items ?? 0, queued: true })
  return statuses
}

/** One provider as the admin API shows it, with its unavailable tracks counted. */
async function shown(row: ProviderRow): Promise<AcquisitionProvider> {
  const [counts, statuses, holdings] = await Promise.all([unavailableCounts(), managedStatuses([row]), holdingStatuses()])
  return toProvider(row, counts.get(row.id) ?? 0, statuses.get(row.id) ?? null, holdings.get(row.id))
}

/** Capabilities of a provider row that is currently active: enabled, valid and configured. */
export function activeCapabilities(row: Pick<ProviderRow, 'enabled' | 'capabilities'>): ProviderCapabilities | null {
  if (!row.enabled || row.capabilities === null) return null
  const capabilities = ProviderCapabilities.safeParse(row.capabilities)
  if (!capabilities.success || capabilities.data.settings?.configured === false) return null
  return capabilities.data
}

/** Whether a provider row is active and counts its holdings as part of the collection. */
export function isCollectionProvider(row: Pick<ProviderRow, 'enabled' | 'includeInCollection' | 'capabilities'>): boolean {
  return row.includeInCollection && activeCapabilities(row)?.holdings !== undefined
}

/**
 * Enabled providers that have described themselves, highest priority first. One that takes
 * settings and said it has none it accepts is left out: it would answer nothing until an
 * admin configures it. Cached in memory, so availability checks cost nothing when no
 * provider is set up.
 */
export async function activeProviders(executor: Executor = db): Promise<ActiveProvider[]> {
  // Transactions read their own snapshot; bypass the global cache on both read and write so
  // a long-lived repeatable-read snapshot neither reads newer writes nor repopulates stale rows.
  const useCache = executor === db
  if (useCache && cache && Date.now() - cache.at < cacheMs) return cache.value
  const rows = await executor.select().from(acquisitionProviders)
    .where(and(eq(acquisitionProviders.enabled, true), isNotNull(acquisitionProviders.capabilities)))
    .orderBy(desc(acquisitionProviders.priority), acquisitionProviders.id)
  const value = rows.flatMap((row): ActiveProvider[] => {
    const capabilities = activeCapabilities(row)
    if (!capabilities) return []
    return [{
      id: row.id, name: row.name, baseUrl: row.baseUrl, secret: openSecret(row.secretEncrypted), missEpoch: row.missEpoch,
      coverage: (row.coverageOverride as ProviderCoverage | null) ?? capabilities.coverage, priority: row.priority, capabilities,
      managed: row.adapterId !== null,
      collection: row.includeInCollection && capabilities.holdings !== undefined,
    }]
  })
  if (useCache) cache = { value, at: Date.now() }
  return value
}

const providerInvalidationKeys = [
  queryKeys.home(),
  queryKeys.library(),
  ['album'],
  ['artist'],
  ['track'],
  queryKeys.search(),
  queryKeys.likes(),
  queryKeys.playlists(),
  queryKeys.wants(),
  queryKeys.customMixes(),
  queryKeys.admin(),
] as const

/** Forgets the cached provider list. Called after every change; tests call it too. */
export function invalidateProviders() {
  cache = undefined
  // Which tracks are on demand follows the providers, and every cached page shows it.
  dropCachedReads('all', [['acquisition-providers']])
}

/** How long a provider's holdings go without a sync before one is queued anyway. */
const HOLDINGS_SYNC_EVERY_MS = 24 * 60 * 60_000

/**
 * Queues a sync of what the provider holds (holdings-sync.ts); a no-op while one is queued
 * or running. `full` asks for everything rather than what changed since the last sync.
 */
export async function requestHoldingsSync(providerId: string, { full = false, change = false } = {}): Promise<void> {
  // A run that was interrupted is not continued either: it would resume as the changes-only
  // listing it began as. One still under way notices the cleared checkpoint when it ends.
  if (full) await db.update(acquisitionProviders).set({ holdingsCheckpoint: null, holdingsCursor: null, holdingsRunning: false }).where(eq(acquisitionProviders.id, providerId))
  // The option changed: a job of its own, since one that is running may already be past the point of noticing.
  await enqueue('acquisition.holdings-sync', { providerId }, change ? {} : { singletonKey: providerId })
}

/** The admin's "Sync now": reads everything the provider holds again. */
export async function syncProviderHoldings(providerId: string): Promise<AcquisitionProvider> {
  const row = await loadRow(providerId)
  if (!row.includeInCollection) throw conflict('What this provider holds is not part of the collection', 'provider_not_in_collection')
  await requestHoldingsSync(providerId, { full: true })
  return shown(await loadRow(providerId))
}

/** Whether a provider's holdings are due a sync: it reports another revision than the one synced, or a day went by. */
function holdingsSyncDue(row: ProviderRow, capabilities: ProviderCapabilities): boolean {
  if (!row.enabled || !row.includeInCollection || !capabilities.holdings || capabilities.settings?.configured === false) return false
  if (row.holdingsRevision !== capabilities.holdings.revision) return true
  return !row.holdingsSyncedAt || Date.now() - row.holdingsSyncedAt.getTime() > HOLDINGS_SYNC_EVERY_MS
}

/** Forgets the local provider cache and tells all clients and processes availability may have changed. */
async function broadcastProvidersChanged() {
  invalidateProviders()
  await invalidate('all', providerInvalidationKeys)
}

async function loadRow(providerId: string): Promise<ProviderRow> {
  const [row] = Id.safeParse(providerId).success ? await db.select().from(acquisitionProviders).where(eq(acquisitionProviders.id, providerId)) : []
  if (!row) throw notFound('No such provider', 'provider_not_found')
  return row
}

/** Every provider, highest priority first. */
export async function listProviders(): Promise<AcquisitionProvider[]> {
  const [rows, counts, holdings] = await Promise.all([
    db.select().from(acquisitionProviders).orderBy(desc(acquisitionProviders.priority), acquisitionProviders.id),
    unavailableCounts(),
    holdingStatuses(),
  ])
  const statuses = await managedStatuses(rows)
  return rows.map((row) => toProvider(row, counts.get(row.id) ?? 0, statuses.get(row.id) ?? null, holdings.get(row.id)))
}

/** The provider and its decrypted secret, for calls to it. */
export async function providerEndpoint(providerId: string): Promise<ProviderRow & ProviderEndpoint> {
  const row = await loadRow(providerId)
  return { ...row, secret: openSecret(row.secretEncrypted) }
}

/** Saves a provider and tests it right away; an unreachable custom one is kept with `lastError`. */
export function createProvider(input: CreateAcquisitionProviderRequest): Promise<AcquisitionProvider> {
  return 'adapterId' in input ? createManagedProvider(input) : createCustomProvider(input)
}

async function createCustomProvider(input: CreateCustomProviderRequest): Promise<AcquisitionProvider> {
  const id = newId()
  await db.insert(acquisitionProviders).values({
    id, name: input.name, baseUrl: input.baseUrl, secretEncrypted: sealSecret(input.secret),
    enabled: input.enabled, priority: input.priority,
  })
  invalidateProviders()
  return testProvider(id)
}

/**
 * Has the desktop app start the adapter under the new provider's id, gives it the settings
 * and saves the provider with the address and secret the desktop app chose. Settings the
 * adapter rejects, or an adapter that does not start, leave neither a row nor a process.
 */
async function createManagedProvider(input: CreateManagedProviderRequest): Promise<AcquisitionProvider> {
  const adapter = await catalogAdapter(input.adapterId)
  const { values, columns } = mergeSettings(adapter.settings, input.settings, null)
  const id = newId()
  try {
    // Inside the try: the desktop app saves the instance before it starts it, and keeps
    // retrying one that fails, so a start that fails or times out must delete it too.
    const instance = await ensureInstance(id, adapter.id)
    if (!instance.baseUrl || !instance.secret) throw new AppError(502, 'adapter_start_failed', instance.error || 'The adapter did not say where it listens.')
    if (adapter.settings.length > 0) await putSettings({ baseUrl: instance.baseUrl, secret: instance.secret }, values)
    await db.insert(acquisitionProviders).values({
      id, name: input.name ?? adapter.name, baseUrl: instance.baseUrl, secretEncrypted: sealSecret(instance.secret), adapterId: adapter.id, ...columns,
    })
  } catch (error) {
    await deleteInstance(id).catch(() => {})
    throw error
  }
  invalidateProviders()
  return testProvider(id)
}

/**
 * Applies a partial update. A new address or secret is tested again. Turning the provider
 * back on, or pointing the server at it anew, is how an admin says it changed: what it
 * could not supply before is asked for again.
 */
export async function updateProvider(providerId: string, patch: UpdateAcquisitionProviderRequest): Promise<AcquisitionProvider> {
  const before = await loadRow(providerId)
  if (before.adapterId !== null && (patch.baseUrl !== undefined || patch.secret !== undefined)) {
    throw conflict('The desktop app runs this provider and chooses its address and secret', 'provider_managed')
  }
  // Settings go to the provider first, at the address this same request may be changing:
  // when it rejects them, nothing of the request is saved.
  const settings = patch.settings === undefined ? null : await acceptedSettings(before, patch.settings, {
    id: providerId, baseUrl: patch.baseUrl ?? before.baseUrl, secret: patch.secret ?? openSecret(before.secretEncrypted),
  })
  const collects = patch.includeInCollection ?? before.includeInCollection
  if (patch.includeInCollection === true && !before.includeInCollection && !ProviderCapabilities.safeParse(before.capabilities).data?.holdings) {
    throw conflict('This provider cannot list what it holds, so it cannot be part of the collection', 'provider_has_no_holdings')
  }
  const reconfigured = (patch.enabled === true && !before.enabled)
    || (patch.baseUrl !== undefined && patch.baseUrl !== before.baseUrl)
    || patch.secret !== undefined
    || settings !== null
  const [row] = await db.update(acquisitionProviders).set({
    ...(patch.name === undefined ? {} : { name: patch.name }),
    ...(patch.baseUrl === undefined ? {} : { baseUrl: patch.baseUrl }),
    ...(patch.secret === undefined ? {} : { secretEncrypted: sealSecret(patch.secret) }),
    ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
    ...(patch.priority === undefined ? {} : { priority: patch.priority }),
    ...(patch.coverage === undefined ? {} : { coverageOverride: patch.coverage }),
    // Off forgets where the sync was: turning it on again reads everything.
    ...(collects === before.includeInCollection ? {} : {
      includeInCollection: collects, holdingsCursor: null, holdingsRunning: false, holdingsCheckpoint: null, holdingsRevision: null, holdingsSyncedAt: null, holdingsError: null,
    }),
    ...settings,
    updatedAt: new Date(),
  }).where(eq(acquisitionProviders.id, providerId)).returning()
  if (reconfigured) await missesForgotten(providerId, await forgetMisses(db, providerId, { resetHealth: true }))
  // On: its listing is read. Off: the same job takes its holdings out of the collection.
  if (collects !== before.includeInCollection) await requestHoldingsSync(providerId, { change: true })
  // Other settings may be another folder: everything it holds is read again.
  else if (collects && settings !== null) await requestHoldingsSync(providerId, { full: true })
  if (patch.baseUrl !== undefined || patch.secret !== undefined || settings !== null) {
    invalidateProviders()
    return testProvider(providerId)
  }
  await broadcastProvidersChanged()
  return shown(reconfigured ? await loadRow(providerId) : row!)
}

/**
 * Gives a provider new settings and returns the columns to store once it took them. The
 * fields are the ones it declares now, so it has to answer: settings cannot be saved for a
 * provider that is down. Throws `ProviderSettingsRejected` when it does not accept them.
 */
async function acceptedSettings(before: ProviderRow, given: ProviderSettingValues, endpoint: ProviderEndpoint) {
  const capabilities = await fetchCapabilities(endpoint)
  if (!capabilities.settings) throw conflict('This provider has no settings to save', 'provider_has_no_settings')
  const { values, columns } = mergeSettings(capabilities.settings.fields, given, before)
  await putSettings(endpoint, values)
  return columns
}

/**
 * Restarts a managed provider's process at the desktop app. The new process starts without
 * settings, so the test that follows sends them again.
 */
export async function restartProvider(providerId: string): Promise<AcquisitionProvider> {
  const row = await loadRow(providerId)
  if (row.adapterId === null) throw conflict('Only a provider the desktop app runs can be restarted from here', 'provider_not_managed')
  await adoptInstance(row, await restartInstance(providerId))
  invalidateProviders()
  return testProvider(providerId)
}

/**
 * Once a provider's misses stop counting: its tracks' screens are refreshed, and a
 * `must_resolve` provider is asked about them again as soon as a list shows them.
 */
async function missesForgotten(providerId: string, recordingIds: readonly string[]) {
  forgetAsked(providerId)
  await announceAvailability(recordingIds)
}

/**
 * The admin's "Retry unavailable tracks": every miss the provider has recorded stops
 * counting (the rows stay for the history), so its tracks are on demand again and the next
 * request asks it again. Its failing streak, if any, is left alone: that is about whether
 * it delivers, which this does not change.
 */
export async function clearProviderMisses(providerId: string): Promise<ClearProviderMissesResponse> {
  await loadRow(providerId)
  const cleared = await forgetMisses(db, providerId)
  await broadcastProvidersChanged()
  await missesForgotten(providerId, cleared)
  return { cleared: cleared.length, provider: await shown(await loadRow(providerId)) }
}

/**
 * Deletes a provider with its jobs, offers and misses. A managed one's process is stopped
 * and forgotten at the desktop app first, so a provider that could not be stopped is still
 * listed. Under a server the desktop app no longer runs there is nothing to stop.
 */
export async function deleteProvider(providerId: string): Promise<void> {
  const row = await loadRow(providerId)
  if (row.adapterId !== null && isSupervised()) await deleteInstance(providerId)
  // Its holdings go with it. Off first, so a sync under way adds nothing more; the rows
  // would otherwise outlive the provider that says what they are.
  await db.update(acquisitionProviders).set({ includeInCollection: false }).where(eq(acquisitionProviders.id, providerId))
  await removeHoldings(providerId)
  await db.delete(acquisitionProviders).where(eq(acquisitionProviders.id, providerId))
  await broadcastProvidersChanged()
}

/**
 * Stores a `capabilities` answer: the capabilities, declared coverage and identity. When the
 * identity differs from the last one (another version, or other capabilities; also the
 * first answer since servers began recording it), the provider's misses stop counting and
 * its failing streak ends: they describe the provider it was.
 */
async function storeCapabilities(
  providerId: string,
  capabilities: ProviderCapabilities,
  extra: Partial<ProviderRow> = {},
  { broadcast = false } = {},
): Promise<ProviderRow> {
  const identity = providerIdentity(capabilities)
  const { changed, forgotten } = await db.transaction(async (tx) => {
    // The lock keeps two checks of the same new version from both moving the epoch on.
    const [before] = await tx.select({ identity: acquisitionProviders.identity }).from(acquisitionProviders).where(eq(acquisitionProviders.id, providerId)).for('update')
    const changed = before !== undefined && before.identity !== identity
    await tx.update(acquisitionProviders).set({ capabilities, coverage: capabilities.coverage, identity, ...extra, updatedAt: new Date() })
      .where(eq(acquisitionProviders.id, providerId))
    return { changed, forgotten: changed ? await forgetMisses(tx, providerId, { resetHealth: true }) : null }
  })
  if (changed || broadcast) await broadcastProvidersChanged()
  else invalidateProviders()
  if (forgotten) await missesForgotten(providerId, forgotten)
  return loadRow(providerId)
}

/**
 * A provider's `capabilities`. One that says it is not configured (it restarted, or was
 * never given its settings) is sent the stored settings and asked again, so the answer kept
 * is the configured one. `settingsError` says why it is still not configured, when the
 * stored settings are no longer accepted. Throws `ProviderCallError`.
 */
async function describeProvider(providerId: string): Promise<{ capabilities: ProviderCapabilities; settingsError: string | null }> {
  const first = await fetchCapabilities(await providerEndpoint(providerId))
  if (first.settings?.configured !== false) return { capabilities: first, settingsError: null }
  // Read again: the call above may have found a managed provider at a new address.
  const endpoint = await providerEndpoint(providerId)
  try {
    if (!await pushStoredSettings(endpoint)) return { capabilities: first, settingsError: null }
  } catch (error) {
    if (!(error instanceof ProviderSettingsRejected)) throw error
    return { capabilities: first, settingsError: `The provider did not accept its settings: ${error.message}` }
  }
  return { capabilities: await fetchCapabilities(endpoint), settingsError: null }
}

/**
 * `GET {baseUrl}/capabilities`: stores the answer (`storeCapabilities`) with `last_ok_at`,
 * or the failure as `last_error`. An admin's coverage override is kept: it is the
 * operator's word on what this provider can fetch, whatever it says of itself. Never
 * throws for a provider's fault.
 */
export async function testProvider(providerId: string): Promise<AcquisitionProvider> {
  try {
    const { capabilities, settingsError } = await describeProvider(providerId)
    return shown(await storeCapabilities(providerId, capabilities, { lastOkAt: new Date(), lastError: settingsError }, { broadcast: true }))
  } catch (error) {
    if (!(error instanceof ProviderCallError)) throw error
    const [updated] = await db.update(acquisitionProviders).set({ lastError: error.message, updatedAt: new Date() })
      .where(eq(acquisitionProviders.id, providerId)).returning()
    await broadcastProvidersChanged()
    return shown(updated!)
  }
}

/**
 * `acquisition.check` (every five minutes and at worker start): asks each enabled provider
 * for its capabilities, so an updated provider is noticed without an admin pressing Test,
 * and its misses stop counting. An answer moves `last_ok_at` on, so the admin page shows it
 * answering; a failure is kept as `last_error`, as a failed resolve is. Neither touches the
 * failing streak (health.ts): that counts fetches of recordings, and answering
 * `capabilities` says nothing about whether the provider can still fetch them.
 */
export async function checkProviders() {
  const rows = await db.select({ id: acquisitionProviders.id }).from(acquisitionProviders).where(eq(acquisitionProviders.enabled, true))
  for (const { id } of rows) {
    try {
      const { capabilities, settingsError } = await describeProvider(id)
      const row = await storeCapabilities(id, capabilities)
      if (holdingsSyncDue(row, capabilities)) await requestHoldingsSync(id)
      if (settingsError) await noteProviderError(id, settingsError)
      else await noteProviderAnswered(id)
    } catch (error) {
      if (!(error instanceof ProviderCallError)) {
        if (getConfig().LOG_LEVEL !== 'silent') console.error('[acquisition] Could not check a provider', error)
        continue
      }
      // Rate limited is not a fault, as with a resolve.
      if (!error.busy) await noteProviderError(id, error.message)
    }
  }
}

/**
 * The provider answered a check. The last error goes unless the provider is failing: then
 * it is why fetches fail, which the admin page shows with the outage, and an answer to
 * `capabilities` does not make it untrue.
 */
async function noteProviderAnswered(providerId: string) {
  const failing = and(isNotNull(acquisitionProviders.failingSince), sql`cardinality(${acquisitionProviders.failingRecordings}) >= ${FAILING_AFTER}`)
  await db.update(acquisitionProviders)
    .set({ lastOkAt: new Date(), lastError: sql`case when ${failing} then ${acquisitionProviders.lastError} else null end`, updatedAt: new Date() })
    .where(eq(acquisitionProviders.id, providerId))
}

/** Records a failed call to a provider for the admin page. */
export async function noteProviderError(providerId: string, message: string) {
  await db.update(acquisitionProviders).set({ lastError: message.slice(0, 500), updatedAt: new Date() }).where(eq(acquisitionProviders.id, providerId))
}
