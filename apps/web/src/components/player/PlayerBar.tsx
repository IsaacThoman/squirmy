import { ChevronUp, Ellipsis, Heart, ListMusic, ListStart, MessageSquareQuote, MonitorSpeaker, Music2, PictureInPicture2, SkipForward } from 'lucide-react'
import { useId, useLayoutEffect, useState, type DragEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArtistLinks } from '@/components/music/ArtistLinks'
import { Cover } from '@/components/music/Cover'
import { SaveHeart } from '@/components/music/LibrarySave'
import { IconButton } from '@/components/ui/icon-button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { errorMessage } from '@/api/errors'
import { draggedMusic } from '@/lib/drag'
import { cn } from '@/lib/utils'
import { useDroppedMusic } from '@/player/use-dropped-music'
import { playingElsewhere, usePosition, type Player } from '@/player/player-context'
import { STILL_LOADING_LABEL, useLoadingSpinner, useStillLoading } from '@/player/use-still-loading'
import { DevicesPopover } from './Devices'
import { JamButton } from './ListenTogether'
import { PlayerStatusLine } from './PlayerStatus'
import { SleepTimerChip } from './SleepTimer'
import { PlaybackSpeedChip } from './PlaybackSpeed'
import { SongContextMenu } from './SongMenu'
import { progressPosition } from './progress'
import { PlayPauseButton, RepeatButton, SeekBar, ShuffleButton, touchTarget, TransportButtons, VolumeControl } from './Transport'
import { useNowPlayingWheel } from './use-now-playing-wheel'

/** The bar is the sidebar's color, so what is hovered in it takes the sidebar's hover color. */
const barClass = '@container bg-sidebar text-sidebar-foreground [--accent:var(--sidebar-accent)]'

/** Bar widths, in px, below which the volume and the Now Playing button step into "More player controls". */
const VOLUME_FITS = 992
const NOW_PLAYING_FITS = 704
/** Pop out player gets a button of its own past this width, beside the volume; below, it is under More. */
const POP_OUT_FITS = 1120
/** Below this the bar stacks the transport under the song, so the title and credit keep their room. */
const ONE_ROW_FITS = 576
// The transport and both side groups change from 32 px buttons to 44 px touch targets.
const TOUCH_ALLOWANCE = 128

export type PlayerChromeProps = {
  player: Player
  liked: boolean
  onToggleLike: () => void
  queueOpen: boolean
  onToggleQueue: () => void
  lyricsOpen: boolean
  onToggleLyrics: () => void
  onOpenNowPlaying: () => void
  /** Pops the player out into a window of its own; left out where the browser cannot. */
  onTogglePopOut?: () => void
  poppedOut?: boolean
}

/**
 * The bar's width, and whether the window is a phone on its side (too short to stack the bar).
 * Before it is measured (or where nothing measures, as in tests) the bar counts as wide.
 */
function useBarSize(element: HTMLElement | null) {
  const [size, setSize] = useState({ width: Infinity, short: false, inlineChips: true })
  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return
    const short = window.matchMedia('(orientation: landscape) and (max-height: 32rem)')
    const touch = window.matchMedia('(pointer: coarse)')
    const chips = element.querySelector<HTMLElement>('[data-active-controls]')!
    // The bar resizes on every frame of the sidebar's fold; it renders again only when that changes what fits.
    const measure = () => {
      const room = (element.clientWidth || Infinity) - (touch.matches ? TOUCH_ALLOWANCE : 0)
      // Base placement on the full width so hiding a chip cannot make it reappear in a loop.
      const inlineChips = room >= NOW_PLAYING_FITS
      const width = inlineChips && chips.offsetWidth ? room - chips.offsetWidth - 4 : room
      setSize(size => sameFit(size.width, width) && size.short === short.matches && size.inlineChips === inlineChips
        ? size : { width, short: short.matches, inlineChips })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(chips)
    short.addEventListener('change', measure)
    touch.addEventListener('change', measure)
    return () => {
      observer.disconnect()
      short.removeEventListener('change', measure)
      touch.removeEventListener('change', measure)
    }
  }, [element])
  return size
}

