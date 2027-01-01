import { useDesktop } from '@/desktop/context'
import { desktopBridge, desktopOs, isDesktopRuntime, type DesktopCommand } from '@/lib/desktop'
import { lazy } from '@/lib/lazy'
import { useEventCallback } from '@/lib/use-event-callback'
import { OfflineIndicator } from '@/offline/OfflineIndicator'
import { PageFailure } from '@/offline/OfflinePage'
import type { PlaylistSummary, User } from '@squirmy/contracts'
import { House, Library, PanelLeftOpen, Search } from 'lucide-react'
import { memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { NavLink, Outlet, useLocation } from 'react-router'
import { ArtworkBackdrop } from '@/components/music/ArtworkBackdrop'
import type { NowPlayingPane } from '@/components/player/NowPlaying'
import { ListenTogetherProvider } from '@/components/player/ListenTogether'
import { MiniPlayer, PlayerBar } from '@/components/player/PlayerBar'
import { canPopOut, usePopOut } from '@/components/player/pop-out'
import { toggleMute } from '@/components/player/mute'
import { usePreloadNextArtwork } from '@/components/player/use-next-artwork'
import { SettingsDialogContext, type SettingsOpenOptions, type SettingsSection } from '@/components/settings/settings-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useAppearance } from '@/lib/appearance'
import { artworkVariables, backdropFlat } from '@/lib/backdrop'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { useLibraryCommands } from '@/player/library-context'
import { PlaybackVisibilityContext, usePlayer } from '@/player/player-context'
import { letterIsTaken } from '@/player/shortcuts'
import { BackBreadcrumb } from './BackBreadcrumb'
import { ErrorBoundary, ErrorMessage } from './ErrorBoundary'
import { LazyDialog } from './LazyDialog'
import { PageBackdropContext, type BackdropClaim } from './page-backdrop'
import { ScrollContainerContext } from './scroll-context'
import { useScrollMemory } from './scroll-memory'
import { ShellNotices } from './ShellNotices'
import { Sidebar, type SidebarFolders } from './Sidebar'
import { SidebarResizeHandle } from './SidebarResizeHandle'
import { readSidePanel, SIDE_PANEL_QUERY, writeSidePanel, type SidePanelPane } from './side-panel-state'
import {
  applySidebarWidth, clampSidebarWidth, MOBILE_QUERY, readSidebarCollapsed, readSidebarWidth, SIDEBAR_MIN_WIDTH, sidebarMaxWidth, writeSidebarCollapsed, writeSidebarWidth,
} from './sidebar-state'

const NowPlaying = lazy(() => import('@/components/player/NowPlaying').then(module => ({ default: module.NowPlaying })))
const PopOutPlayer = lazy(() => import('@/components/player/PopOutPlayer').then(module => ({ default: module.PopOutPlayer })))
const SidePanel = lazy(() => import('./SidePanel').then(module => ({ default: module.SidePanel })))
const ShortcutsDialog = lazy(() => import('./ShortcutsDialog').then(module => ({ default: module.ShortcutsDialog })))

/** `lastFm`: what Last.fm answered, while the dialog it opened stays open. */
export type SettingsDialogState = { open: boolean; section: SettingsSection; lastFm?: string; sso?: string; onOpenChange: (open: boolean) => void; onSectionChange: (section: SettingsSection) => void }
/** What the command palette can do to the shell itself, beside what the player does. */
export type ShellCommands = {
  /** The panel beside the page in a wide window, else Now Playing's queue pane. */
  toggleQueue: () => void
  queueOpen: boolean
  toggleLyrics: () => void
  lyricsOpen: boolean
  openNowPlaying: () => void
  toggleSidebar: () => void
  openSettings: (section?: SettingsSection) => void
  showShortcuts: () => void
  /** Pops the player out into its own window; left out where the browser cannot. */
  togglePopOut?: () => void
  poppedOut: boolean
}
export type SearchDialogState = { open: boolean; onOpenChange: (open: boolean) => void; commands: ShellCommands }

type AppShellProps = {
  user: User
  playlists: PlaylistSummary[]
  folders?: SidebarFolders
  /** "24 songs" beside Liked Songs. */
  likedCount: string
  onPlayPlaylist: (playlist: PlaylistSummary) => void
  onPlayLiked: () => void
  onLogout: () => void
  /** The dialogs fetch their own data, so the pages render them; the shell says when they are open. */
  renderSearch: (state: SearchDialogState) => ReactNode
  renderSettings: (state: SettingsDialogState) => ReactNode
}

type NowPlayingView = { open: boolean; pane: NowPlayingPane }

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** The elements Tab reaches in `root`, in order. */
function tabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(element => element.tabIndex >= 0 && !element.closest('[inert]'))
}

