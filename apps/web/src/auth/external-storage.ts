import { itemId, parseRecentSearches, type ExternalStorage, type RecentSearch } from '@squirmy/client-core'
import { LIBRARY_PIN_LIMIT, LibraryItem } from '@squirmy/contracts'
import { hasQueryCredentials } from './external-url'

/** Only mappings reachable from saved summaries travel with their pin, recent result or download. */
export type SavedIds = Record<string, string>
const localId = /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}$/
const pinList = LibraryItem.array().max(LIBRARY_PIN_LIMIT)
const safeId = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 4096 &&
  !/(?:^\s*\/\/|:\/\/|\b(?:blob|data):|[?&](?:s|t)=)/i.test(value) &&
  !hasQueryCredentials(value)

export function savedIds(storage: ExternalStorage, summary: unknown): SavedIds {
  const ids: SavedIds = {}
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return
    for (const [name, child] of Object.entries(value)) {
      if (name === 'id' && typeof child === 'string' && localId.test(child)) {
        const remote = storage.get('id.' + child)
        if (safeId(remote)) ids[child] = remote
      } else if (child && typeof child === 'object') visit(child)
    }
  }
  visit(summary)
  return ids
}

export function restoreIds(storage: ExternalStorage, ids?: SavedIds) {
  if (!ids || typeof ids !== 'object') return
  for (const [id, value] of Object.entries(ids)) {
    if (localId.test(id) && safeId(value) && storage.get('id.' + id) === null) storage.set('id.' + id, value)
  }
}

/** On a new sign-in, a recently opened result may not be in any loaded page yet. */
export function savedRecents(storage: ExternalStorage, entries: RecentSearch[]) {
  const list = parseRecentSearches(JSON.stringify(entries))
  return JSON.stringify({ list, ids: savedIds(storage, list) })
}

export function restoreRecents(storage: ExternalStorage, json: string | null): RecentSearch[] {
  if (!json) return []
  try {
    const saved = JSON.parse(json)
    // Earlier versions wrote only the result list.
    const list = parseRecentSearches(Array.isArray(saved) ? json : JSON.stringify(saved.list))
    restoreIds(storage, saved.ids)
    return list.filter(entry => storage.get('id.' + itemId(entry)) !== null)
  } catch {
    return []
  }
}

/**
 * Browse results and credentials stay in memory. Persist the small set of pinned
 * summaries and their opaque IDs together, scoped to this server, user and library.
 * Downloaded tracks keep their own mappings in IndexedDB with the audio metadata.
 */
export function createAccountStorage(userId: string): ExternalStorage {
  const memory = new Map<string, string>()
  const prefix = `squirmy.ext.${userId}.`
  const persisted = new Set(['settings', 'pins', 'pinPreviews'])
  const storage: ExternalStorage = {
    get(key) {
      if (memory.has(key)) return memory.get(key)!
      if (!persisted.has(key)) return null
      try {
        let value = window.localStorage.getItem(prefix + key)
        if (value !== null && key === 'pinPreviews') {
          const { previews, ids } = JSON.parse(value)
          value = JSON.stringify(pinList.parse(previews))
          restoreIds(storage, ids)
        }
        if (value !== null) memory.set(key, value)
        return value
      } catch {
        return null
      }
    },
    set(key, value) {
      memory.set(key, value)
      if (!persisted.has(key)) return
      try {
        let saved = value
        if (key === 'pinPreviews') {
          const previews = pinList.parse(JSON.parse(value))
          saved = JSON.stringify({ previews, ids: savedIds(storage, previews) })
        }
        window.localStorage.setItem(prefix + key, saved)
      } catch {
        // Private browsing or quota errors fall back to the in-memory map.
      }
    },
  }
  return storage
}
