import { streamFormat, visualizerModes } from '@squirmy/client-core'
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Cover } from '@/components/music/Cover'
import { FormatPill } from '@/components/music/FormatPill'
import { closeTooltips } from '@/components/ui/tooltip-signal'
import type { GuestPlayer } from '@/jam/RemoteView'
import { useAppearance } from '@/lib/appearance'
import { artworkVariables } from '@/lib/backdrop'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import type { Player } from '@/player/player-context'
import { letterIsTaken } from '@/player/shortcuts'
import { AmbientArtwork } from './AmbientArtwork'
import { LyricsPane } from './Lyrics'
import { PlayerStatusLine } from './PlayerStatus'
import { SongContextMenu } from './SongMenu'
import { SeekBar, TransportButtons } from './Transport'
import { LEAN_BACK_IDLE_MS, useIdle } from './use-idle'
import type { FullScreenView } from './use-lean-back'
import { useVisualizerPreference } from './use-visualizer-preference'
import { VisualizerControls } from './VisualizerControls'
import { Visualizer } from './visualizers/Visualizer'

type LeanBackProps = { onExit: () => void } & (
  | { guest?: false; player: Player; initialView: FullScreenView; onNavigate: () => void; onInfo: () => void }
  | { guest: true; player: GuestPlayer; lyrics: ReactNode }
)

// Visuals are dark even in a light theme. Use the same controls as over dark artwork.
const onVisuals = artworkVariables('dark', '#08080a') as CSSProperties

/** Left and right move along either row of buttons, as on a TV remote. */
function onRowKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')]
  const at = buttons.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return
  event.preventDefault()
  buttons[Math.max(0, Math.min(buttons.length - 1, at + (event.key === 'ArrowRight' ? 1 : -1)))]?.focus()
}

/**
 * The artwork view makes room for a song's lyrics automatically. The visualizer starts clear
 * and keeps lyrics on screen, even after the controls fade, when the listener asks for them.
 */
