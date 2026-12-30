import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { PlaylistDetail, PlaylistSummary } from '@squirmy/contracts'
import { z } from 'zod'
import { ApiError, type ApiClient, type CallOptions } from '../api/unvalidated.js'
import { localId } from './identity.js'
import { collectionArt, pageOf } from './helpers.js'
import { read, type SubsonicApi, type SubsonicParser } from './subsonic-api.js'
import { durationMs, identifier, list, parseSubsonicSongs, type Metadata, type Song } from './subsonic-metadata.js'
import type { ExternalOptions } from './types.js'

const playlist = z.object({
  id: identifier, name: z.string(), owner: z.string().nullish(), comment: z.string().nullish(),
  public: z.boolean().nullish(), readonly: z.boolean().nullish(), allowedUser: list(z.string()),
  created: z.string().nullish(), changed: z.string().nullish(), songCount: z.number().nullish(),
  duration: z.number().nullish(), coverArt: identifier.nullish().catch(null),
})
const playlistsEnvelope = z.object({ playlist: list(playlist) })
const playlistDetail: SubsonicParser<z.output<typeof playlist> & { entry: Song[] }> = {
  safeParse(raw: unknown) {
    const base = playlist.safeParse(raw)
    if (!base.success) return { success: false }
    const entry = parseSubsonicSongs((raw as Record<string, unknown>).entry)
    return entry === null ? { success: false } : { success: true, data: { ...base.data, entry } }
  },
}

const changed = () => new ApiError(409, 'playlist_changed', 'This playlist changed. Refresh it before editing again.')
const readOnly = () => new ApiError(403, 'forbidden', 'This playlist is read-only.')
const unsupported = () => new ApiError(400, 'unsupported', 'This server cannot organize playlists into folders.')

export function subsonicPlaylists(options: ExternalOptions, { call }: SubsonicApi, meta: Metadata) {
  const { account, id, localUserId, remote } = options
  function summary(p: z.output<typeof playlist>): PlaylistSummary {
    const owner = p.owner || account.username
    const own = owner.toLowerCase() === account.username.toLowerCase() && !p.readonly
    const shared = p.readonly === false || p.allowedUser.includes(account.username)
    const date = Date.parse(p.changed || p.created || '')
    const cover = meta.art(p.coverArt)
    return {
      id: id('playlist', p.id), name: p.name, description: p.comment || null, ownerName: owner,
      ownerId: own ? localUserId : id('owner', owner), isPublic: !!p.public,
      collaboratorRole: !own && !p.readonly && shared ? 'edit' : null,
      trackCount: p.songCount ?? 0, durationMs: durationMs(p), artworks: cover ? [cover] : [],
      updatedAt: new Date(Number.isFinite(date) ? date : 0).toISOString(),
    }
  }

  async function all(options?: CallOptions) {
    const result = await call('getPlaylists', {}, options)
    return read(playlistsEnvelope, result.playlists ?? {}).playlist
      .map(summary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async function detail(playlistId: string, opts?: CallOptions): Promise<PlaylistDetail> {
    const data = await call('getPlaylist', { id: remote(playlistId) }, opts)
    const p = read(playlistDetail, data.playlist)
    const value = summary(p)
    // Subsonic identifies a slot by its index. Bind the index to this particular song
    // order so a later refresh cannot silently remove a different duplicate.
    const revision = bytesToHex(sha256(utf8ToBytes(JSON.stringify([playlistId, p.entry.map(x => x.id)]))))
    const items = p.entry.map((item, index) => ({
      itemId: localId(localUserId, 'playlistItem', revision, String(index)), track: meta.track(item), addedAt: value.updatedAt,
    }))
    if (!value.artworks.length) value.artworks = collectionArt(items)
    return { ...value, trackCount: items.length, items, durationMs: items.reduce((sum, item) => sum + item.track.durationMs, 0) }
  }

  const update: ApiClient['userdata']['updatePlaylist'] = async (playlistId, body) => {
    if (body.folderId) throw unsupported()
    await call('updatePlaylist', {
      playlistId: remote(playlistId), name: body.name, public: body.isPublic,
      comment: body.description === null ? '' : body.description,
    })
    return detail(playlistId)
  }

  async function create(name: string, trackIds?: string[]) {
    const result = await call('createPlaylist', { name, songId: trackIds?.map(remote) })
    return summary(read(playlist, result.playlist))
  }

  function locate(p: PlaylistDetail, itemId: string) {
    const index = p.items.findIndex(item => item.itemId === itemId)
    if (index < 0) throw changed()
    return index
  }

  async function removePlaylistItems(playlistId: string, itemIds: string[]) {
    const current = await detail(playlistId)
    if (!itemIds.length) return current
    const selected = new Set(itemIds)
    const indices = current.items.flatMap((item, index) => selected.has(item.itemId) ? [index] : [])
    if (indices.length !== selected.size) throw changed()
    // All indices must refer to the same revision. A removal changes every slot's local ID.
    await call('updatePlaylist', { playlistId: remote(playlistId), songIndexToRemove: indices.reverse() })
    return detail(playlistId)
  }

  const methods: Partial<ApiClient['userdata']> = {
    playlists: async (query, opts) => pageOf(await all(opts), query),
    playlist: detail,
    async createPlaylist(body) {
      const created = await create(body.name)
      if (body.description || (body.isPublic != null && body.isPublic !== created.isPublic)) {
        return update(created.id, { description: body.description, isPublic: body.isPublic })
      }
      return created
    },
    updatePlaylist: update,
    async deletePlaylist(playlistId) {
      await call('deletePlaylist', { id: remote(playlistId) })
      return { ok: true }
    },
    async addPlaylistItems(playlistId, body) {
      const seen = body.skipDuplicates ? new Set((await detail(playlistId)).items.map(item => item.track.id)) : null
      const additions = body.tracks.flatMap(({ trackId }) => {
        if (seen?.has(trackId)) return []
        seen?.add(trackId)
        return [remote(trackId)]
      })
      if (additions.length) await call('updatePlaylist', { playlistId: remote(playlistId), songIdToAdd: additions })
      return detail(playlistId)
    },
    removePlaylistItem: (playlistId, itemId) => removePlaylistItems(playlistId, [itemId]),
    async movePlaylistItem(playlistId, { itemId, toIndex, anchor }) {
      const current = await detail(playlistId)
      if (current.ownerId !== localUserId) throw readOnly()
      const index = locate(current, itemId)
      if (anchor && anchor.itemId === itemId) return current
      const [moved] = current.items.splice(index, 1)
      const target = anchor ? locate(current, anchor.itemId) + Number(anchor.side === 'after') : toIndex
      current.items.splice(target, 0, moved!)
      // A single overwrite is the protocol's atomic reordering operation.
      await call('createPlaylist', { playlistId: remote(playlistId), songId: current.items.map(item => remote(item.track.id)) })
      return detail(playlistId)
    },
    async dedupePlaylist(playlistId) {
      const current = await detail(playlistId)
      const seen = new Set<string>()
      const duplicates = current.items.flatMap(({ track }, index) => {
        if (seen.has(track.id)) return [index]
        seen.add(track.id)
        return []
      })
      if (duplicates.length) await call('updatePlaylist', { playlistId: remote(playlistId), songIndexToRemove: duplicates.reverse() })
      return { playlist: duplicates.length ? await detail(playlistId) : current, removed: duplicates.length }
    },
  }
  return { all, create, methods, removePlaylistItems }
}
