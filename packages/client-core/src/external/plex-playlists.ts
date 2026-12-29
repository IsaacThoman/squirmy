import type { CreatePlaylistRequest, PageQuery, PlaylistDetail, PlaylistSummary } from '@squirmy/contracts'
import { ApiError, type ApiClient, type CallOptions } from '../api/unvalidated.js'
import { collectionArt } from './helpers.js'
import { localId } from './identity.js'
import type { PlexApi } from './plex-api.js'
import { plexDate, ratingKey, type PlexItem, type PlexMetadata } from './plex-metadata.js'
import { missing, type PlexPages } from './plex-pages.js'
import type { ExternalOptions } from './types.js'

const stale = () => new ApiError(409, 'playlist_changed', 'This playlist changed on Plex. Refresh it and try again.')
const forbidden = () => new ApiError(403, 'forbidden', 'This Plex playlist is read-only.')

export function plexPlaylists(options: ExternalOptions, { call }: PlexApi, pages: PlexPages, meta: PlexMetadata) {
  const { id, localUserId, remote, account } = options
  const path = (playlistId: string) => '/playlists/' + encodeURIComponent(remote(playlistId))

  function summary(row: PlexItem): PlaylistSummary {
    const cover = meta.cover(row.thumb) ?? meta.cover(row.composite)
    return {
      id: id('playlist', ratingKey(row)), name: row.title ?? 'Playlist', description: row.summary || null,
      ownerId: row.smart ? id('playlist-owner', 'smart') : localUserId, ownerName: row.smart ? 'Plex' : account.username,
      collaboratorRole: null, isPublic: false, trackCount: row.leafCount ?? 0, durationMs: row.duration ?? 0,
      artworks: cover ? [cover] : [], updatedAt: plexDate(row.updatedAt ?? row.addedAt),
    }
  }

  const playlists = (query: Partial<PageQuery> = {}, title?: string, opts?: CallOptions) =>
    pages.page('/playlists', { playlistType: 'audio', title, sort: 'updatedAt:desc' }, summary, query, opts)

  async function metadata(playlistId: string, editing = false, opts?: CallOptions) {
    const row = await pages.item(path(playlistId), 'playlist', opts)
    if (row.playlistType !== 'audio' || ratingKey(row) !== remote(playlistId)) throw missing()
    // PUT /items replaces a smart playlist's selection rules instead of adding songs.
    if (editing && row.smart !== false) throw forbidden()
    return summary(row)
  }

  async function read(playlistId: string, editing = false, opts?: CallOptions) {
    const [result, rows] = await Promise.all([metadata(playlistId, editing, opts), pages.all(path(playlistId) + '/items', {}, opts)])
    const slots = new Map<string, string>()
    const items = rows.map((row, index) => {
      // The Plex entry ID is stable across moves, including in lists containing duplicates.
      const key = row.playlistItemID || row.playlistItemId
      const itemId = localId(localUserId, 'playlist-entry', playlistId, key || 'position:' + index, ratingKey(row))
      if (key) slots.set(itemId, key)
      return { itemId, track: meta.track(row), addedAt: plexDate(row.addedAt ?? 0) }
    })
    const detail: PlaylistDetail = {
      ...result, items, trackCount: items.length, durationMs: items.reduce((sum, item) => sum + item.track.durationMs, 0),
      artworks: result.artworks.length ? result.artworks : collectionArt(items),
    }
    function slot(itemId: string) {
      const key = slots.get(itemId)
      if (!key) throw stale()
      return encodeURIComponent(key)
    }
    async function remove(itemIds: string[]) {
      // Plex has no multi-delete endpoint. Validate the whole selection before removing anything.
      const keys = [...new Set(itemIds)].map(slot)
      for (const key of keys) await call(path(playlistId) + '/items/' + key, {}, { method: 'DELETE' })
      return keys.length ? playlist(playlistId) : detail
    }
    return { detail, slot, remove }
  }

  async function playlist(playlistId: string, opts?: CallOptions): Promise<PlaylistDetail> {
    return (await read(playlistId, false, opts)).detail
  }
  async function removePlaylistItems(playlistId: string, itemIds: string[]) {
    return (await read(playlistId, true)).remove(itemIds)
  }

  const uri = (keys: string[]) => keys.length
    ? 'server://' + account.serverId + '/com.plexapp.plugins.library/library/metadata/' + keys.map(encodeURIComponent).join(',')
    : ''
  async function createPlaylist(body: CreatePlaylistRequest, tracks: string[] = []) {
    // Plex requires the uri parameter even for an empty playlist.
    const response = await call('/playlists', { type: 'audio', smart: 0, title: body.name, uri: uri(tracks.map(remote)) }, { method: 'POST' })
    const row = response.Metadata?.[0]
    if (!row) throw new ApiError(502, 'invalid_response', 'Plex did not return the new playlist.')
    const created = summary(row)
    if (body.description) return updatePlaylist(created.id, { description: body.description })
    return created
  }
  const updatePlaylist: ApiClient['userdata']['updatePlaylist'] = async (playlistId, body) => {
    await metadata(playlistId, true)
    await call(path(playlistId), { title: body.name, summary: body.description === null ? '' : body.description }, { method: 'PUT' })
    return metadata(playlistId)
  }

  const operations: Partial<ApiClient['userdata']> = {
    playlists: (query, opts) => playlists(query, undefined, opts), playlist, createPlaylist, updatePlaylist,
    async deletePlaylist(playlistId) {
      await metadata(playlistId, true)
      await call(path(playlistId), {}, { method: 'DELETE' })
      return { ok: true }
    },
    async addPlaylistItems(playlistId, body) {
      await metadata(playlistId, true)
      const seen = body.skipDuplicates ? new Set((await pages.all(path(playlistId) + '/items')).map(ratingKey)) : null
      const keys = body.tracks.flatMap(({ trackId }) => {
        const key = remote(trackId)
        if (seen?.has(key)) return []
        seen?.add(key)
        return [key]
      })
      for (let i = 0; i < keys.length; i += 100) {
        await call(path(playlistId) + '/items', { uri: uri(keys.slice(i, i + 100)) }, { method: 'PUT' })
      }
      return playlist(playlistId)
    },
    async movePlaylistItem(playlistId, { itemId, toIndex, anchor }) {
      const { detail, slot } = await read(playlistId, true)
      const key = slot(itemId)
      const rest = detail.items.filter(item => item.itemId !== itemId)
      let index = Math.min(toIndex, rest.length)
      if (anchor) {
        const position = rest.findIndex(item => item.itemId === anchor.itemId)
        if (position === -1) throw stale()
        index = position + Number(anchor.side === 'after')
      }
      const after = index ? slot(rest[index - 1]!.itemId) : undefined
      await call(path(playlistId) + '/items/' + key + '/move', { after }, { method: 'PUT' })
      return playlist(playlistId)
    },
    removePlaylistItem: (playlistId, itemId) => removePlaylistItems(playlistId, [itemId]),
    async dedupePlaylist(playlistId) {
      const { detail, remove } = await read(playlistId, true)
      const seen = new Set<string>()
      const duplicates = detail.items.filter(({ track }) => {
        if (seen.has(track.id)) return true
        seen.add(track.id)
        return false
      })
      return { removed: duplicates.length, playlist: await remove(duplicates.map(item => item.itemId)) }
    },
  }
  return { playlists, operations, createPlaylist, removePlaylistItems }
}
