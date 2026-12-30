import { createPortal } from 'react-dom'
import { popOutLabel } from '@/components/player/pop-out'
import { useDesktop } from '@/desktop/context'
import { desktopOs } from '@/lib/desktop'
import { useQuery } from '@tanstack/react-query'
import type { MixSummary, PlaylistFolder, PlaylistSummary, TrackSummary, User } from '@squirmy/contracts'
import { AudioLines, Bookmark, ChartNoAxesColumn, Check, ChevronDown, CircleAlert, Download, Folder, FolderUp, Import, House, Library, ListMusic, LogOut, PanelLeftClose, PanelLeftOpen, Pencil, PictureInPicture2, Play, Plus, Search, Server, Settings, ShieldCheck, Upload, type LucideIcon } from 'lucide-react'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { Link, NavLink, useNavigate } from 'react-router'
import { useCustomMixes, useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import { errorMessage } from '@/api/errors'
import { useExternalSession } from '@/auth/external'
import { externalServerLabel } from '@/auth/external-url'
import { LikedCover, MixCover, PlaylistCover } from '@/components/music/CollectionArt'
import { Equalizer } from '@/components/music/Equalizer'
import { useVirtualRows } from '@/components/music/use-virtual-rows'
import { Kbd, Spinner } from '@/components/ui/feedback'
import { AnchoredMenu, DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { canUploadMusic } from '@/lib/catalog'
import { draggedMusic, endTrackDrag, startCollectionDrag, type CollectionDrag, type MusicDrag } from '@/lib/drag'
import { modKey } from '@/lib/platform'
import { useOfflineDownloads } from '@/offline/context'
import { useAfterPaint } from '@/lib/use-after-paint'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { FAILURE_MS, useLibrary, useLibraryCommands } from '@/player/library-context'
import { usePlayer } from '@/player/player-context'
import { useDroppedMusic } from '@/player/use-dropped-music'
import { usePlayCollections } from '@/player/use-play-collections'
import { FolderTarget } from './FolderTarget'
import { LogoMark } from './Logo'

function ListeningNow({ user }: { user: User }) {
  const api = useApi()
  const afterPaint = useAfterPaint()
  const settings = useUserSettings()
  const allowExplicit = !user.explicitRestricted && settings.data?.allowExplicit !== false
  const activity = useQuery({
    queryKey: ['me', 'activity', user.id],
    queryFn: () => api.userdata.activity(),
    enabled: afterPaint,
    gcTime: 0,
    retry: false,
    refetchInterval: 15_000,
  })
  const items = activity.isError ? null : activity.data?.items.filter(item => allowExplicit || !item.track.explicit)
  if (!items?.length) return null
  return (
    <section aria-label="Listening now" className="mx-2 mt-4 rounded-lg border border-sidebar-border px-2 py-2">
      <h2 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Listening now</h2>
      <ul className="mt-1 space-y-1.5">
        {items.map(({ username, displayName, track, albumTitle }) => {
          const song = [track.title, track.artistCredit, albumTitle].filter(Boolean).join(' · ')
          return <li key={username}>
            <p className="truncate text-sm">{displayName ?? username}</p>
            <p className="truncate text-xs text-muted-foreground" title={song}>{song}</p>
          </li>
        })}
      </ul>
    </section>
  )
}

export type SidebarFolders = {
  items: PlaylistFolder[]
  onMove: (id: string, folderId: string | null) => Promise<unknown>
  onCreate: () => void
  onImport: () => void
}

type SidebarProps = {
  user: User
  playlists: PlaylistSummary[]
  folders?: SidebarFolders
  /** "24 songs" beside Liked Songs. */
  likedCount: string
  /** Folded to a rail of icons. Never while it is a drawer. */
  collapsed: boolean
  /** A drawer over the page, as on phones. */
  mobile: boolean
  mobileOpen: boolean
  /** Off while the sidebar follows a drag or the layout changes, so nothing animates. */
  transitions?: boolean
  onToggle: () => void
  /** A link was followed: the drawer closes. */
  onNavigate: () => void
  onOpenSettings: () => void
  onPlayPlaylist: (playlist: PlaylistSummary) => void
  onPlayLiked: () => void
  onLogout: () => void
  onToggleMini?: () => void
}

/** The collection playing now, if the sidebar lists it, and whether playback is running. */
type PlayingCollection = { type: 'playlist' | 'liked' | 'mix'; id: string | null; running: boolean }

/** Above this row count, the sidebar playlist list virtualizes inside the sidebar scroller. */
const VIRTUALIZE_SIDEBAR_AT = 50

type SidebarRowEntry =
  | { kind: 'liked'; key: string }
  | { kind: 'mix'; key: string; mix: MixSummary }
  | { kind: 'folder'; key: string; folder: PlaylistFolder }
  | { kind: 'playlist'; key: string; playlist: PlaylistSummary; nested: boolean }

/**
 * Navigation, the user's playlists and the account menu. On a desktop it folds to a rail of icons
 * and is as wide as the user drags it; on a phone it is a drawer. Songs dragged onto a playlist
 * are added to it.
 */
export function Sidebar(props: SidebarProps) {
  // The session and library context change often; the sidebar only needs which collection plays
  // and whether the wantlist nav item is enabled, so `SidebarView` skips unrelated updates.
  const { state } = usePlayer()
  const { wantlistEnabled } = useLibrary()
  const context = state.current ? state.context : null
  const type = context?.type === 'playlist' || context?.type === 'liked' || context?.type === 'mix' ? context.type : null
  const id = context?.id ?? null
  const playing = useMemo(() => (type ? { type, id, running: state.playing } : null), [type, id, state.playing])
  return <SidebarView {...props} playing={playing} wantlistEnabled={wantlistEnabled} />
}

const SidebarView = memo(function SidebarView({
  user, playlists, folders, likedCount, collapsed, mobile, mobileOpen, transitions = true, onToggle, onNavigate, onOpenSettings, onPlayPlaylist, onPlayLiked, onLogout, onToggleMini, playing, wantlistEnabled,
}: SidebarProps & { playing: PlayingCollection | null; wantlistEnabled: boolean }) {
  const library = useLibraryCommands()
  const external = useExternalSession()
  const navigate = useNavigate()
  const downloads = useOfflineDownloads()
  const scrollRef = useRef<HTMLDivElement>(null)
  // The user's own mixes, made from the same + as playlists, are listed with them after Liked Songs.
  const mixes = useCustomMixes(!external).data?.items
  const { playMix } = usePlayCollections()
  const onPlayMix = useCallback((mix: MixSummary) => void playMix(mix), [playMix])
  const [closed, setClosed] = useState<Set<string>>(() => new Set())
  const folderItems = folders?.items
  const grouped = useMemo(() => {
    const byFolder = new Map<string, PlaylistSummary[]>(folderItems?.map(folder => [folder.id, []]))
    const root = playlists.filter(playlist => {
      const contents = playlist.folderId && byFolder.get(playlist.folderId)
      if (!contents) return true
      contents.push(playlist)
      return false
    })
    return { byFolder, root }
  }, [folderItems, playlists])
  const own = useMemo(() => new Set(playlists.filter(playlist => playlist.ownerId === user.id).map(playlist => playlist.id)), [playlists, user.id])
  const canMove = useCallback((id: string) => own.has(id), [own])
  const name = user.displayName ?? user.username
  const runningIn = useCallback((type: PlayingCollection['type'], id: string | null) => (playing?.type === type && playing.id === id ? playing.running : null), [playing])
  // Songs dropped on Liked Songs are saved to the library; the row says when they all are.
  const likeTracks = useCallback(async (tracks: TrackSummary[]) => {
    const saving = tracks.filter(track => !track.liked)
    await Promise.all(saving.map(track => library.setSaved({ type: 'track', id: track.id, title: track.title }, true)))
  }, [library])
  const addToPlaylist = useCallback((playlist: PlaylistSummary, tracks: TrackSummary[]) => library.addToPlaylist(playlist, tracks), [library])
  const newEntries = useMemo<MenuEntry[]>(() => [
    { label: 'Playlist', icon: <ListMusic />, onSelect: () => library.newPlaylist() },
    ...(!external ? [{ label: 'Mix', icon: <AudioLines />, onSelect: () => library.newMix() }] : []),
    ...(folders ? [
      { label: 'Playlist folder', icon: <Folder />, onSelect: folders.onCreate },
      { label: 'Import playlist…', icon: <Import />, onSelect: folders.onImport },
    ] : []),
  ], [external, folders, library])
  const likedEntries = useMemo<MenuEntry[]>(() => [{ label: 'Play', icon: <Play />, onSelect: onPlayLiked }], [onPlayLiked])
  const toggleFolder = useCallback((folderId: string) => {
    setClosed(previous => {
      const next = new Set(previous)
      if (!next.delete(folderId)) next.add(folderId)
      return next
    })
  }, [])
  const moveIntoFolder = useCallback(async (id: string, folderId: string | null) => {
    if (!folders) return
    await folders.onMove(id, folderId)
    if (folderId) setClosed(previous => new Set([...previous].filter(value => value !== folderId)))
  }, [folders])

  const flatEntries = useMemo<SidebarRowEntry[] | null>(() => {
    const folderRows = collapsed ? 0 : (folderItems?.reduce((sum, folder) => sum + 1 + (closed.has(folder.id) ? 0 : (grouped.byFolder.get(folder.id)?.length ?? 0)), 0) ?? 0)
    const rootList = collapsed ? playlists : grouped.root
    const total = 1 + (mixes?.length ?? 0) + folderRows + rootList.length
    if (total <= VIRTUALIZE_SIDEBAR_AT) return null
    const entries: SidebarRowEntry[] = [{ kind: 'liked', key: 'liked' }]
    if (mixes) {
      for (const mix of mixes) entries.push({ kind: 'mix', key: `mix:${mix.id}`, mix })
    }
    if (!collapsed && folderItems) {
      for (const folder of folderItems) {
        entries.push({ kind: 'folder', key: `folder:${folder.id}`, folder })
        if (!closed.has(folder.id)) {
          for (const playlist of grouped.byFolder.get(folder.id) ?? []) {
            entries.push({ kind: 'playlist', key: `pl:${playlist.id}`, playlist, nested: true })
          }
        }
      }
    }
    for (const playlist of rootList) {
      entries.push({ kind: 'playlist', key: `pl:${playlist.id}`, playlist, nested: false })
    }
    return entries
  }, [collapsed, folderItems, closed, grouped, mixes, playlists])

  // Labels fade out a little before the sidebar finishes folding, and in after it opens.
  const contentTransition = !transitions
    ? collapsed ? 'pointer-events-none opacity-0 duration-0' : 'opacity-100 duration-0'
    : collapsed ? 'pointer-events-none opacity-0 duration-100' : 'opacity-100 delay-100 duration-150'
  const textTransition = cn('transition-opacity ease-[cubic-bezier(0.4,0,0.2,1)]', contentTransition)
  // Keep the logo on the navigation's centerline while the sidebar width animates.
  const logoControl = 'touch-target relative flex size-9 shrink-0 items-center justify-center rounded-lg outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring'

  const navItem = (to: string, label: string, Icon: LucideIcon, options: { end?: boolean; hint?: ReactNode } = {}) => (
    <NavLink
      key={to}
      to={to}
      end={options.end}
      onClick={onNavigate}
      aria-label={label}
      className={cn(
        'relative flex h-8 pointer-coarse:h-11 items-center overflow-hidden rounded-lg text-sm text-sidebar-foreground/85 outline-none transition-colors hover:bg-sidebar-accent/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-sidebar-accent-foreground',
        // The selected fill is close to the hover fill and to the sidebar itself, so the page you
        // are on also gets a bar and an icon in the action color, which stand 3:1 off it.
        'before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-primary before:opacity-0 aria-[current=page]:before:opacity-100 aria-[current=page]:[&_svg]:text-primary',
      )}
    >
      {/* The link grows with the sidebar, and the icon stays on the logo's centerline. */}
      <span className="flex h-8 w-9 shrink-0 items-center justify-center"><Icon aria-hidden className="size-4" /></span>
      <span className={cn('min-w-0 flex-1 truncate whitespace-nowrap pr-2', textTransition)}>{label}</span>
      {options.hint && <span className={cn('pr-2', textTransition)}>{options.hint}</span>}
    </NavLink>
  )

  /*
   * Folding swaps the toggle for another button (the logo opens the rail again), and the one that
   * had focus leaves the page with it. When the toggle had focus, its replacement takes it, so a
   * keyboard user is not sent back to the top of the page.
   */
  const toggleRef = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    refocus.current = document.activeElement === event.currentTarget
    onToggle()
  }
  // The shell's ⌘B (Ctrl+B) toggles too. Pressed on the toggle, the key reaches it first, so its
  // replacement takes focus then as well. The shell folds it before the next frame, or not at all.
  const onToggleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    if (event.key.toLowerCase() !== 'b' && event.code !== 'KeyB') return
    refocus.current = true
    requestAnimationFrame(() => { refocus.current = false })
  }
  useLayoutEffect(() => {
    if (!refocus.current) return
    refocus.current = false
    // The close button can be outside the visible rail until the width transition catches up.
    toggleRef.current?.focus({ preventScroll: true })
  }, [collapsed])

  const desktop = useDesktop()
  const slot = !mobile && desktop?.identitySlot
  const logoSize = slot ? 24 : 30
  const inTitleBar = !mobile && desktopOs() === 'win32' && !desktop?.fullscreen && !window.matchMedia('(pointer: coarse)').matches
  const accountEntries: MenuEntry[] = [
    { kind: 'label', label: `${name} · ${external ? externalServerLabel(external.account.kind) : (user.role === 'admin' ? 'Admin' : 'Member')}` },
    ...(desktop && mobile ? [{ label: popOutLabel(desktop.miniPlayerOpen), icon: <PictureInPicture2 />, onSelect: () => onToggleMini?.() }] : []),
    ...(desktop ? [{ label: 'Switch server…', icon: <Server />, detail: [desktop.serverName, desktop.serverUrl], onSelect: () => { onNavigate(); desktop.openServerSwitcher() } }] : []),
    { label: 'Settings', icon: <Settings />, onSelect: onOpenSettings, shortcut: `${modKey},` },
    ...(!external ? [{ label: 'Your listening', icon: <ChartNoAxesColumn />, onSelect: () => { onNavigate(); void navigate('/listening') } }] : []),
    ...(!external && canUploadMusic(user) ? [{ label: 'Your uploads', icon: <FolderUp />, onSelect: () => { onNavigate(); void navigate('/uploads') } }] : []),
    ...(!external && user.role === 'admin' ? [{ label: 'Admin panel', icon: <ShieldCheck />, onSelect: () => { onNavigate(); void navigate('/admin') } }] : []),
    { kind: 'separator' },
    { label: 'Log out', icon: <LogOut />, onSelect: onLogout, danger: true },
  ]

  const playlistRow = (playlist: PlaylistSummary) => (
    <li key={playlist.id}>
      <PlaylistItem playlist={playlist} playing={runningIn('playlist', playlist.id)} owned={canMove(playlist.id)}
        collapsed={collapsed} labelClass={textTransition} onNavigate={onNavigate} onPlay={onPlayPlaylist} onDropTracks={addToPlaylist} />
    </li>
  )

  const identity = (
      <div className={cn('flex items-center gap-1 px-2', slot ? 'h-[38px]' : 'py-2')}>
        {collapsed ? (
          <button ref={toggleRef} type="button" onClick={toggle} onKeyDown={onToggleKeyDown} aria-label="Open sidebar" className={cn(logoControl, 'group/logo')}>
            <LogoMark size={logoSize} className={cn('group-hover/logo:hidden', desktop && 'group-focus-visible/logo:hidden')} />
            <PanelLeftOpen aria-hidden className={cn('hidden size-4 group-hover/logo:block', desktop && 'group-focus-visible/logo:block')} />
          </button>
        ) : (
          <Link to="/" onClick={onNavigate} aria-label="Squirmy home" className={logoControl}>
            <LogoMark size={logoSize} />
          </Link>
        )}
        <span className={cn('min-w-0 flex-1 truncate whitespace-nowrap text-sm font-semibold', textTransition)}>Squirmy</span>
        {!collapsed && (
          <button ref={toggleRef} type="button" onClick={toggle} onKeyDown={onToggleKeyDown} aria-label="Close sidebar" className={cn('relative flex size-8 shrink-0 items-center justify-center rounded-md pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5 text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', !mobile && transitions && 'transition-opacity delay-100 duration-150 starting:opacity-0 motion-reduce:transition-none')}>
            <PanelLeftClose aria-hidden className="size-4" />
          </button>
        )}
      </div>
  )
  return (
    <aside
      aria-label="Sidebar"
      aria-hidden={mobile && !mobileOpen}
      inert={mobile && !mobileOpen}
      className={cn(
        'flex h-full shrink-0 select-none flex-col overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground motion-reduce:transition-none',
        mobile
          // The drawer reaches the screen's edges; its controls stay clear of the notch, the rounded corners and the home indicator.
          ? cn('fixed inset-y-0 left-0 z-40 w-[min(82vw,320px)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pt-[env(safe-area-inset-top)] shadow-2xl', transitions && 'transition-transform duration-200 ease-out', !mobileOpen && '-translate-x-full')
          : cn('relative z-20', transitions && 'transition-[width] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]', collapsed ? 'w-[52px]' : 'w-(--sidebar-width)'),
      )}
    >
      {inTitleBar ? <>{slot && createPortal(identity, slot)}<div className="h-2 shrink-0" /></> : identity}

      {/* The navigation and the playlists share one scroll position; the header and the account stay put. */}
      {/* Folded, a scrollbar would take a third of the rail; the wheel, a swipe and Tab still scroll it. */}
      <div ref={scrollRef} className={cn('min-h-0 flex-1 overflow-y-auto overflow-x-hidden', collapsed && 'scrollbar-none')}>
        <nav aria-label="Main" className="space-y-0.5 px-2">
          {navItem('/', 'Home', House, { end: true })}
          {navItem('/search', 'Search', Search, { hint: mobile ? undefined : <Kbd>{modKey}K</Kbd> })}
          {navItem('/library', 'Library', Library)}
          {downloads && navItem('/downloads', 'Downloads', Download)}
          {wantlistEnabled && navItem('/wantlist', 'Wantlist', Bookmark)}
          {!external && canUploadMusic(user) && navItem('/imports', 'Add music', Upload)}
        </nav>
        {!external && !collapsed && (!mobile || mobileOpen) && <ListeningNow user={user} />}

        {/*
          * Folded, Liked Songs and the playlists stay as a column of covers under a rule, each named
          * for screen readers, so they are still one click away.
          */}
        <div className={cn('px-2', collapsed ? 'pb-2 pt-2' : 'pb-4 pt-4')}>
          {collapsed && <div aria-hidden className="mx-1.5 mb-2 border-t border-sidebar-border" />}
          {/* Stays mounted while folded, so it fades on the same timeline as the labels. */}
          <div aria-hidden={collapsed} inert={collapsed} className={cn('transition-opacity ease-[cubic-bezier(0.4,0,0.2,1)]', collapsed && 'h-0 overflow-hidden', contentTransition)}>
            <div className="flex items-center px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              <Link to="/library?filter=playlists" onClick={onNavigate} className="rounded-sm underline-offset-2 outline-none pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:items-center hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline">Playlists</Link>
              {external ? (
                <button type="button" aria-label="New playlist" onClick={() => library.newPlaylist()} className="relative -my-0.5 ml-auto flex size-6 items-center justify-center rounded-md pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5 text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                  <Plus aria-hidden className="size-3.5" />
                </button>
              ) : (
                <DropdownMenu
                  align="end"
                  entries={newEntries}
                  trigger={(
                    <button type="button" aria-label="New playlist or mix" className="relative -my-0.5 ml-auto flex size-6 items-center justify-center rounded-md pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5 text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-sidebar-accent">
                      <Plus aria-hidden className="size-3.5" />
                    </button>
                  )}
                />
              )}
            </div>
          </div>
          {flatEntries ? (
            <VirtualSidebarList
              entries={flatEntries}
              scrollRef={scrollRef}
              likedCount={likedCount}
              likedEntries={likedEntries}
              collapsed={collapsed}
              labelClass={textTransition}
              closed={closed}
              canMove={canMove}
              runningIn={runningIn}
              onNavigate={onNavigate}
              onPlayPlaylist={onPlayPlaylist}
              onPlayMix={onPlayMix}
              onEditMix={library.editMix}
              onDropLiked={likeTracks}
              onDropPlaylist={addToPlaylist}
              onToggleFolder={toggleFolder}
              onMoveIntoFolder={moveIntoFolder}
            />
          ) : (
            <ul role="list" aria-label="Playlists" className="space-y-0.5">
              <li>
                <LikedRow detail={likedCount} playing={runningIn('liked', null)} entries={likedEntries} collapsed={collapsed} labelClass={textTransition} onNavigate={onNavigate} onDropTracks={likeTracks} />
              </li>
              {mixes?.map(mix => (
                <li key={mix.id}>
                  <MixItem mix={mix} playing={runningIn('mix', mix.id)} collapsed={collapsed} labelClass={textTransition} onNavigate={onNavigate} onPlay={onPlayMix} onEdit={library.editMix} />
                </li>
              ))}
              {!collapsed && folders?.items.map(folder => (
                <li key={folder.id}>
                  <FolderTarget folderId={folder.id} canMove={canMove} onMove={moveIntoFolder} aria-expanded={!closed.has(folder.id)}
                    className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-sm text-sidebar-foreground/85 hover:bg-sidebar-accent/60 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                    onClick={() => toggleFolder(folder.id)}>
                    <Folder className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                    <ChevronDown className={cn('size-3.5 shrink-0', closed.has(folder.id) && '-rotate-90')} aria-hidden />
                  </FolderTarget>
                  {!closed.has(folder.id) && <ul className="ml-3 border-l border-sidebar-border pl-1">
                    {grouped.byFolder.get(folder.id)?.map(playlistRow)}
                  </ul>}
                </li>
              ))}
              {(collapsed ? playlists : grouped.root).map(playlistRow)}
            </ul>
          )}
        </div>
      </div>

      {/* As tall as the player bar beside it, so their top edges run as one line. */}
      <div className={cn('border-t border-sidebar-border p-2', !mobile && 'flex h-18 pointer-coarse:h-[5.75rem] shrink-0 items-center')}>
        <DropdownMenu
          side="top"
          align="start"
          contentClassName="w-56"
          entries={accountEntries}
          trigger={(
            <button type="button" aria-label={`Account, ${name}`} className="flex h-10 w-full items-center gap-2 overflow-hidden rounded-lg text-left outline-none pointer-coarse:h-11 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-sidebar-accent">
              <span className="flex size-9 shrink-0 items-center justify-center">
                <span aria-hidden className="flex size-7 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">{initial(name)}</span>
              </span>
              <span className={cn('min-w-0 flex-1 whitespace-nowrap pr-2', textTransition)}>
                <span dir="auto" className="block truncate text-sm font-medium">{name}</span>
                <span className="block truncate text-xs text-muted-foreground">{external ? external.account.serverName : `@${user.username}`}</span>
              </span>
            </button>
          )}
        />
      </div>
    </aside>
  )
})

