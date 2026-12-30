import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { MovePlaylistItemRequest, PlaylistDetail } from '@squirmy/contracts'
import { localId } from './identity.js'
import type { ExternalOptions } from './types.js'

type Items = PlaylistDetail['items']
export type PlaylistEdit = { order: Items } | { added: string[] }

function revision(playlistId: string, songs: string[]) {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([playlistId, songs]))))
}

/** For servers that identify songs but not individual occurrences. Only a confirmed
 * local edit tells us which copies survived and where each went. */
export function playlistSlots({ localUserId, remote }: ExternalOptions, stale: () => Error) {
  const recent = new Map<string, { revision: string; ids: string[] }>()
  let retained = 0
  let generation = 0

  function forget(playlistId: string, retire = true) {
    const previous = recent.get(playlistId)
    if (previous) {
      retained -= previous.ids.length
      recent.delete(playlistId)
      if (retire) generation++
    }
  }

  function begin(playlistId: string) {
    const before = recent.get(playlistId)?.ids
    return (songs: string[], edit?: PlaylistEdit) => read(playlistId, songs, edit, before)
  }

  function read(playlistId: string, songs: string[], edit: PlaylistEdit | undefined, before: string[] | undefined) {
    const previous = recent.get(playlistId)
    const key = revision(playlistId, songs)
    // A cancelled refresh can still finish after a save. Don't let it reset the confirmed IDs.
    if (!edit && previous && previous.ids !== before && previous.revision !== key) throw stale()
    forget(playlistId, previous?.revision !== key)
    let ids: string[]
    if (edit && 'order' in edit && edit.order.length === songs.length
      && edit.order.every((item, index) => remote(item.track.id) === songs[index])) {
      // Check the edit first. Moving one copy past another can leave the song order unchanged.
      ids = edit.order.map(item => item.itemId)
    } else if (previous?.revision === key) {
      ids = previous.ids
    } else {
      // An outside change can even return to the original order. Never recycle an old
      // slot for a different copy, including when a removed song is appended again.
      const seed = generation ? localId(key, String(generation)) : key
      const count = previous?.ids.length ?? 0
      const appended = previous && edit && 'added' in edit && count + edit.added.length === songs.length
        && edit.added.every((id, i) => songs[count + i] === id) && revision(playlistId, songs.slice(0, count)) === previous.revision
      ids = songs.map((_, i) => appended && i < count ? previous.ids[i]! : localId(localUserId, 'playlistItem', seed, String(i)))
    }

    // Keep only IDs and a fingerprint per list. A single oversized list can occupy the cache alone.
    while (recent.size && (recent.size >= 16 || retained + ids.length > 32768)) forget(recent.keys().next().value!)
    recent.set(playlistId, { revision: key, ids })
    retained += ids.length
    return ids
  }

  return { begin, forget }
}

export function sourceMatches(items: Items, index: number, expected: MovePlaylistItemRequest['expectedSource']) {
  return !expected || (items[index - 1]?.itemId === expected.previousId && items[index + 1]?.itemId === expected.nextId)
}
