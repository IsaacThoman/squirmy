import type { FastifyRequest } from 'fastify'
import { AppError, forbidden } from '../../lib/errors.js'
import { activeHost, guestPresentation } from './jam-catalog.js'
import type { Guest } from './jams.js'
import { remotes } from './service.js'
import { serial } from './store.js'

export function remote(request: FastifyRequest, bucket: 'reads' | 'commands' | 'polls') {
  const guest = remotes.guestFor(request.headers['x-jam-token'])
  if (!guest[bucket].take()) throw new AppError(429, 'rate_limited', 'Please wait a moment and try again.')
  return guest
}

type Presentation = Awaited<ReturnType<typeof guestPresentation>>

/** A provider can be slow. Never block playback or closing the room on a read.
 * Check access again before returning any of the host's data. */
export async function browse<T>(request: FastifyRequest, read: (hostId: string, show: Presentation, guest: Guest) => Promise<T>) {
  const guest = remote(request, 'reads')
  const hostId = guest.record.userId
  const show = await guestPresentation(hostId)
  guest.check()
  const result = await read(hostId, show, guest)
  guest.check()
  return result
}

/** Order writes with removal, permission changes and ending a session. No caller
 * can pick a host account or carry authorization forward from an earlier read. */
export function editLibrary<T>(request: FastifyRequest, write: (hostId: string) => Promise<T>) {
  const guest = remote(request, 'commands')
  const { userId } = guest.record
  return serial(userId, async () => {
    guest.check()
    if (!guest.record.session.jam?.allowLibraryEdits) {
      throw forbidden('The host’s library is view only.', 'library_read_only')
    }
    await activeHost(userId)
    guest.check()
    return write(userId)
  })
}
