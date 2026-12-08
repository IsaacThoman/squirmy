import { queryKeys, type LikeEntityType, type RatingEntityType } from '@squirmy/contracts'
import { notFound } from '../../lib/errors.js'
import { resolveOne, type MergeableTable } from '../catalog/redirects.js'
import { userMixExists } from '../radio/index.js'
import type { LikeEntityType as StoredLikeType, RatingEntityType as StoredEntityType } from '../../database/schema.js'

/** API catalog entity types (`track`) against the names the user tables store (`recording`). */
export const storedType = { track: 'recording', album: 'album', artist: 'artist' } as const satisfies Record<RatingEntityType, StoredEntityType>

/** API like entity types against the `likes.entity_type` names. */
export const likeStoredType = { ...storedType, mix: 'mix' } as const satisfies Record<LikeEntityType, StoredLikeType>

/** The catalog table each API catalog entity type lives in. */
export const entityTable: Record<RatingEntityType, MergeableTable> = { track: 'recordings', album: 'albums', artist: 'artists' }

/** Follows merge redirects for a client-supplied catalog id; 404 with `<type>_not_found` when it does not exist. */
export async function resolveEntity(type: RatingEntityType, id: string): Promise<string> {
  const resolved = await resolveOne(entityTable[type], id)
  if (!resolved) throw notFound(`No such ${type}`, `${type}_not_found`)
  return resolved
}

/** Resolves a like target: catalog entities follow merges; mixes must belong to `userId`. */
export async function resolveLikeEntity(userId: string, type: LikeEntityType, id: string): Promise<string> {
  if (type === 'mix') {
    if (!(await userMixExists(userId, id))) throw notFound('No such mix', 'mix_not_found')
    return id
  }
  return resolveEntity(type, id)
}

/** The query key of the entity's own page. */
export function entityKey(type: LikeEntityType, id: string) {
  return type === 'track' ? queryKeys.track(id) : type === 'album' ? queryKeys.album(id) : type === 'artist' ? queryKeys.artist(id) : queryKeys.mix(id)
}
