import { startsPreparing, type TrackStore } from '@squirmy/client-core'
import type { QueueEntry, QueueSeed, TrackSummary } from '@squirmy/contracts'
import { useMemo } from 'react'
import type { QueueItem } from './player-context'

/**
 * Reuses `{ entry, track }` wrappers while neither object changed, so memoized queue rows skip
 * re-rendering when another entry moves or a summary arrives elsewhere in the queue.
 */
const hydratedItems = new WeakMap<QueueEntry, WeakMap<TrackSummary, QueueItem>>()

function hydrate(store: TrackStore, entries: readonly QueueEntry[]): QueueItem[] {
  const result: QueueItem[] = []
  for (const entry of entries) {
    const track = store.get(entry.trackId, entry.albumId)
    if (!track) continue
    let byTrack = hydratedItems.get(entry)
    if (!byTrack) {
      byTrack = new WeakMap()
      hydratedItems.set(entry, byTrack)
    }
    let item = byTrack.get(track)
    if (!item) {
      item = { entry, track }
      byTrack.set(track, item)
    }
    result.push(item)
  }
  return result
}

export function useHydratedQueue(store: TrackStore, entries: readonly QueueEntry[], summariesVersion: number): QueueItem[] {
  return useMemo(() => {
    void summariesVersion
    return hydrate(store, entries)
  }, [store, entries, summariesVersion])
}

/** What the session needs of a track. The server looks up the rest and drops what cannot play. */
export function seedOf(track: TrackSummary, blocked = false, prepare = false): QueueSeed {
  return {
    trackId: track.id,
    albumId: track.album?.id ?? null,
    durationMs: track.durationMs,
    state: prepare || startsPreparing(track) ? 'preparing' : 'ready',
    ...(blocked ? { blocked: true } : {}),
  }
}
