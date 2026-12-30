import { useMovePlaylistToFolder, usePlaylistFolders } from '@/api/playlist-folders'
/**
 * The container of the app shell: the sidebar's playlists, the search dialog and the settings
 * dialog, each with the data it needs.
 */
import type { PlaylistSummary } from '@squirmy/contracts'
import { useQueryClient } from '@tanstack/react-query'
import { Bookmark, ChartNoAxesColumn, Disc3, Heart, House, Library, ListMusic, MicVocal, Music2, Search, ShieldCheck, Sparkles, Upload } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router'
import { HOVER_DELAY_MS, prefetchPage, usePrefetchStartPages, type PrefetchTarget } from '@/api/prefetch'
import { loadLikedTracks, useDailyMixes, useLikedMixes, useLikedSummary, usePlaylists } from '@/api/queries'
import { useApi } from '@/api/services'
import { useMergedSearch } from '@/api/use-search'
import { useLogout } from '@/auth/actions'
import { useIsExternal } from '@/auth/external'
import { useCurrentUser, useWantlistEnabled } from '@/auth/session'
import { AppShell, type SearchDialogState, type SettingsDialogState } from '@/components/layout/AppShell'
import { ErrorBoundary, ErrorMessage } from '@/components/layout/ErrorBoundary'
import { LazyDialog } from '@/components/layout/LazyDialog'
import { usePaletteCommands } from '@/components/layout/palette-commands'
import { COMMAND_PREFIX, SearchDialog, type SearchChoice, type SearchDestination } from '@/components/layout/SearchDialog'
import { downloadsPath } from '@/components/music/search-row'
import { isSettingsSection, useSettingsDialog } from '@/components/settings/settings-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { canUploadMusic } from '@/lib/catalog'
import { plural } from '@/lib/format'
import { useAfterPaint } from '@/lib/use-after-paint'
import { useEventCallback } from '@/lib/use-event-callback'
import { useLibrary } from '@/player/library-context'
import { usePlayerControls } from '@/player/player-context'
import { incompleteList, usePlayCollections } from '@/player/use-play-collections'
import { useSearchChoice } from './use-search-choice'

// Settings and playlist tools are separate downloads; settings waits until the page is idle.
const loadSettings = () => import('@/pages/settings')
const SettingsDialogHost = lazy(() => loadSettings().then(module => ({ default: module.SettingsDialogHost })))
const NewPlaylistFolderDialog = lazy(() => import('@/components/layout/PlaylistTools').then(module => ({ default: module.NewPlaylistFolderDialog })))
const ImportPlaylistDialog = lazy(() => import('@/components/layout/PlaylistTools').then(module => ({ default: module.ImportPlaylistDialog })))

const likedLabel = (count: number, more: boolean) => (more ? `${count.toLocaleString()}+` : plural(count, 'song'))
const noPlaylists: PlaylistSummary[] = []

// The shell is memoized: these keep one identity, so it renders only when what it shows changes.
const renderSearch = (state: SearchDialogState) => state.open && <SearchDialogHost {...state} />
const renderSettings = (state: SettingsDialogState) => <SettingsDialogMount {...state} />

