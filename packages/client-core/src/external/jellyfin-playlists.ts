import { z } from 'zod'
import type { CreatePlaylistRequest, PageQuery, PlaylistDetail, PlaylistSummary } from '@squirmy/contracts'
import { ApiError, type ApiClient, type CallOptions } from '../api/unvalidated.js'
import { setTimer } from '../timers.js'
import { collectionArt } from './helpers.js'
import { localId } from './identity.js'
import { itemResult, jellyfinItem, ticksMs, type JellyfinClient, type JellyfinItem } from './jellyfin-client.js'
import { playlistSlots, sourceMatches, type PlaylistEdit } from './playlist-slots.js'

const created = z.object({ Id: z.string() })
const permission = z.object({ CanEdit: z.boolean() })
const details = z.object({ OpenAccess: z.boolean(), ItemIds: z.array(z.string()).nullish() })

// Jellyfin can return success while its metadata saver still owns playlist.xml. Let that
// save finish before the next edit reads the playlist, without delaying the current UI.
const waitForSave = () => new Promise<void>(resolve => setTimer(resolve, 300))

export function jellyfinPlaylists(client: JellyfinClient) {
  const { id, remote, request, localUserId, emby, account: { userId, username } } = client
  const stale = () => new ApiError(409, 'playlist_changed', 'This playlist changed on ' + client.name + '. Reload it and try again.')
  const path = (playlistId: string) => '/Playlists/' + encodeURIComponent(remote(playlistId))
  const access = new Map<string, { owner: boolean; edit: boolean; isPublic: boolean }>()
  const synthetic = playlistSlots(client, stale)
  const writes = new Map<string, Promise<void>>()

  function hold(playlistId: string, ready: Promise<void>) {
    writes.set(playlistId, ready)
    void ready.then(() => {
      if (writes.get(playlistId) === ready) writes.delete(playlistId)
    })
  }

  // Include the permission and order checks in the queue. Another edit may have moved
  // the rows while we waited. The queue belongs to this client and this playlist only.
  function ordered<Args extends unknown[], Result>(edit: (id: string, ...args: Args) => Promise<Result>) {
    if (emby) return edit
    return (playlistId: string, ...args: Args) => {
      const result = (writes.get(playlistId) ?? Promise.resolve()).then(() => edit(playlistId, ...args))
      hold(playlistId, result.then(waitForSave, waitForSave))
      return result
    }
  }

  function summary(item: JellyfinItem): PlaylistSummary {
    const artwork = client.cover(item.Id, item.ImageTags?.Primary)
    const known = access.get(item.Id)
    const mine = known?.owner ?? (item.CanDelete === true && item.CanManageAccess !== false)
    return {
      id: id('playlist', item.Id), name: item.Name, description: item.Overview ?? null,
      ownerId: mine ? localUserId : id('playlist-owner', item.Id), ownerName: mine ? username : client.name,
      collaboratorRole: !mine && (known?.edit ?? item.CanEditItems) ? 'edit' : null, isPublic: known?.isPublic ?? false,
      trackCount: item.ChildCount ?? 0, durationMs: ticksMs(item.RunTimeTicks), artworks: artwork ? [artwork] : [],
      updatedAt: item.DateLastMediaAdded ?? item.DateCreated ?? new Date(0).toISOString(),
    }
  }

  const playlists = (query: Partial<PageQuery> = {}, searchTerm?: string, opts?: CallOptions) =>
    client.list('Playlist', summary, { fields: 'ChildCount,Overview,DateCreated,DateLastMediaAdded,CanDelete', sortBy: 'DateCreated', sortOrder: 'Descending', searchTerm }, query, opts)

  // CanDelete on a list is unreliable on some Jellyfin versions. Resolve the actual
  // playlist and the current user's item-edit permission before any destructive action.
  async function metadata(playlistId: string, opts?: CallOptions) {
    const item = await client.item(playlistId, opts)
    if (item.Type !== 'Playlist' || item.Id !== remote(playlistId)) throw new ApiError(404, 'not_found', 'Playlist not found.')
    if (emby) return { result: summary(item), ids: undefined }
    const url = path(playlistId)
    const [data, edit] = await Promise.all([
      request(url, details, opts).catch(error => {
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return null
        throw error
      }),
      request(url + '/Users/' + encodeURIComponent(userId), permission, opts).catch(error => {
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return null
        throw error
      }),
    ])
    access.set(item.Id, { owner: !!item.CanDelete && edit?.CanEdit !== false, edit: !!edit?.CanEdit, isPublic: !!data?.OpenAccess })
    return { result: summary(item), ids: data?.ItemIds }
  }

  async function readPlaylist(playlistId: string, opts?: CallOptions, edit?: PlaylistEdit): Promise<{ detail: PlaylistDetail; slots: Map<string, string> }> {
    const identify = synthetic.begin(playlistId)
    const [{ result }, data] = await Promise.all([
      metadata(playlistId, opts),
      request(path(playlistId) + '/Items', itemResult, { ...opts, query: { userId, fields: 'DateCreated,PlayAccess,ProviderIds', enableUserData: true } }),
    ])
    // On Jellyfin 12 the PlaylistItemId can be the song ID, including for duplicates.
    const ids = !emby && data.Items.every(row => !row.PlaylistItemId || row.PlaylistItemId === row.Id)
      ? identify(data.Items.map(row => row.Id), edit) : undefined
    if (!ids) synthetic.forget(playlistId)
    // Emby's move/delete endpoints resolve real slot IDs from the map for this read.
    const occurrences = new Map<string, number>()
    const slots = new Map<string, string>()
    function entryId(row: JellyfinItem) {
      const key = row.PlaylistItemId || (emby ? '' : row.Id)
      const count = occurrences.get(key) ?? 0
      occurrences.set(key, count + 1)
      const itemId = localId(localUserId, 'playlist-entry', JSON.stringify([playlistId, key, count]))
      if (emby && key && count === 0) slots.set(itemId, key)
      return itemId
    }
    const items = data.Items.map((row, index) => ({
      itemId: ids?.[index] ?? entryId(row), track: client.track(row), addedAt: row.DateCreated ?? result.updatedAt,
    }))
    const artworks = result.artworks.length ? result.artworks : collectionArt(items)
    const detail: PlaylistDetail = {
      ...result, items, artworks, trackCount: items.length, durationMs: items.reduce((sum, i) => sum + i.track.durationMs, 0),
    }
    return { detail, slots }
  }

  const playlist = async (playlistId: string, opts?: CallOptions): Promise<PlaylistDetail> => (await readPlaylist(playlistId, opts)).detail

  function requireAccess(result: PlaylistSummary, ownerOnly = false) {
    if (result.ownerId !== localUserId && (ownerOnly || !result.collaboratorRole)) {
      throw new ApiError(403, 'forbidden', 'You can’t edit this ' + client.name + ' playlist.')
    }
  }

  // UpdatePlaylist accepts the ordered IDs. Avoid MoveItem or RemoveItem, which cannot
  // select a specific duplicate on servers that identify entries by song. Refuse to
  // overwrite hidden or concurrently changed rows.
  async function changeOrder(current: PlaylistDetail, items: PlaylistDetail['items'], slots: Map<string, string>, moved?: string) {
    requireAccess(current)
    if (emby) {
      // Emby gives duplicate songs distinct playlist entry IDs. Its move and
      // delete endpoints take those IDs, never the ID of the song itself.
      const entry = (itemId: string) => {
        const key = slots.get(itemId)
        if (!key) throw stale()
        return key
      }
      const url = path(current.id) + '/Items'
      if (moved) {
        const index = items.findIndex(i => i.itemId === moved)
        await request(url + '/' + encodeURIComponent(entry(moved)) + '/Move/' + index, z.unknown(), { method: 'POST' })
      } else {
        const kept = new Set(items.map(item => item.itemId))
        const removed = current.items.filter(item => !kept.has(item.itemId)).map(item => entry(item.itemId))
        await request(url, z.unknown(), { method: 'DELETE', query: { entryIds: removed.join(',') } })
      }
      return playlist(current.id)
    }
    const { ItemIds: ids } = await request(path(current.id), details)
    if (!ids || ids.length !== current.items.length || current.items.some((i, n) => remote(i.track.id) !== ids[n])) throw stale()
    await request(path(current.id), z.unknown(), { method: 'POST', body: { Ids: items.map(i => remote(i.track.id)) } })
    return (await readPlaylist(current.id, undefined, { order: items })).detail
  }

  async function append(playlistId: string, additions: string[]) {
    // Stay below common reverse-proxy request-line limits for large albums.
    for (let i = 0; i < additions.length; i += 80) {
      if (i && !emby) await waitForSave()
      await request(path(playlistId) + '/Items', z.unknown(), {
        method: 'POST', query: { ids: additions.slice(i, i + 80).join(','), userId },
      })
    }
  }

  async function createPlaylist(body: CreatePlaylistRequest, tracks: string[] = []) {
    const ids = tracks.map(remote)
    const { Id } = await request('/Playlists', created, emby ? {
      method: 'POST', query: { userId, mediaType: 'Audio', name: body.name, ids: ids.length ? ids.slice(0, 80).join(',') : undefined },
    } : {
      method: 'POST', body: { UserId: userId, MediaType: 'Audio', Name: body.name, Ids: ids, IsPublic: body.isPublic ?? false },
    })
    const playlistId = id('playlist', Id)
    if (!emby) hold(playlistId, waitForSave())
    if (emby && ids.length > 80) await append(playlistId, ids.slice(80))
    if (emby && body.description) return updatePlaylist(playlistId, { description: body.description })
    return (await metadata(playlistId)).result
  }

  const updatePlaylist: ApiClient['userdata']['updatePlaylist'] = async (playlistId, body) => {
    if (emby) {
      // Emby replaces the item's metadata in full. Keep the original DTO local
      // to this edit so a rename preserves descriptions, tags and artwork.
      const itemId = encodeURIComponent(remote(playlistId))
      const original = await request(client.itemPath(itemId), jellyfinItem.loose(), { query: { fields: 'ShareLevel,CanDelete' } })
      if (original.Type !== 'Playlist' || original.Id !== remote(playlistId)) throw stale()
      requireAccess(summary(original), true)
      const changes = { ...original, Name: body.name ?? original.Name, Overview: body.description === undefined ? original.Overview : body.description }
      await request('/Items/' + itemId, z.unknown(), { method: 'POST', body: changes })
    } else {
      requireAccess((await metadata(playlistId)).result, true)
      await request(path(playlistId), z.unknown(), { method: 'POST', body: { Name: body.name, IsPublic: body.isPublic } })
    }
    const result = (await metadata(playlistId)).result
    if (!emby && body.name !== undefined && result.name !== body.name) throw stale()
    return result
  }

  async function removePlaylistItems(playlistId: string, itemIds: string[]) {
    const { detail: current, slots } = await readPlaylist(playlistId)
    if (!itemIds.length) return current
    const selected = new Set(itemIds)
    const items = current.items.filter(i => !selected.has(i.itemId))
    if (current.items.length - items.length !== selected.size) throw stale()
    return changeOrder(current, items, slots)
  }

  const operations = {
    playlists: (query, opts) => playlists(query, undefined, opts), playlist, createPlaylist, updatePlaylist,
    async deletePlaylist(playlistId) {
      requireAccess((await metadata(playlistId)).result, true)
      await request('/Items/' + encodeURIComponent(remote(playlistId)), z.unknown(), { method: 'DELETE' })
      synthetic.forget(playlistId)
      return { ok: true }
    },
    async addPlaylistItems(playlistId, body) {
      const { result, ids } = await metadata(playlistId)
      requireAccess(result)
      const seen = new Set(ids ?? (body.skipDuplicates ? (await playlist(playlistId)).items.map(i => remote(i.track.id)) : []))
      const additions = body.tracks.flatMap(row => {
        const track = remote(row.trackId)
        if (body.skipDuplicates && seen.has(track)) return []
        seen.add(track)
        return [track]
      })
      await append(playlistId, additions)
      return (await readPlaylist(playlistId, undefined, { added: additions })).detail
    },
    async movePlaylistItem(playlistId, { itemId, toIndex, anchor, expectedSource }) {
      const { detail: current, slots } = await readPlaylist(playlistId)
      const from = current.items.findIndex(i => i.itemId === itemId)
      const item = current.items[from]
      if (!item || !sourceMatches(current.items, from, expectedSource)) throw stale()
      const items = current.items.filter(i => i.itemId !== itemId)
      let index = toIndex
      if (anchor) {
        const at = items.findIndex(i => i.itemId === anchor.itemId)
        if (at === -1) throw stale()
        index = at + Number(anchor.side === 'after')
      }
      items.splice(index, 0, item)
      return changeOrder(current, items, slots, itemId)
    },
    removePlaylistItem: (playlistId, itemId) => removePlaylistItems(playlistId, [itemId]),
    async dedupePlaylist(playlistId) {
      const { detail: current, slots } = await readPlaylist(playlistId)
      const seen = new Set<string>()
      const items = current.items.filter(({ track }) => !seen.has(track.id) && seen.add(track.id))
      const removed = current.items.length - items.length
      return { removed, playlist: removed ? await changeOrder(current, items, slots) : current }
    },
  } satisfies Partial<ApiClient['userdata']>
  return {
    operations: {
      ...operations,
      updatePlaylist: ordered(updatePlaylist),
      deletePlaylist: ordered(operations.deletePlaylist),
      addPlaylistItems: ordered(operations.addPlaylistItems),
      movePlaylistItem: ordered(operations.movePlaylistItem),
      removePlaylistItem: ordered(operations.removePlaylistItem),
      dedupePlaylist: ordered(operations.dedupePlaylist),
    },
    playlists, createPlaylist, removePlaylistItems: ordered(removePlaylistItems),
  }
}
