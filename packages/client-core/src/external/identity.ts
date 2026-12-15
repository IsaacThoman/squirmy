import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { User } from '@squirmy/contracts'
import { ApiError } from '../api/client.js'
import type { ExternalAccount } from './types.js'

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

export function externalIds(userId: string, storage: ExternalStorage) {
  const known = new Map<string, string>()
  const byRemote = new Map<string, string>()
  function keep(key: string, value: string) {
    if (known.size >= 4096) {
      known.clear()
      byRemote.clear()
    }
    known.set(key, value)
  }
  return {
    id(kind: string, remoteId: string): string {
      const lookup = kind + ':' + remoteId
      const previous = byRemote.get(lookup)
      if (previous) return previous
      const key = localId(userId, kind, remoteId)
      storage.set('id.' + key, remoteId)
      keep(key, remoteId)
      byRemote.set(lookup, key)
      return key
    },
    remote(id: string): string {
      const value = known.get(id) ?? storage.get('id.' + id)
      if (value === null) throw new ApiError(404, 'unknown_id', 'Open the item again to refresh it.')
      keep(id, value)
      return value
    },
  }
}
