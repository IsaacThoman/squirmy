import {
  API_PREFIX, PROVIDER_PROTOCOL_VERSION, ProviderServerSettings,
  type ProviderCapabilities, type UpdateProviderServerSettings,
} from '@squirmy/contracts'
import { and, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { mediaFiles, serverSettings } from '../../database/schema.js'
import { newPublicId } from '../../lib/ids.js'
import { getServerSettings } from '../../lib/settings.js'
import { getVersion } from '../../lib/version.js'
import { activeProviders } from './providers.js'

const settingsKey = 'acquisition_provider_server'
const instanceIdKey = 'acquisition_instance_id'
const cacheMs = 5_000

let settingsCache: { value: ProviderServerSettings; at: number } | undefined
let cachedInstanceId: string | undefined

/** Copyable provider base URL derived from PUBLIC_URL, or null when unset. */
function providerUrl(): string | null {
  const origin = getConfig().PUBLIC_URL?.replace(/\/+$/, '')
  return origin ? `${origin}${API_PREFIX}/acquisition/provider` : null
}

/** Current provider-server settings with defaults applied. Cached briefly in memory. */
export async function getProviderServerSettings(): Promise<ProviderServerSettings> {
  if (settingsCache && Date.now() - settingsCache.at < cacheMs) return settingsCache.value
  const [row] = await db.select().from(serverSettings).where(eq(serverSettings.key, settingsKey))
  const value = ProviderServerSettings.parse({ ...(row?.value as Record<string, unknown> | undefined), providerUrl: providerUrl() })
  settingsCache = { value, at: Date.now() }
  return value
}

/** Applies a partial update to the provider-server settings. */
export async function updateProviderServerSettings(patch: UpdateProviderServerSettings): Promise<ProviderServerSettings> {
  const current = await getProviderServerSettings()
  const stored = {
    enabled: patch.enabled ?? current.enabled,
    includeCachedFiles: patch.includeCachedFiles ?? current.includeCachedFiles,
    passthroughEnabled: patch.passthroughEnabled ?? current.passthroughEnabled,
    passthroughTimeoutSeconds: patch.passthroughTimeoutSeconds ?? current.passthroughTimeoutSeconds,
    passthroughMaxHops: patch.passthroughMaxHops ?? current.passthroughMaxHops,
    maxConcurrent: patch.maxConcurrent ?? current.maxConcurrent,
    allowPrivateDelivery: patch.allowPrivateDelivery ?? current.allowPrivateDelivery,
  }
  await db.insert(serverSettings).values({ key: settingsKey, value: stored })
    .onConflictDoUpdate({ target: serverSettings.key, set: { value: stored, updatedAt: new Date() } })
  settingsCache = undefined
  return getProviderServerSettings()
}

/** Drops cached provider-server settings and instance id. Tests call this between databases. */
export function invalidateProviderServerSettings() {
  settingsCache = undefined
  cachedInstanceId = undefined
}

/**
 * Stable per-database identifier sent in `X-Squirmy-Origin-Chain` so chained Squirmy
 * instances detect and refuse self-loops or cycles without affecting non-Squirmy providers.
 */
export async function getInstanceId(): Promise<string> {
  if (cachedInstanceId) return cachedInstanceId
  const candidate = newPublicId()
  await db.insert(serverSettings).values({ key: instanceIdKey, value: { id: candidate } })
    .onConflictDoNothing({ target: serverSettings.key })
  const [row] = await db.select().from(serverSettings).where(eq(serverSettings.key, instanceIdKey))
  const id = (row?.value as { id?: string } | undefined)?.id ?? candidate
  cachedInstanceId = id
  return id
}

/** Distinct lowercase formats present in this server's shareable local files. */
async function localFormats(includeCachedFiles: boolean): Promise<string[]> {
  const rows = await db.selectDistinct({
    format: sql<string>`lower(nullif(substring(${mediaFiles.relPath} from '\\.([^./]+)$'), ''))`,
    container: mediaFiles.container,
  }).from(mediaFiles).where(and(
    isNull(mediaFiles.missingSince),
    isNotNull(mediaFiles.recordingId),
    gte(mediaFiles.probeStage, 1),
    includeCachedFiles ? undefined : eq(mediaFiles.cached, false),
  ))
  return [...new Set(rows.map((row) => (row.format || row.container).toLowerCase()).filter(Boolean))].sort()
}

/**
 * Builds the protocol v1 `GET /capabilities` payload for this server.
 * Reports `assume_available` only when passthrough is on and an active upstream provider
 * covers everything; otherwise `must_resolve` so peers ask what this library holds.
 */
export async function providerServerCapabilities(): Promise<ProviderCapabilities> {
  const [settings, server, upstream] = await Promise.all([
    getProviderServerSettings(),
    getServerSettings(),
    activeProviders(),
  ])
  const formats = new Set(await localFormats(settings.includeCachedFiles))
  const passthroughActive = settings.passthroughEnabled && upstream.length > 0
  if (passthroughActive) {
    for (const provider of upstream) {
      for (const format of provider.capabilities.formats) formats.add(format.toLowerCase())
    }
  }
  const coverage = passthroughActive && upstream.some((provider) => provider.coverage === 'assume_available')
    ? 'assume_available'
    : 'must_resolve'
  return {
    protocol: PROVIDER_PROTOCOL_VERSION,
    name: server.serverName || 'Squirmy',
    coverage,
    kinds: ['recording', 'album'],
    formats: [...formats].sort(),
    maxConcurrent: settings.maxConcurrent,
    version: `${getVersion()}:${passthroughActive ? 'passthrough' : 'local'}`,
  }
}
