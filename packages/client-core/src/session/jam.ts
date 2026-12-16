import type { QueueEntry } from '@squirmy/contracts'
import type { Session } from './reducer.js'

/** The same disclosure beside the guest link on every host device. */
export const jamDescription = 'Anyone with the link can search, edit the queue and control playback without signing in. Guests’ devices stay silent.'
export const jamLibraryLabel = 'Allow guests to edit library'

export function jamLibraryNote(allowed: boolean): string {
  return allowed
    ? 'Guests see your library, including private playlists. Changes to saved music, pins and playlists stay after the session ends.'
    : 'Guests can still browse your library, including private playlists, edit the queue and control playback.'
}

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
