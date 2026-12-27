import type { QueueEntry } from '@squirmy/contracts'
import type { TrackStore } from '../tracks.js'
import type { SessionClientSnapshot } from './client.js'

type Entries = Pick<SessionClientSnapshot, 'session' | 'queue'>

/** Entries that were preparing before and are ready now: the server fetched them. */
export function newlyReady(before: Entries, after: Entries): QueueEntry[] {
  if (
    before.session.current === after.session.current
    && before.queue.manual === after.queue.manual
    && before.queue.queue === after.queue.queue
    && before.queue.autoplayQueue === after.queue.autoplayQueue
    && before.queue.history === after.queue.history
  ) return []

  let preparing: Set<string> | null = null
  const collectPreparing = (list: readonly QueueEntry[]) => {
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i]!
      if (entry.state === 'preparing') (preparing ??= new Set()).add(entry.id)
    }
  }
  if (before.session.current?.state === 'preparing') (preparing = new Set()).add(before.session.current.id)
  collectPreparing(before.queue.manual)
  collectPreparing(before.queue.queue)
  collectPreparing(before.queue.autoplayQueue)
  collectPreparing(before.queue.history)
  if (!preparing) return []

  const ready: QueueEntry[] = []
  const collectReady = (list: readonly QueueEntry[]) => {
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i]!
      if (entry.state === 'ready' && preparing!.has(entry.id)) ready.push(entry)
    }
  }
  if (after.session.current?.state === 'ready' && preparing.has(after.session.current.id)) ready.push(after.session.current)
  collectReady(after.queue.manual)
  collectReady(after.queue.queue)
  collectReady(after.queue.autoplayQueue)
  collectReady(after.queue.history)
  return ready
}

/**
 * Reads a track's summary again once the server has fetched it. An on-demand track gains
 * its album and cover with its file, and the summary taken when it was queued has
 * neither, so the player, the queue and the system's media controls would keep a blank
 * cover. Returns a function that stops watching.
 */
export function refreshFetchedTracks(
  client: { getSnapshot: () => Entries; subscribe: (listener: () => void) => () => void },
  store: Pick<TrackStore, 'refresh'>,
): () => void {
  let last = client.getSnapshot()
  return client.subscribe(() => {
    const next = client.getSnapshot()
    const ready = newlyReady(last, next)
    last = next
    for (const entry of ready) store.refresh(entry.trackId, entry.albumId)
  })
}