/**
 * Keeps Tab and Shift+Tab inside `panel`, a modal part of the shell, wrapping at its ends. A
 * menu or dialog opened from it renders in a portal and keeps focus itself.
 */
function keepTabIn(panel: HTMLElement, event: KeyboardEvent) {
  const items = tabbables(panel)
  if (!items.length) return
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  if (active && !panel.contains(active) && active.closest('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]')) return
  if (event.shiftKey && (active === first || !panel.contains(active))) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
    event.preventDefault()
    first.focus()
  }
}

// ⌘B is bold in rich text, so it stays there; plain fields have no use for it.
const isEditable = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('[contenteditable]:not([contenteditable="false"])'))

/** The shortcut's key, from the key's position when the layout types another letter there (Cyrillic, Greek). */
function shortcutKey(event: KeyboardEvent): string {
  const key = event.key.toLowerCase()
  if (key === 'k' || key === 'b' || key === ',' || key === 'f') return key
  return event.code === 'KeyK' ? 'k' : event.code === 'KeyB' ? 'b' : event.code === 'Comma' ? ',' : event.code === 'KeyF' ? 'f' : key
}

/** The letter of a key press, by position on layouts that type another alphabet there. */
function letterOf(event: KeyboardEvent): string {
  const key = event.key.length === 1 ? event.key.toLowerCase() : ''
  if (/^[a-z/?]$/.test(key)) return key
  return /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : key
}

/**
 * The signed-in app: the sidebar, the page, the queue or lyrics beside it in a wide window, and
 * the player along the bottom.
 * Below 768px the sidebar is a drawer and the player a small bar.
 *
 * Memoized, and it reads no playback state itself: the session changes many times a second while
 * something plays, and only the parts that show it (`ShellPlayer`, `ShellNowPlaying`,
 * `SidePanel`, the sidebar's playing marker) render again for it.
 */
