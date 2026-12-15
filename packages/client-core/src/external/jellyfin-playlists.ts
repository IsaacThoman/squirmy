import { z } from 'zod'
import type { CreatePlaylistRequest, PageQuery, PlaylistDetail, PlaylistSummary } from '@squirmy/contracts'
import { ApiError, type ApiClient, type CallOptions } from '../api/client.js'
import { collectionArt } from './helpers.js'
import { itemResult, ticksMs, type JellyfinClient, type JellyfinItem } from './jellyfin-client.js'

const created = z.object({ Id: z.string() })
const permission = z.object({ CanEdit: z.boolean() })
const details = z.object({ OpenAccess: z.boolean(), ItemIds: z.array(z.string()).nullish() })
const stale = () => new ApiError(409, 'playlist_changed', 'This playlist changed on Jellyfin. Reload it and try again.')

export function jellyfinPlaylists(client: JellyfinClient) {
  const { id, remote, request, localUserId, account: { userId, username } } = client
  const path = (playlistId: string) => '/Playlists/' + encodeURIComponent(remote(playlistId))
  const access = new Map<string, { owner: boolean; edit: boolean; isPublic: boolean }>()

  function summary(item: JellyfinItem): PlaylistSummary {
    const artwork = client.cover(item.Id, item.ImageTags?.Primary)
    const known = access.get(item.Id)
    const mine = known?.owner ?? item.CanDelete === true
    return {
      id: id('playlist', item.Id), name: item.Name, description: item.Overview ?? null,
      ownerId: mine ? localUserId : id('playlist-owner', item.Id), ownerName: mine ? username : 'Jellyfin',
      collaboratorRole: !mine && known?.edit ? 'edit' : null, isPublic: known?.isPublic ?? false,
      trackCount: item.ChildCount ?? 0, durationMs: ticksMs(item.RunTimeTicks), artworks: artwork ? [artwork] : [],
      updatedAt: item.DateLastMediaAdded ?? item.DateCreated ?? new Date(0).toISOString(),
    }
  }

  const playlists = (query: Partial<PageQuery> = {}, searchTerm?: string, opts?: CallOptions) =>
    client.list('Playlist', summary, { fields: 'ChildCount,Overview,DateCreated,DateLastMediaAdded,CanDelete', sortBy: 'DateCreated', sortOrder: 'Descending', searchTerm }, query, opts)

  // CanDelete on a list is unreliable on some Jellyfin versions. Resolve the actual
  // playlist and the current user's item-edit permission before any destructive action.
  async function metadata(playlistId: string) {
    const item = await client.item(playlistId)
    if (item.Type !== 'Playlist') throw new ApiError(404, 'not_found', 'Playlist not found.')
    const url = path(playlistId)
    const [data, edit] = await Promise.all([
      request(url, details).catch(error => {
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return null
        throw error
      }),
      request(url + '/Users/' + encodeURIComponent(userId), permission).catch(error => {
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return null
        throw error
      }),
    ])
    access.set(item.Id, { owner: !!item.CanDelete && edit?.CanEdit !== false, edit: !!edit?.CanEdit, isPublic: !!data?.OpenAccess })
    return { result: summary(item), ids: data?.ItemIds }
  }

  const playlist = async (playlistId: string): Promise<PlaylistDetail> => {
    const [{ result }, data] = await Promise.all([
      metadata(playlistId),
      request(path(playlistId) + '/Items', itemResult, { query: { userId, fields: 'DateCreated,PlayAccess,ProviderIds', enableUserData: true } }),
    ])
    // On Jellyfin 12 the PlaylistItemId can be the song ID, including for duplicates.
    const occurrences = new Map<string, number>()
    const items = data.Items.map(row => {
      const key = row.PlaylistItemId || row.Id
      const count = occurrences.get(key) ?? 0
      occurrences.set(key, count + 1)
      return { itemId: id('playlist-entry', JSON.stringify([playlistId, key, count])), track: client.track(row), addedAt: row.DateCreated ?? result.updatedAt }
    })
    const artworks = result.artworks.length ? result.artworks : collectionArt(items)
    return { ...result, items, artworks, trackCount: items.length, durationMs: items.reduce((sum, i) => sum + i.track.durationMs, 0) }
  }

  function requireAccess(result: PlaylistSummary, ownerOnly = false) {
    if (result.ownerId !== localUserId && (ownerOnly || !result.collaboratorRole)) {
      throw new ApiError(403, 'forbidden', 'You can’t edit this Jellyfin playlist.')
    }
  }

  // UpdatePlaylist accepts the ordered IDs. Avoid MoveItem or RemoveItem, which cannot
  // select a specific duplicate on servers that identify entries by song. Refuse to
  // overwrite hidden or concurrently changed rows.
  async function changeOrder(current: PlaylistDetail, items: PlaylistDetail['items']) {
    requireAccess(current)
    const { ItemIds: ids } = await request(path(current.id), details)
    if (!ids || ids.length !== current.items.length || current.items.some((i, n) => remote(i.track.id) !== ids[n])) throw stale()
    await request(path(current.id), z.unknown(), { method: 'POST', body: { Ids: items.map(i => remote(i.track.id)) } })
    return playlist(current.id)
  }

  async function createPlaylist(body: CreatePlaylistRequest, tracks: string[] = []) {
    const { Id } = await request('/Playlists', created, {
      method: 'POST', body: { UserId: userId, MediaType: 'Audio', Name: body.name, Ids: tracks.map(remote), IsPublic: body.isPublic ?? false },
    })
    return (await metadata(id('playlist', Id))).result
  }

  async function removePlaylistItems(playlistId: string, itemIds: string[]) {
    const current = await playlist(playlistId)
    if (!itemIds.length) return current
    const selected = new Set(itemIds)
    const items = current.items.filter(i => !selected.has(i.itemId))
    if (current.items.length - items.length !== selected.size) throw stale()
    return changeOrder(current, items)
  }

  const operations: Partial<ApiClient['userdata']> = {
    playlists, playlist, createPlaylist,
    async updatePlaylist(playlistId, body) {
      requireAccess((await metadata(playlistId)).result, true)
      await request(path(playlistId), z.unknown(), { method: 'POST', body: { Name: body.name, IsPublic: body.isPublic } })
      return (await metadata(playlistId)).result
    },
    async deletePlaylist(playlistId) {
      requireAccess((await metadata(playlistId)).result, true)
      await request('/Items/' + encodeURIComponent(remote(playlistId)), z.unknown(), { method: 'DELETE' })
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
      // Stay below common reverse-proxy request-line limits for large albums.
      for (let i = 0; i < additions.length; i += 80) {
        await request(path(playlistId) + '/Items', z.unknown(), {
          method: 'POST', query: { ids: additions.slice(i, i + 80).join(','), userId },
        })
      }
      return playlist(playlistId)
    },
    async movePlaylistItem(playlistId, { itemId, toIndex, anchor }) {
      const current = await playlist(playlistId)
      const item = current.items.find(i => i.itemId === itemId)
      if (!item) throw stale()
      const items = current.items.filter(i => i.itemId !== itemId)
      let index = toIndex
      if (anchor) {
        const at = items.findIndex(i => i.itemId === anchor.itemId)
        if (at === -1) throw stale()
        index = at + Number(anchor.side === 'after')
      }
      items.splice(index, 0, item)
      return changeOrder(current, items)
    },
    removePlaylistItem: (playlistId, itemId) => removePlaylistItems(playlistId, [itemId]),
    async dedupePlaylist(playlistId) {
      const current = await playlist(playlistId)
      const seen = new Set<string>()
      const items = current.items.filter(({ track }) => !seen.has(track.id) && seen.add(track.id))
      const removed = current.items.length - items.length
      return { removed, playlist: removed ? await changeOrder(current, items) : current }
    },
  }
  return { operations, playlists, createPlaylist, removePlaylistItems }
}
