import { useDesktop } from '@/desktop/context'
import { desktopOs, isDesktopRuntime } from '@/lib/desktop'
import { DownloadedBadge } from '@/offline/DownloadedBadge'
import { playingFromLabel, streamFormat } from '@squirmy/client-core'
import { ChevronDown, Info, Maximize2, Minimize2 } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { ArtistLinks } from '@/components/music/ArtistLinks'
import { Cover } from '@/components/music/Cover'
import { FormatPill } from '@/components/music/FormatPill'
import { SaveHeart } from '@/components/music/LibrarySave'
import { observeWholeLinks } from '@/components/music/whole-links'
import { Dialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import type { MenuEntry } from '@/components/ui/menu'
import { useAppearance } from '@/lib/appearance'
import { useEventCallback } from '@/lib/use-event-callback'
import { useMediaQuery } from '@/lib/use-media-query'
import { artworkVariables, backdropFlat } from '@/lib/backdrop'
import { useLibraryCommands } from '@/player/library-context'
import { nowPlayingOutput, PlaybackVisibilityContext, usePlayer } from '@/player/player-context'
import { letterIsTaken } from '@/player/shortcuts'
import { STILL_LOADING_LABEL, useStillLoading } from '@/player/use-still-loading'
import { AmbientArtwork } from './AmbientArtwork'
import { NowPlayingDevices } from './Devices'
import { GuestCode } from './GuestCode'
import { closeTooltips } from '@/components/ui/tooltip-signal'
import { LEAN_BACK_IDLE_MS, useIdle } from './use-idle'
import { NowPlayingStage } from './NowPlayingStage'
import { useStagePane, onRowKeyDown } from './use-stage-pane'
import { PlayerStatusLine } from './PlayerStatus'
import { SleepTimerButton } from './SleepTimer'
import { playbackSpeedMenuEntries } from './playback-speed'
import { SongContextMenu, SongMenuButton } from './SongMenu'
import { TrackInfoDialog } from './TrackInfo'
import { SeekBar, TransportButtons, VolumeControl } from './Transport'
import { useDisplayMenuEntries } from './use-display-menu'
import { useGuestCode } from './use-guest-code'
import { useLeanBack } from './use-lean-back'
import { useNowPlayingWheel } from './use-now-playing-wheel'
import { ArtworkMenu, PaneButtons, PresetCaption, VisualizerMenu, VisualizerSettingsPopover } from './VisualizerControls'
import { handlePresetKey, useMilkdropAutoCycle, usePresetCaption, useVisualizerDisplay, type VisualizerDisplay } from './use-visualizer-preference'
import { Visualizer } from './visualizers/Visualizer'

export type NowPlayingPane = 'art' | 'lyrics' | 'queue'

type NowPlayingProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  pane: NowPlayingPane
  onPaneChange: (pane: NowPlayingPane) => void
}

/**
 * Full-screen player: big artwork over its slowly turning colors, with lyrics or the queue beside
 * it. Everything on it takes the artwork palette (`artworkVariables`), as on iOS. Full screen (the button, or F) is lean-back mode: the cover and lyrics large, the controls
 * hiding while the music plays.
 */
export function NowPlaying({ open, onOpenChange, pane, onPaneChange }: NowPlayingProps) {
  const lean = useLeanBack(open)
  const display = useVisualizerDisplay()
  const dialog = useRef<HTMLDivElement>(null)
  const wasFullScreen = useRef(false)
  useLayoutEffect(() => {
    if (open && wasFullScreen.current && !lean.open) dialog.current?.focus({ preventScroll: true })
    wasFullScreen.current = lean.open
  }, [lean.open, open])
  const onWheel = useNowPlayingWheel('down', () => onOpenChange(false))
  // F is a letter key like the shell's (`letterIsTaken`): a field, a menu (whose letters pick an
  // item, and whose keys bubble here through its portal) and a dialog over this one keep it.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.shiftKey || letterIsTaken(event.nativeEvent)) return
    handlePresetKey(event, display)
    const key = event.key.toLowerCase()
    if (key === 'v') {
      event.preventDefault()
      if (!event.repeat) display.toggle()
    } else if (key === 'f') {
      event.preventDefault()
      if (event.repeat) return
      if (lean.open) lean.exit()
      else lean.enter()
    }
  }
  // Opened from the player rather than a dialog trigger, Radix has nothing to give focus back to on close.
  const opener = useRef<HTMLElement | null>(null)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          ref={dialog}
          aria-describedby={undefined}
          // The player's own keys (Space, arrows) still work here, unlike in other dialogs.
          data-player-keys=""
          data-fullscreen={lean.fullscreen || undefined}
          onWheel={open && !lean.open ? onWheel : undefined}
          onKeyDown={onKeyDown}
          // In lean-back mode Escape leaves it, where the browser did not take the key to leave its full screen.
          onEscapeKeyDown={event => {
            if (!lean.open) return
            event.preventDefault()
            lean.exit()
          }}
          onOpenAutoFocus={() => {
            // Focus has not moved in yet: this is what opened it.
            opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
          }}
          onCloseAutoFocus={event => {
            const target = opener.current
            opener.current = null
            if (!target?.isConnected) return
            event.preventDefault()
            target.focus()
          }}
          className="now-playing-slide fixed inset-0 z-40 flex flex-col overflow-clip bg-background pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] text-foreground outline-none"
        >
          <NowPlayingContent display={display} open={open} pane={pane} onPaneChange={onPaneChange} onOpenChange={onOpenChange} leanBack={lean.open} onLeanBack={lean.enter} onLeaveLeanBack={lean.exit} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </Dialog>
  )
}