export const AppShell = memo(function AppShell({ user, playlists, folders, likedCount, onPlayPlaylist, onPlayLiked, onLogout, renderSearch, renderSettings }: AppShellProps) {
  const { pathname } = useLocation()
  const frame = useRef<HTMLDivElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)

  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches)
  // A page on a cover's colors (`usePageBackdrop`): the backdrop behind the pane, and the artwork
  // palette over it for the page and what floats over it (the phone's top bar and drawer button).
  const [backdropClaim, setBackdropClaim] = useState<BackdropClaim | null>(null)
  const { resolved: appearance, overrideBackdrop } = useAppearance()
  const backdrop = overrideBackdrop ? null : (backdropClaim?.artwork ?? null)
  const onArtwork = useMemo(() => (backdrop ? artworkVariables(appearance, backdropFlat(backdrop, appearance)) as CSSProperties : undefined), [backdrop, appearance])
  const topBar = useTopBar(mobile ? scroller : null, pathname)
  const [collapsed, setCollapsed] = useState(readSidebarCollapsed)
  const [drawerOpen, setDrawerOpen] = useState(false)
  // Only the room the frame leaves the sidebar matters, so resizing the window renders when that changes.
  const [maxWidth, setMaxWidth] = useState(() => sidebarMaxWidth(window.innerWidth))
  // The open sidebar's width is kept as set; what shows is clamped to the room there is now.
  const [preferredWidth, setPreferredWidth] = useState(() => {
    const width = readSidebarWidth()
    // Before the first layout: applied in an effect, the sidebar would first be laid out at the
    // default width and then animate to the saved one on every load.
    applySidebarWidth(clampSidebarWidth(width, window.innerWidth))
    return width
  })
  const sidebarWidth = Math.round(Math.min(Math.max(preferredWidth, SIDEBAR_MIN_WIDTH), maxWidth))
  // Off for a frame when the layout switches between drawer and sidebar, and while a drag sizes it.
  const [transitions, setTransitions] = useState(true)
  const [tracking, setTracking] = useState(false)

  const [searchOpen, setSearchOpen] = useState(false)
  const [settings, setSettings] = useState<{ open: boolean; section: SettingsSection; lastFm?: string; sso?: string }>({ open: false, section: 'playback' })
  const [nowPlaying, setNowPlaying] = useState<NowPlayingView>({ open: false, pane: 'art' })
  // Kept while the window is too narrow for it, so it is back when there is room again.
  const [savedPanel, setSavedPanel] = useState(readSidePanel)
  const docks = useMediaQuery(SIDE_PANEL_QUERY)
  const panel = docks ? savedPanel : null
  const shownPane = nowPlaying.open ? nowPlaying.pane : panel
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const popOut = usePopOut()
  const desktop = useDesktop()
  const macWindow = desktopOs() === 'darwin' && !desktop?.fullscreen
  const besideLights = macWindow && !mobile && !collapsed
  const windowsPane = desktopOs() === 'win32' && !desktop?.fullscreen && !mobile
  const setChrome = desktop?.setChrome
  useLayoutEffect(() => {
    setChrome?.(previous => ({
      ...previous, sidebarWidth, collapsed, mobile, drawerOpen, transitions: transitions && !tracking, onArtwork,
      modalOpen: previous?.modalOpen ?? false, nowPlayingOpen: nowPlaying.open,
      queueOpen: shownPane === 'queue',
      lyricsOpen: shownPane === 'lyrics',
    }))
  }, [setChrome, sidebarWidth, collapsed, mobile, drawerOpen, transitions, tracking, onArtwork, nowPlaying.open, shownPane])
  useLayoutEffect(() => () => setChrome?.(undefined), [setChrome])

  // One dialog at a time: each shortcut closes the others.
  const openSettings = useCallback((section: SettingsSection = 'playback', options: SettingsOpenOptions = {}) => {
    setDrawerOpen(false)
    setSearchOpen(false)
    setSettings({ open: true, section, lastFm: options.lastFm, sso: options.sso })
  }, [])
  const settingsController = useMemo(() => ({ openSettings }), [openSettings])
  const openSearch = useCallback(() => {
    setDrawerOpen(false)
    setSettings(current => (current.open ? { ...current, open: false } : current))
    setSearchOpen(true)
  }, [])

  const setSidebarCollapsed = useCallback((next: boolean) => {
    setCollapsed(next)
    writeSidebarCollapsed(next)
  }, [])
  const toggleSidebar = useCallback(() => {
    if (mobile) setDrawerOpen(open => !open)
    else setSidebarCollapsed(!collapsed)
  }, [mobile, collapsed, setSidebarCollapsed])
  // The latest toggle, for the shortcut's listener.
  const toggleShortcut = useRef(toggleSidebar)
  useEffect(() => { toggleShortcut.current = toggleSidebar })

  useScrollMemory(scroller)

  // Arriving on another page closes what covers it (the drawer, Now Playing), whatever led there.
  const [shownPath, setShownPath] = useState(pathname)
  if (shownPath !== pathname) {
    setShownPath(pathname)
    setDrawerOpen(false)
    setNowPlaying(now => (now.open ? { ...now, open: false } : now))
  }
  const currentPath = useRef(pathname)
  useEffect(() => { currentPath.current = pathname })

  useEffect(() => {
    const query = window.matchMedia(MOBILE_QUERY)
    const update = () => {
      setTransitions(false)
      setMobile(query.matches)
      setDrawerOpen(false)
    }
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (transitions) return
    let inner = 0
    const outer = requestAnimationFrame(() => { inner = requestAnimationFrame(() => setTransitions(true)) })
    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [transitions])

  useLayoutEffect(() => {
    const element = frame.current
    if (!element) return
    const measure = () => setMaxWidth(sidebarMaxWidth(element.clientWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => { applySidebarWidth(sidebarWidth) }, [sidebarWidth])

  // The shell's notices float above the player, whatever height it has now (a stacked transport or the status line adds to it).
  useLayoutEffect(() => {
    const element = bottom.current
    if (!element) return
    const root = document.documentElement
    const measure = () => root.style.setProperty('--player-height', `${element.offsetHeight}px`)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--player-height')
    }
  }, [])

  const searchOpenRef = useRef(searchOpen)
  useEffect(() => { searchOpenRef.current = searchOpen })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isDesktopRuntime()) return
      // Shift and Alt combinations belong to the browser (⌘⇧B shows the bookmarks bar).
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      const key = shortcutKey(event)
      // ⌘F searches the music; pressed again with the search open, it is the browser's Find.
      if (key === 'f' && searchOpenRef.current) return
      if (key !== 'k' && key !== ',' && key !== 'f' && !(key === 'b' && !isEditable(event.target))) return
      event.preventDefault()
      // Held down, the key repeats; the first press is the one that counts.
      if (event.repeat) return
      if (key === 'k') {
        setDrawerOpen(false)
        setSettings(current => (current.open ? { ...current, open: false } : current))
        setSearchOpen(open => !open)
      } else if (key === 'f') {
        openSearch()
      } else if (key === 'b') {
        toggleShortcut.current()
      } else {
        openSettings()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openSettings, openSearch])

  const togglePane = useCallback((pane: SidePanelPane) => {
    if (!docks || nowPlaying.open) return setNowPlaying(now => ({ open: !(now.open && now.pane === pane), pane }))
    // What had focus in the panel goes with it: the player's button for the pane takes it over.
    if (document.activeElement?.closest('[data-side-panel]')) document.querySelector<HTMLElement>(`[data-pane-toggle="${pane}"]`)?.focus()
    const next = panel === pane ? null : pane
    setSavedPanel(next)
    writeSidePanel(next)
  }, [docks, nowPlaying.open, panel])
  const toggleQueue = useCallback(() => togglePane('queue'), [togglePane])
  const toggleLyrics = useCallback(() => togglePane('lyrics'), [togglePane])
  const closePanel = useCallback(() => { if (panel) togglePane(panel) }, [panel, togglePane])
  const expandPanel = useCallback(() => { if (panel) setNowPlaying({ open: true, pane: panel }) }, [panel])
  const openNowPlaying = useCallback(() => setNowPlaying(now => ({ ...now, open: true })), [])
  const showShortcuts = useCallback(() => {
    setSearchOpen(false)
    setShortcutsOpen(true)
  }, [])
  const popOutSupported = canPopOut()
  const commands = useMemo<ShellCommands>(() => ({
    toggleQueue,
    queueOpen: shownPane === 'queue',
    toggleLyrics,
    lyricsOpen: shownPane === 'lyrics',
    openNowPlaying,
    toggleSidebar,
    openSettings,
    showShortcuts,
    togglePopOut: popOutSupported ? popOut.toggle : undefined,
    poppedOut: desktop?.miniPlayerOpen ?? popOut.popped !== null,
  }), [toggleQueue, shownPane, toggleLyrics, openNowPlaying, toggleSidebar, openSettings, showShortcuts, popOutSupported, popOut.toggle, popOut.popped, desktop?.miniPlayerOpen])

  const nativeCommand = useEventCallback((command: DesktopCommand) => {
    if (desktop?.selecting) return
    switch (command) {
      case 'settings': return openSettings()
      case 'search': return openSearch()
      case 'toggle-sidebar': return toggleSidebar()
      case 'toggle-now-playing': return setNowPlaying(now => ({ ...now, open: !now.open }))
      case 'toggle-lyrics': return toggleLyrics()
      case 'toggle-queue': return toggleQueue()
      case 'toggle-mini-player': return popOut.toggle()
      case 'shortcuts': return showShortcuts()
    }
  })
  useEffect(() => desktopBridge()?.onCommand(nativeCommand), [nativeCommand])
  const showingShortcuts = shortcutsOpen || !!desktop?.returnToDesktop
  const changeShortcuts = (open: boolean) => {
    setShortcutsOpen(open)
    if (!open && desktop?.returnToDesktop) {
      desktop.setReturnToDesktop(false)
      openSettings('desktop')
    }
  }

  // The open drawer is modal: it takes focus, keeps Tab inside it, closes on Escape and gives focus back.
  const drawerShown = mobile && drawerOpen
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!drawerShown) return
    const openerButton = opener.current
    const openedOn = currentPath.current
    const drawer = () => frame.current?.querySelector<HTMLElement>(':scope > aside') ?? null
    const focusFirst = requestAnimationFrame(() => {
      const panel = drawer()
      if (panel && !panel.contains(document.activeElement)) tabbables(panel)[0]?.focus()
    })
    const onKeyDown = (event: KeyboardEvent) => {
      const panel = drawer()
      if (event.defaultPrevented || !panel) return
      if (event.key === 'Escape') return setDrawerOpen(false)
      if (event.key === 'Tab') keepTabIn(panel, event)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(focusFirst)
      document.removeEventListener('keydown', onKeyDown)
      requestAnimationFrame(() => {
        const active = document.activeElement
        if (active && active !== document.body && !drawer()?.contains(active)) return
        // After a link was followed, focus goes to the new page rather than back to the button.
        if (currentPath.current !== openedOn) document.getElementById('main-content')?.focus({ preventScroll: true })
        else openerButton?.focus()
      })
    }
  }, [drawerShown])

  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const onSidebarToggle = useCallback(() => (mobile ? setDrawerOpen(false) : setSidebarCollapsed(!collapsed)), [mobile, collapsed, setSidebarCollapsed])
  const onOpenSettings = useCallback(() => openSettings(), [openSettings])
  const onSearchOpenChange = useCallback((open: boolean) => setSearchOpen(open), [])
  // Last.fm's answer is for the visit it came back to: closing the dialog lets it go.
  const onSettingsOpenChange = useCallback((open: boolean) => setSettings(current => ({ ...current, open, lastFm: open ? current.lastFm : undefined, sso: open ? current.sso : undefined })), [])
  const onSettingsSectionChange = useCallback((section: SettingsSection) => setSettings(current => ({ ...current, section })), [])

  return (
    <SettingsDialogContext value={settingsController}>
      <ListenTogetherProvider>
        <a
          href="#main-content"
          className="sr-only rounded-lg border bg-popover text-sm font-medium text-popover-foreground shadow-lg outline-none focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[60] focus:px-3 focus:py-2 focus-visible:ring-2 focus-visible:ring-ring"
          onClick={event => {
            event.preventDefault()
            document.getElementById('main-content')?.focus()
          }}
        >
          Skip to main content
        </a>
        {/*
          * The page is drawn edge to edge (viewport-fit=cover); the shell keeps everything clear of
          * a phone's notch and rounded corners. The bottom navigation clears the home indicator.
          */}
        <div ref={frame} data-shell-frame="" className="relative flex h-dvh overflow-hidden pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]">
          {mobile && (
            <button
              type="button"
              // A pointer target only: the drawer's own close button and Escape close it from the keyboard.
              aria-hidden
              tabIndex={-1}
              onClick={closeDrawer}
              className={cn('fixed inset-0 z-30 bg-black/55 transition-opacity duration-200', drawerOpen ? 'opacity-100' : 'pointer-events-none opacity-0')}
            />
          )}
          <Sidebar
            user={user}
            playlists={playlists}
            folders={folders}
            likedCount={likedCount}
            collapsed={!mobile && collapsed}
            mobile={mobile}
            mobileOpen={drawerOpen}
            transitions={transitions && !tracking}
            onToggle={onSidebarToggle}
            onNavigate={closeDrawer}
            onOpenSettings={onOpenSettings}
            onPlayPlaylist={onPlayPlaylist}
            onPlayLiked={onPlayLiked}
            onLogout={onLogout}
            onToggleMini={desktop ? popOut.toggle : undefined}
          />
          {!mobile && (
            <SidebarResizeHandle
              width={sidebarWidth}
              maxWidth={maxWidth}
              collapsed={collapsed}
              onTrackingChange={setTracking}
              onOpenChange={open => setSidebarCollapsed(!open)}
              onWidthChange={width => {
                setPreferredWidth(width)
                writeSidebarWidth(width)
              }}
            />
          )}

          {/* Everything behind the open drawer is inert, and covered while Now Playing fills the viewport. */}
          <PlaybackVisibilityContext value={!nowPlaying.open}>
          <div
            className={cn(
              'flex min-w-0 flex-1 flex-col',
              (besideLights || windowsPane) && '-mt-(--desktop-top)',
              macWindow && transitions && !tracking && 'transition-[margin-top] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] motion-reduce:transition-none',
            )}
            data-titlebar-header={besideLights ? (nowPlaying.open || desktop?.chrome?.modalOpen ? 'idle' : 'drag') : windowsPane ? 'idle' : undefined}
            inert={drawerShown}
          >
            {/* The strip to drag the window by. Before the page, so that its buttons and links there stay clickable. */}
            {windowsPane && <div aria-hidden className="desktop-drag pointer-events-none absolute inset-x-0 top-0 h-(--desktop-top)" />}
            <div className="relative flex min-h-0 flex-1">
              {/*
                * A page with no header bar (an album, an artist, a playlist) has the drawer button
                * floating over it; once it scrolls, a bar behind the button takes the page's title,
                * so the list goes under the bar rather than under the button.
                */}
              {mobile && topBar !== null && (
                <div aria-hidden style={onArtwork} className="absolute inset-x-0 top-0 z-20 flex h-12 items-center border-b bg-background/85 pl-12 pr-4 text-foreground backdrop-blur-md">
                  <span dir="auto" className="truncate text-sm font-semibold">{topBar}</span>
                </div>
              )}
              {mobile && (
                <button
                  ref={opener}
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  aria-label="Open sidebar"
                  aria-expanded={drawerOpen}
                  style={onArtwork}
                  // A 44px touch target around the 32px button.
                  className="absolute left-2 top-2 z-30 flex size-8 items-center justify-center rounded-md bg-background/70 text-foreground outline-none backdrop-blur-md after:absolute after:-inset-1.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <PanelLeftOpen aria-hidden className="size-5" />
                </button>
              )}
              {/* Behind the page, outside the scroll container, so it stays still while the page scrolls. */}
              <ArtworkBackdrop artwork={backdrop} appearance={appearance} />
              <main
                id="main-content"
                ref={setScroller}
                tabIndex={-1}
                style={onArtwork}
                data-on-artwork={backdrop ? '' : undefined}
                // Its own layer: a sticky page header stays under the phone's top bar and drawer button.
                // The scroll padding keeps what takes focus clear of a sticky header or the bar above.
                // It scrolls only up and down: rows that page sideways (rails) scroll inside themselves.
                className={cn(
                  'relative isolate min-w-0 flex-1 scroll-pt-14 overflow-y-auto overflow-x-hidden text-foreground outline-none [--gutter:1rem] has-[>[data-back-breadcrumb]]:[--breadcrumb-space:0.75rem] md:[--gutter:1.5rem]',
                  // The panel is under the window's own buttons then, so the page need not keep clear of them.
                  panel && '[--desktop-right:0px]',
                )}
              >
                <ScrollContainerContext value={scroller}>
                  <PageBackdropContext value={setBackdropClaim}>
                    <BackBreadcrumb />
                    {/* A page that fails shows a message in its place; the next page starts afresh. */}
                    <ErrorBoundary resetKey={pathname} fallback={props => <PageFailure {...props} />}>
                      <Outlet />
                    </ErrorBoundary>
                  </PageBackdropContext>
                </ScrollContainerContext>
              </main>
              {panel && (
                <aside
                  data-side-panel=""
                  aria-label={panel === 'queue' ? 'Queue' : 'Lyrics'}
                  // The page stays live beside it, so Escape closes it only from inside, and not from its menus, which are portals.
                  onKeyDown={event => {
                    if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
                    event.preventDefault()
                    closePanel()
                  }}
                  className={cn('relative w-[21rem] shrink-0 border-l bg-background', windowsPane && 'pt-(--desktop-top)')}
                >
                  <ErrorBoundary resetKey={panel}>
                    <Suspense fallback={null}>
                      <SidePanel pane={panel} shown={!nowPlaying.open} onExpand={expandPanel} onClose={closePanel} />
                    </Suspense>
                  </ErrorBoundary>
                </aside>
              )}
            </div>

            <div ref={bottom} className="shrink-0">
              <OfflineIndicator />
              <ShellPlayer mobile={mobile} nowPlaying={nowPlaying} setNowPlaying={setNowPlaying} commands={commands} />
              {mobile && <PhoneNavigation />}
            </div>
          </div>
          </PlaybackVisibilityContext>

          <ShellNowPlaying nowPlaying={nowPlaying} setNowPlaying={setNowPlaying} />
          <ShellNotices />
        </div>
        <ShellShortcuts commands={commands} onSearch={openSearch} miniFailed={popOut.failure} />
        <LazyDialog open={showingShortcuts} onClose={() => changeShortcuts(false)} title="Keyboard shortcuts">
          <ShortcutsDialog open={showingShortcuts} onOpenChange={changeShortcuts} />
        </LazyDialog>
        {popOut.popped && <PopOutMount target={popOut.popped} />}
        {renderSearch({ open: searchOpen, onOpenChange: onSearchOpenChange, commands })}
        {renderSettings({ open: settings.open, section: settings.section, lastFm: settings.lastFm, sso: settings.sso, onOpenChange: onSettingsOpenChange, onSectionChange: onSettingsSectionChange })}
      </ListenTogetherProvider>
    </SettingsDialogContext>
  )
})

