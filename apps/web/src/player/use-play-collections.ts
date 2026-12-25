import { albumNeedsPreparing } from '@squirmy/client-core'
import type { AlbumSummary, MixSummary, PlaybackContext, PlaylistSummary, TrackSummary } from '@squirmy/contracts'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import { errorMessage } from '@/api/errors'
import { albumQuery, loadItems, mixDetailQuery, playlistQuery, useUserSettings, type PagedResult } from '@/api/queries'
import { useApi } from '@/api/services'
import { useEngine } from './engine/engine-context'
import { useViewer } from './on-demand-context'
import { usePlayerControls, type PlayOptions, type StatusMessage } from './player-context'

/** Play could not load the rest of a long list, and played the songs it had, as the iOS app says. */
export const incompleteList: StatusMessage = { message: 'Couldn’t load the whole list', detail: 'Playing the songs loaded so far.', tone: 'error' }

/**
 * Play buttons on cards and sidebar rows: the album, playlist or mix is fetched (or read from the
 * cache) first. One that does not load says so on the player's status line, as any command to
 * play does.
 */
export function usePlayCollections() {
  const api = useApi()
  const queryClient = useQueryClient()
  const controls = usePlayerControls()
  const viewer = useViewer()
  const settings = useUserSettings().data
  const engine = useEngine()
  const atmosCapable = (engine?.playbackQuery().codecs?.split(',').map(codec => codec.trim().toLowerCase()) ?? []).includes('eac3')
  const play = async <T,>(
    name: string,
    query: { queryKey: QueryKey; queryFn: () => Promise<T> },
    tracks: (data: T) => TrackSummary[],
    context: (data: T) => PlaybackContext,
    options?: PlayOptions | ((data: T) => PlayOptions),
  ) => {
    const signal = controls.beginPlay?.()
    try {
      const data = await queryClient.fetchQuery(query)
      if (signal?.aborted) return
      const resolved = typeof options === 'function' ? options(data) : options
      controls.playTracks(tracks(data), 0, context(data), { ...resolved, collection: true })
    } catch (error) {
      if (signal?.aborted) return
      controls.tell({ message: `Couldn’t play “${name}”`, detail: errorMessage(error), tone: 'error' })
    }
  }
  return {
    /**
     * Plays a list loaded page by page (Liked Songs, the library's songs) once up to `limit` of
     * it is loaded. When a page fails it plays what was loaded and says so on the status line.
     */
    playLoaded: async (list: PagedResult<TrackSummary>, limit: number, play: (tracks: TrackSummary[]) => void) => {
      const signal = controls.beginPlay?.()
      const { items, complete } = await loadItems(list, limit, signal)
      if (signal?.aborted) return
      play(items)
      if (!complete) controls.tell(incompleteList)
    },
    playAlbum: (album: AlbumSummary, options?: PlayOptions) => play(
      album.title,
      albumQuery(api, album.id),
      detail => detail.discs.flatMap(disc => disc.tracks),
      detail => ({ type: 'album', id: detail.id, title: detail.title }),
      detail => ({
        prepare: albumNeedsPreparing(detail, viewer, { audioFormats: settings?.audioFormats, atmosCapable }),
        ...options,
      }),
    ),
    playPlaylist: (playlist: PlaylistSummary) => play(playlist.name, playlistQuery(api, playlist.id), detail => detail.items.map(item => item.track), detail => ({ type: 'playlist', id: detail.id, title: detail.name })),
    playMix: (mix: MixSummary, options?: PlayOptions) => play(mix.name, mixDetailQuery(api, mix), detail => detail.tracks, detail => ({ type: 'mix', id: detail.id, title: detail.name }), options),
    /** Adds a mix's songs after the current one or at the end of the queue. */
    enqueueMix: async (mix: MixSummary, placement: 'next' | 'last') => {
      try {
        return controls.enqueue((await queryClient.fetchQuery(mixDetailQuery(api, mix))).tracks, placement)
      } catch (error) {
        controls.tell({ message: `Couldn’t add “${mix.name}”`, detail: errorMessage(error), tone: 'error' })
        return false
      }
    },
  }
}
