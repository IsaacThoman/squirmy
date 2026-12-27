import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { User } from '@squirmy/contracts'
import { ApiError } from '../api/unvalidated.js'
import type { ExternalAccount } from './types.js'

const ID_CACHE_LIMIT = 32768

/** Values stored by the platform, scoped to this account and retained alongside its queue. */
export type ExternalStorage = {
  get(key: string): string | null
  set(key: string, value: string): void
}

/** Application-defined UUIDv8. The full opaque server ID stays on the device. */
export function localId(...parts: string[]) {
  const bytes = sha256(utf8ToBytes(JSON.stringify(parts))).subarray(0, 16)
  bytes[6] = (bytes[6]! & 15) | 128
  bytes[8] = (bytes[8]! & 63) | 128
  const hex = bytesToHex(bytes)
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export function externalUser(baseUrl: string, account: ExternalAccount): User {
  return {
    id: localId(baseUrl, account.kind, account.serverId ?? '', account.userId, account.libraryId ?? ''),
    username: account.username, displayName: null, role: 'member', canUpload: false, canAcquire: false,
    createdAt: new Date(0).toISOString(), disabled: false, explicitRestricted: false, allowsExplicit: true, blockedArtistIds: [],
  }
}

function lruSet(map: Map<string, string>, key: string, value: string, limit: number) {
  if (map.has(key)) {
    map.delete(key)
  } else if (map.size >= limit) {
    map.delete(map.keys().next().value!)
  }
  map.set(key, value)
}

export function externalIds(userId: string, storage: ExternalStorage, cacheLimit = ID_CACHE_LIMIT) {
  const limit = Math.max(1, cacheLimit)
  const known = new Map<string, string>()
  const byRemote = new Map<string, string>()

  return {
    id(kind: string, remoteId: string): string {
      const lookup = kind + ':' + remoteId
      const previous = byRemote.get(lookup)
      if (previous !== undefined) {
        lruSet(byRemote, lookup, previous, limit)
        lruSet(known, previous, remoteId, limit)
        return previous
      }
      const key = localId(userId, kind, remoteId)
      const storageKey = 'id.' + key
      if (known.get(key) !== remoteId && storage.get(storageKey) !== remoteId) {
        storage.set(storageKey, remoteId)
      }
      lruSet(known, key, remoteId, limit)
      lruSet(byRemote, lookup, key, limit)
      return key
    },
    remote(id: string): string {
      const cached = known.get(id)
      if (cached !== undefined) {
        lruSet(known, id, cached, limit)
        return cached
      }
      const value = storage.get('id.' + id)
      if (value === null) throw new ApiError(404, 'unknown_id', 'Open the item again to refresh it.')
      lruSet(known, id, value, limit)
      return value
    },
  }
}
