/**
 * Managed providers: first-party adapters the desktop app (`apps/tray`) runs as child
 * processes on loopback for this server. The server only asks for them over the desktop
 * app's control API and then talks to them like any other provider; it never loads adapter
 * code. A managed provider's row carries the adapter's id, and the row's id is the instance
 * id at the desktop app, which chooses the port and the shared secret.
 *
 * Both can change under a running server (the port was taken after a restart, the desktop
 * app's data was reset), so the row is brought in line at startup and whenever a call to a
 * managed provider cannot reach it (client.ts).
 */
import { AdapterId, AdapterManifest, type AcquisitionCatalogItem, type ManagedProviderStatus } from '@squirmy/contracts'
import { eq, isNotNull } from 'drizzle-orm'
import { z } from 'zod'
import { getConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { acquisitionProviders } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { isSupervised, supervisorFetch } from '../admin/host.js'
import { openSecret, sealSecret } from './settings.js'

type ProviderRow = typeof acquisitionProviders.$inferSelect

/** An adapter process as the desktop app reports it. `baseUrl` is empty until it listens. */
const AdapterInstance = z.object({
  instanceId: z.string(),
  adapterId: AdapterId,
  state: z.enum(['starting', 'running', 'stopped', 'error']),
  baseUrl: z.string().default(''),
  secret: z.string().default(''),
  error: z.string().nullish().transform((value) => value ?? ''),
})
type AdapterInstance = z.infer<typeof AdapterInstance>

const AdapterListing = z.object({ catalog: z.array(z.unknown()).default([]), instances: z.array(AdapterInstance).default([]) })

/** Starting an adapter waits until it answers, up to 20 seconds at the desktop app. */
const startTimeoutMs = 30_000

async function tray<Schema extends z.ZodType>(schema: Schema, path: string, options: { method?: string; json?: unknown; timeoutMs?: number } = {}): Promise<z.infer<Schema>> {
  const response = await supervisorFetch(path, options)
  const parsed = schema.safeParse(await response.json().catch(() => null))
  if (!parsed.success) throw new AppError(502, 'supervisor_invalid_response', 'The desktop app answered with something unexpected.')
  return parsed.data
}

/** The adapters the desktop app ships and the instances it runs. A manifest it cannot have meant is left out. */
async function listing(timeoutMs?: number): Promise<{ catalog: AdapterManifest[]; instances: AdapterInstance[] }> {
  const { catalog, instances } = await tray(AdapterListing, '/api/adapters', { timeoutMs })
  return { catalog: catalog.flatMap((entry) => AdapterManifest.safeParse(entry).data ?? []), instances }
}

/** `GET /admin/acquisition/catalog`: what this server can run. Nothing when the desktop app does not run it. */
export async function listCatalog(): Promise<AcquisitionCatalogItem[]> {
  if (!isSupervised()) return []
  return (await listing()).catalog.map(({ id, name, summary, settings }) => ({ id, name, summary, settings }))
}

/** One adapter of the catalog, or 404 `adapter_not_found`. Fails with 409 when the desktop app does not run this server. */
export async function catalogAdapter(adapterId: string): Promise<AdapterManifest> {
  const adapter = (await listing()).catalog.find((entry) => entry.id === adapterId)
  if (!adapter) throw new AppError(404, 'adapter_not_found', 'The desktop app does not include this adapter.')
  return adapter
}

/** Creates the instance if needed, starts it and waits until it answers. */
export function ensureInstance(instanceId: string, adapterId: string): Promise<AdapterInstance> {
  return tray(AdapterInstance, `/api/adapters/instances/${instanceId}`, { method: 'PUT', json: { adapterId }, timeoutMs: startTimeoutMs })
}

export function restartInstance(instanceId: string): Promise<AdapterInstance> {
  return tray(AdapterInstance, `/api/adapters/instances/${instanceId}/restart`, { method: 'POST', timeoutMs: startTimeoutMs })
}

/** Stops the instance and has the desktop app forget its secret and port. */
export async function deleteInstance(instanceId: string): Promise<void> {
  await supervisorFetch(`/api/adapters/instances/${instanceId}`, { method: 'DELETE' })
}

/**
 * How each managed provider's process is doing, for the admin page. Asked of the desktop
 * app each time, so a card shows a crash as it happens. Never throws: what cannot be found
 * out is the `error` state with the reason.
 */
export async function managedStatuses(rows: readonly Pick<ProviderRow, 'id' | 'adapterId'>[]): Promise<Map<string, ManagedProviderStatus>> {
  const managed = rows.filter((row) => row.adapterId !== null)
  const statuses = new Map<string, ManagedProviderStatus>()
  if (managed.length === 0) return statuses
  const all = (error: string) => {
    for (const row of managed) statuses.set(row.id, { adapterId: row.adapterId!, state: 'error', error })
    return statuses
  }
  if (!isSupervised()) return all('This server is no longer run by the desktop app, so nothing starts this provider.')
  let found: Awaited<ReturnType<typeof listing>>
  try {
    found = await listing()
  } catch (error) {
    return all(error instanceof AppError ? error.message : 'Could not reach the desktop app.')
  }
  for (const row of managed) {
    const instance = found.instances.find((entry) => entry.instanceId === row.id)
    statuses.set(row.id, !found.catalog.some((adapter) => adapter.id === row.adapterId)
      ? { adapterId: row.adapterId!, state: 'error', error: 'The desktop app no longer includes this adapter.' }
      : instance
        ? { adapterId: row.adapterId!, state: instance.state, error: instance.error || null }
        : { adapterId: row.adapterId!, state: 'stopped', error: null })
  }
  return statuses
}

/** Stores where the desktop app says the provider listens and its secret. Returns whether either changed. */
export async function adoptInstance(row: Pick<ProviderRow, 'id' | 'baseUrl' | 'secretEncrypted'>, instance: AdapterInstance): Promise<boolean> {
  if (!instance.baseUrl || !instance.secret) return false
  if (instance.baseUrl === row.baseUrl && instance.secret === openSecret(row.secretEncrypted)) return false
  await db.update(acquisitionProviders).set({ baseUrl: instance.baseUrl, secretEncrypted: sealSecret(instance.secret), updatedAt: new Date() })
    .where(eq(acquisitionProviders.id, row.id))
  return true
}

/**
 * Brings managed providers' addresses and secrets in line with the desktop app: all of
 * them, or one. With `start`, an instance the desktop app does not have, or has stopped, is
 * asked for again, which can take as long as an adapter takes to start. A provider whose
 * adapter it no longer ships is left as it is (its card says so). Returns the ids of the
 * rows that changed. Does nothing when not run by the desktop app.
 */
export async function reconcileManaged({ providerId, start = true, timeoutMs }: { providerId?: string; start?: boolean; timeoutMs?: number } = {}): Promise<string[]> {
  if (!isSupervised()) return []
  const rows = await db.select().from(acquisitionProviders)
    .where(providerId ? eq(acquisitionProviders.id, providerId) : isNotNull(acquisitionProviders.adapterId))
  const managed = rows.filter((row) => row.adapterId !== null)
  if (managed.length === 0) return []
  const { catalog, instances } = await listing(timeoutMs)
  const changed: string[] = []
  for (const row of managed) {
    if (!catalog.some((adapter) => adapter.id === row.adapterId)) continue
    try {
      let instance = instances.find((entry) => entry.instanceId === row.id)
      if (start && (!instance || instance.state === 'stopped' || instance.state === 'error' || !instance.baseUrl)) {
        // Starting an earlier adapter can take a while, and the admin may delete this provider
        // meanwhile: a row read before that must not bring its process back at the desktop app.
        if (!await stillExists(row.id)) continue
        instance = await ensureInstance(row.id, row.adapterId!)
        if (!await stillExists(row.id)) {
          await deleteInstance(row.id)
          continue
        }
      }
      if (instance && await adoptInstance(row, instance)) changed.push(row.id)
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      // One adapter that does not start must not keep the others from being found.
      await db.update(acquisitionProviders).set({ lastError: `The desktop app could not start it: ${error.message}`.slice(0, 500), updatedAt: new Date() })
        .where(eq(acquisitionProviders.id, row.id))
    }
  }
  return changed
}

async function stillExists(providerId: string): Promise<boolean> {
  const [row] = await db.select({ id: acquisitionProviders.id }).from(acquisitionProviders).where(eq(acquisitionProviders.id, providerId))
  return row !== undefined
}

/** Runs `reconcileManaged` for everything in the background at startup; a desktop app that does not answer is only logged. */
export function reconcileManagedAtStart(): Promise<void> {
  return reconcileManaged().then(() => {}, (error: unknown) => {
    if (getConfig().LOG_LEVEL !== 'silent') console.error('[acquisition] Could not check managed providers with the desktop app', error)
  })
}

/**
 * After a call to a provider could not reach it: when it is managed, asks the desktop app
 * where it is now. Returns the address and secret to try again with when they differ from
 * the ones just used, null otherwise (and always for a custom provider). It only reads: a
 * caller may be a page waiting on a resolve, and the desktop app restarts a crashed adapter
 * on its own.
 */
export async function movedEndpoint(providerId: string, used: { baseUrl: string; secret: string }): Promise<{ baseUrl: string; secret: string } | null> {
  if (!isSupervised()) return null
  try {
    await reconcileManaged({ providerId, start: false, timeoutMs: 3000 })
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    return null
  }
  const [row] = await db.select().from(acquisitionProviders).where(eq(acquisitionProviders.id, providerId))
  if (!row?.adapterId) return null
  const secret = openSecret(row.secretEncrypted)
  return row.baseUrl === used.baseUrl && secret === used.secret ? null : { baseUrl: row.baseUrl, secret }
}
