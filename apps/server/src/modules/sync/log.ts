import { Id, type EntityChange } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import type { RealtimeTarget } from '../../realtime/types.js'
import { uuidArray } from '../catalog/sql.js'

type Entity = 'album' | 'artist' | 'track' | 'playlist'
type Scope = 'library' | 'likes' | 'playlists' | 'resync'
export type SyncEntry = { entity: Entity; id: string } | { entity: Scope; id?: undefined }

export function entriesForKeys(keys: readonly (readonly unknown[])[]): SyncEntry[] {
  return keys.flatMap((key): SyncEntry[] => {
    const [root, id] = key
    if (root === 'library' || root === 'likes') return [{ entity: root }]
    if (root === 'playlists') {
      if (typeof id === 'string' && Id.safeParse(id).success) return [{ entity: 'playlist', id }]
      if (key.length === 1 || (key.length === 2 && (id === 'list' || id === 'folders'))) return [{ entity: 'playlists' }]
    }
    if (root === 'album' || root === 'artist' || root === 'track') {
      if (key.length === 1) return [{ entity: 'resync' }]
      if (typeof id === 'string' && Id.safeParse(id).success) return [{ entity: root, id }]
    }
    return []
  })
}

export function entriesForChanges(changes: readonly EntityChange[]): SyncEntry[] {
  return changes.flatMap((change): SyncEntry[] => {
    switch (change.kind) {
      case 'patch': return [{ entity: change.entity, id: change.id }]
      case 'availability': return [
        ...change.tracks.map(({ id }) => ({ entity: 'track' as const, id })),
        ...change.albums.map(({ id }) => ({ entity: 'album' as const, id })),
      ]
      default: return change.ids.map((id) => ({ entity: change.entity, id }))
    }
  })
}

// Identity allocation alone does not guarantee commit order. A reader that advances past
// an earlier uncommitted insertion would miss it forever.
const lockLog = sql`select pg_advisory_xact_lock(hashtextextended('squirmy:sync-log', 0))`

export async function recordSync(target: RealtimeTarget | readonly RealtimeTarget[], entries: readonly SyncEntry[]): Promise<string | null> {
  if (entries.length === 0) return null
  const targets: readonly RealtimeTarget[] = Array.isArray(target) ? target : [target as RealtimeTarget]
  const users = targets.includes('all') ? [null] : [...new Set(targets.flatMap((one) => typeof one === 'object' ? [one.user] : []))]
  if (users.length === 0) return null
  const unique = [...new Map(entries.map((entry) => [`${entry.entity}:${entry.id ?? ''}`, entry])).values()]
  return db.transaction(async (tx) => {
    await tx.execute(lockLog)
    const [state] = await tx.execute<{ seq: string }>(sql`
      with inserted as (
        insert into sync_changes (user_id, entity, entity_id, created_at)
        select u.id, e.entity, e.id, statement_timestamp()
        from unnest(${uuidArray(users)}) u(id)
        cross join jsonb_to_recordset(${JSON.stringify(unique)}::jsonb) e(entity text, id uuid)
        returning seq
      )
      insert into sync_log_state (id, current_seq) select 1, max(seq) from inserted
      on conflict (id) do update set current_seq = excluded.current_seq
      returning current_seq::text as seq`)
    return state!.seq
  })
}

export async function currentSeq(): Promise<string> {
  const [state] = await db.execute<{ seq: string }>(sql`select current_seq::text as seq from sync_log_state where id = 1`)
  return state?.seq ?? '0'
}

export const changeLimit = 2_000
type LoggedEntry = { entity: SyncEntry['entity']; id: string | null; userTargeted: boolean; seq: string; earliest: string }

export async function readLog(userId: string, since: string) {
  return db.transaction(async (tx) => {
    const [state] = await tx.execute<{ seq: string; pruned: string }>(sql`
      select current_seq::text as seq, pruned_through::text as pruned from sync_log_state where id = 1`)
    const seq = state?.seq ?? '0'
    if (BigInt(since) < BigInt(state?.pruned ?? '0') || BigInt(since) > BigInt(seq)) return { seq, entries: null }
    const entries = await tx.execute<LoggedEntry>(sql`
      select entity, entity_id as id, bool_or(user_id is not null) as "userTargeted",
        max(seq)::text as seq, min(created_at)::text as earliest
      from sync_changes
      where seq > ${BigInt(since)} and (user_id = ${userId} or user_id is null)
      group by entity, entity_id
      limit ${changeLimit + 5}`)
    if (entries.some((entry) => entry.entity === 'resync') || entries.filter((entry) => entry.id !== null).length > changeLimit) {
      return { seq, entries: null }
    }
    const latest = entries.reduce((max, row) => BigInt(row.seq) > max ? BigInt(row.seq) : max, 0n)
    return { seq: latest === 0n ? seq : latest.toString(), entries }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export async function pruneSyncLog(): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(lockLog)
    await tx.execute(sql`
      with pruned as (
        delete from sync_changes where created_at < now() - interval '14 days' returning seq
      ), watermark as (select max(seq) as seq from pruned)
      update sync_log_state set pruned_through = greatest(pruned_through, watermark.seq)
      from watermark where id = 1 and watermark.seq is not null`)
  })
}