/** The same three destinations, in the same order, as the native tab bars. */
function PhoneNavigation() {
  return (
    <nav aria-label="Browse" className="flex border-t border-sidebar-border bg-sidebar pb-[env(safe-area-inset-bottom)]">
      {([
        ['/', 'Home', House],
        ['/library', 'Library', Library],
        ['/search', 'Search', Search],
      ] as const).map(([to, name, Icon]) => (
        <NavLink
          key={to}
          to={to}
          className="group flex min-h-14 flex-1 flex-col items-center justify-center gap-1 rounded-md text-xs font-medium text-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:font-bold aria-[current=page]:text-sidebar-foreground dark:aria-[current=page]:text-primary [@media(max-height:32rem)]:min-h-11 [@media(max-height:32rem)]:flex-row [@media(max-height:32rem)]:gap-2"
        >
          <Icon aria-hidden className="size-5 group-aria-[current=page]:text-primary group-aria-[current=page]:stroke-[2.5]" />
          {name}
        </NavLink>
      ))}
    </nav>
  )
}

function PopOutMount({ target }: { target: Window }) {
  return (
    <ErrorBoundary resetKey={target} fallback={({ error, retry }) => createPortal(
      <ErrorMessage error={error} onRetry={retry} className="px-3 py-6" headingLevel={1} />,
      target.document.body,
    )}>
      <Suspense fallback={null}><PopOutPlayer target={target} /></Suspense>
    </ErrorBoundary>
  )
}

