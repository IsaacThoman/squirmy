/**
 * Which queue a provider request waits in (`rateLimit` in http.ts). A request someone is
 * waiting on (a page, a search) is `interactive` and takes the next free slot; enrichment
 * nobody waits on (jobs, warming, a detail run whose page has answered) is `background` and
 * only takes a slot no interactive request has reserved.
 *
 * The lane is carried by async context. Code outside any context (a request handler) is
 * interactive; jobs run in the background lane (jobs/index.ts), and a detail run decides
 * per request whether a page is still waiting on it (enrichment/runner.ts).
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export type Lane = 'interactive' | 'background'

const storage = new AsyncLocalStorage<() => Lane>()

/** The lane of the current async context. */
export function currentLane(): Lane {
  return storage.getStore()?.() ?? 'interactive'
}

/**
 * Runs `work` in a lane. A function is asked again at each request, so a run can move to
 * the interactive lane when a page starts waiting on it and back when it answers.
 */
export function inLane<T>(lane: Lane | (() => Lane), work: () => T): T {
  return storage.run(typeof lane === 'function' ? lane : () => lane, work)
}
