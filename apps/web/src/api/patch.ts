import { patchEntities } from '@squirmy/client-core'

/**
 * A copy of `data` in which every object whose `id` is `id` has the fields of `patch` it
 * already carries set to their new values. Unchanged parts keep their identity, and the
 * same `data` comes back when nothing matched. Ids are UUIDs, unique across entity types,
 * so one call updates a like everywhere it shows: album pages, lists, playlists, search.
 */
export function patchEntity<T>(data: T, id: string, patch: Record<string, unknown>): T {
  return patchEntities(data, new Map([[id, patch]]))
}
