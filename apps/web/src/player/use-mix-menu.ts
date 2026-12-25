import type { MixSummary, TrackSummary } from '@squirmy/contracts'
import { useQueryClient } from '@tanstack/react-query'
import { mixDetailQuery, useCustomMixMutations } from '@/api/queries'
import { useApi } from '@/api/services'
import type { CardMenu } from '@/components/music/Cards'
import { recipeFromMix } from '@/lib/mix-recipe'
import { mixMenuEntries } from '@/components/music/mix-menu'
import { useLibrary } from './library-context'
import { usePlayCollections } from './use-play-collections'

/**
 * A mix card's menu: the mix page's, loading the mix's songs (from the cache when it was opened)
 * for what needs them. A custom mix's offers to refresh, edit, keep or delete it.
 */
export function useMixMenu(mix: MixSummary): CardMenu {
  const api = useApi()
  const queryClient = useQueryClient()
  const library = useLibrary()
  const mixes = useCustomMixMutations()
  const { playMix, enqueueMix } = usePlayCollections()
  const load = () => queryClient.fetchQuery(mixDetailQuery(api, mix))
  const withTracks = async <T,>(then: (tracks: TrackSummary[]) => T) => then((await load()).tracks)
  return {
    entries: mixMenuEntries({
      onPlay: () => void playMix(mix),
      onShuffle: () => void playMix(mix, { shuffle: true }),
      onEnqueue: placement => enqueueMix(mix, placement),
      playlists: library.playlists,
      onAddToPlaylist: playlist => withTracks(tracks => {
        if (playlist) return library.addToPlaylist(playlist, tracks)
        library.newPlaylist(tracks)
        return false
      }),
      liked: mix.liked,
      onToggleSaved: async () => {
        const target = mix.trackCount === 0 && (mix.presetSlug || mix.seed?.type === 'artist') ? await load() : mix
        return library.setSaved({ type: 'mix', id: target.id, title: target.name }, !mix.liked)
      },
      // The menu waits for the mix to load, then gives way to the builder.
      onCustomize: async () => {
        library.newMix(recipeFromMix(await load()))
        return false
      },
      custom: mix.custom
        ? {
            onRefresh: () => mixes.refresh.mutateAsync(mix),
            onEdit: async () => {
              await library.editMix(mix)
              return false
            },
            onSnapshot: () => mixes.snapshot.mutateAsync({ mix }),
            onDelete: () => library.deleteMix(mix),
          }
        : undefined,
    }),
  }
}
