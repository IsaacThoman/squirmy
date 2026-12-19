import '@/zod-config'
import type { ExternalStorage } from '@squirmy/client-core'
import { LIBRARY_PIN_LIMIT } from '@squirmy/contracts/runtime'
import { LibraryItem } from '@squirmy/contracts'
import { restoreIds, restoreRecents, savedIds, savedRecents, type SavedIds } from './external-ids'

export { restoreIds, restoreRecents, savedIds, savedRecents, type SavedIds }

const pinList = LibraryItem.array().max(LIBRARY_PIN_LIMIT)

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
