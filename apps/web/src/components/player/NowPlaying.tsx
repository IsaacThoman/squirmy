import { DownloadedBadge } from '@/offline/DownloadedBadge'
import { playingFromLabel, streamFormat } from '@squirmy/client-core'
import type { Artwork } from '@squirmy/contracts'
import { ChevronDown, Info, ListMusic, Maximize2, MessageSquareQuote } from 'lucide-react'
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
import { nowPlayingOutput, PlaybackVisibilityContext, usePlayer, type Player } from '@/player/player-context'
import { letterIsTaken } from '@/player/shortcuts'
import { STILL_LOADING_LABEL, useStillLoading } from '@/player/use-still-loading'
import { AmbientArtwork } from './AmbientArtwork'
import { NowPlayingDevices } from './Devices'
import { LeanBack } from './LeanBack'
import { LyricsPane } from './Lyrics'
import { PlayerStatusLine } from './PlayerStatus'
import { QueueContent } from './Queue'
import { SleepTimerButton } from './SleepTimer'
import { playbackSpeedMenuEntries } from './playback-speed'
import { SongContextMenu, SongMenuButton } from './SongMenu'
import { TrackInfoDialog } from './TrackInfo'
import { SeekBar, TransportButtons, VolumeControl } from './Transport'
import { useLeanBack } from './use-lean-back'
import { useNowPlayingWheel } from './use-now-playing-wheel'
import { ScenePicker } from './VisualizerControls'
import { useVisualizerDisplay, type VisualizerDisplay } from './use-visualizer-preference'
import { Visualizer } from './visualizers/Visualizer'
import './now-playing.css'

export type NowPlayingPane = 'art' | 'lyrics' | 'queue'

type NowPlayingProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  pane: NowPlayingPane
  onPaneChange: (pane: NowPlayingPane) => void
}