/** Radix keeps this content through the exit animation, then drops its player subscriptions. */
function NowPlayingContent({ display, open, pane: desktopPane, onPaneChange, onOpenChange, leanBack, onLeanBack, onLeaveLeanBack }: NowPlayingProps & {
  display: VisualizerDisplay
  leanBack: boolean
  onLeanBack: () => void
  onLeaveLeanBack: () => void
}) {
  const player = usePlayer()
  const { state, controls } = player
  useMilkdropAutoCycle(display, open && state.playing)
  const root = useRef<HTMLDivElement>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const [idle, onKeyDownCapture] = useIdle(LEAN_BACK_IDLE_MS, !leanBack || !state.playing || pickerOpen || presetsOpen || keyboardFocus)
  useLayoutEffect(() => {
    if (leanBack) root.current?.focus({ preventScroll: true })
  }, [leanBack])
  useLayoutEffect(() => { if (idle) closeTooltips() }, [idle])
  const [info, setInfo] = useState(false)
  // A phone's toolbar has room for where the music comes from or for these buttons, not both.
  const compactToolbar = useMediaQuery('(width < 48rem)')
  const displayEntries = useDisplayMenuEntries(display, () => setPresetsOpen(true))
  const menuEntries: MenuEntry[] = [
    { kind: 'separator' },
    ...(compactToolbar
      ? [...displayEntries, ...(leanBack ? [] : [{ label: 'Full screen', icon: <Maximize2 />, onSelect: onLeanBack }])]
      : []),
    ...playbackSpeedMenuEntries(player),
    { label: 'Track info', icon: <Info />, onSelect: () => setInfo(true) },
  ]
  const library = useLibraryCommands()
  const item = state.current
  const artwork = item?.track.album?.artwork ?? null
  const label = playingFromLabel(state.context, item?.entry)
  const output = nowPlayingOutput(state)
  // In short landscape the song, seek bar and transport already use the full height.
  // Temporarily replace the source label so Undo never pushes Play off screen.
  const statusInToolbar = useMediaQuery('(orientation: landscape) and (max-height: 32rem)')
  const late = useStillLoading(item?.entry, state.waiting)
  const creditLine = useRef<HTMLParagraphElement>(null)
  const { resolved, overrideBackdrop } = useAppearance()
  const visual = display.enabled
  const showArtworkBackdrop = !visual && !overrideBackdrop
  const centered = display.artwork === 'center'
  const { pane, lyrics, queue, toggle, tv } = useStagePane(leanBack, desktopPane, onPaneChange)
  const [showCode] = useGuestCode(state.jam)
  // A portrait screen has no room beside the cover.
  const landscape = useMediaQuery('(orientation: landscape)')
  const codeId = showCode && tv && landscape && state.canJam && !state.detached ? state.jam?.id : undefined
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.shiftKey || letterIsTaken(event.nativeEvent)) return
    const key = event.key.toLowerCase()
    if (key === 'enter' && event.target === root.current && item) {
      event.preventDefault()
      if (!event.repeat) controls.togglePlay()
    } else if (key === 'l' || key === 'y' || key === 'q') {
      event.preventDefault()
      if (!event.repeat) toggle(key === 'q' ? 'queue' : 'lyrics')
    }
  }
  const appearance = visual ? 'dark' : resolved
  const onArtwork = useMemo(
    () => (visual || showArtworkBackdrop ? artworkVariables(appearance, backdropFlat(artwork, appearance)) as CSSProperties : undefined),
    [appearance, artwork, showArtworkBackdrop, visual],
  )
  const setChrome = useDesktop()?.setChrome
  useLayoutEffect(() => {
    setChrome?.(value => value && { ...value, nowPlayingArtwork: onArtwork })
    return () => setChrome?.(value => value && { ...value, nowPlayingArtwork: undefined })
  }, [setChrome, onArtwork])
  const close = useEventCallback(() => onOpenChange(false))
  const song = (children: ReactNode) => (item ? <SongContextMenu track={item.track} onNavigate={close}>{children}</SongContextMenu> : children)
  const onToggleLike = () => {
    if (!item) return
    const { id, title, liked } = item.track
    void library.setSaved({ type: 'track', id, title }, !liked)
  }

  const presetCaption = usePresetCaption(display, idle, pane !== 'art')
  const pill = presetCaption && <PresetCaption caption={presetCaption} idle={idle} />
  const showSource = !(statusInToolbar && state.status) && !presetCaption?.inline
  const caption = centered && tv
  useLayoutEffect(() => observeWholeLinks([creditLine.current], true), [item?.track.artistCredit, item?.track.artists, late, caption])
  const trackInfo = (
    <div className="now-playing-track mb-4 flex items-center gap-3">
      {centered && <div aria-hidden data-show={pane !== 'art'} className="now-playing-small-cover shrink-0 overflow-clip lg:hidden">
        <Cover artwork={artwork} size={96} crossfade className="size-12 max-w-none" />
      </div>}
      {display.artwork === 'corner' && <Cover artwork={artwork} size={96} crossfade className="size-14 shrink-0 rounded-cover-sm shadow-lg" />}
      {song(<div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="min-w-0 truncate text-xl font-semibold tracking-tight min-[375px]:text-2xl [@media(min-height:35rem)]:line-clamp-2 [@media(min-height:35rem)]:leading-tight [@media(min-height:35rem)]:whitespace-normal [@media(min-height:35rem)]:text-balance [@media(min-height:35rem)]:wrap-anywhere">{item?.track.title ?? 'Nothing playing'}</h2>
          {item && <DownloadedBadge track={item.track} />}
        </div>
        {item && (
          // The menu also reaches each artist, including links cut off in the credit.
          <p ref={creditLine} data-inline-links title={late ? undefined : item.track.artistCredit} className="truncate text-base text-muted-foreground">
            {late
              ? STILL_LOADING_LABEL
              : <ArtistLinks credit={item.track} onNavigate={close} />}
          </p>
        )}
        {!statusInToolbar && <PlayerStatusLine status={state.status} className="mt-1 text-sm" />}
      </div>)}
      {/* Named after the song, as in the player bar: never the page's own heart. */}
      {item && <SaveHeart id={item.track.id} liked={item.track.liked} onToggle={onToggleLike} title={item.track.title} size="lg" className="max-md:size-11 pointer-coarse:size-11" />}
      {item && <SongMenuButton ref={menuButton} track={item.track} onNavigate={close} extraMenu={menuEntries} onOpenChange={setPickerOpen} size="lg" className="-ml-2 text-foreground max-md:size-11 pointer-coarse:size-11" />}
    </div>
  )

  return (
    <PlaybackVisibilityContext value={open}>
    <div
      ref={root} tabIndex={leanBack ? -1 : undefined} aria-label={leanBack ? 'Full screen player' : undefined}
      data-lean-back={leanBack ? '' : undefined} data-idle={idle || undefined}
      data-no-cover={display.artwork === 'hidden' || undefined}
      data-compact-cover={display.artwork === 'corner' || undefined}
      data-guest-code={codeId ? '' : undefined}
      className="now-playing-surface flex min-h-0 flex-1 flex-col text-foreground outline-none" style={onArtwork}
      onKeyDown={leanBack ? onKeyDown : undefined}
      onKeyDownCapture={leanBack ? onKeyDownCapture : undefined}
    >
      <div aria-hidden className="absolute inset-0 bg-background">
        {visual
          ? <>
              <Visualizer mode={display.mode} presetId={display.presetId} blendSeconds={display.blendSeconds} dim={pane !== 'art' ? 0.68 : centered ? 0.32 : idle ? 0 : 0.08} />
              <div className="now-playing-shade absolute inset-0 bg-linear-to-b from-black/65 via-transparent via-30% to-black/85" />
            </>
          : showArtworkBackdrop
            ? <AmbientArtwork artwork={artwork} appearance={appearance} playing={state.playing} />
            : null}
      </div>

      <DialogPrimitive.Title className="sr-only">Now Playing</DialogPrimitive.Title>
      <div
        onKeyDown={leanBack ? onRowKeyDown : undefined}
        onFocusCapture={event => { if (isDesktopRuntime()) setKeyboardFocus(event.target.matches(':focus-visible')) }}
        onBlurCapture={() => { if (isDesktopRuntime()) setKeyboardFocus(false) }}
        className="now-playing-toolbar relative flex h-14 shrink-0 items-center justify-between gap-3 px-3 max-[360px]:gap-1 max-[360px]:px-2 md:px-5"
      >
        {desktopOs() === 'win32' && <div aria-hidden className="desktop-drag pointer-events-none absolute inset-y-0 left-0 right-(--desktop-right) max-md:hidden" />}
        <DialogPrimitive.Close asChild>
          <IconButton label="Close Now Playing" tooltip={false} className="text-foreground max-md:size-11 pointer-coarse:size-11"><ChevronDown /></IconButton>
        </DialogPrimitive.Close>
        <div className="min-w-0 text-center max-md:flex-1 lg:absolute lg:left-1/2 lg:max-w-[40%] lg:-translate-x-1/2">
          {statusInToolbar && <PlayerStatusLine status={state.status} className="text-sm pointer-coarse:[&_button]:min-h-11" />}
          {!(statusInToolbar && state.status) && presetCaption?.inline && pill}
          {showSource && label && (
            <>
              <p className={output.remote ? 'sr-only' : 'truncate text-[11px] font-medium uppercase tracking-wider text-muted-foreground'}>{label.heading}</p>
              <p className="truncate text-sm font-medium">{label.title}</p>
            </>
          )}
          {showSource && output.remote && <p aria-hidden="true" className="truncate text-xs text-muted-foreground">{output.destination}</p>}
        </div>
        {/* As wide as the close button when empty, so the label stays centered. */}
        <div className="flex min-w-11 shrink-0 items-center justify-end gap-1">
          {compactToolbar
            ? <VisualizerSettingsPopover display={display} returnFocus={menuButton} open={presetsOpen} onOpenChange={setPresetsOpen} />
            : (
                <>
                  <VisualizerMenu display={display} onMenuChange={setPickerOpen} />
                  <ArtworkMenu display={display} onMenuChange={setPickerOpen} />
                </>
              )}
          {(leanBack || !compactToolbar) && <IconButton label={leanBack ? 'Exit full screen' : 'Full screen'} aria-keyshortcuts="F" onClick={leanBack ? onLeaveLeanBack : onLeanBack} className="text-foreground max-md:size-11 pointer-coarse:size-11">{leanBack ? <Minimize2 /> : <Maximize2 />}</IconButton>}
          {!state.singleDevice && <NowPlayingDevices player={player} output={output} />}
        </div>
      </div>

      {!presetCaption?.inline && pill}
      {/*
        On a phone on its side the controls go beside the artwork, lyrics or queue, which keep the height.
        They come first in the document, drawn after: Tab reaches Play and Seek before the lines of a
        song or a long queue.
      */}
      <div className="relative flex min-h-0 flex-1 flex-col short-landscape:flex-row short-landscape:items-center">
        <div
          data-pane={pane}
          onFocusCapture={event => { if (isDesktopRuntime()) setKeyboardFocus(event.target.matches(':focus-visible')) }}
          onBlurCapture={() => { if (isDesktopRuntime()) setKeyboardFocus(false) }}
          className="now-playing-controls relative order-last mx-auto w-full max-w-3xl shrink-0 px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-2 md:px-8 short-landscape:w-[clamp(17.75rem,50%,24rem)] short-landscape:px-3! short-landscape:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          {!caption && trackInfo}
          <div className="now-playing-playback">
            <SeekBar stacked durationMs={item?.entry.durationMs ?? 0} onSeek={controls.seek} disabled={!item} center={<FormatPill format={streamFormat(state.signal)} onOpen={() => setInfo(true)} />} />
            <div onKeyDown={leanBack ? onRowKeyDown : undefined} className="now-playing-transport mt-3 flex flex-col items-center gap-3 md:flex-row md:justify-between short-landscape:flex-col!">
              <div className="order-2 flex gap-8 md:order-1 md:w-40 md:gap-1 short-landscape:order-2! short-landscape:w-auto! short-landscape:gap-8!">
                <PaneButtons lyrics={lyrics} queue={queue} toggle={toggle} />
                <SleepTimerButton player={player} className="max-md:size-11 pointer-coarse:size-11" />
              </div>
              <div className="order-1 md:order-2 short-landscape:order-1!"><TransportButtons player={player} large disabled={!item} /></div>
              <VolumeControl volume={state.volume} deviceId={state.activeDeviceId ?? state.thisDeviceId} onChange={controls.setVolume} fill className="order-3 hidden w-40 md:flex short-landscape:hidden!" />
            </div>
          </div>
        </div>
        <NowPlayingStage tv={tv} caption={caption ? trackInfo : null} centered={centered} player={player} open={open} pane={pane} artwork={artwork} onClose={close} />

      </div>
      {codeId && <GuestCode key={codeId} id={codeId} artwork={artwork} />}
      <TrackInfoDialog player={player} open={info} onOpenChange={setInfo} />
    </div>
    </PlaybackVisibilityContext>
  )
}