export function ShellPage() {
  const api = useApi()
  const queryClient = useQueryClient()
  const user = useCurrentUser()
  const isExternal = useIsExternal()
  const logout = useLogout()
  const controls = usePlayerControls()
  const { playPlaylist } = usePlayCollections()
  const afterPaint = useAfterPaint()
  const playlists = usePlaylists().data?.items ?? noPlaylists
  const folders = usePlaylistFolders(!isExternal && afterPaint).data
  const moveFolder = useMovePlaylistToFolder()
  const [playlistDialog, setPlaylistDialog] = useState<'folder' | 'import' | null>(null)
  const liked = useLikedSummary()
  const onPlayPlaylist = useEventCallback((playlist: PlaylistSummary) => void playPlaylist(playlist))
  const onPlayLiked = useEventCallback(() => {
    const signal = controls.beginPlay?.()
    void loadLikedTracks(queryClient, api, 5000, signal).then(({ items, complete }) => {
      if (signal?.aborted) return
      controls.playTracks(items, 0, { type: 'liked', id: null, title: 'Liked Songs' }, { collection: true })
      if (!complete) controls.tell(incompleteList)
    })
  })
  const onLogout = useEventCallback(logout)
  const openFolderDialog = useEventCallback(() => setPlaylistDialog('folder'))
  const openImportDialog = useEventCallback(() => setPlaylistDialog('import'))
  const folderProps = useMemo(() => (
    !isExternal && folders ? { items: folders, onMove: moveFolder, onCreate: openFolderDialog, onImport: openImportDialog } : undefined
  ), [isExternal, folders, moveFolder, openFolderDialog, openImportDialog])

  useEffect(() => {
    // The first ⌘, then opens at once; without it a slow connection shows nothing until the download ends.
    const preload = () => void loadSettings().catch(() => {})
    if (typeof requestIdleCallback === 'function') {
      const idle = requestIdleCallback(preload, { timeout: 5000 })
      return () => cancelIdleCallback(idle)
    }
    const timer = setTimeout(preload, 2000)
    return () => clearTimeout(timer)
  }, [])
  usePrefetchStartPages()

  return (
    <>
    <AppShell
      user={user}
      onLogout={onLogout}
      playlists={playlists}
      folders={folderProps}
      likedCount={liked ? likedLabel(liked.count, liked.hasMore) : ''}
      onPlayPlaylist={onPlayPlaylist}
      onPlayLiked={onPlayLiked}
      renderSearch={renderSearch}
      renderSettings={renderSettings}
    />
    <LazyDialog open={playlistDialog === 'folder'} onClose={() => setPlaylistDialog(null)} title="New playlist folder">
      {playlistDialog === 'folder' && <NewPlaylistFolderDialog onClose={() => setPlaylistDialog(null)} />}
    </LazyDialog>
    <LazyDialog open={playlistDialog === 'import'} onClose={() => setPlaylistDialog(null)} title="Import playlist">
      {playlistDialog === 'import' && <ImportPlaylistDialog onClose={() => setPlaylistDialog(null)} />}
    </LazyDialog>
    </>
  )
}

/** Loads the settings when they are first opened, and keeps them mounted so closing animates. */
function SettingsDialogMount(state: SettingsDialogState) {
  const [mounted, setMounted] = useState(state.open)
  if (state.open && !mounted) setMounted(true)
  if (!mounted) return null
  return (
    // A download that failed (a new version was deployed) says so in the dialog; closing it clears the error.
    <ErrorBoundary
      resetKey={state.open}
      fallback={({ error, retry }) => (
        <Dialog open={state.open} onOpenChange={state.onOpenChange}>
          <DialogContent title="Settings"><ErrorMessage error={error} onRetry={retry} className="py-6" /></DialogContent>
        </Dialog>
      )}
    >
      <Suspense fallback={null}><SettingsDialogHost {...state} /></Suspense>
    </ErrorBoundary>
  )
}

