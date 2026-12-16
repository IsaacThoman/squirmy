import type { QueueEntry } from '@squirmy/contracts'
import type { Session } from './reducer.js'

/** The session without its jam, as it is otherwise: what a device detaching from it takes along. */
export function withoutJam(session: Session): Session {
  if (!session.jam) return session
  const { jam: _jam, ...rest } = session
  return rest
}

/** Who added the entry, by name, while the session is in a jam — omitted for the viewer's own entries. */
export function addedByName(
  session: Pick<Session, 'jam'>,
  entry: Pick<QueueEntry, 'addedBy'>,
  viewerUserId?: string | null,
): string | null {
  if (!session.jam || !entry.addedBy) return null
  if (viewerUserId && entry.addedBy === viewerUserId) return null
  return session.jam.members.find(member => member.userId === entry.addedBy)?.name ?? null
}
