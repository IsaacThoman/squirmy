import { ApiError } from '../api/unvalidated.js'
import { localId } from './identity.js'
import { plexApi } from './plex-api.js'
import { createPlexCatalog } from './plex-catalog.js'
import { plexMedia } from './plex-media.js'
import type { ExternalAuth, ExternalBackend, ExternalLogin, ExternalOptions } from './types.js'

type LinkedUser = { serverId: string; userId: string; username: string; owned: boolean; canDownload?: boolean }

export async function loginPlex(input: Pick<ExternalLogin, 'baseUrl' | 'password' | 'fetch' | 'deviceId'>, linked?: LinkedUser): Promise<ExternalAuth> {
  const token = input.password.trim()
  const api = plexApi({ ...input, token })
  const info = await api.call('/')
  if (!info.machineIdentifier || linked && info.machineIdentifier !== linked.serverId) {
    throw new ApiError(400, 'wrong_server', 'Check the Plex Media Server address and try again.')
  }
  const sections = await api.call('/library/sections')
  const libraries = (sections.Directory ?? []).flatMap(row =>
    row.type === 'artist' && row.key && row.title ? [{ id: row.key, name: row.title }] : [])
  if (!libraries.length) throw new ApiError(404, 'no_music', 'This Plex account has no music libraries.')
  const username = linked?.username || info.userName || (token ? 'Plex' : 'Local user')
  // A shared server may omit the current account. Never assume the owner is the caller.
  const userId = linked?.userId || info.userId || localId('plex', info.machineIdentifier, token)
  // Unclaimed local servers have no cloud sync entitlement even for their local owner.
  // Never infer a shared user's download permission from the server's deletion setting.
  const localOwner = !token && info.myPlexSigninState === 'none' && info.allowMediaDeletion === true
  const canDownload = linked?.owned || (linked?.canDownload ?? (info.allowSync === true || localOwner))
  return {
    token: 'plex:' + token,
    account: {
      kind: 'plex', username, userId, serverName: info.friendlyName || 'Plex', serverId: info.machineIdentifier,
      version: info.version ?? '', deviceId: input.deviceId, libraries, libraryId: libraries.length === 1 ? libraries[0]?.id : undefined, canDownload,
    },
  }
}

export function createPlex(options: ExternalOptions): ExternalBackend {
  const { account, remote } = options
  const api = plexApi({ ...options, token: options.token.slice(5), deviceId: account.deviceId })
  const catalog = createPlexCatalog(options, api)
  const media = plexMedia(options, api)
  return {
    ...catalog, ratingFavorites: true, catalog: { ...catalog.catalog, lyrics: media.lyrics },
    streaming: media.streaming, downloadFile: media.downloadFile, report: media.report,
    async check() {
      const server = await api.call('/')
      if (server.machineIdentifier !== account.serverId) throw new ApiError(409, 'wrong_server', 'A different Plex server is at this address.')
    },
    artwork(id, size) {
      const path = remote(id)
      if (!/^\/(library|playlists)\//.test(path)) throw new ApiError(404, 'not_found', 'No Plex cover is available.')
      return api.url('/photo/:/transcode', { width: size, height: size, minSize: 1, url: path })
    },
  }
}