/** Mounted only while the dialog is open, so each search starts with nothing typed and nothing found. */
function SearchDialogHost({ onOpenChange, commands: shell }: SearchDialogState) {
  const api = useApi()
  const isExternal = useIsExternal()
  const navigate = useNavigate()
  const wantlistEnabled = useWantlistEnabled()
  const user = useCurrentUser()
  const [query, setQuery] = useState('')
  const typed = query.trim()
  const library = useLibrary()
  const { choose: chooseItem, reasonFor, offline, canSearchDownloads } = useSearchChoice(typed, 'dialog')
  const search = useMergedSearch(typed.startsWith(COMMAND_PREFIX) ? '' : query, { playlists: library.ownPlaylists })
  // A query that cannot reach the server has no results on the Search page either.
  // Direct that invitation to the local collection, keeping loaded results accessible.
  const results = offline && search.stale ? null : search.results
  const searchDownloads = offline && canSearchDownloads && !results?.items.length && !results?.creditItems?.length
  const close = () => onOpenChange(false)
  const commands = usePaletteCommands(shell)
  // Today's mixes (Home's Made for you) plus any mixes the user saved to their library.
  const daily = useDailyMixes(!isExternal)
  const savedMixes = useLikedMixes(!isExternal)
  const mixes = useMemo(() => {
    if (isExternal) return []
    const made = daily.data ?? []
    const seen = new Set(made.map(mix => mix.id))
    return [...made, ...(savedMixes.data?.items ?? []).filter(mix => !seen.has(mix.id))]
  }, [isExternal, daily.data, savedMixes.data])
  const destinations = useMemo<SearchDestination[]>(() => [
    { label: 'Home', to: '/', icon: House },
    { label: 'Search and browse genres', to: '/search', icon: Search },
    { label: 'Library', to: '/library', icon: Library },
    { label: 'Albums', to: '/library?filter=albums', icon: Disc3 },
    { label: 'Artists', to: '/library?filter=artists', icon: MicVocal },
    { label: 'Songs', to: '/library?filter=songs', icon: Music2 },
    { label: 'Playlists', to: '/library?filter=playlists', icon: ListMusic },
    ...(!isExternal ? [{ label: 'Mixes', to: '/library?filter=mixes', icon: Sparkles }] : []),
    { label: 'Liked Songs', to: '/liked', icon: Heart },
    ...(!isExternal ? [{ label: 'Your listening', to: '/listening', icon: ChartNoAxesColumn }] : []),
    ...mixes.map(mix => ({ label: mix.name, to: `/mix/${mix.id}`, icon: Sparkles })),
    ...(wantlistEnabled ? [{ label: 'Wantlist', to: '/wantlist', icon: Bookmark }] : []),
    ...(!isExternal && canUploadMusic(user) ? [{ label: 'Add music', to: '/imports', icon: Upload }] : []),
    ...(!isExternal && user.role === 'admin' ? [{ label: 'Admin panel', to: '/admin', icon: ShieldCheck }] : []),
  ], [isExternal, user, wantlistEnabled, mixes])

  // The page a highlighted row opens starts loading once the highlight rests on it.
  const client = useQueryClient()
  const intentTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(intentTimer.current), [])
  const onIntent = useEventCallback((choice: SearchChoice) => {
    clearTimeout(intentTimer.current)
    if (offline) return
    const item = choice.kind === 'result' ? choice.item : null
    const target: PrefetchTarget | null = item?.type === 'artist' ? { kind: 'artist', id: item.artist.id }
      : item?.type === 'album' ? { kind: 'album', id: item.album.id }
        : item?.type === 'track' && reasonFor(item) && item.track.album ? { kind: 'album', id: item.track.album.id }
          : null
    if (target) intentTimer.current = setTimeout(() => prefetchPage(client, api, target), HOVER_DELAY_MS)
  })

  const choose = (choice: SearchChoice) => {
    close()
    if (choice.kind === 'command') return choice.command.run()
    if (choice.kind === 'destination') return void navigate(choice.destination.to)
    if (choice.kind === 'all') return void navigate(searchDownloads ? downloadsPath(choice.query) : `/search?q=${encodeURIComponent(choice.query)}`)
    chooseItem(choice.item)
  }

  return (
    <SearchDialog
      open
      onOpenChange={next => { if (!next) close() }}
      query={query}
      onQueryChange={setQuery}
      results={results}
      searchDownloads={searchDownloads}
      stale={search.stale}
      loading={!offline && typed.length > 0 && !search.failed && (!results || search.stale || search.catalogPending)}
      failed={!offline && search.failed}
      catalogFailed={!offline && search.catalogFailed}
      onRetry={search.retry}
      destinations={destinations}
      reasonFor={reasonFor}
      onChoose={choose}
      onIntent={onIntent}
      commands={commands}
    />
  )
}

/**
 * `/settings` and `/settings/<section>`: settings are a dialog, so these addresses open it over
 * the home page. Last.fm returns here with `?lastfm=`: the Scrobbling section opens and says
 * what Last.fm answered. Linking single sign-on returns to `/settings/security` with `?sso=linked`
 * or `?sso_error=`, said in Security.
 */
export function SettingsRoute() {
  const { openSettings } = useSettingsDialog()
  const { section } = useParams()
  const [params] = useSearchParams()
  const lastFm = params.get('lastfm')
  const sso = params.get('sso_error') ?? params.get('sso')
  useEffect(() => {
    if (lastFm !== null) openSettings('scrobbling', { lastFm })
    else if (sso !== null) openSettings('security', { sso })
    else openSettings(isSettingsSection(section) ? section : undefined)
  }, [lastFm, sso, section, openSettings])
  return <Navigate to="/" replace />
}
