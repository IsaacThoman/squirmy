import { setTimeout as delay } from 'node:timers/promises'
import type { SearchKind } from '@squirmy/contracts'
import { localIndexProvider, searchCatalog, searchProviders, type ProviderResults, type SearchProvider } from './providers.js'

type Lookup = Awaited<ReturnType<typeof searchCatalog>>
type Answer = { status: 'ready'; lookup: Lookup } | { status: 'failed'; error: unknown }
type Entry = { answer: Promise<Answer>; result?: Answer; expires: number; deferred: boolean }

// Let fast and cached lookups join the first answer while returning local hits quickly on a miss.
const providerBudgetMs = 100
const reuseMs = 30_000
const maxEntries = 64
const pending = { status: 'pending' } as const
const emptyResults: ProviderResults = { artists: [], albums: [], tracks: [] }
const external = searchProviders.filter((provider) => provider !== localIndexProvider)
const lookups = new Map<string, Entry>()

async function availableExternalProviders(): Promise<SearchProvider[]> {
  const checked = await Promise.all(
    external.map(async (provider) => ((await provider.available()) ? provider : null)),
  )
  return checked.filter((provider): provider is SearchProvider => provider !== null)
}

/** Wait up to `ms` for `answer`, returning `pending` if the budget expires or the caller disconnects. */
async function waitForAnswer(answer: Promise<Answer>, ms: number, signal?: AbortSignal): Promise<Answer | typeof pending> {
  if (signal?.aborted) return pending
  const timeout = new AbortController()
  const onAbort = () => timeout.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const timer = delay(ms, pending, { signal: timeout.signal }).catch(() => pending)
    return await Promise.race([answer, timer])
  } finally {
    signal?.removeEventListener('abort', onAbort)
    timeout.abort()
  }
}

/** Prefer the local catalog index and share remote work across requests for the same page. */
export async function interactiveLookup(
  q: string,
  limit: number,
  page: { offset: number; types: readonly SearchKind[] },
  options: { waitMs?: number; signal?: AbortSignal } = {},
) {
  let localError: unknown
  try {
    const lookup = await searchCatalog(q, limit, [localIndexProvider], page)
    if (lookup.provider) return { status: 'ready', lookup } as const
  } catch (error) {
    localError = error
  }

  const available = await availableExternalProviders()
  if (available.length === 0) {
    if (localError) return { status: 'failed', error: localError } as const
    return { status: 'ready', lookup: { provider: null, results: emptyResults } } as const
  }

  // Scope shared entries to the enabled external providers so toggling one takes effect immediately.
  const providers = available.map((provider) => provider.name)
  const key = JSON.stringify([q.trim().replace(/\s+/g, ' ').toLowerCase(), limit, page.offset, page.types, providers])
  const now = Date.now()
  for (const [id, entry] of lookups) {
    if (entry.expires <= now) lookups.delete(id)
  }
  // A follow-up checks the existing work immediately unless the client asked to wait for it.
  const existing = lookups.get(key)
  if (existing?.deferred) {
    const answer = existing.result ?? (options.waitMs ? await waitForAnswer(existing.answer, options.waitMs, options.signal) : pending)
    if (answer.status === 'failed' && lookups.get(key) === existing) lookups.delete(key)
    return answer
  }

  if (!existing && lookups.size >= maxEntries) {
    // Make room by dropping a completed lookup. Keep running work bounded.
    for (const [id, entry] of lookups) {
      if (Number.isFinite(entry.expires)) {
        lookups.delete(id)
        break
      }
    }
    if (lookups.size >= maxEntries) return { status: 'failed', error: new Error('Too many catalog searches in progress') } as const
  }

  const entry: Entry = existing ?? {
    expires: Infinity,
    deferred: false,
    answer: searchCatalog(q, limit, available, page).then((lookup): Answer => {
      if (!lookup.provider && localError) return { status: 'failed', error: localError }
      return { status: 'ready', lookup }
    }, (error: unknown): Answer => ({ status: 'failed', error })),
  }
  if (!existing) {
    lookups.set(key, entry)
    void entry.answer.then((result) => {
      if (entry.deferred && (result.status !== 'ready' || result.lookup.provider !== null)) {
        entry.result = result
        entry.expires = Date.now() + reuseMs
      } else if (lookups.get(key) === entry) {
        lookups.delete(key)
      }
    })
  }
  const budget = options.waitMs && options.waitMs > providerBudgetMs ? options.waitMs : providerBudgetMs
  const answer = await waitForAnswer(entry.answer, budget, options.signal)
  if (answer.status === 'pending') entry.deferred = true
  return answer
}
