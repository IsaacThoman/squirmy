import { mixTitle, type SearchFilter, type SearchItem, type Viewer } from '@squirmy/client-core'
import { albumPresentation, albumTypeLabel, ARTIST_BLOCKED_LABEL, artistBlocked, canFetch, explicitBlocked, isArtistBlocked, isPlayable, isTrackBlocked, UNAVAILABLE_LABEL, unavailableLabel } from '@/lib/catalog'
import { downloadedTrack, type DownloadIndex } from '@/lib/offline-downloads'
import { cn } from '@/lib/utils'

export const filterLabels: Record<SearchFilter, string> = { all: 'All', track: 'Songs', album: 'Albums', artist: 'Artists', playlist: 'Playlists', mix: 'Mixes', lyrics: 'Lyrics', credits: 'Credits' }

/** How a result reads in a list: its artwork (round for artists), its name, and "Kind · Artist" under it. */
export function searchItemText(item: SearchItem): { title: string; detail: string } {
  switch (item.type) {
    case 'artist': return { title: item.artist.name, detail: 'Artist' }
    case 'album': return { title: item.album.title, detail: `${albumTypeLabel(item.album.type)} · ${item.album.artistCredit}` }
    case 'track': return { title: item.track.title, detail: `Song · ${item.track.artistCredit}` }
    case 'playlist': return { title: item.playlist.name, detail: `Playlist · ${item.playlist.ownerName}` }
    case 'mix': return { title: mixTitle(item.mix.name), detail: item.mix.description ? `Mix · ${item.mix.description}` : 'Mix' }
  }
}

export const NOT_DOWNLOADED = 'Not downloaded'

export const downloadsPath = (term: string) => term ? `/downloads?${new URLSearchParams({ q: term })}` : '/downloads'

/** Offline, a cached server result only plays if this browser has the right copy. */
export function searchItemReason(item: SearchItem, viewer: Viewer | null | undefined, offline?: DownloadIndex): string | undefined {
  switch (item.type) {
    case 'artist':
      if (item.artist.blocked || isArtistBlocked(item.artist.id, viewer)) return ARTIST_BLOCKED_LABEL
      return !item.artist.inLibrary && !canFetch(viewer) ? UNAVAILABLE_LABEL : undefined
    case 'album':
      if (artistBlocked(item.album, viewer)) return ARTIST_BLOCKED_LABEL
      return albumPresentation(item.album, viewer) === 'dimmed' ? UNAVAILABLE_LABEL : undefined
    case 'track': {
      const { track } = item
      if (!offline) return isPlayable(track, viewer) ? undefined : unavailableLabel(track, viewer)
      if (isTrackBlocked(track, viewer) || explicitBlocked(track, viewer)) return unavailableLabel(track, viewer)
      const saved = downloadedTrack(offline, track.id, track.album?.id)?.track
      if (!saved) return NOT_DOWNLOADED
      return isTrackBlocked(saved, viewer) || explicitBlocked(saved, viewer) ? unavailableLabel(saved, viewer) : undefined
    }
    case 'playlist':
    case 'mix':
      return undefined
  }
}

/** A result row's surface: highlighted when the keyboard or pointer rests on it, faded while it answers an earlier query. */
export const searchRowClass = (active: boolean, stale: boolean) => cn(
  'flex w-full items-center gap-3 rounded-md px-2.5 text-left text-sm outline-none transition-[opacity,background-color]',
  active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
  stale && 'opacity-60',
)
