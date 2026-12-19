import type { AlbumSummary, LibraryItem, LibraryItemsQuery, Page, PlaybackDescriptor, PlaylistDetail } from '@squirmy/contracts'
import type { ApiClient, FetchLike } from '../api/unvalidated.js'

export type ExternalKind = 'subsonic' | 'jellyfin' | 'plex' | 'emby'
export type ExternalLibrary = { id: string; name: string }
export type ExternalAccount = {
  kind: ExternalKind
  username: string
  userId: string
  serverName: string
  serverId?: string
  version: string
  deviceId: string
  libraries?: ExternalLibrary[]
  libraryId?: string
  canDownload: boolean
  extensions?: string[]
}
export type ExternalLogin = {
  baseUrl: string
  username: string
  password: string
  apiKey?: boolean
  deviceId: string
  fetch: FetchLike
  randomUUID: () => string
}
export type ExternalAuth = { account: ExternalAccount; token: string }
export type ExternalOptions = ExternalAuth & {
  baseUrl: string
  fetch: FetchLike
  randomUUID: () => string
  onUnauthorized?: () => void
  /** Local UUID for this account. */
  localUserId: string
  id: (kind: string, remoteId: string) => string
  remote: (id: string) => string
}
export type ExternalPlay = {
  entryId: string
  trackId: string
  durationMs: number
  positionMs: number
  listenedMs: number
  startedAt: number
  state: 'playing' | 'paused' | 'stopped'
}
export type ExternalBackend = {
  /** The server stores favorites and star ratings as one value. */
  ratingFavorites?: boolean
  /** Original attachment, independent of the codecs the player can decode offline. */
  downloadFile?: (trackId: string) => Promise<PlaybackDescriptor>
  /** Apply the selected slots in a single edit, before changing any entry IDs. */
  removePlaylistItems?: (playlistId: string, itemIds: string[]) => Promise<PlaylistDetail>
  /** Retain the selected row so a pin from a later page can appear on page one. */
  rememberPin?: (item: LibraryItem) => void
  /** Most recently played albums first, followed by unplayed albums. */
  libraryAlbums?: (query?: Partial<LibraryItemsQuery>) => Promise<Page<AlbumSummary & { playedAt?: string | null }>>
  catalog: Partial<ApiClient['catalog']>
  userdata: Partial<ApiClient['userdata']>
  streaming: ApiClient['streaming']
  search: ApiClient['search']
  radio?: Partial<ApiClient['radio']>
  check: () => Promise<void>
  logout?: () => Promise<void>
  artwork: (id: string, size: number) => string
  report: (play: ExternalPlay) => Promise<void>
}
