/**
 * Following an album or artist page the server is still filling in (`detailPending`): the
 * page asks again with `wait` (`DetailQuery`), and the server answers when it has more
 * instead of the page polling every few seconds. Phone, TV and web share this loop; each
 * wraps it in its own hook.
 */
import type { AbortSignalLike } from './api/unvalidated.js'
import { setTimer } from './timers.js'

/** An abort signal one can listen to, as the platforms' `AbortSignal` is. */
type Signal = AbortSignalLike & { addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void }

/** The `wait` a client asks for: under the server's cap, and under common proxies' idle timeouts. */
export const DETAIL_WAIT_MS = 15_000
/**
 * The shortest time between two asks. The server answers at once when there is nothing to
 * wait on (its fetch ended without the songs); the page then asks no more often than this.
 */
const MIN_GAP_MS = 1000
/** After a failed ask (offline, the server restarting), the next one waits this long. */
const RETRY_MS = 5000

export type FollowDetailOptions<T> = {
  /** Asks for the page with `wait`; rejects when `signal` aborts. */
  ask: (waitMs: number, signal: Signal) => Promise<T>
  /** Whether an answer is still pending. */
  pending: (answer: T) => boolean
  /** Each answer, as it comes. */
  onAnswer: (answer: T) => void
  signal: Signal
  /** How long to keep following, from the start. */
  forMs: number
}

const pause = (ms: number, signal: Signal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve()
  setTimer(resolve, ms)
  signal.addEventListener('abort', () => resolve(), { once: true })
})

/**
 * Asks for the page again and again with `wait` until an answer is not pending, `forMs`
 * passes or `signal` aborts. Resolves whether the last answer was final. Never rejects.
 */
export async function followPendingDetail<T>({ ask, pending, onAnswer, signal, forMs }: FollowDetailOptions<T>): Promise<boolean> {
  const started = Date.now()
  while (!signal.aborted && Date.now() - started < forMs) {
    const asked = Date.now()
    try {
      const answer = await ask(Math.min(DETAIL_WAIT_MS, Math.max(0, forMs - (asked - started))), signal)
      if (signal.aborted) return false
      onAnswer(answer)
      if (!pending(answer)) return true
    } catch {
      if (signal.aborted) return false
      await pause(RETRY_MS, signal)
      continue
    }
    const gap = Date.now() - asked
    if (gap < MIN_GAP_MS) await pause(MIN_GAP_MS - gap, signal)
  }
  return false
}
