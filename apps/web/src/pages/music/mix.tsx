import { mostPlayedWindowLabel, mostPlayedWindows } from '@squirmy/client-core'
import type { HomeSection, MixDetail, MixSeed, MostPlayedWindow, UserSettings } from '@squirmy/contracts'
import { queryKeys } from '@squirmy/contracts/runtime'
import { useMutation, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { ChevronDown, Clock } from 'lucide-react'
import { Suspense, useState } from 'react'
import { useParams } from 'react-router'
import { errorMessage } from '@/api/errors'
import { useCustomMixMutations, useHome, useMix, useMixRefreshing, usePresetMix, useSimilarMix, useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import { useIsExternal } from '@/auth/external'
import { mixMenuEntries } from '@/components/music/mix-menu'
import { CollectionSkeleton } from '@/components/music/Skeletons'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { MixView, SongsView } from '@/components/views/PlaylistView'
import { isPlayable } from '@/lib/catalog'
import { lazy } from '@/lib/lazy'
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
 * Time-range preference for the built-in Most played mix: inline picker on the header's meta
 * line plus a matching submenu in Play & more. Saves to `UserSettings.mostPlayedWindow` so
 * Home, Library and every connected device update together.
 */
function useMostPlayedWindow(mix: MixDetail, isExternal: boolean) {
  const api = useApi()
  const queryClient = useQueryClient()
  const settings = useUserSettings().data
  const mutation = useMutation({
    mutationFn: (mostPlayedWindow: MostPlayedWindow) => api.userdata.updateSettings({ mostPlayedWindow }),
    onMutate: async mostPlayedWindow => {
      await queryClient.cancelQueries({ queryKey: queryKeys.settings() })
      const previous = queryClient.getQueryData<UserSettings>(queryKeys.settings())
      if (previous) queryClient.setQueryData(queryKeys.settings(), { ...previous, mostPlayedWindow })
      return { previous }
    },
    onError: (_error, _window, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.settings(), context.previous)
    },
    onSuccess: updated => {
      queryClient.setQueryData(queryKeys.settings(), updated)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.home() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.mix(mix.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.library() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.likes() }),
      ])
    },
  })
  if (isExternal || !mix.mostPlayedWindow) return null
  const active = settings?.mostPlayedWindow ?? mix.mostPlayedWindow
  const items: MenuEntry[] = mostPlayedWindows.map(option => ({
    label: mostPlayedWindowLabel(option),
    checked: option === active,
    onSelect: () => (option === active ? undefined : mutation.mutateAsync(option)),
  }))
  const label = mostPlayedWindowLabel(active)
  return {
    active,
    submenu: { kind: 'submenu' as const, label: 'Time range', icon: <Clock />, items },
    trigger: (
      <DropdownMenu
        align="start"
        entries={items}
        trigger={(
          <button
            type="button"
            aria-label={`Time range, ${label}`}
            className="inline-flex cursor-pointer items-center gap-0.5 rounded-sm font-medium text-inherit transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {label}
            <ChevronDown aria-hidden className="size-3.5 opacity-80" />
          </button>
        )}
      />
    ),
  }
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
  const windowControl = useMostPlayedWindow(mix, isExternal)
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
  const baseMenu = mixMenuEntries({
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
  })
  const menu = windowControl ? [...baseMenu, { kind: 'separator' as const }, windowControl.submenu] : baseMenu
  const displayMix = windowControl ? { ...mix, mostPlayedWindow: windowControl.active } : mix
  return (
    <>
      <MixView
        mix={displayMix}
        onToggleSaved={toggleSaved}
        custom={mix.custom ? { refreshing, refreshFailure, onRefresh: () => void refresh().catch(() => {}), onEdit: () => void edit() } : undefined}
        metaAction={windowControl?.trigger}
        menu={menu}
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

function HomeMixPage({ mixId, fallback }: { mixId: string; fallback?: MixDetail }) {
  const query = useMix(mixId)
  const resolved = query.data ?? fallback
  if (resolved) return <MixPageView key={resolved.id} mix={resolved} />
  return <LoadedMix query={query} />
}

/** `/home/:section`: all the songs of a Home song row (Most played, Rediscover), from its See all. */
export function HomeSongsPage() {
  const sectionId = useParams().section ?? ''
  const home = useHome()
  const controls = usePlayerControls()
  const library = useLibrary()
  const viewer = useViewer()
  const [remembered, setRemembered] = useState<{ sectionId: string; mixId: string } | null>(null)
  const section = home.data?.sections.find((item): item is Extract<HomeSection, { kind: 'tracks' }> => item.kind === 'tracks' && item.id === sectionId)
  const liveMixId = section?.mix?.id ?? null
  if (liveMixId && (remembered?.sectionId !== sectionId || remembered.mixId !== liveMixId)) {
    setRemembered({ sectionId, mixId: liveMixId })
  }
  const mixId = liveMixId ?? (remembered?.sectionId === sectionId ? remembered.mixId : null)
  if (mixId) {
    const fallback: MixDetail | undefined = section?.mix ? { ...section.mix, tracks: section.tracks } : undefined
    return <HomeMixPage mixId={mixId} fallback={fallback} />
  }
  return (
    <Loaded query={home} skeleton={<CollectionSkeleton />}>
      {data => {
        const found = data.sections.find((item): item is Extract<HomeSection, { kind: 'tracks' }> => item.kind === 'tracks' && item.id === sectionId)
        // Home leaves out a row with nothing in it, so a row that emptied has no page.
        if (!found) return <NotFoundPage />
        const playable = found.tracks.filter(track => isPlayable(track, viewer))
        return (
          <SongsView
            key={found.id}
            section={found}
            menu={mixMenuEntries({
              onEnqueue: placement => controls.enqueue(playable, placement),
              playlists: library.playlists,
              onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, found.tracks) : library.newPlaylist(found.tracks)),
            })}
          />
        )
      }}
    </Loaded>
  )
}
