import { Copy, Menu, Minus, Square, X } from 'lucide-react'
import { useCallback, useEffect } from 'react'
import { LogoMark } from '@/components/layout/Logo'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { useDesktop, type DesktopChromeState } from '@/desktop/context'
import { desktopBridge, desktopOs } from '@/lib/desktop'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'

function DesktopSidebarCap({ chrome }: { chrome: DesktopChromeState }) {
  const mac = desktopOs() === 'darwin'
  const { mobile, drawerOpen, collapsed, sidebarWidth, transitions } = chrome
  if (mobile) return (
    <div data-desktop-drawer="" className={cn('absolute inset-y-0 left-0 w-[min(82vw,320px)] bg-sidebar', !drawerOpen && '-translate-x-full', transitions && 'transition-transform duration-200 ease-out')} />
  )
  // Follow the live CSS width during a resize. React only receives the final width on release.
  const width = collapsed ? 52 : `var(--sidebar-width, ${sidebarWidth}px)`
  const fade = transitions && (collapsed ? 'transition-opacity duration-[110ms]' : 'transition-opacity delay-[110ms] duration-150')
  return (
    <>
      {mac && <div data-desktop-band="" className={cn('absolute inset-0 bg-sidebar', !collapsed && 'opacity-0', fade)} />}
      <div className="absolute inset-0">
        <div data-desktop-cap="" style={{ width }}
          className={cn('relative h-full bg-sidebar', transitions && 'transition-[width] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]')}>
          {mac && !collapsed && <div data-desktop-drag="" className="desktop-drag pointer-events-auto absolute inset-y-0 right-0 left-(--desktop-left)" />}
          <div data-cap-divider="" className={cn('h-full border-r border-sidebar-border', mac && '[clip-path:inset(0_0_0_84px)]', mac && collapsed && 'opacity-0', mac && fade)} />
        </div>
      </div>
    </>
  )
}

function DesktopWindowControls({ maximized, artwork }: { maximized: boolean; artwork: boolean }) {
  const controls = desktopBridge()!.windowControls
  const buttons = [
    { label: 'Minimize', icon: Minus, size: 16, run: controls.minimize },
    { label: maximized ? 'Restore' : 'Maximize', icon: maximized ? Copy : Square, size: maximized ? 14 : 12, run: controls.toggleMaximize },
    { label: 'Close', icon: X, size: 16, run: controls.close },
  ]
  return (
    <div className="desktop-no-drag pointer-events-auto absolute inset-y-0 right-0 flex items-center" data-desktop-captions=""
      onPointerDown={event => { event.preventDefault(); event.stopPropagation() }}>
      {artwork && <div data-caption-underlay="" className="pointer-events-none absolute inset-y-0 -left-8 right-0" />}
      <IconButton label="Menu" aria-haspopup="menu" size="sm" className="desktop-no-drag text-foreground/90 hover:bg-foreground/10 pointer-coarse:w-11"
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect()
          void controls.showAppMenu({ x: Math.round(rect.left), y: Math.round(rect.bottom) })
        }}>
        <Menu aria-hidden />
      </IconButton>
      <span aria-hidden className="relative ml-2 h-4 w-px bg-foreground/15" />
      {buttons.map(({ label, icon: Icon, size, run }) => (
        <Tooltip key={label} label={label} side="bottom">
          <button type="button" aria-label={label} onClick={() => void run()} className={cn(
            'relative flex h-[38px] w-[46px] items-center justify-center text-foreground/90 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
            label === 'Close' ? 'hover:bg-[#c42b1c] hover:text-white active:bg-[#a92418]' : 'hover:bg-foreground/10 hover:text-foreground active:bg-foreground/16',
          )}><Icon size={size} strokeWidth={1.5} aria-hidden /></button>
        </Tooltip>
      ))}
    </div>
  )
}

export function DesktopTitleBar() {
  const desktop = useDesktop()
  const setSlot = desktop?.setIdentitySlot
  const slot = useCallback((node: HTMLDivElement | null) => setSlot?.(node), [setSlot])
  const maximized = desktop?.maximized
  const windows = desktopOs() === 'win32'
  const coarse = useMediaQuery('(pointer: coarse)')
  const fullscreen = desktop?.fullscreen
  useEffect(() => {
    if (!windows) return
    let alone = false
    const down = (e: KeyboardEvent) => { if (!e.repeat) alone = e.key === 'Alt' && !e.ctrlKey && !e.metaKey && !e.shiftKey }
    const up = (e: KeyboardEvent) => {
      if (alone && e.key === 'Alt') void desktopBridge()?.windowControls.showAppMenu({ x: 8, y: fullscreen ? 4 : 42 })
      alone = false
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [windows, fullscreen])
  if (!desktop || fullscreen) return null
  const chrome = desktop.selecting ? undefined : desktop.chrome
  const playing = chrome?.nowPlayingArtwork
  const cap = playing ? undefined : chrome
  const besideLights = desktopOs() === 'darwin' && cap && !cap.mobile && !cap.collapsed
  const interactive = cap && !cap.mobile && !coarse && !cap.modalOpen
  const artwork = playing ?? chrome?.onArtwork
  const protectIdentity = artwork && (!cap || (cap.mobile && !cap.drawerOpen))
  return (
    <div data-desktop-titlebar="" aria-live="off" data-on-artwork={artwork ? '' : undefined} style={artwork}
      className={cn('pointer-events-none fixed inset-x-0 top-0 z-[70] h-(--desktop-top) text-foreground', windows && 'overflow-hidden')}>
      {cap && <DesktopSidebarCap chrome={cap} />}
      {!besideLights && <div data-desktop-drag="" className="desktop-drag pointer-events-auto absolute inset-y-0 right-(--desktop-right) left-(--desktop-left)" />}
      {windows && (interactive
        ? <div ref={slot} data-desktop-identity="" style={{ width: cap.collapsed ? 52 : cap.sidebarWidth }}
            className={cn('absolute inset-y-0 left-0 overflow-hidden text-sidebar-foreground [&_a]:pointer-events-auto [&_button]:pointer-events-auto', cap.transitions && 'transition-[width] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]')} />
        : <div className={cn('absolute inset-y-0 left-0 flex items-center gap-2 pl-3 text-xs font-medium', protectIdentity && 'pr-11 [background:linear-gradient(to_left,transparent,var(--background)_32px)]', cap && (!cap.mobile || cap.drawerOpen) && 'text-sidebar-foreground')}>
            <LogoMark size={16} />{(!cap?.collapsed || cap.mobile) && 'Squirmy'}
          </div>)}
      {windows && <DesktopWindowControls maximized={!!maximized} artwork={!!artwork} />}
    </div>
  )
}
