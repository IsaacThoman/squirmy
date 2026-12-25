import { searchContext, type SearchItem } from '@squirmy/client-core'
import { useNavigate } from 'react-router'
import { useCurrentUser } from '@/auth/session'
import { downloadsPath, NOT_DOWNLOADED, searchItemReason } from '@/components/music/search-row'
import { mixPath } from '@/lib/mix-recipe'
import { downloadedTrack } from '@/lib/offline-downloads'
import { useRecentSearches } from '@/lib/recent-searches'
import { useDownloadIndex, useOffline, useOfflineDownloads } from '@/offline/context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'

/** Field, row and quick search all act on the same result, even across a network change. */
export function useSearchChoice(term: string, source: 'page' | 'dialog') {
  const navigate = useNavigate()
  const viewer = useViewer()
  const recents = useRecentSearches(useCurrentUser().id)
  const controls = usePlayerControls()
  const offline = useOffline()
  const downloads = useOfflineDownloads()
  const index = useDownloadIndex()
  const canSearchDownloads = Boolean(downloads && !downloads.error)
  const reasonFor = (item: SearchItem) => searchItemReason(item, viewer, offline ? index : undefined)
  const choose = (item: SearchItem) => {
    const reason = reasonFor(item)
    if (offline && item.type === 'track' && reason) {
      // Never silently substitute the next result or add an unplayed song to Recently viewed.
      controls.tell({ message: reason === NOT_DOWNLOADED ? `Not downloaded · ${item.track.title}` : reason, tone: 'info' })
      if (reason === NOT_DOWNLOADED && canSearchDownloads) void navigate(downloadsPath(term || item.track.title))
      return
    }
    recents.add(item)
    switch (item.type) {
      case 'artist': return void navigate(`/artist/${item.artist.id}`)
      case 'album': return void navigate(`/album/${item.album.id}`)
      case 'playlist': return void navigate(`/playlist/${item.playlist.id}`)
      case 'mix': return void navigate(mixPath(item.mix))
      case 'track': {
        // A cached on-demand result would wait for the server to prepare a song we already have.
        if (!reason) {
          const local = offline ? downloadedTrack(index, item.track.id, item.track.album?.id) : undefined
          return controls.playTracks([local?.track ?? item.track], 0, searchContext(term))
        }
        if (item.track.album) return void navigate(`/album/${item.track.album.id}`)
        if (source === 'dialog') void navigate(`/search?q=${encodeURIComponent(item.track.title)}`)
      }
    }
  }
  return { choose, reasonFor, recents, offline, canSearchDownloads }
}
