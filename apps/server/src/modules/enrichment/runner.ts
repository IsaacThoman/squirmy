/**
 * Bounds the enrichment that page routes wait for. One run per key is in flight at a
 * time and every caller joins it; a page waits at most the budget and then renders what
 * is known while the run carries on.
 *
 * A run's provider requests take the interactive lane of the rate limits (`lib/lane.ts`)
 * while a person waits on it (a page within its budget, or a `wait` request holding on
 * it), and the background lane otherwise.
 */
import { getConfig } from '../../config.js'
import { currentLane, inLane } from '../../lib/lane.js'

type Run = {
  done: Promise<void>
  startedAt: number
  /** Resolves when the work says a page can render what it has written so far. */
  usable: Promise<void>
  usableYet: boolean
  /** Interactive callers holding on the run right now. */
  waiters: number
}

const running = new Map<string, Run>()
/**
 * How long a page waits for a stub's run before it renders what is known. Long enough for
 * Deezer's quick answer (a search and an album, or an artist's discography: a few hundred
 * milliseconds each), short enough that a slow provider never holds a page for long; the
 * client then waits on the run with `wait` (`holdRun`) and gets the result as it lands.
 */
export const stubBudgetMs = 1500
/** How long work that needs a track list before it goes on (`completeAlbumDetail`) waits. */
const defaultBlockingBudgetMs = 4000
let budgetMs = stubBudgetMs
let blockingMs = defaultBlockingBudgetMs

/** How long pages and other callers wait for enrichment before going on with what is known. Tests change it. */
export function setDetailBudget(ms: number) {
  budgetMs = ms
  blockingMs = ms
}

/** Back to the budgets the server runs with. */
export function resetDetailBudget() {
  budgetMs = stubBudgetMs
  blockingMs = defaultBlockingBudgetMs
}

export const blockingBudgetMs = () => blockingMs

export function warn(message: string, error?: unknown) {
  if (getConfig().LOG_LEVEL === 'silent') return
  if (error === undefined) console.warn(`[enrichment] ${message}`)
  else console.warn(`[enrichment] ${message}`, error)
}

/**
 * Runs `work`, or joins the run already in flight for `key`. Rejects when the run does.
 * `work` may call `usable` once what it wrote is worth showing before it finishes (a
 * provider's track list while MusicBrainz is still answering).
 */
export function shared(key: string, work: (usable: () => void) => Promise<void>): Promise<void> {
  return start(key, work).done
}

/** The run in flight for `key`, if any. */
export function runOf(key: string): Run | undefined {
  return running.get(key)
}

function start(key: string, work: (usable: () => void) => Promise<void>): Run {
  let run = running.get(key)
  if (!run) {
    let usable: () => void = () => {}
    const signal = new Promise<void>((resolve) => {
      usable = resolve
    })
    const created: Run = { done: Promise.resolve(), startedAt: Date.now(), usable: signal, usableYet: false, waiters: 0 }
    void signal.then(() => {
      created.usableYet = true
    })
    // Asked at each provider request: a run nobody waits on gives way to pages' requests.
    created.done = inLane(() => created.waiters > 0 ? 'interactive' : 'background', () => work(usable))
      .finally(() => running.delete(key))
    run = created
    running.set(key, run)
  }
  return run
}

/**
 * How a page's wait ended: `done` when the run settled (a failed run counts, and is
 * logged), `usable` when the run said its partial result can be shown, `pending` when
 * the wait ran out or something else ended it (`until`).
 */
export type Outcome = 'done' | 'usable' | 'pending'

/**
 * Holds on a run for at most `ms`: until it settles, until it is usable (with `next`, only
 * when it was not yet: the caller has seen what was usable and waits for more), or until
 * `until` resolves. The caller counts as a person waiting when its own context is
 * interactive. Never rejects.
 */
export async function holdRun(run: Run, ms: number, label: string, { next = false, until }: { next?: boolean; until?: Promise<unknown> } = {}): Promise<Outcome> {
  const interactive = currentLane() === 'interactive'
  if (interactive) run.waiters++
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve('pending'), Math.max(0, ms))
  })
  const settled = run.done.then((): Outcome => 'done', (error: unknown): Outcome => {
    warn(`${label} failed`, error)
    return 'done'
  })
  const races: Promise<Outcome>[] = [settled, timeout]
  if (!next || !run.usableYet) races.push(run.usable.then((): Outcome => 'usable'))
  if (until) races.push(until.then((): Outcome => 'pending', (): Outcome => 'pending'))
  try {
    return await Promise.race(races)
  } finally {
    clearTimeout(timer)
    if (interactive) run.waiters--
  }
}

/**
 * Joins the run for `key` (starting it when none is in flight) and waits for it, at most
 * for what is left of the budget since the run started: a page opened again while an
 * earlier visit's run is still going answers at once. Never rejects.
 */
export async function onBudget(key: string, work: (usable: () => void) => Promise<void>, label: string, budget = budgetMs): Promise<Outcome> {
  const run = start(key, work)
  return holdRun(run, budget - (Date.now() - run.startedAt), label)
}

/** The run for `key`, started when none is in flight. */
export function joinRun(key: string, work: (usable: () => void) => Promise<void>): Run {
  return start(key, work)
}

/** Starts the run for `key` without waiting on it (a refresh nobody waits for). Never rejects. */
export function inBackground(key: string, work: (usable: () => void) => Promise<void>, label: string): void {
  // The caller's own lane does not carry over: the run's lane follows its waiters.
  start(key, work).done.catch((error: unknown) => warn(`${label} failed`, error))
}