/** Whether two bar widths fit the same controls: on the same side of every width the bar lays itself out by. */
function sameFit(a: number, b: number) {
  return [ONE_ROW_FITS, NOW_PLAYING_FITS, VOLUME_FITS, POP_OUT_FITS].every(fits => (a >= fits) === (b >= fits))
}

/**
 * The desktop player, a row along the bottom of the shell: the track, the transport and the tools.
 * It lays itself out by its own width, which changes with the sidebar. Narrow (a tablet), the
 * transport goes on a row of its own under the song, so the title and credit stay readable;
 * the controls that do not fit go into "More player controls". It keeps clear of the home
 * indicator on a phone on its side.
 */
/**
 * Songs or a card dropped on the player play next: the bar says so while they are over it, and
 * the status line once they are in.
 */
function usePlayNextDrop(player: PlayerChromeProps['player']) {
  const songsOf = useDroppedMusic()
  const [over, setOver] = useState(false)
  const handlers = {
    onDragOver: (event: DragEvent) => {
      if (!draggedMusic(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setOver(true)
    },
    onDragLeave: (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false)
    },
    onDrop: (event: DragEvent) => {
      const music = draggedMusic(event)
      setOver(false)
      if (!music) return
      event.preventDefault()
      songsOf(music).then(
        tracks => player.controls.enqueue(tracks, 'next'),
        (error: unknown) => player.controls.tell({ message: 'Couldn’t add to the queue', detail: errorMessage(error), tone: 'error' }),
      )
    },
  }
  return { over, handlers }
}

export function PlayerBar({ player, liked, onToggleLike, queueOpen, onToggleQueue, lyricsOpen, onToggleLyrics, onOpenNowPlaying, onTogglePopOut, poppedOut = false }: PlayerChromeProps) {
  const { state, controls } = player
  const item = state.current
  const elsewhere = playingElsewhere(state)
  const late = useStillLoading(item?.entry, state.waiting)
  const [section, setSection] = useState<HTMLElement | null>(null)
  const { width, short, inlineChips } = useBarSize(section)
  const stacked = width < ONE_ROW_FITS && !short
  const volumeFits = width >= VOLUME_FITS
  const nowPlayingFits = width >= NOW_PLAYING_FITS
  const popOutFits = width >= POP_OUT_FITS
  // On one squeezed row (a phone on its side) lyrics and the heart step aside too, so the title
  // keeps some room: they are behind More, and Now Playing has them.
  const lyricsFit = stacked || width >= ONE_ROW_FITS
  const heartFits = lyricsFit
  const transportDisabled = !item
  const chips = <>
    <PlaybackSpeedChip player={player} />
    <SleepTimerChip player={player} />
    <JamButton player={player} />
  </>
  const onWheel = useNowPlayingWheel('up', onOpenNowPlaying)
  const drop = usePlayNextDrop(player)
  const popOutButton = onTogglePopOut && (
    <IconButton label={poppedOut ? 'Close pop-out player' : 'Pop out player'} size="sm" pressed={poppedOut} onClick={onTogglePopOut} className={touchTarget}><PictureInPicture2 /></IconButton>
  )
  const song = (children: ReactNode) => (item ? <SongContextMenu track={item.track}>{children}</SongContextMenu> : children)
  return (
    // A landmark, so screen readers can jump to the player and tests can find it by name.
    <section ref={setSection} aria-label="Player" data-drop-target="" className={cn(barClass, 'relative pb-[env(safe-area-inset-bottom)]')} onWheel={item ? onWheel : undefined} {...drop.handlers}>
      {drop.over && (
        <div aria-hidden className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 border-t bg-sidebar/90 text-sm font-medium ring-2 ring-inset ring-primary">
          <ListStart className="size-4 text-primary" />Drop to play next
        </div>
      )}
      {/*
        Stacked: the song and the tools on top, the transport under them across the bar.
        A phone on its side keeps one row (there is no height to spare): the track takes what the
        transport and the tools leave. Wider: the transport is centered between equal sides. On a touch
        screen the transport and the seek bar are each a finger's 44 px tall, so the bar is taller.
      */}
      <div
        data-layout={stacked ? 'stacked' : 'row'}
        className={cn(
          'grid items-center px-5',
          stacked ? 'grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 pb-2 pt-3' : [
            'h-[4.5rem] gap-4 pointer-coarse:h-[5.75rem]',
            !lyricsFit ? 'grid-cols-[minmax(0,1.3fr)_minmax(10rem,1fr)_auto] gap-3'
              : !nowPlayingFits ? 'grid-cols-[minmax(0,1fr)_12rem_auto] pointer-coarse:grid-cols-[minmax(0,1fr)_15.25rem_auto]'
              : volumeFits ? 'grid-cols-[minmax(17rem,1fr)_minmax(0,36rem)_minmax(max-content,1fr)]'
              : 'grid-cols-[minmax(14rem,1fr)_minmax(0,36rem)_minmax(max-content,1fr)]',
          ],
        )}
      >
        {song(<div className="flex min-w-0 items-center gap-3">
          {item ? (
            <>
              <button type="button" aria-label="Open Now Playing" onClick={onOpenNowPlaying} className="group relative shrink-0 rounded-cover-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar">
                <Cover artwork={item.track.album?.artwork ?? null} size={96} crossfade className="size-12 rounded-cover-sm" />
                <span className="absolute inset-0 flex items-center justify-center rounded-cover-sm bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                  <ChevronUp aria-hidden className="size-4" />
                </span>
              </button>
              {/* Two lines of words, too close for 44 px each; on a touch screen the cover opens Now Playing (`data-inline-links`). */}
              <div data-inline-links className="min-w-0">
                {item.track.album
                  ? <Link to={`/album/${item.track.album.id}`} title={item.track.title} className="block truncate text-sm font-medium hover:underline">{item.track.title}</Link>
                  : <p title={item.track.title} className="truncate text-sm font-medium">{item.track.title}</p>}
                {/* A credit too long for the bar shows whole on hover; each artist in it stays a link. */}
                <p data-credit="" title={late ? undefined : item.track.artistCredit} className="truncate text-xs text-muted-foreground">
                  {late
                    ? STILL_LOADING_LABEL
                    : <ArtistLinks credit={item.track} />}
                </p>
                <PlayerStatusLine status={state.status} nowPlaying={state.playing && !state.waiting ? `${item.track.title} by ${item.track.artistCredit}` : undefined} />
              </div>
              {/* The heart is named after the song: the page beside it (an album, an artist) has a heart of its own. */}
              {heartFits && <SaveHeart id={item.track.id} liked={liked} onToggle={onToggleLike} title={item.track.title} size="sm" className={cn('ml-1 shrink-0', touchTarget)} />}
            </>
          ) : (
            <>
              <div aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-cover-sm bg-muted text-muted-foreground/70 ring-1 ring-inset ring-foreground/5">
                <Music2 className="size-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm text-muted-foreground">Nothing playing</p>
                <PlayerStatusLine status={state.status} />
              </div>
            </>
          )}
        </div>)}

        <div className={cn('flex min-w-0 flex-col items-center gap-0.5', stacked && 'col-span-2 row-start-2')}>
          <TransportButtons player={player} disabled={transportDisabled} hideModes={!lyricsFit} />
          <SeekBar durationMs={item?.entry.durationMs ?? 0} onSeek={controls.seek} disabled={!item} />
        </div>

        <div className={cn('flex min-w-0 items-center justify-end gap-1', stacked && 'col-start-2 row-start-1')}>
          <div data-active-controls="" className="flex shrink-0 items-center gap-1 empty:hidden">{inlineChips && chips}</div>
          {lyricsFit && <IconButton data-lyrics-toggle="" label={lyricsOpen ? 'Hide lyrics' : 'Lyrics'} size="sm" pressed={lyricsOpen} disabled={!item} onClick={onToggleLyrics} className={touchTarget}><MessageSquareQuote /></IconButton>}
          <IconButton label={queueOpen ? 'Hide queue' : 'Queue'} size="sm" pressed={queueOpen} onClick={onToggleQueue} aria-expanded={queueOpen} data-queue-toggle="" className={touchTarget}><ListMusic /></IconButton>
          {!state.singleDevice && (
            <DevicesPopover
              player={player}
              trigger={<IconButton label="Devices" size="sm" className={cn(touchTarget, (elsewhere || state.detached) && 'text-primary hover:text-primary')}><MonitorSpeaker /></IconButton>}
            />
          )}
          {volumeFits && <VolumeControl volume={state.volume} deviceId={state.activeDeviceId ?? state.thisDeviceId} onChange={controls.setVolume} />}
          {popOutFits && popOutButton}
          {nowPlayingFits && <IconButton label="Now Playing" size="sm" disabled={!item} onClick={onOpenNowPlaying} className={touchTarget}><ChevronUp /></IconButton>}
          {(!volumeFits || (onTogglePopOut && !popOutFits)) && (
            <MoreControls>
              {!inlineChips && <div className="flex flex-wrap items-center gap-1 p-1 empty:hidden">{chips}</div>}
              {!volumeFits && (
                <div className="flex items-center gap-1">
                  <VolumeControl volume={state.volume} deviceId={state.activeDeviceId ?? state.thisDeviceId} onChange={controls.setVolume} fill className="min-w-0 flex-1 gap-2.5 px-1 py-1" />
                  {!lyricsFit && <>
                    <ShuffleButton player={player} disabled={transportDisabled} />
                    <RepeatButton repeat={state.repeat} onClick={controls.cycleRepeat} disabled={transportDisabled} />
                  </>}
                </div>
              )}
              {!nowPlayingFits && (
                <button type="button" disabled={!item} onClick={onOpenNowPlaying} className={moreRowClass}>
                  <ChevronUp aria-hidden className="size-4 text-muted-foreground" />Now Playing
                </button>
              )}
              {!popOutFits && onTogglePopOut && (
                <button type="button" aria-pressed={poppedOut} onClick={onTogglePopOut} className={moreRowClass}>
                  <PictureInPicture2 aria-hidden className={cn('size-4', poppedOut ? 'text-primary' : 'text-muted-foreground')} />{poppedOut ? 'Close pop-out player' : 'Pop out player'}
                </button>
              )}
              {!lyricsFit && (
                <button type="button" disabled={!item} onClick={onToggleLyrics} className={moreRowClass}>
                  <MessageSquareQuote aria-hidden className="size-4 text-muted-foreground" />{lyricsOpen ? 'Hide lyrics' : 'Lyrics'}
                </button>
              )}
              {!heartFits && item && (
                <button type="button" aria-pressed={liked} onClick={onToggleLike} className={moreRowClass}>
                  <Heart aria-hidden className={cn('size-4', liked ? 'fill-current text-primary' : 'text-muted-foreground')} />{liked ? 'Remove from library' : 'Save to library'}
                </button>
              )}
            </MoreControls>
          )}
        </div>
      </div>
    </section>
  )
}

const moreRowClass = 'flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-11'

/** The controls a narrow bar has no room for, behind one button. */
function MoreControls({ children }: { children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton label="More player controls" size="sm" className={touchTarget}><Ellipsis /></IconButton>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        aria-label="More player controls"
        className="max-h-[var(--radix-popover-content-available-height)] w-64 overflow-y-auto overscroll-contain p-1"
        // Focus goes to the popover, not to its first button, as in Devices: that would raise the mute button's tooltip.
        onOpenAutoFocus={event => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}

/**
 * The phone's player, a row along the bottom of the shell. Tapping it opens Now Playing. With
 * nothing to play it still shows, so where the first song will play can be chosen.
 */
export function MiniPlayer({ player, liked, onToggleLike, onOpenNowPlaying }: Pick<PlayerChromeProps, 'player' | 'liked' | 'onToggleLike' | 'onOpenNowPlaying'>) {
  const { state, controls } = player
  const credit = useId()
  const item = state.current
  const elsewhere = playingElsewhere(state)
  const loading = useLoadingSpinner(item?.entry, state.waiting)
  const late = useStillLoading(item?.entry, state.waiting)
  const onWheel = useNowPlayingWheel('up', onOpenNowPlaying)
  const devices = !state.singleDevice && (
    <>
      <JamButton player={player} compact />
      <DevicesPopover
        player={player}
        trigger={<IconButton label="Devices" tooltip={false} size="lg" className={cn('size-11', item && !elsewhere && !state.detached && '@max-[25rem]:hidden', (elsewhere || state.detached) && 'text-primary hover:text-primary')}><MonitorSpeaker /></IconButton>}
      />
    </>
  )
  if (!item) {
    return (
      <section aria-label="Player" className={barClass}>
        <div className="flex h-14 items-center gap-3 border-t pl-3 pr-2">
          <div aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-cover-sm bg-muted text-muted-foreground/70 ring-1 ring-inset ring-foreground/5">
            <Music2 className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm text-muted-foreground">Nothing playing</p>
            <PlayerStatusLine status={state.status} />
          </div>
          {devices}
        </div>
      </section>
    )
  }
  return (
    <section aria-label="Player" className={cn(barClass, 'relative mx-2 mt-1 overflow-hidden rounded-2xl bg-card shadow-md ring-1 ring-foreground/10')} onWheel={onWheel}>
      <div className="flex h-15 items-center gap-0.5 pl-3 pr-2 @max-[22.5rem]:px-2">
        <button type="button" aria-label={`Open Now Playing, ${item.track.title}`} aria-describedby={credit} onClick={onOpenNowPlaying} className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <Cover artwork={item.track.album?.artwork ?? null} size={96} crossfade className="size-10 rounded-cover-sm" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium @max-[22.5rem]:text-[13px]">{item.track.title}</span>
            <span id={credit} className="block truncate text-xs text-muted-foreground">
              {late ? STILL_LOADING_LABEL : item.track.artistCredit}
            </span>
          </span>
        </button>
        {/* Keep Next within reach on every phone. The heart and Devices also live in Now Playing. */}
        <SaveHeart id={item.track.id} liked={liked} onToggle={onToggleLike} title={item.track.title} size="lg" tooltip={false} className={cn('size-11', '@max-[20rem]:hidden', (elsewhere || state.detached) && '@max-[25rem]:hidden')} />
        {devices}
        {/* A 40px disc whose touch target is 44px (the icon button's own). */}
        <PlayPauseButton playing={state.playing} loading={loading} onClick={controls.togglePlay} className="mx-1 size-10 [&_svg]:size-5" />
        <IconButton label="Next" tooltip={false} size="lg" onClick={controls.next} className="size-11 text-foreground"><SkipForward fill="currentColor" /></IconButton>
      </div>
      {/* Outside the button, which names only the song. */}
      <PlayerStatusLine status={state.status} nowPlaying={state.playing && !state.waiting ? `${item.track.title} by ${item.track.artistCredit}` : undefined} className="-mt-2 pb-1.5 pl-16 pr-3" />
      <MiniProgress durationMs={item.entry.durationMs} />
    </section>
  )
}

/** How far the track is, drawn over the bar's top border. */
function MiniProgress({ durationMs }: { durationMs: number }) {
  const position = usePosition(positionMs => progressPosition(positionMs, durationMs))
  // Scaled rather than sized: a transform moves without laying the bar out again on every step.
  return (
    <div aria-hidden className="absolute inset-x-3 bottom-0 h-0.5">
      <div className="h-full origin-left bg-primary" style={{ transform: `scaleX(${Math.min(1, Math.max(0, position / Math.max(durationMs, 1)))})` }} />
    </div>
  )
}
