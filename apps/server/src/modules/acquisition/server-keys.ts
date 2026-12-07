import { timingSafeEqual } from 'node:crypto'
import { Id, type CreateProviderPeerKeyRequest, type ProviderPeerKey } from '@squirmy/contracts'
import { desc, eq, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { acquisitionPeerKeys } from '../../database/schema.js'
import { hashToken, randomToken } from '../../lib/crypto.js'
import { conflict, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'

const MAX_PEER_KEYS = 50
const peerKeyPrefix = 'sqp_'

export type PeerKeyRow = typeof acquisitionPeerKeys.$inferSelect

function toPeerKey(row: PeerKeyRow, secret?: string): ProviderPeerKey {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    ...(secret ? { secret } : {}),
  }
}

/** Every peer key, newest first. Secrets are never returned after creation. */
export async function listPeerKeys(): Promise<ProviderPeerKey[]> {
  const rows = await db.select().from(acquisitionPeerKeys).orderBy(desc(acquisitionPeerKeys.createdAt), desc(acquisitionPeerKeys.id))
  return rows.map((row) => toPeerKey(row))
}

/** Creates a named peer key and returns its bearer secret once. */
export async function createPeerKey(input: CreateProviderPeerKeyRequest): Promise<ProviderPeerKey> {
  const secret = `${peerKeyPrefix}${randomToken(32)}`
  const tokenHash = hashToken(secret)
  const row = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('squirmy:acquisition-peer-keys'))`)
    const held = await tx.select({ id: acquisitionPeerKeys.id }).from(acquisitionPeerKeys).limit(MAX_PEER_KEYS)
    if (held.length >= MAX_PEER_KEYS) throw conflict(`Up to ${MAX_PEER_KEYS} peer keys can be created`, 'too_many_peer_keys')
    const [created] = await tx.insert(acquisitionPeerKeys).values({
      id: newId(),
      name: input.name,
      tokenHash,
    }).returning()
    return created!
  })
  return toPeerKey(row, secret)
}

/** Revokes a peer key, cascading to its pending offers and provider jobs. */
export async function deletePeerKey(keyId: string): Promise<void> {
  if (!Id.safeParse(keyId).success) throw notFound('No such peer key', 'peer_key_not_found')
  const removed = await db.delete(acquisitionPeerKeys).where(eq(acquisitionPeerKeys.id, keyId)).returning({ id: acquisitionPeerKeys.id })
  if (removed.length === 0) throw notFound('No such peer key', 'peer_key_not_found')
}

/**
 * Verifies a `Bearer <secret>` header against stored peer keys using constant-time hash
 * comparison and records `lastUsedAt`. Returns null for missing or unknown tokens.
 */
export async function authenticatePeerKey(authorization: string | undefined): Promise<{ id: string; name: string } | null> {
  const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length).trim() : ''
  if (!token) return null
  const givenHash = hashToken(token)
  const [row] = await db.select({
    id: acquisitionPeerKeys.id,
    name: acquisitionPeerKeys.name,
    tokenHash: acquisitionPeerKeys.tokenHash,
    lastUsedAt: acquisitionPeerKeys.lastUsedAt,
  }).from(acquisitionPeerKeys).where(eq(acquisitionPeerKeys.tokenHash, givenHash))
  if (!row) return null
  const a = Buffer.from(givenHash)
  const b = Buffer.from(row.tokenHash)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  // Throttle lastUsedAt writes to once per minute per key to avoid hot row updates on bursts.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await db.update(acquisitionPeerKeys).set({ lastUsedAt: new Date() }).where(eq(acquisitionPeerKeys.id, row.id))
  }
  return { id: row.id, name: row.name }
}