/** The first character as a reader sees it, so an emoji or accented letter stays whole. */
function initial(name: string): string {
  const first = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name)[Symbol.iterator]().next().value?.segment
    : Array.from(name)[0]
  return (first ?? '?').toUpperCase()
}

type VirtualSidebarListProps = {
  entries: SidebarRowEntry[]
  scrollRef: RefObject<HTMLDivElement | null>
  likedCount: string
  likedEntries: MenuEntry[]
  collapsed: boolean
  labelClass: string
  closed: Set<string>
  canMove: (id: string) => boolean
  runningIn: (type: PlayingCollection['type'], id: string | null) => boolean | null
  onNavigate: () => void
  onPlayPlaylist: (playlist: PlaylistSummary) => void
  onPlayMix: (mix: MixSummary) => void
  onEditMix: (mix: MixSummary) => Promise<unknown>
  onDropLiked: (tracks: TrackSummary[]) => Promise<unknown>
  onDropPlaylist: (playlist: PlaylistSummary, tracks: TrackSummary[]) => Promise<unknown>
  onToggleFolder: (folderId: string) => void
  onMoveIntoFolder: (id: string, folderId: string | null) => Promise<unknown>
}

function VirtualSidebarList({
  entries, scrollRef, likedCount, likedEntries, collapsed, labelClass, closed, canMove, runningIn,
  onNavigate, onPlayPlaylist, onPlayMix, onEditMix, onDropLiked, onDropPlaylist, onToggleFolder, onMoveIntoFolder,
}: VirtualSidebarListProps) {
  const list = useRef<HTMLUListElement>(null)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => { setScroller(scrollRef.current) }, [scrollRef])
  const coarse = useMediaQuery('(pointer: coarse)')
  const rowHeight = coarse ? 46 : collapsed ? 34 : 38
  const [focused, setFocused] = useState<number>()
  const [dragged, setDragged] = useState<number>()
  const [menuRow, setMenuRow] = useState<number>()
  const getItemKey = useCallback((index: number) => entries[index]!.key, [entries])
  const virtualizer = useVirtualRows({
    list,
    scroller,
    count: entries.length,
    rowHeight,
    focused,
    pinned: dragged ?? menuRow,
    getItemKey,
    overscan: 6,
  })
  const items = virtualizer.getVirtualItems()
  return (
    <ul
      ref={list}
      role="list"
      aria-label="Playlists"
      className="relative"
      style={{ height: virtualizer.getTotalSize() }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined)
      }}
    >
      {items.map(item => {
        const entry = entries[item.index]!
        const y = item.start - virtualizer.options.scrollMargin
        const style: CSSProperties = { position: 'absolute', insetInline: 0, top: 0, transform: `translateY(${y}px)` }
        return (
          <li
            key={item.key}
            style={style}
            aria-posinset={item.index + 1}
            aria-setsize={entries.length}
            onFocus={() => setFocused(item.index)}
            className={entry.kind === 'playlist' && entry.nested ? 'pl-3' : undefined}
          >
            {entry.kind === 'liked' ? (
              <LikedRow
                detail={likedCount}
                playing={runningIn('liked', null)}
                entries={likedEntries}
                collapsed={collapsed}
                labelClass={labelClass}
                onNavigate={onNavigate}
                onDropTracks={onDropLiked}
                onMenuOpenChange={open => setMenuRow(open ? item.index : undefined)}
              />
            ) : entry.kind === 'mix' ? (
              <MixItem
                mix={entry.mix}
                playing={runningIn('mix', entry.mix.id)}
                collapsed={collapsed}
                labelClass={labelClass}
                onNavigate={onNavigate}
                onPlay={onPlayMix}
                onEdit={onEditMix}
                onMenuOpenChange={open => setMenuRow(open ? item.index : undefined)}
                onDragStateChange={active => setDragged(active ? item.index : undefined)}
              />
            ) : entry.kind === 'folder' ? (
              <FolderTarget
                folderId={entry.folder.id}
                canMove={canMove}
                onMove={onMoveIntoFolder}
                aria-expanded={!closed.has(entry.folder.id)}
                className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-sm text-sidebar-foreground/85 hover:bg-sidebar-accent/60 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                onClick={() => onToggleFolder(entry.folder.id)}
              >
                <Folder className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{entry.folder.name}</span>
                <ChevronDown className={cn('size-3.5 shrink-0', closed.has(entry.folder.id) && '-rotate-90')} aria-hidden />
              </FolderTarget>
            ) : (
              <div className={entry.nested ? 'border-l border-sidebar-border pl-1' : undefined}>
                <PlaylistItem
                  playlist={entry.playlist}
                  playing={runningIn('playlist', entry.playlist.id)}
                  owned={canMove(entry.playlist.id)}
                  collapsed={collapsed}
                  labelClass={labelClass}
                  onNavigate={onNavigate}
                  onPlay={onPlayPlaylist}
                  onDropTracks={onDropPlaylist}
                  onMenuOpenChange={open => setMenuRow(open ? item.index : undefined)}
                  onDragStateChange={active => setDragged(active ? item.index : undefined)}
                />
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

type LikedRowProps = Pick<PlaylistRowProps, 'detail' | 'playing' | 'entries' | 'collapsed' | 'labelClass' | 'onNavigate' | 'onDropTracks' | 'onMenuOpenChange'>

const LikedRow = memo(function LikedRow({ detail, playing, entries, collapsed, labelClass, onNavigate, onDropTracks, onMenuOpenChange }: LikedRowProps) {
  return <PlaylistRow to="/liked" title="Liked Songs" detail={detail} art={<LikedCover className="size-6 rounded-cover-sm" />} playing={playing} entries={entries} collapsed={collapsed} labelClass={labelClass} onNavigate={onNavigate} onDropTracks={onDropTracks} onMenuOpenChange={onMenuOpenChange} />
})

type PlaylistItemProps = {
  playlist: PlaylistSummary
  playing: boolean | null
  /** Only the owner can move the playlist to a folder. */
  owned: boolean
  collapsed: boolean
  labelClass: string
  onNavigate: () => void
  onPlay: (playlist: PlaylistSummary) => void
  onDropTracks: (playlist: PlaylistSummary, tracks: TrackSummary[]) => Promise<unknown>
  onMenuOpenChange?: (open: boolean) => void
  onDragStateChange?: (active: boolean) => void
}

/** Memoized with stable props, so a long list of playlists renders again only where something changed. */
const PlaylistItem = memo(function PlaylistItem({ playlist, playing, owned, collapsed, labelClass, onNavigate, onPlay, onDropTracks, onMenuOpenChange, onDragStateChange }: PlaylistItemProps) {
  const entries = useMemo<MenuEntry[]>(() => [{ label: 'Play', icon: <Play />, onSelect: () => onPlay(playlist), disabled: playlist.trackCount === 0 }], [playlist, onPlay])
  return (
    <PlaylistRow
      to={`/playlist/${playlist.id}`}
      title={playlist.name}
      art={<PlaylistCover artworks={playlist.artworks} name={playlist.name} size={96} className="size-6 rounded-cover-sm" />}
      playing={playing}
      entries={entries}
      collapsed={collapsed}
      labelClass={labelClass}
      onNavigate={onNavigate}
      drag={owned ? { kind: 'playlist', id: playlist.id, title: playlist.name } : undefined}
      onDropTracks={owned || playlist.collaboratorRole ? tracks => onDropTracks(playlist, tracks) : undefined}
      onMenuOpenChange={onMenuOpenChange}
      onDragStateChange={onDragStateChange}
    />
  )
})

type MixItemProps = {
  mix: MixSummary
  playing: boolean | null
  collapsed: boolean
  labelClass: string
  onNavigate: () => void
  onPlay: (mix: MixSummary) => void
  onEdit: (mix: MixSummary) => Promise<unknown>
  onMenuOpenChange?: (open: boolean) => void
  onDragStateChange?: (active: boolean) => void
}

/** One of the user's custom mixes. Songs are not dropped on it: it picks its own. */
const MixItem = memo(function MixItem({ mix, playing, collapsed, labelClass, onNavigate, onPlay, onEdit, onMenuOpenChange, onDragStateChange }: MixItemProps) {
  const entries = useMemo<MenuEntry[]>(() => [
    { label: 'Play', icon: <Play />, onSelect: () => onPlay(mix), disabled: mix.trackCount === 0 },
    { label: 'Edit mix…', icon: <Pencil />, onSelect: async () => { await onEdit(mix); return false } },
  ], [mix, onPlay, onEdit])
  return (
    <PlaylistRow
      to={`/mix/${mix.id}`}
      title={mix.name}
      art={<MixCover artworks={mix.artworks} name={mix.name} custom={mix.custom} className="size-6 rounded-cover-sm" />}
      playing={playing}
      entries={entries}
      collapsed={collapsed}
      labelClass={labelClass}
      onNavigate={onNavigate}
      drag={mix.trackCount ? { kind: 'mix', id: mix.id, title: mix.name } : undefined}
      onMenuOpenChange={onMenuOpenChange}
      onDragStateChange={onDragStateChange}
    />
  )
})

type PlaylistRowProps = {
  to: string
  title: string
  detail?: string
  art: ReactNode
  /** Whether it is the collection playing now, and if so whether playback is running. */
  playing: boolean | null
  entries: MenuEntry[]
  /** Folded to a rail: the cover alone, named by a tooltip. */
  collapsed: boolean
  /** How the name and the count fade as the sidebar folds, as the navigation's labels do. */
  labelClass: string
  onNavigate: () => void
  /** Resolves once the songs are in, or rejects: the row says which in place of its count. */
  onDropTracks?: (tracks: TrackSummary[]) => Promise<unknown>
  drag?: CollectionDrag
  onMenuOpenChange?: (open: boolean) => void
  onDragStateChange?: (active: boolean) => void
}

/** How long a row says songs dropped on it went in. A failure stays as long as the heart's does. */
const DROPPED_MS = 2500

/** What songs dropped on a row came to: still going in, in, or refused and why. */
type Dropped = { state: 'pending' | 'done' } | { state: 'failed'; message: string }

type RowMenuOpening = {
  anchor: { getBoundingClientRect: () => DOMRect }
  keyboard: boolean
  opener: HTMLElement | null
}

function PlaylistRow({ to, title, detail, art, playing, entries, collapsed, labelClass, onNavigate, onDropTracks, drag, onMenuOpenChange, onDragStateChange }: PlaylistRowProps) {
  const [over, setOver] = useState(false)
  const [dropped, setDropped] = useState<Dropped | null>(null)
  const [opening, setOpening] = useState<RowMenuOpening | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuId = useId()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pressTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const clearPress = () => clearTimeout(pressTimer.current)
  useEffect(() => () => {
    clearTimeout(timer.current)
    clearTimeout(pressTimer.current)
  }, [])
  useLayoutEffect(() => {
    if (!opening || !onMenuOpenChange) return
    onMenuOpenChange(true)
    return () => onMenuOpenChange(false)
  }, [opening, onMenuOpenChange])
  const showMenu = (x: number, y: number, keyboard: boolean) => {
    const active = document.activeElement
    setOpening({
      anchor: { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) },
      keyboard,
      opener: active instanceof HTMLElement && active !== document.body ? active : null,
    })
    setMenuOpen(true)
  }
  const songsOf = useDroppedMusic()
  // Songs, or an album or playlist card, whose songs load first.
  const drop = (music: MusicDrag) => {
    clearTimeout(timer.current)
    setDropped({ state: 'pending' })
    const settle = (next: Dropped, ms: number) => {
      setDropped(next)
      timer.current = setTimeout(() => setDropped(null), ms)
    }
    const added = music.kind === 'tracks' ? onDropTracks!(music.drag.tracks) : songsOf(music).then(tracks => onDropTracks!(tracks))
    added.then(
      value => {
        if (value === false) setDropped(null)
        else settle({ state: 'done' }, DROPPED_MS)
      },
      (error: unknown) => settle({ state: 'failed', message: errorMessage(error) }, FAILURE_MS),
    )
  }
  const said = dropped?.state === 'done' ? (to === '/liked' ? 'Saved' : 'Added') : dropped?.state === 'failed' ? (to === '/liked' ? 'Couldn’t save' : 'Couldn’t add') : null
  const accepts = (event: DragEvent) => Boolean(onDropTracks && draggedMusic(event))
  const link = (
    <NavLink
      to={to}
      onClick={onNavigate}
      draggable={Boolean(drag)}
      onDragStart={drag && (event => {
        onDragStateChange?.(true)
        startCollectionDrag(event, drag)
      })}
      onDragEnd={drag && (() => {
        onDragStateChange?.(false)
        endTrackDrag()
      })}
      onDragOver={event => {
        if (!accepts(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      // Moving onto the row's own cover or title is not leaving it.
      onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false) }}
      onDrop={event => {
        const music = draggedMusic(event)
        setOver(false)
        if (!onDropTracks || !music) return
        event.preventDefault()
        drop(music)
      }}
      className={cn(
        'flex items-center gap-2 overflow-hidden rounded-lg text-sm text-sidebar-foreground/85 outline-none transition-colors hover:bg-sidebar-accent/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-sidebar-accent-foreground',
        // Folded: a square under the navigation's icons, the cover centred in it.
        // A folded rail can be on a touch tablet: the cover's hit area reaches 44 px.
        collapsed ? 'touch-target relative mx-0.5 w-8 p-1' : 'px-2 py-1.5 pointer-coarse:min-h-11',
        over && 'bg-sidebar-accent ring-2 ring-primary',
      )}
    >
      <span className="flex shrink-0">{art}</span>
      <span className={cn('flex min-w-0 flex-1 items-center gap-1.5', labelClass)}>
        <span dir="auto" className="min-w-0 truncate whitespace-nowrap">{title}</span>
      </span>
      {dropped
        ? (
            <span aria-hidden className={cn('flex shrink-0 items-center gap-1 whitespace-nowrap text-xs', dropped.state === 'failed' ? 'text-destructive' : 'text-muted-foreground', labelClass)}>
              {dropped.state === 'pending' ? <Spinner label={null} className="size-3" /> : dropped.state === 'done' ? <Check className="size-3 text-primary" /> : <CircleAlert className="size-3" />}
              {said}
            </span>
          )
        : playing !== null
          ? <Equalizer playing={playing} className={cn('h-3 shrink-0', labelClass)} />
          : detail && <span className={cn('shrink-0 whitespace-nowrap text-xs text-muted-foreground', labelClass)}>{detail}</span>}
    </NavLink>
  )
  return (
    <div
      data-state={menuOpen ? 'open' : undefined}
      onContextMenu={event => {
        if (!event.currentTarget.contains(event.target as Node) || event.defaultPrevented) return
        clearPress()
        event.preventDefault()
        showMenu(event.clientX, event.clientY, false)
      }}
      onKeyDown={event => {
        if (!event.currentTarget.contains(event.target as Node) || event.defaultPrevented) return
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
        event.preventDefault()
        const rect = (event.target as HTMLElement).getBoundingClientRect()
        showMenu(rect.left, rect.bottom, true)
      }}
      onPointerDown={event => {
        clearPress()
        if (!event.currentTarget.contains(event.target as Node) || event.defaultPrevented) return
        if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return
        const { clientX, clientY } = event
        pressTimer.current = setTimeout(() => showMenu(clientX, clientY, false), 700)
      }}
      onPointerUp={clearPress}
      onPointerMove={clearPress}
      onPointerCancel={clearPress}
    >
      {link}
      {/* Read out apart from the link, whose name stays the playlist's. */}
      <span role="status" className="sr-only">
        {dropped?.state === 'done' && `${to === '/liked' ? 'Saved to' : 'Added to'} ${title}`}
        {dropped?.state === 'failed' && `${to === '/liked' ? 'Couldn’t save to' : 'Couldn’t add to'} ${title}. ${dropped.message}`}
      </span>
      {opening && (
        <AnchoredMenu
          id={menuId}
          opener={opening.opener}
          entries={entries}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          anchor={opening.anchor}
          context
          keyboard={opening.keyboard}
          onCloseAutoFocus={event => {
            event.preventDefault()
            opening.opener?.focus({ preventScroll: true })
            setOpening(null)
          }}
        />
      )}
    </div>
  )
}
