import { VisualizerEnvelope } from '@squirmy/client-core'

const MAX_CACHED_ENVELOPES = 6

type CacheEntry = {
  envelope: VisualizerEnvelope
  promise: Promise<boolean>
  failed: boolean
  abort: () => void
  refs: number
}

const cache = new Map<string, CacheEntry>()

function touch(key: string, entry: CacheEntry) {
  cache.delete(key)
  cache.set(key, entry)
  while (cache.size > MAX_CACHED_ENVELOPES) {
    const oldestKey = cache.keys().next().value
    if (!oldestKey || oldestKey === key) break
    const oldest = cache.get(oldestKey)
    if (oldest && oldest.refs === 0) {
      oldest.abort()
      cache.delete(oldestKey)
    } else {
      break
    }
  }
}

export type EnvelopeHandle = {
  readonly envelope: VisualizerEnvelope
  readonly ready: Promise<boolean>
  release: () => void
}

/**
 * Fetches a track's binary `SVIS` v1 visualizer envelope progressively into an in-memory LRU.
 * Streams chunks via `ReadableStream` so rendering starts within milliseconds even on cold
 * server generation, and caches completed envelopes for instant repeat/crossfade lookups.
 */
export function acquireVisualizerEnvelope(
  key: string,
  url: string,
  init?: RequestInit,
): EnvelopeHandle {
  let entry = cache.get(key)
  if (!entry || entry.failed) {
    const envelope = new VisualizerEnvelope()
    const controller = new AbortController()
    const promise = (async () => {
      try {
        const response = await fetch(url, { ...init, signal: controller.signal })
        if (!response.ok || response.status === 204) return false
        const reader = response.body?.getReader?.()
        if (reader) {
          try {
            while (!controller.signal.aborted) {
              const { value, done } = await reader.read()
              if (done) break
              if (value && !envelope.append(value)) return false
            }
          } finally {
            reader.releaseLock()
          }
        } else {
          const bytes = new Uint8Array(await response.arrayBuffer())
          if (!envelope.append(bytes)) return false
        }
        if (controller.signal.aborted) return false
        envelope.markComplete()
        return envelope.frameCount > 0
      } catch {
        return false
      }
    })().then(ok => {
      if (!ok && entry) {
        entry.failed = true
        if (cache.get(key) === entry) cache.delete(key)
      }
      return ok
    })

    entry = {
      envelope,
      promise,
      failed: false,
      abort: () => controller.abort(),
      refs: 0,
    }
    touch(key, entry)
  } else {
    touch(key, entry)
  }

  const held = entry
  held.refs++
  let released = false
  return {
    envelope: held.envelope,
    ready: held.promise,
    release() {
      if (released) return
      released = true
      held.refs = Math.max(0, held.refs - 1)
    },
  }
}

/** Looks up an already-cached envelope (e.g., outgoing track during a crossfade). */
export function peekVisualizerEnvelope(key: string): VisualizerEnvelope | null {
  const entry = cache.get(key)
  return entry && !entry.failed ? entry.envelope : null
}

/** Warms the next track's envelope so transitions have zero fetch delay. */
export function prefetchVisualizerEnvelope(key: string, url: string, init?: RequestInit): void {
  const existing = cache.get(key)
  if (existing && !existing.failed) return
  const handle = acquireVisualizerEnvelope(key, url, init)
  void handle.ready.finally(() => handle.release())
}