/** Mount details on first use, then keep their scroll positions when switching panes. */
function NowPlayingStage({ player, open, pane, artwork, centered, onClose }: { player: Player; open: boolean; pane: NowPlayingPane; artwork: Artwork | null; centered: boolean; onClose: () => void }) {
  const [visited, setVisited] = useState(() => new Set([pane]))
  if (!visited.has(pane)) setVisited(new Set([...visited, pane]))
  return (
    <div data-centered={centered} data-pane={pane} className="now-playing-stage relative grid min-h-0 flex-1 px-6 py-4 md:px-8 lg:px-10 short-landscape:self-stretch short-landscape:py-2">
      {centered && <div className="now-playing-art relative flex min-h-0 min-w-0 items-center justify-center [container-type:size]">
        {player.state.current
          // A right-click (or a long press) on the artwork opens the song's menu, as on a row.
          ? <SongContextMenu track={player.state.current.track} onNavigate={onClose}><div><Cover artwork={artwork} size={1200} crossfade className="size-[min(100cqw,100cqh,34rem)] rounded-cover-lg shadow-[0_32px_80px_-24px_rgb(0_0_0/0.6)]" /></div></SongContextMenu>
          : <Cover artwork={artwork} size={1200} crossfade className="size-[min(100cqw,100cqh,34rem)] rounded-cover-lg shadow-[0_32px_80px_-24px_rgb(0_0_0/0.6)]" />}
      </div>}
      <div className="now-playing-details relative min-h-0 min-w-0">
        <div data-now-playing-scroll id="now-playing-lyrics" inert={pane !== 'lyrics'} aria-hidden={pane !== 'lyrics'} className="now-playing-pane now-playing-lyrics overflow-clip">
          {visited.has('lyrics') && <LyricsPane lyrics={player.state.lyrics} onSeek={player.controls.seek} visible={open && pane === 'lyrics'} />}
        </div>
        <div data-now-playing-scroll id="now-playing-queue" inert={pane !== 'queue'} aria-hidden={pane !== 'queue'} className="now-playing-pane now-playing-queue flex flex-col overflow-hidden">
          {visited.has('queue') && (
            <PlaybackVisibilityContext value={open && pane === 'queue'}>
              <QueueContent player={player} modes={false} shown={open && pane === 'queue'} onNavigate={onClose} className="h-full" />
            </PlaybackVisibilityContext>
          )}
        </div>
      </div>
    </div>
  )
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
    const key = event.key.toLowerCase()
    if (!lean.open && (key === 'v' || key === '[' || key === ']')) {
      event.preventDefault()
      if (event.repeat) return
      if (key === 'v') display.toggle()
      else display.cycle(key === ']')
    } else if (key === 'f') {
      event.preventDefault()
      if (event.repeat) return
      if (lean.open) lean.exit()
      else lean.enter()
    } else if (lean.open && (key === 'q' || key === 'y')) {
      // Full screen shows no queue and its own lyrics: Q and Y leave it for that pane, rather than
      // change what it hides. The shell sees the key handled (`letterIsTaken`) and does nothing more.
      event.preventDefault()
      lean.exit()
      onPaneChange(key === 'q' ? 'queue' : 'lyrics')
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
function NowPlayingContent({ display, open, pane, onPaneChange, onOpenChange, leanBack, onLeanBack, onLeaveLeanBack }: NowPlayingProps & {
  display: VisualizerDisplay
  leanBack: boolean
  onLeanBack: () => void
  onLeaveLeanBack: () => void
}) {
  const player = usePlayer()
  const { state, controls } = player
  const [fullScreenDim, setFullScreenDim] = useState(0.12)
  const [info, setInfo] = useState(false)
  const menuEntries: MenuEntry[] = [
    { kind: 'separator' },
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
  const showSource = !(statusInToolbar && state.status)
  const late = useStillLoading(item?.entry, state.waiting)
  const creditLine = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => observeWholeLinks([creditLine.current], true), [item?.track.artistCredit, item?.track.artists, late, leanBack])
  const toggle = (next: NowPlayingPane) => onPaneChange(pane === next ? 'art' : next)
  const { resolved } = useAppearance()
  const visual = display.enabled
  const centered = !visual || display.artwork === 'center'
  const appearance = visual ? 'dark' : resolved
  const onArtwork = useMemo(() => artworkVariables(appearance, backdropFlat(artwork, appearance)) as CSSProperties, [appearance, artwork])
  const close = useEventCallback(() => onOpenChange(false))
  const song = (children: ReactNode) => (item ? <SongContextMenu track={item.track} onNavigate={close}>{children}</SongContextMenu> : children)
  const onToggleLike = () => {
    if (!item) return
    const { id, title, liked } = item.track
    void library.setSaved({ type: 'track', id, title }, !liked)
  }

  return (
    // The tokens give way to the artwork palette for everything here; the box itself lays out nothing.
    <div className="contents text-foreground" style={onArtwork}>
      <div aria-hidden className="absolute inset-0 bg-background">
        {visual
          ? <>
              <Visualizer mode={display.mode} dim={leanBack ? fullScreenDim : pane !== 'art' ? 0.68 : centered ? 0.32 : 0.08} />
              {!leanBack && <div className="absolute inset-0 bg-linear-to-b from-black/65 via-transparent via-30% to-black/85" />}
            </>
          : <AmbientArtwork artwork={artwork} appearance={appearance} playing={state.playing} />}
      </div>

      <DialogPrimitive.Title className="sr-only">Now Playing</DialogPrimitive.Title>
      {leanBack
        ? <LeanBack onDim={setFullScreenDim} display={display} onToggleLike={onToggleLike} initialLyrics={pane === 'lyrics'} player={player} onExit={onLeaveLeanBack} onNavigate={close} onInfo={() => setInfo(true)} />
        : (
          <>
            <div className="now-playing-toolbar relative flex h-14 shrink-0 items-center justify-between gap-3 px-3 max-[360px]:gap-1 max-[360px]:px-2 md:px-5">
              <DialogPrimitive.Close asChild>
                <IconButton label="Close Now Playing" tooltip={false} className="text-foreground max-md:size-11 pointer-coarse:size-11"><ChevronDown /></IconButton>
              </DialogPrimitive.Close>
              <div className={visual ? 'absolute left-1/2 max-w-[32%] -translate-x-1/2 text-center max-xl:sr-only' : 'min-w-0 text-center'}>
                {statusInToolbar && <PlayerStatusLine status={state.status} className="text-sm pointer-coarse:[&_button]:min-h-11" />}
                {showSource && label && (
                  <>
                    <p className={output.remote ? 'sr-only' : 'text-[11px] font-medium uppercase tracking-wider text-muted-foreground'}>{label.heading}</p>
                    <p className="truncate text-sm font-medium">{label.title}</p>
                  </>
                )}
                {showSource && output.remote && <p aria-hidden="true" className="truncate text-xs text-muted-foreground">{output.destination}</p>}
              </div>
              <div className="flex min-w-0 items-center gap-1">
                <ScenePicker compact display={display} />
                <IconButton label="Full screen" aria-keyshortcuts="F" onClick={onLeanBack} className="text-foreground max-md:size-11 pointer-coarse:size-11"><Maximize2 /></IconButton>
                {!state.singleDevice && <NowPlayingDevices player={player} output={output} />}
              </div>
            </div>

            {/*
              On a phone on its side the controls go beside the artwork, lyrics or queue, which keep the height.
              They come first in the document, drawn after: Tab reaches Play and Seek before the lines of a
              song or a long queue.
            */}
            <div className="relative flex min-h-0 flex-1 flex-col short-landscape:flex-row short-landscape:items-center">
              <div data-pane={pane} className="now-playing-controls relative order-last mx-auto w-full max-w-3xl shrink-0 px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-2 md:px-8 short-landscape:w-[clamp(17.75rem,50%,24rem)] short-landscape:px-3! short-landscape:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <div className="now-playing-track mb-4 flex items-center gap-3">
                  {centered && <div aria-hidden data-show={pane !== 'art'} className="now-playing-small-cover shrink-0 overflow-clip lg:hidden">
                    <Cover artwork={artwork} size={96} crossfade className="size-12 max-w-none" />
                  </div>}
                  {visual && display.artwork === 'corner' && <Cover artwork={artwork} size={96} crossfade className="size-14 shrink-0 rounded-lg shadow-lg" />}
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
                  {item && <SongMenuButton track={item.track} onNavigate={close} extraMenu={menuEntries} size="lg" className="-ml-2 text-foreground max-md:size-11 pointer-coarse:size-11" />}
                </div>
                <SeekBar stacked durationMs={item?.entry.durationMs ?? 0} onSeek={controls.seek} disabled={!item} center={<FormatPill format={streamFormat(state.signal)} onOpen={() => setInfo(true)} />} />
                <div className="now-playing-transport mt-3 flex flex-col items-center gap-3 md:flex-row md:justify-between short-landscape:flex-col!">
                  <div className="order-2 flex gap-8 md:order-1 md:w-40 md:gap-1 short-landscape:order-2! short-landscape:w-auto! short-landscape:gap-8!">
                    <IconButton label={pane === 'lyrics' ? 'Hide lyrics' : 'Show lyrics'} aria-controls="now-playing-lyrics" pressed={pane === 'lyrics'} onClick={() => toggle('lyrics')} className="max-md:size-11 pointer-coarse:size-11"><MessageSquareQuote /></IconButton>
                    <IconButton label={pane === 'queue' ? 'Hide queue' : 'Show queue'} aria-controls="now-playing-queue" pressed={pane === 'queue'} onClick={() => toggle('queue')} className="max-md:size-11 pointer-coarse:size-11"><ListMusic /></IconButton>
                    <SleepTimerButton player={player} className="max-md:size-11 pointer-coarse:size-11" />
                  </div>
                  <div className="order-1 md:order-2 short-landscape:order-1!"><TransportButtons player={player} large disabled={!item} /></div>
                  <VolumeControl volume={state.volume} deviceId={state.activeDeviceId ?? state.thisDeviceId} onChange={controls.setVolume} fill className="order-3 hidden w-40 md:flex short-landscape:hidden!" />
                </div>
              </div>
              <NowPlayingStage centered={centered} player={player} open={open} pane={pane} artwork={artwork} onClose={close} />

            </div>
          </>
        )}
      <TrackInfoDialog player={player} open={info} onOpenChange={setInfo} />
    </div>
  )
}
