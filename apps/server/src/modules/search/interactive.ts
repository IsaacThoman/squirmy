import { setTimeout as delay } from 'node:timers/promises'
import type { SearchKind } from '@squirmy/contracts'
import { localIndexProvider, searchCatalog, searchProviders } from './providers.js'

type Lookup = Awaited<ReturnType<typeof searchCatalog>>
type Answer = { status: 'ready'; lookup: Lookup } | { status: 'failed'; error: unknown }
type Entry = { answer: Promise<Answer>; result?: Answer; expires: number; deferred: boolean }

// Let fast and cached lookups join the first answer while keeping typing responsive on a miss.
const providerBudgetMs = 200
const reuseMs = 30_000
const maxEntries = 64
const pending = { status: 'pending' } as const
const external = searchProviders.filter((provider) => provider !== localIndexProvider)
const lookups = new Map<string, Entry>()

/** Prefer the local catalog index and share remote work across requests for the same page. */
export async function interactiveLookup(q: string, limit: number, page: { offset: number; types: readonly SearchKind[] }) {
  let localError: unknown
  try {
    const lookup = await searchCatalog(q, limit, [localIndexProvider], page)
    if (lookup.provider) return { status: 'ready', lookup } as const
  } catch (error) {
    localError = error
  }

  const key = JSON.stringify([q.trim().replace(/\s+/g, ' ').toLowerCase(), limit, page.offset, page.types])
  const now = Date.now()
  for (const [id, entry] of lookups) {
    if (entry.expires <= now) lookups.delete(id)
  }
  // A follow-up checks the existing work immediately instead of taking another wait budget.
  const existing = lookups.get(key)
  if (existing?.deferred) {
    const answer = existing.result ?? pending
    if (answer.status === 'failed') lookups.delete(key)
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
    answer: searchCatalog(q, limit, external, page).then((lookup): Answer => {
      if (!lookup.provider && localError) return { status: 'failed', error: localError }
      return { status: 'ready', lookup }
    }, (error: unknown): Answer => ({ status: 'failed', error })),
  }
  if (!existing) {
    lookups.set(key, entry)
    void entry.answer.then((result) => {
      if (entry.deferred) {
        entry.result = result
        entry.expires = Date.now() + reuseMs
      } else {
        lookups.delete(key)
      }
    })
  }
  const abort = new AbortController()
  try {
    const answer = await Promise.race([entry.answer, delay(providerBudgetMs, pending, { signal: abort.signal })])
    if (answer.status === 'pending') entry.deferred = true
    return answer
  } finally {
    abort.abort()
  }
}