/** The heart for the track playing now. */
function useCurrentLike() {
  const { state } = usePlayer()
  const library = useLibraryCommands()
  const track = state.current?.track
  const liked = track?.liked ?? false
  const toggleLike = () => { if (track) library.setSaved({ type: 'track', id: track.id, title: track.title }, !liked) }
  return { liked, toggleLike }
}

/**
 * The letter keys, which reach the app wherever focus is but in a field, a menu or a dialog
 * (`letterIsTaken`): M mutes, S shuffles, R repeats, L saves the song playing, Q and Y show the
 * queue and lyrics, / searches and ? lists them all. It renders nothing; it reads the session
 * to know the song and the volume.
 */
function ShellShortcuts({ commands, onSearch, miniFailed }: { miniFailed: boolean; commands: ShellCommands; onSearch: () => void }) {
  const { state, controls } = usePlayer()
  const library = useLibraryCommands()
  useEffect(() => {
    if (miniFailed) controls.tell({ tone: 'error', message: 'Couldn’t open Mini Player. Try again.' })
  }, [controls, miniFailed])
  const latest = useRef({ state, commands, onSearch })
  useEffect(() => { latest.current = { state, commands, onSearch } })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (letterIsTaken(event)) return
      const letter = letterOf(event)
      // ? is Shift with / on most layouts; every other letter is pressed alone.
      if (event.shiftKey && letter !== '?') return
      const { state, commands, onSearch } = latest.current
      const track = state.current?.track
      const deviceId = state.activeDeviceId ?? state.thisDeviceId
      const run: Record<string, (() => void) | undefined> = {
        m: () => toggleMute(state.volume, deviceId, volume => controls.setVolume(volume)),
        s: () => controls.setShuffle(!state.shuffle),
        r: controls.cycleRepeat,
        l: track && (() => void library.setSaved({ type: 'track', id: track.id, title: track.title }, !track.liked)),
        q: commands.toggleQueue,
        y: track || commands.lyricsOpen ? commands.toggleLyrics : undefined,
        '/': onSearch,
        '?': commands.showShortcuts,
      }
      const action = run[letter]
      if (!(letter in run)) return
      event.preventDefault()
      if (event.repeat || !action) return
      action()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [controls, library])
  return null
}

