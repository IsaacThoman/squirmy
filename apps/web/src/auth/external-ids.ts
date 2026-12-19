import { itemId, parseRecentSearches, type ExternalStorage, type RecentSearch } from '@squirmy/client-core'
import { hasQueryCredentials } from './external-url'

/** Only mappings reachable from saved summaries travel with their pin, recent result or download. */
export type SavedIds = Record<string, string>
const localId = /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}$/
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
