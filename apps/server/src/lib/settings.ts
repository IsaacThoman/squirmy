import { ServerSettings, type UpdateServerSettings } from '@squirmy/contracts'
import { eq, like, or, sql } from 'drizzle-orm'
import { db } from '../database/client.js'
import { serverSettings } from '../database/schema.js'
import { getConfig } from '../config.js'
import { decrypt, encrypt } from './crypto.js'

/** Operator secrets. Stored encrypted, one row each, under `secret:<name>`. */
export type ServerSecretName = 'listenBrainzToken' | 'acoustIdKey' | 'fanartKey' | 'lastFmKey' | 'lastFmSecret' | 'ssoClientSecret'

const secretNames: ServerSecretName[] = ['listenBrainzToken', 'acoustIdKey', 'fanartKey', 'lastFmKey', 'lastFmSecret', 'ssoClientSecret']
const settingsKey = 'settings'
const cacheMs = 5_000

let cache: { value: ServerSettings; at: number } | undefined
let inFlight: Promise<ServerSettings> | undefined
let cacheGeneration = 0

/** Drop the cached copy. Call after a write, and in tests that change the database. */
export function invalidateServerSettings() {
  cache = undefined
  inFlight = undefined
  cacheGeneration += 1
}

/** Current operator settings with defaults applied. Cached for a few seconds. */
export async function getServerSettings(): Promise<ServerSettings> {
  if (cache && Date.now() - cache.at < cacheMs) return cache.value
  if (inFlight) return inFlight
  const generation = cacheGeneration
  const loading = (async () => {
    const rows = await db
      .select({
        key: serverSettings.key,
        value: sql<unknown>`case when ${serverSettings.key} = ${settingsKey} then ${serverSettings.value} end`,
      })
      .from(serverSettings)
      .where(or(eq(serverSettings.key, settingsKey), like(serverSettings.key, 'secret:%')))
    let settingsRow: Record<string, unknown> | undefined
    const present = new Set<string>()
    for (const row of rows) {
      if (row.key === settingsKey) settingsRow = row.value as Record<string, unknown> | undefined
      else if (row.key.startsWith('secret:')) present.add(row.key.slice('secret:'.length))
    }
    const value = ServerSettings.parse({
      ...settingsRow,
      listenBrainzTokenSet: present.has('listenBrainzToken'),
      acoustIdKeySet: present.has('acoustIdKey'),
      fanartKeySet: present.has('fanartKey'),
      lastFmKeySet: present.has('lastFmKey') && present.has('lastFmSecret'),
      ssoClientSecretSet: present.has('ssoClientSecret'),
      ssoCallbackUrl: getConfig().PUBLIC_URL ? `${new URL(getConfig().PUBLIC_URL!).origin}/api/v1/auth/sso/callback` : null,
    })
    if (cacheGeneration === generation) cache = { value, at: Date.now() }
    return value
  })().finally(() => {
    if (inFlight === loading) inFlight = undefined
  })
  inFlight = loading
  return loading
}

export async function getServerSecret(name: ServerSecretName): Promise<string | null> {
  const [row] = await db.select().from(serverSettings).where(eq(serverSettings.key, `secret:${name}`))
  const ciphertext = (row?.value as { ciphertext?: string } | undefined)?.ciphertext
  return ciphertext ? decrypt('server-secret', ciphertext) : null
}

async function setServerSecret(name: ServerSecretName, value: string | null) {
  const key = `secret:${name}`
  if (!value) {
    await db.delete(serverSettings).where(eq(serverSettings.key, key))
    return
  }
  const stored = { ciphertext: encrypt('server-secret', value) }
  await db.insert(serverSettings).values({ key, value: stored })
    .onConflictDoUpdate({ target: serverSettings.key, set: { value: stored, updatedAt: new Date() } })
}

/** Applies a partial update. A secret set to null or '' is removed; undefined leaves it alone. */
export async function updateServerSettings(patch: UpdateServerSettings): Promise<ServerSettings> {
  const plain: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if ((secretNames as string[]).includes(key)) await setServerSecret(key as ServerSecretName, value as string | null)
    else plain[key] = value
  }
  if (Object.keys(plain).length > 0) {
    const [row] = await db.select().from(serverSettings).where(eq(serverSettings.key, settingsKey))
    const next = { ...(row?.value as Record<string, unknown> | undefined), ...plain }
    await db.insert(serverSettings).values({ key: settingsKey, value: next })
      .onConflictDoUpdate({ target: serverSettings.key, set: { value: next, updatedAt: new Date() } })
  }
  invalidateServerSettings()
  return getServerSettings()
}
