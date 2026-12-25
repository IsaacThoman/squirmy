import type { HomeSection, MixDetail, MixSeed } from '@squirmy/contracts'
import type { UseQueryResult } from '@tanstack/react-query'
import { lazy, Suspense, useState } from 'react'
import { useParams } from 'react-router'
import { errorMessage } from '@/api/errors'
import { useCustomMixMutations, useHome, useMix, useMixRefreshing, usePresetMix, useSimilarMix } from '@/api/queries'
import { useIsExternal } from '@/auth/external'
import { mixMenuEntries } from '@/components/music/mix-menu'
import { CollectionSkeleton } from '@/components/music/Skeletons'
import { MixView, SongsView } from '@/components/views/PlaylistView'
import { isPlayable } from '@/lib/catalog'
import { recipeFromMix } from '@/lib/mix-recipe'
import { NotFoundPage } from '@/pages/home'
import { useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'
import { Loaded } from './loaded'

const MixRunsDialog = lazy(() => import('@/components/views/MixRunsDialog').then(module => ({ default: module.MixRunsDialog })))

/** `/mix/:id`: a mix made for the user, read-only, from Home's Made for you or Jump back in. */
export function MixPage() {
  const query = useMix(useParams().id ?? '')
  return <LoadedMix query={query} />
}

/** `/mix/preset/:slug`: a lazy preset mix, generated on demand and cached for the day. */
export function PresetMixPage() {
  const query = usePresetMix(useParams().slug ?? '')
  return <LoadedMix query={query} />
}

/** `/similar/track/:id`, `/similar/album/:id`: a song's or album's Similar songs, made on the first open of the day. */
export function SimilarMixPage({ type }: { type: MixSeed['type'] }) {
  const query = useSimilarMix(type, useParams().id ?? '')
  return <LoadedMix query={query} />
}

export function LoadedMix({ query }: { query: UseQueryResult<MixDetail> }) {
  return (
    <Loaded query={query} skeleton={<CollectionSkeleton />}>
      {mix => <MixPageView key={mix.id} mix={mix} />}
    </Loaded>
  )
}

/**
 * A mix's page. One made for the user is saved with the heart, and can be made into a custom
 * mix; a custom mix is refreshed, edited, kept as a playlist or deleted from here.
 */
function MixPageView({ mix }: { mix: MixDetail }) {
  const isExternal = useIsExternal()
  const controls = usePlayerControls()
  const library = useLibrary()
  const viewer = useViewer()
  const mixes = useCustomMixMutations()
  const refreshing = useMixRefreshing(mix.id)
  const [refreshFailure, setRefreshFailure] = useState<string>()
  const [runsOpen, setRunsOpen] = useState(false)
  const playable = mix.tracks.filter(track => isPlayable(track, viewer))
  const toggleSaved = isExternal ? undefined : () => library.setSaved({ type: 'mix', id: mix.id, title: mix.name }, !mix.liked)
  // Said above the songs rather than anywhere else, until the next try.
  const refresh = () => {
    setRefreshFailure(undefined)
    return mixes.refresh.mutateAsync(mix).catch((error: unknown) => {
      setRefreshFailure(errorMessage(error))
      throw error
    })
  }
  const edit = () => library.editMix(mix)
  return (
    <>
      <MixView
        mix={mix}
        onToggleSaved={toggleSaved}
        custom={mix.custom ? { refreshing, refreshFailure, onRefresh: () => void refresh().catch(() => {}), onEdit: () => void edit() } : undefined}
        menu={mixMenuEntries({
          onEnqueue: placement => controls.enqueue(playable, placement),
          playlists: library.playlists,
          onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, mix.tracks) : library.newPlaylist(mix.tracks)),
          liked: toggleSaved ? mix.liked : undefined,
          onToggleSaved: toggleSaved,
          onCustomize: isExternal ? undefined : () => library.newMix(recipeFromMix(mix)),
          custom: mix.custom
            ? {
                onRefresh: refresh,
                onEdit: async () => {
                  await edit()
                  return false
                },
                onSnapshot: () => mixes.snapshot.mutateAsync({ mix }),
                onRuns: () => setRunsOpen(true),
                onDelete: () => library.deleteMix(mix),
              }
            : undefined,
        })}
      />
      {mix.custom && runsOpen && (
        <Suspense fallback={null}>
          <MixRunsDialog
            mix={mix}
            onOpenChange={setRunsOpen}
            onRestore={run => mixes.restore.mutateAsync({ mix, runId: run.id })}
          />
        </Suspense>
      )}
    </>
  )
}

/** `/home/:section`: all the songs of a Home song row (Most played, Rediscover), from its See all. */
export function HomeSongsPage() {
  const sectionId = useParams().section ?? ''
  const home = useHome()
  const controls = usePlayerControls()
  const library = useLibrary()
  const viewer = useViewer()
  return (
    <Loaded query={home} skeleton={<CollectionSkeleton />}>
      {data => {
        const section = data.sections.find((item): item is Extract<HomeSection, { kind: 'tracks' }> => item.kind === 'tracks' && item.id === sectionId)
        // Home leaves out a row with nothing in it, so a row that emptied has no page.
        if (!section) return <NotFoundPage />
        const playable = section.tracks.filter(track => isPlayable(track, viewer))
        if (section.mix) {
          const mix: MixDetail = { ...section.mix, tracks: section.tracks }
          const toggleSaved = () => library.setSaved({ type: 'mix', id: mix.id, title: mix.name }, !mix.liked)
          return (
            <MixView
              key={mix.id}
              mix={mix}
              onToggleSaved={toggleSaved}
              menu={mixMenuEntries({
                onEnqueue: placement => controls.enqueue(playable, placement),
                playlists: library.playlists,
                onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, mix.tracks) : library.newPlaylist(mix.tracks)),
                liked: mix.liked,
                onToggleSaved: toggleSaved,
                onCustomize: () => library.newMix(recipeFromMix(mix)),
              })}
            />
          )
        }
        return (
          <SongsView
            key={section.id}
            section={section}
            menu={mixMenuEntries({
              onEnqueue: placement => controls.enqueue(playable, placement),
              playlists: library.playlists,
              onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, section.tracks) : library.newPlaylist(section.tracks)),
            })}
          />
        )
      }}
    </Loaded>
  )
}
