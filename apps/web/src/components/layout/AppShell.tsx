import { OfflineIndicator } from '@/offline/OfflineIndicator'
import type { PlaylistSummary, User } from '@squirmy/contracts'
import { House, Library, PanelLeftOpen, Search } from 'lucide-react'
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { NavLink, Outlet, useLocation } from 'react-router'
import { ArtworkBackdrop } from '@/components/music/ArtworkBackdrop'
import { NowPlaying, type NowPlayingPane } from '@/components/player/NowPlaying'
import { ListenTogetherProvider } from '@/components/player/ListenTogether'
import { MiniPlayer, PlayerBar } from '@/components/player/PlayerBar'
import { canPopOut, usePopOut } from '@/components/player/pop-out'
import { toggleMute } from '@/components/player/mute'
import { QueuePanel } from '@/components/player/Queue'
import { usePreloadNextArtwork } from '@/components/player/use-next-artwork'
import { SettingsDialogContext, type SettingsOpenOptions, type SettingsSection } from '@/components/settings/settings-dialog'
import { useAppearance } from '@/lib/appearance'
import { artworkVariables, backdropFlat } from '@/lib/backdrop'
import { cn } from '@/lib/utils'
import { useLibrary } from '@/player/library-context'
import { hostControls, PlaybackVisibilityContext, usePlayer } from '@/player/player-context'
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
import {
  applySidebarWidth, clampSidebarWidth, MOBILE_QUERY, readSidebarCollapsed, readSidebarWidth, SIDEBAR_MIN_WIDTH, sidebarMaxWidth, writeSidebarCollapsed, writeSidebarWidth,
} from './sidebar-state'

const PopOutPlayer = lazy(() => import('@/components/player/PopOutPlayer').then(module => ({ default: module.PopOutPlayer })))
const ShortcutsDialog = lazy(() => import('./ShortcutsDialog').then(module => ({ default: module.ShortcutsDialog })))

