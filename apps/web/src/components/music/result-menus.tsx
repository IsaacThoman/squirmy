import type { SearchItem } from '@squirmy/client-core'
import type { AlbumSummary, TrackSummary } from '@squirmy/contracts'
import { useQueryClient } from '@tanstack/react-query'
import { AudioWaveform, Ban, ListMusic, MicVocal, Play, Share2, Shuffle, Sparkles } from 'lucide-react'
import { useNavigate } from 'react-router'
import { albumQuery } from '@/api/queries'
import { useApi } from '@/api/services'
import type { MenuEntry } from '@/components/ui/menu'
import { albumMenuEntries } from './album-menu'
import { cachePinEntry, librarySaveEntry } from './library-save-entry'
import { albumPresentation, artistBlocked, canFetch, isArtistBlocked, isPlayable } from '@/lib/catalog'
import { mixPath } from '@/lib/mix-recipe'
import { useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'
import { usePlayCollections } from '@/player/use-play-collections'

/**
 * Menus for an album, an artist or a playlist shown as a row (search results), with what
 * their pages' menus offer that needs no more than the row, the heart's Save to library or
 * Remove from library included: an album's songs are fetched when an entry needs them. Songs
 * use `trackMenuEntries`. Playlists are the viewer's own, so there is nothing to save.
 */
export function useResultMenus() {
  const api = useApi()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const controls = usePlayerControls()
  const library = useLibrary()
  const viewer = useViewer()
  const { playAlbum, playMix, enqueueMix, playPlaylist } = usePlayCollections()

  // The entry waits for the album's songs, and says on itself when they did not load.
  const withTracks = <T,>(album: AlbumSummary, use: (tracks: TrackSummary[]) => T) =>
    queryClient.fetchQuery(albumQuery(api, album.id)).then(detail => use(detail.discs.flatMap(disc => disc.tracks)))
  // Nothing that plays: nothing is queued, and the entry closes without saying it was.
  const enqueue = (album: AlbumSummary, placement: 'next' | 'last') => withTracks(album, tracks => {
    const playable = tracks.filter(track => isPlayable(track, viewer))
    if (!playable.length) return false
    return controls.enqueue(playable, placement)
  })

  return (item: Exclude<SearchItem, { type: 'track' }>): MenuEntry[] => {
    if (item.type === 'artist') {
      const { artist } = item
      const blocked = Boolean(artist.blocked) || isArtistBlocked(artist.id, viewer)
      const playable = !blocked && (artist.inLibrary || canFetch(viewer))
      const save = artist.liked === undefined ? [] : [librarySaveEntry({ liked: artist.liked }, () => library.setSaved({ type: 'artist', id: artist.id, title: artist.name }, !artist.liked))]
      return [
        { label: 'Similar songs', icon: <AudioWaveform />, disabled: !playable, onSelect: () => navigate(`/similar/artist/${artist.id}`) },
        ...save,
        ...(save.length ? [{ kind: 'separator' as const }] : []),
        { label: 'Go to artist', icon: <MicVocal />, onSelect: () => navigate(`/artist/${artist.id}`) },
        ...(library.canBlock ? [{
          label: blocked ? 'Unblock artist' : 'Block artist',
          icon: <Ban />,
          onSelect: () => library.setArtistBlocked({ id: artist.id, name: artist.name }, !blocked),
          done: blocked ? 'Artist unblocked' : 'Artist blocked',
        }] : []),
      ]
    }
    if (item.type === 'playlist') {
      const { playlist } = item
      const cachePinned = library.isCachePinned('playlist', playlist.id)
      return [
        { label: 'Play', icon: <Play />, disabled: playlist.trackCount === 0, onSelect: () => void playPlaylist(playlist) },
        ...(library.cachePinsEnabled ? [cachePinEntry(cachePinned, () => library.setCachePinned({ type: 'playlist', id: playlist.id, title: playlist.name }, !cachePinned))] : []),
        ...(library.sharingEnabled ? [{ label: 'Share…', icon: <Share2 />, onSelect: () => library.share({ kind: 'playlist', id: playlist.id, title: playlist.name }) }] : []),
        { kind: 'separator' },
        { label: 'Go to playlist', icon: <ListMusic />, onSelect: () => navigate(`/playlist/${playlist.id}`) },
      ]
    }
    if (item.type === 'mix') {
      const { mix } = item
      return [
        { label: 'Play', icon: <Play />, onSelect: () => void playMix(mix) },
        { label: 'Shuffle', icon: <Shuffle />, onSelect: () => void playMix(mix, { shuffle: true }) },
        { label: 'Play next', onSelect: () => enqueueMix(mix, 'next') },
        { label: 'Add to queue', onSelect: () => enqueueMix(mix, 'last') },
        { kind: 'separator' },
        { label: 'Open mix', icon: <Sparkles />, onSelect: () => navigate(mixPath(mix)) },
      ]
    }
    const { album } = item
    const plays = albumPresentation(album, viewer) === 'normal'
    const wanted = library.isWanted(album.id)
    const want = () => library.setWanted({ type: 'album', album }, !wanted)
    const cachePinned = library.isCachePinned('album', album.id)
    // The album's own menu, as on its page and its cards, with the saved state the search answer carries.
    return albumMenuEntries({
      artists: album.artists,
      playable: plays,
      onPlay: () => void playAlbum(album),
      onShuffle: () => void playAlbum(album, { shuffle: true }),
      onSimilarSongs: () => void navigate(`/similar/album/${album.id}`),
      onEnqueue: placement => enqueue(album, placement),
      playlists: library.playlists,
      onAddToPlaylist: playlist => withTracks(album, tracks => {
        if (playlist) return library.addToPlaylist(playlist, tracks)
        library.newPlaylist(tracks)
        return false
      }),
      liked: album.liked,
      onToggleSaved: () => library.setSaved({ type: 'album', id: album.id, title: album.title }, !album.liked),
      cachePin: library.cachePinsEnabled && (plays || cachePinned)
        ? { pinned: cachePinned, onToggle: () => library.setCachePinned({ type: 'album', id: album.id, title: album.title }, !cachePinned) }
        : undefined,
      // The Wantlist is for music that does not play, while the server has it on.
      want: library.wantlistEnabled && !plays && !artistBlocked(album, viewer) ? { wanted, onToggle: want } : undefined,
      onGoToArtist: artist => navigate(`/artist/${artist.id}`),
      blockedArtistIds: viewer?.blockedArtistIds,
      onToggleBlockArtist: library.canBlock ? (artist, blocked) => library.setArtistBlocked(artist, blocked) : undefined,
      onShare: library.sharingEnabled ? () => library.share({ kind: 'album', id: album.id, title: album.title }) : undefined,
    })
  }
}
