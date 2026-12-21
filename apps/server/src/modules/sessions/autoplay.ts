import type { QueueEntry } from '@squirmy/contracts'
import { QUEUE_LIMIT } from '@squirmy/contracts/runtime'

/** Target number of playable suggestions kept ahead in `autoplayQueue`. */
export const AUTOPLAY_BATCH = 10
/** Refill once playable suggestions fall to this count or fewer (keeps `PREPARE_AHEAD` full). */
export const AUTOPLAY_LOW_WATER = 5
/** The tracks a batch is seeded from: those that play just before it. */
export const AUTOPLAY_SEEDS = 10
/**
 * Tracks kept out of a batch, counted back from where it starts. A queue holds up to 10,000
 * entries; the suggestions follow its end, and a long queue's start is hours behind them.
 */
export const AUTOPLAY_EXCLUDE = 500
/** Recently played tracks kept out of a batch too, so a queue's own start does not come back after it. */
export const AUTOPLAY_EXCLUDE_PLAYED = 100
/** Recently dismissed autoplay tracks kept out of top-ups until a new queue starts. */
export const AUTOPLAY_DISMISSED_LIMIT = 100

type AutoplaySession = {
  autoplay: boolean
  current: QueueEntry | null
  manual: readonly QueueEntry[]
  queue: readonly QueueEntry[]
  history: readonly QueueEntry[]
  autoplayQueue: readonly QueueEntry[]
}

export type AutoplayRequest = {
  seeds: string[]
  exclude: string[]
  limit: number
  /** Prefer an owned track within `INSTANT_MARGIN` on pick #1; false when topping up behind queued suggestions. */
  instantFirst: boolean
}

function isPlayableEntry(entry: QueueEntry): boolean {
  return entry.state !== 'failed' && !entry.blocked
}

/** Playable entries currently waiting in `autoplayQueue`. */
export function playableAutoplayCount(entries: readonly QueueEntry[]): number {
  let count = 0
  for (const entry of entries) if (isPlayableEntry(entry)) count += 1
  return count
}

/**
 * What to ask the radio module for, or null when nothing should be asked. Asked as soon as
 * something plays with autoplay on whenever fewer than or equal to `AUTOPLAY_LOW_WATER`
 * playable suggestions sit ahead, however long the queue is, so the queue shows what comes
 * after it from the start and keeps topping up continuously as autoplay advances or is pruned.
 * `playTracks` empties the suggestions, so a new queue gets its own.
 *
 * Seeded from the tracks that play just before the new suggestions: the tail of
 * `autoplayQueue` (when topping up), the end of the queue, or, when those are short, what
 * played before them too, most recent last.
 */
export function autoplayRequest(
  session: AutoplaySession,
  dismissed?: ReadonlySet<string>,
): AutoplayRequest | null {
  const { current } = session
  if (!session.autoplay || !current) return null
  const playable = playableAutoplayCount(session.autoplayQueue)
  if (playable > AUTOPLAY_LOW_WATER) return null
  const limit = Math.min(AUTOPLAY_BATCH - playable, QUEUE_LIMIT - session.autoplayQueue.length)
  if (limit <= 0) return null
  const ahead = [...session.history, current, ...session.manual, ...session.queue, ...session.autoplayQueue]
  const playableAhead = ahead.filter(isPlayableEntry)
  const seeds = (playableAhead.length ? playableAhead : ahead).slice(-AUTOPLAY_SEEDS).map(entry => entry.trackId)
  const exclude = [
    ...session.history.slice(-AUTOPLAY_EXCLUDE_PLAYED).map(entry => entry.trackId),
    current.trackId,
    ...[...session.manual, ...session.queue].slice(-AUTOPLAY_EXCLUDE).map(entry => entry.trackId),
    ...session.autoplayQueue.slice(-AUTOPLAY_EXCLUDE).map(entry => entry.trackId),
    ...(dismissed ? dismissed : []),
  ]
  return { seeds, exclude: [...new Set(exclude)], limit, instantFirst: playable === 0 }
}
