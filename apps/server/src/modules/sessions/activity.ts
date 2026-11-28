import { positionAt } from '@squirmy/client-core'
import type { FriendActivity } from '@squirmy/contracts'
import { and, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { users } from '../../database/schema.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { alignedTrackSummaries } from '../catalog/summaries.js'
import { connectedDevice } from './presence.js'
import { loadedRecords, type SessionRecord } from './store.js'

function liveEntry({ session, userId, discarded }: SessionRecord, now: number) {
  const { current, playing, stalled, activeDeviceId } = session
  if (discarded || !playing || stalled || current?.state !== 'ready' || !activeDeviceId) return null
  if (!connectedDevice(userId, activeDeviceId)?.canPlay) return null
  if (current.durationMs > 0 && positionAt(session, now) >= current.durationMs) return null
  return current
}

/** Read live sessions in memory. A persisted session can outlive its playing device. */
export async function listeningActivity(viewerId: string): Promise<FriendActivity[]> {
  const now = Date.now()
  const listeners = new Map<string, { record: SessionRecord; entry: NonNullable<ReturnType<typeof liveEntry>>; anchor: number }>()
  for (const record of loadedRecords()) {
    if (record.userId === viewerId) continue
    const entry = liveEntry(record, now)
    const anchor = record.session.anchorAt
    if (entry && (listeners.get(record.userId)?.anchor ?? -Infinity) < anchor) {
      listeners.set(record.userId, { record, entry, anchor })
    }
  }
  if (!listeners.size) return []

  const people = await db.select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(users).where(and(inArray(users.id, [...listeners.keys()]), isNull(users.disabledAt),
      sql`${users.settings}->'shareActivity' = 'true'::jsonb`))
  if (!people.length) return []
  const visible = people.map(person => ({ ...listeners.get(person.id)!, person }))
    .sort((left, right) => right.anchor - left.anchor || left.person.username.localeCompare(right.person.username))
  const [tracks, allowExplicit] = await Promise.all([
    alignedTrackSummaries(viewerId, visible.map(({ entry }) => ({ id: entry.trackId, albumId: entry.albumId }))),
    explicitAllowed(viewerId),
  ])
  return visible.flatMap(({ person, record, entry, anchor }, index) => {
    const track = tracks[index]
    if (!track || (track.explicit && !allowExplicit) || liveEntry(record, Date.now()) !== entry) return []
    return [{
      username: person.username,
      displayName: person.displayName,
      track: { id: track.id, title: track.title, artistCredit: track.artistCredit, explicit: track.explicit },
      albumTitle: track.album?.title ?? null,
      updatedAt: new Date(anchor).toISOString(),
    }]
  })
}