/** `lastFm`: what Last.fm answered, while the dialog it opened stays open. */
export type SettingsDialogState = { open: boolean; section: SettingsSection; lastFm?: string; sso?: string; onOpenChange: (open: boolean) => void; onSectionChange: (section: SettingsSection) => void }
/** What the command palette can do to the shell itself, beside what the player does. */
export type ShellCommands = {
  /** The queue panel, or Now Playing's queue on a phone. */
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

/** Where the queue floats over the page as a modal panel; from 1280px it is docked beside it. */
const FLOATING_QUEUE_QUERY = '(min-width: 768px) and (max-width: 1279.98px)'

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
 * The signed-in app: the sidebar, the page, the queue beside it and the player along the bottom.
 * Below 768px the sidebar is a drawer and the player a small bar.
 *
 * Memoized, and it reads no playback state itself: the session changes many times a second while
 * something plays, and only the parts that show it (`ShellPlayer`, `ShellQueue`, `ShellNowPlaying`,
 * the sidebar's playing marker) render again for it.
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
  const backdrop = backdropClaim?.artwork ?? null
  const appearance = useAppearance().resolved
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
  const [queueOpen, setQueueOpen] = useState(false)
  const [nowPlaying, setNowPlaying] = useState<NowPlayingView>({ open: false, pane: 'art' })
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const popOut = usePopOut()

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

  // The queue's own panel from 768px; below that, and while Now Playing covers the panel, it is a
  // pane of Now Playing.
  const toggleQueue = useCallback(() => {
    if (!mobile && !nowPlaying.open) return setQueueOpen(open => !open)
    setNowPlaying(now => (now.open && now.pane === 'queue' ? { ...now, open: false } : { open: true, pane: 'queue' }))
  }, [mobile, nowPlaying.open])
  const toggleLyrics = useCallback(() => setNowPlaying(now => ({ open: !(now.open && now.pane === 'lyrics'), pane: 'lyrics' })), [])
  const openNowPlaying = useCallback(() => setNowPlaying(now => ({ ...now, open: true })), [])
  const showShortcuts = useCallback(() => {
    setSearchOpen(false)
    setShortcutsOpen(true)
  }, [])
  const popOutSupported = canPopOut()
  const commands = useMemo<ShellCommands>(() => ({
    toggleQueue,
    queueOpen: mobile || nowPlaying.open ? nowPlaying.open && nowPlaying.pane === 'queue' : queueOpen,
    toggleLyrics,
    lyricsOpen: nowPlaying.open && nowPlaying.pane === 'lyrics',
    openNowPlaying,
    toggleSidebar,
    openSettings,
    showShortcuts,
    togglePopOut: popOutSupported ? popOut.toggle : undefined,
    poppedOut: popOut.popped !== null,
  }), [toggleQueue, mobile, nowPlaying, queueOpen, toggleLyrics, openNowPlaying, toggleSidebar, openSettings, showShortcuts, popOutSupported, popOut.toggle, popOut.popped])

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
  const closeQueue = useCallback(() => setQueueOpen(false), [])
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
          <div className="flex min-w-0 flex-1 flex-col" inert={drawerShown}>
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
                // Its own layer: a sticky page header stays under the floating queue's backdrop.
                // The scroll padding keeps what takes focus clear of a sticky header or the bar above.
                // It scrolls only up and down: rows that page sideways (rails) scroll inside themselves.
                className="relative isolate min-w-0 flex-1 scroll-pt-14 overflow-y-auto overflow-x-hidden text-foreground outline-none [--gutter:1rem] has-[>[data-back-breadcrumb]]:[--breadcrumb-space:0.75rem] md:[--gutter:1.5rem]"
              >
                <ScrollContainerContext value={scroller}>
                  <PageBackdropContext value={setBackdropClaim}>
                    <BackBreadcrumb />
                    {/* A page that fails shows a message in its place; the next page starts afresh. */}
                    <ErrorBoundary resetKey={pathname}>
                      <Outlet />
                    </ErrorBoundary>
                  </PageBackdropContext>
                </ScrollContainerContext>
              </main>

              <QueueDock open={queueOpen} onClose={closeQueue} />
            </div>

            <div ref={bottom} className="shrink-0">
              <OfflineIndicator />
              <ShellPlayer mobile={mobile} queueOpen={queueOpen} setQueueOpen={setQueueOpen} nowPlaying={nowPlaying} setNowPlaying={setNowPlaying} onTogglePopOut={commands.togglePopOut} poppedOut={commands.poppedOut} />
              {mobile && <PhoneNavigation />}
            </div>
          </div>
          </PlaybackVisibilityContext>

          <ShellNowPlaying nowPlaying={nowPlaying} setNowPlaying={setNowPlaying} />
          <ShellNotices />
        </div>
        <ShellShortcuts commands={commands} onSearch={openSearch} />
        <LazyDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title="Keyboard shortcuts">
          <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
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
  const library = useLibrary()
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
function ShellShortcuts({ commands, onSearch }: { commands: ShellCommands; onSearch: () => void }) {
  const { state, controls } = usePlayer()
  const library = useLibrary()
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
        // The host's in a jam this user follows, as their buttons are.
        s: hostControls(state) ? undefined : () => controls.setShuffle(!state.shuffle),
        r: hostControls(state) ? undefined : controls.cycleRepeat,
        l: track && (() => void library.setSaved({ type: 'track', id: track.id, title: track.title }, !track.liked)),
        q: commands.toggleQueue,
        y: track && commands.toggleLyrics,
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
  queueOpen: boolean
  setQueueOpen: Dispatch<SetStateAction<boolean>>
  nowPlaying: NowPlayingView
  setNowPlaying: Dispatch<SetStateAction<NowPlayingView>>
  onTogglePopOut?: () => void
  poppedOut?: boolean
}

/** The player along the bottom: the full bar on a desktop, the small one on a phone. */
function ShellPlayer({ mobile, queueOpen, setQueueOpen, nowPlaying, setNowPlaying, onTogglePopOut, poppedOut = false }: ShellPlayerProps) {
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
      queueOpen={queueOpen}
      onToggleQueue={() => setQueueOpen(open => !open)}
      lyricsOpen={nowPlaying.open && nowPlaying.pane === 'lyrics'}
      onToggleLyrics={() => setNowPlaying(now => ({ open: !(now.open && now.pane === 'lyrics'), pane: 'lyrics' }))}
      onOpenNowPlaying={openNowPlaying}
      onTogglePopOut={onTogglePopOut}
      poppedOut={poppedOut}
    />
  )
}

/**
 * The queue beside the page: docked from 1280px, floating over the page's edge below that,
 * where it animates out as it animated in.
 *
 * Floating, it is modal: the rest of the shell dims and is inert, focus moves into the queue and
 * Tab stays there, and Escape or a press on the dimmed shell closes it. Docked, the page stays
 * live beside it. Either way, closing it gives focus back to the player's Queue button when focus
 * was in the queue.
 */
function QueueDock({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [present, setPresent] = useState(open)
  if (open && !present) setPresent(true)
  const panel = useRef<HTMLElement>(null)
  const [floating, setFloating] = useState(() => window.matchMedia(FLOATING_QUEUE_QUERY).matches)
  useEffect(() => {
    const query = window.matchMedia(FLOATING_QUEUE_QUERY)
    const update = () => setFloating(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const modal = open && floating
  useEffect(() => {
    const element = panel.current
    if (open || !element) return
    // Docked or hidden there is no exit animation to wait for.
    const animation = getComputedStyle(element).animationName
    if (animation && animation !== 'none') return
    const frame = requestAnimationFrame(() => setPresent(false))
    return () => cancelAnimationFrame(frame)
  }, [open])

  // Closing gives focus back to the Queue button when it was in the queue (or was dropped as the queue went inert).
  useEffect(() => {
    const element = panel.current
    if (!open) return
    return () => {
      requestAnimationFrame(() => {
        const active = document.activeElement
        if (active && active !== document.body && !element?.contains(active)) return
        document.querySelector<HTMLElement>('[data-queue-toggle]')?.focus()
      })
    }
  }, [open])

  useEffect(() => {
    if (!modal) return
    const element = panel.current
    const shell = element?.closest<HTMLElement>('[data-shell-frame]')
    if (!element || !shell) return
    // Everything in the shell but the queue and its backdrop is out of reach while it floats.
    const made: HTMLElement[] = []
    for (let node: HTMLElement | null = element; node && node !== shell; node = node.parentElement) {
      for (const sibling of node.parentElement?.children ?? []) {
        if (sibling === node || !(sibling instanceof HTMLElement) || sibling.hasAttribute('data-queue-backdrop') || sibling.hasAttribute('inert')) continue
        sibling.setAttribute('inert', '')
        made.push(sibling)
      }
    }
    const focusFirst = requestAnimationFrame(() => {
      if (!element.contains(document.activeElement)) tabbables(element)[0]?.focus()
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') onClose()
      else if (event.key === 'Tab') keepTabIn(element, event)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(focusFirst)
      document.removeEventListener('keydown', onKeyDown)
      for (const sibling of made) sibling.removeAttribute('inert')
    }
  }, [modal, onClose])

  if (!present) return null
  return (
    <>
    <button
      type="button"
      // A pointer target only, as the drawer's: Escape and the queue's own Close button close it from the keyboard.
      aria-hidden
      tabIndex={-1}
      data-queue-backdrop=""
      onClick={onClose}
      className={cn('fixed inset-0 z-30 hidden bg-black/30 transition-opacity duration-200 md:block xl:hidden', open ? 'opacity-100' : 'pointer-events-none opacity-0')}
    />
    <aside
      ref={panel}
      aria-label="Queue"
      // Floating, it is a modal dialog; docked, a part of the page.
      role={floating ? 'dialog' : undefined}
      aria-modal={floating && open ? true : undefined}
      // Space and the arrows still reach the player from here, as from Now Playing.
      data-player-keys=""
      aria-hidden={!open || undefined}
      inert={!open}
      data-state={open ? 'open' : 'closed'}
      onAnimationEnd={event => { if (!open && event.target === event.currentTarget) setPresent(false) }}
      className="absolute inset-y-2 right-2 z-40 hidden w-[22rem] animate-enter overflow-hidden rounded-lg border bg-background shadow-lg data-[state=closed]:animate-exit md:block xl:static xl:z-auto xl:w-[21rem] xl:animate-none xl:rounded-none xl:border-y-0 xl:border-r-0 xl:shadow-none xl:data-[state=closed]:animate-none"
    >
      <ShellQueue shown={open} onClose={onClose} />
    </aside>
    </>
  )
}

/** Reads the session only while the queue shows. */
function ShellQueue({ shown, onClose }: { shown: boolean; onClose: () => void }) {
  return <QueuePanel player={usePlayer()} shown={shown} onClose={onClose} />
}

function ShellNowPlaying({ nowPlaying, setNowPlaying }: Pick<ShellPlayerProps, 'nowPlaying' | 'setNowPlaying'>) {
  return (
    <NowPlaying
      open={nowPlaying.open}
      onOpenChange={open => setNowPlaying(now => ({ ...now, open }))}
      pane={nowPlaying.pane}
      onPaneChange={pane => setNowPlaying(now => ({ ...now, pane }))}
    />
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
