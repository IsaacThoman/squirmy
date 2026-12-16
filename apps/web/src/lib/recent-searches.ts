import {
  addRecentSearch, parseRecentSearches, recentSearchesStorageKey, removeRecentSearch, type RecentSearch,
} from '@squirmy/client-core'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useExternalSession } from '@/auth/external-context'
import { restoreRecents, savedRecents } from '@/auth/external-storage'

/**
 * Results opened or played from Search, kept in this browser per user
 * (`localStorage`, `squirmy.search.recent.<user id>`) and shared by its tabs. Storage is
 * optional: where it is refused the list lives for the page's life.
 */
const listeners = new Set<() => void>()
const memory = new Map<string, string>()

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return memory.get(key) ?? null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    if (value === null) memory.delete(key)
    else memory.set(key, value)
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Another tab's change.
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith(recentSearchesStorageKey(''))) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useRecentSearches(userId: string) {
  const key = recentSearchesStorageKey(userId)
  const external = useExternalSession()?.storage
  const json = useSyncExternalStore(subscribe, () => read(key), () => null)
  const parse = useCallback((raw: string | null) => external ? restoreRecents(external, raw) : parseRecentSearches(raw), [external])
  const list = useMemo(() => parse(json), [json, parse])
  const edit = useCallback((change: (list: RecentSearch[]) => RecentSearch[]) => {
    const next = change(parse(read(key)))
    write(key, external ? savedRecents(external, next) : JSON.stringify(next))
  }, [key, external, parse])
  const add = useCallback((entry: RecentSearch) => edit(current => addRecentSearch(current, entry)), [edit])
  const remove = useCallback((entryKey: string) => edit(current => removeRecentSearch(current, entryKey)), [edit])
  const clear = useCallback(() => write(key, null), [key])
  return { list, add, remove, clear }
}