type ShellPlayerProps = {
  mobile: boolean
  nowPlaying: NowPlayingView
  setNowPlaying: Dispatch<SetStateAction<NowPlayingView>>
  commands: ShellCommands
}

/** The player along the bottom: the full bar on a desktop, the small one on a phone. */
function ShellPlayer({ mobile, nowPlaying, setNowPlaying, commands }: ShellPlayerProps) {
  const player = usePlayer()
  const { liked, toggleLike } = useCurrentLike()
  const openNowPlaying = () => setNowPlaying(now => ({ ...now, open: true }))
  usePreloadNextArtwork(player.state, nowPlaying.open)
  if (mobile) return <MiniPlayer player={player} liked={liked} onToggleLike={toggleLike} onOpenNowPlaying={openNowPlaying} />
  return (
    <PlayerBar
      player={player}
      liked={liked}
      onToggleLike={toggleLike}
      queueOpen={commands.queueOpen}
      onToggleQueue={commands.toggleQueue}
      lyricsOpen={commands.lyricsOpen}
      onToggleLyrics={commands.toggleLyrics}
      onOpenNowPlaying={openNowPlaying}
      onTogglePopOut={commands.togglePopOut}
      poppedOut={commands.poppedOut}
    />
  )
}

function ShellNowPlaying({ nowPlaying, setNowPlaying }: Pick<ShellPlayerProps, 'nowPlaying' | 'setNowPlaying'>) {
  const [mounted, setMounted] = useState(nowPlaying.open)
  if (nowPlaying.open && !mounted) setMounted(true)
  if (!mounted) return null
  return (
    <ErrorBoundary
      resetKey={nowPlaying.open}
      fallback={({ error, retry }) => (
        <Dialog open={nowPlaying.open} onOpenChange={open => setNowPlaying(now => ({ ...now, open }))}>
          <DialogContent title="Now Playing"><ErrorMessage error={error} onRetry={retry} className="py-6" /></DialogContent>
        </Dialog>
      )}
    >
      <Suspense fallback={null}>
        <NowPlaying
          open={nowPlaying.open}
          onOpenChange={open => setNowPlaying(now => ({ ...now, open }))}
          pane={nowPlaying.pane}
          onPaneChange={pane => setNowPlaying(now => ({ ...now, pane }))}
        />
      </Suspense>
    </ErrorBoundary>
  )
}

/**
 * The title for the phone's top bar while a page with no header bar of its own is scrolled,
 * else null. A page with a `PageHeader` has its own sticky bar.
 */
function useTopBar(scroller: HTMLElement | null, pathname: string): string | null {
  const [title, setTitle] = useState<string | null>(null)
  useEffect(() => {
    if (!scroller) return
    const update = () => {
      const own = scroller.querySelector('[data-page-header]') !== null
      setTitle(!own && scroller.scrollTop > 4 ? scroller.querySelector('h1')?.textContent ?? '' : null)
    }
    // After the new page has drawn (and Back has restored its place).
    const frame = requestAnimationFrame(update)
    scroller.addEventListener('scroll', update, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', update)
    }
  }, [scroller, pathname])
  return scroller ? title : null
}