export function LeanBack(props: LeanBackProps) {
  const { player, onExit } = props
  const { state, controls } = player
  const item = state.current
  const artwork = item?.track.album?.artwork ?? null
  const { resolved } = useAppearance()
  const [visualizing, setVisualizing] = useState(props.guest || props.initialView === 'visualizer')
  const [choice, saveMode] = useVisualizerPreference('mode')
  const mode = Math.max(0, visualizerModes.findIndex(name => name === choice))
  const [pickerOpen, setPickerOpen] = useState(false)
  const [lyrics, setLyrics] = useState<boolean | null>(null)
  const status = props.guest ? undefined : props.player.state.lyricsStatus
  const hasLyrics = status === 'ready' || status === 'failed' || (status !== 'none' && item?.track.hasLyrics === true)
  const narrow = useMediaQuery('(width < 48rem)')
  const showLyrics = lyrics ?? (!visualizing && !narrow && hasLyrics)
  const [idle, wake] = useIdle(LEAN_BACK_IDLE_MS, !state.playing || pickerOpen)
  const root = useRef<HTMLDivElement>(null)

  // On the screen itself arrows seek and change volume. Tab reaches both rows of controls.
  useEffect(() => root.current?.focus({ preventScroll: true }), [])
  useEffect(() => { if (idle) closeTooltips() }, [idle])

  const toggle = () => {
    if (props.guest) return onExit()
    // A key press can remove the currently focused picker or lyric line.
    root.current?.focus({ preventScroll: true })
    setVisualizing(!visualizing)
  }
  const choose = (index: number) => {
    saveMode(visualizerModes[index]!)
    setVisualizing(true)
  }

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    wake()
    if (idle && (event.key === 'Enter' || event.key === ' ') && event.target !== root.current) {
      // Activation on a hidden button only wakes the controls.
      event.preventDefault()
      event.stopPropagation()
    }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.shiftKey || letterIsTaken(event.nativeEvent)) return
    const key = event.key.toLowerCase()
    if (key === 'enter' && event.target === root.current && item) {
      event.preventDefault()
      if (!event.repeat) controls.togglePlay()
      return
    }
    if (key !== 'v' && key !== 'l' && key !== '[' && key !== ']') return
    // L is the shell's Save shortcut outside full screen, even on a song without lyrics.
    event.preventDefault()
    if (event.repeat) return
    if (key === 'v') toggle()
    else if (key === 'l') setLyrics(!showLyrics)
    else choose((mode + (key === ']' ? 1 : -1) + visualizerModes.length) % visualizerModes.length)
  }

  const cover = <Cover artwork={artwork} size={1200} crossfade className="size-[min(100cqh,100cqw)] rounded-2xl shadow-[0_32px_80px_-24px_rgb(0_0_0/0.6)]" />
  const titleInControls = visualizing || (narrow && showLyrics)
  const title = (
    <div className="min-w-0">
      <h2 dir="auto" className={cn('truncate font-semibold tracking-tight', titleInControls ? 'text-xl md:text-2xl' : 'text-[clamp(1.5rem,3.4vh,3rem)]')}>{item?.track.title ?? 'Nothing playing'}</h2>
      {item && <p dir="auto" className={cn('truncate text-muted-foreground', titleInControls ? 'text-sm md:text-base' : 'text-[clamp(1.125rem,2.4vh,2rem)]')}>{item.track.artistCredit}</p>}
      {!props.guest && <PlayerStatusLine status={props.player.state.status} className="mt-1 text-base" />}
    </div>
  )
  return (
    <div
      ref={root}
      tabIndex={-1}
      aria-label="Full screen player"
      data-lean-back=""
      data-idle={idle || undefined}
      onKeyDownCapture={onKeyDownCapture}
      onKeyDown={onKeyDown}
      style={visualizing ? onVisuals : undefined}
      className={cn('absolute inset-0 isolate flex flex-col overflow-clip bg-background text-foreground outline-none', idle && 'cursor-none')}
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        {visualizing
          ? <Visualizer mode={mode} dim={showLyrics ? 0.58 : idle ? 0 : 0.12} guest={props.guest ? props.player : undefined} />
          : <AmbientArtwork artwork={artwork} appearance={resolved} playing={state.playing} />}
      </div>

      <div
        data-own-keys="" onKeyDown={onRowKeyDown}
        className={cn(
          'relative isolate flex shrink-0 items-center justify-between gap-3 pb-3 pl-[max(4vw,env(safe-area-inset-left))] pr-[max(4vw,env(safe-area-inset-right))] pt-[max(3vh,env(safe-area-inset-top))] transition-[opacity,translate] duration-500 ease-out',
          visualizing && 'before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:-bottom-16 before:-z-10 before:bg-linear-to-b before:from-black/70 before:to-transparent',
          idle && 'pointer-events-none -translate-y-3 opacity-0',
        )}
      >
        <VisualizerControls
          enabled={visualizing} mode={mode} lyrics={showLyrics} guest={Boolean(props.guest)}
          onToggle={toggle} onMode={choose} onMenuChange={setPickerOpen} onLyrics={() => setLyrics(!showLyrics)} onExit={onExit}
        />
      </div>

      <div className={cn(
        'relative grid min-h-0 flex-1 items-center justify-items-center gap-[6vw] px-[7vw]',
        !visualizing && showLyrics && 'md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]',
      )}>
        {!titleInControls && (
          <div className="flex h-full min-h-0 w-full max-w-[min(62vh,40vw)] flex-col justify-center gap-[2vh] max-md:max-w-[80vw]">
            <div className="grid min-h-0 max-h-[min(62vh,40vw)] flex-1 place-items-center [container-type:size] max-md:max-h-[80vw]">
              {item && !props.guest
                ? <SongContextMenu track={item.track} onNavigate={props.onNavigate}><div>{cover}</div></SongContextMenu>
                : cover}
            </div>
            {title}
          </div>
        )}
        {showLyrics && (
          <div className={cn(
            'h-full min-h-0 w-full min-w-0 [&_[role=option]]:text-[clamp(1.5rem,4.6vh,4rem)] [&_[role=option]]:leading-tight',
            visualizing && 'max-w-3xl text-shadow-lg [&_[role=option]]:max-w-none [&_[role=option]]:text-center',
          )}>
            {props.guest ? props.lyrics : <LyricsPane lyrics={props.player.state.lyrics} onSeek={controls.seek} />}
          </div>
        )}
      </div>

      <div
        data-lean-back-controls=""
        className={cn(
          'relative isolate shrink-0 px-[max(4vw,env(safe-area-inset-left),env(safe-area-inset-right))] pb-[max(4vh,env(safe-area-inset-bottom))] pt-3 transition-[opacity,translate] duration-500 ease-out short-landscape:pt-0',
          visualizing && 'before:pointer-events-none before:absolute before:inset-x-0 before:bottom-0 before:-top-24 before:-z-10 before:bg-linear-to-t before:from-black/85 before:via-black/55 before:via-60% before:to-transparent',
          idle && 'pointer-events-none translate-y-3 opacity-0',
        )}
      >
        <div className="mx-auto max-w-5xl">
          {titleInControls && <div className="mb-2 short-landscape:hidden">{title}</div>}
          <SeekBar
            stacked durationMs={item?.entry.durationMs ?? 0} onSeek={controls.seek} disabled={!item}
            center={!props.guest && <FormatPill format={streamFormat(props.player.state.signal)} onOpen={props.onInfo} />}
          />
          <div data-own-keys="" onKeyDown={onRowKeyDown} className="mt-3 flex justify-center short-landscape:mt-0">
            <TransportButtons player={player} large disabled={!item} />
          </div>
        </div>
      </div>
    </div>
  )
}
