import { patchEntities, planChanges } from '@squirmy/client-core'
import type { ChangedEntity, EntityChange } from '@squirmy/contracts'
import type { QueryClient } from '@tanstack/react-query'

const nonCatalogRoots = new Set<unknown>([
  'me', 'setup-status', 'settings', 'scrobbling', 'lyrics', 'cache-pins', 'shares', 'jams',
  'sign-in-notice', 'integrations', 'history-transfer', 'webhooks',
])

/**
 * Conservative filter for whether a query key can hold summaries of any entity in `entities`.
 * Unknown query keys always return `true`, so ad-hoc queries and tests are never skipped.
 */
export function queryMayContainEntities(
  queryKey: readonly unknown[],
  entities: ReadonlySet<ChangedEntity>,
  patchedIds?: ReadonlyMap<string, unknown>,
  data?: unknown,
): boolean {
  const root = queryKey[0]
  if (nonCatalogRoots.has(root)) return false
  switch (root) {
    case 'library': {
      const section = queryKey[1]
      if (section === 'albums') return entities.has('album') || entities.has('artist')
      if (section === 'artists') return entities.has('artist')
      if (section === 'tracks') return entities.has('track') || entities.has('album') || entities.has('artist')
      if (section === 'items') return entities.has('album') || entities.has('artist') || entities.has('playlist') || entities.has('mix')
      if (section === 'genres') {
        if (queryKey.length === 2) return false
        return entities.has('album') || entities.has('artist') || entities.has('track')
      }
      if (section === 'collection') {
        const kind = queryKey[2]
        if (kind === 'albums') return entities.has('album') || entities.has('artist')
        if (kind === 'artists') return entities.has('artist')
        if (kind === 'tracks') return entities.has('track') || entities.has('album') || entities.has('artist')
      }
      return true
    }
    case 'playlists': {
      if (queryKey.length === 1) return entities.has('playlist')
      if (queryKey[1] === 'folders') return false
      if (queryKey[2] === 'collaborators' || queryKey[2] === 'people') return false
      return entities.has('playlist') || entities.has('track') || entities.has('album') || entities.has('artist')
    }
    case 'mixes':
      return entities.has('mix')
    case 'likes': {
      if (queryKey[1] === 'track') return entities.has('track') || entities.has('album') || entities.has('artist')
      if (queryKey[1] === 'mix') return entities.has('mix')
      return true
    }
    case 'blocked-artists':
      return entities.has('artist')
    case 'wants':
      return entities.has('album') || entities.has('track') || entities.has('artist')
    case 'history':
      return entities.has('track') || entities.has('album') || entities.has('artist')
    case 'track': {
      if (queryKey[2] === 'name') return false
      if (entities.size === 1 && entities.has('track') && patchedIds && typeof queryKey[1] === 'string') {
        if (patchedIds.has(queryKey[1])) return true
        // A merged track can still be cached under the id originally requested.
        return Boolean(data && typeof data === 'object' && 'id' in data && typeof data.id === 'string' && patchedIds.has(data.id))
      }
      return entities.has('track') || entities.has('album') || entities.has('artist')
    }
    case 'album':
      if (queryKey[2] === 'formats') return false
      return entities.has('album') || entities.has('track') || entities.has('artist')
    case 'artist':
      if (queryKey[2] === 'releases') return entities.has('album') || entities.has('artist')
      return entities.has('artist') || entities.has('album') || entities.has('track')
    case 'home':
      if (queryKey[1] === 'mix' && queryKey[3] === 'runs') return false
      return true
    default:
      return true
  }
}

function patchedEntities(changes: readonly EntityChange[]): Set<ChangedEntity> {
  const entities = new Set<ChangedEntity>()
  for (const change of changes) {
    if (change.kind === 'patch') {
      entities.add(change.entity)
    } else if (change.kind === 'availability') {
      if (change.tracks.length > 0) entities.add('track')
      if (change.albums.length > 0) entities.add('album')
    }
  }
  return entities
}

/**
 * Applies the server's `changes` to the query cache: values it carries are set on every
 * cached copy of the entity, in place, so rows turn gray or playable, hearts and library
 * marks follow, and no list reorders or is fetched again; an entity's own page is refetched
 * when only it shows what changed; a page whose entity is gone is reset, so it says so
 * instead of keeping the old copy. Search answers are patched like any other and never run
 * again for a change.
 */
export function applyChanges(queryClient: QueryClient, changes: readonly EntityChange[]) {
  const plan = planChanges(changes)
  if (plan.patches.size > 0) {
    const entities = patchedEntities(changes)
    for (const query of queryClient.getQueryCache().getAll()) {
      const data = query.state.data
      if (data === undefined) continue
      if (entities.size > 0 && !queryMayContainEntities(query.queryKey, entities, plan.patches, data)) continue
      const patched = patchEntities(data, plan.patches)
      // Keeps the time the data was loaded: a patch does not make the rest of it fresh.
      if (patched !== data) queryClient.setQueryData(query.queryKey, patched, { updatedAt: query.state.dataUpdatedAt })
    }
  }
  for (const queryKey of plan.refetch) void queryClient.invalidateQueries({ queryKey })
  for (const queryKey of plan.gone) void queryClient.resetQueries({ queryKey })
}
