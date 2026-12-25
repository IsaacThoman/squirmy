import { Minimize2 } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Cover } from '@/components/music/Cover'
import { IconButton } from '@/components/ui/icon-button'
import { closeTooltips } from '@/components/ui/tooltip-signal'
import type { GuestPlayer } from '@/jam/RemoteView'
import { artworkVariables } from '@/lib/backdrop'
import { letterIsTaken } from '@/player/shortcuts'
import { NowPlayingStage } from './NowPlayingStage'
import { useStagePane, onRowKeyDown } from './use-stage-pane'
import { SeekBar, TransportButtons } from './Transport'
import { LEAN_BACK_IDLE_MS, useIdle } from './use-idle'
import { handlePresetKey, useMilkdropAutoCycle, usePresetCaption, type VisualizerDisplay } from './use-visualizer-preference'
import { ArtworkMenu, PaneButtons, PresetCaption, VisualizerMenu } from './VisualizerControls'
import { Visualizer } from './visualizers/Visualizer'

const onVisuals = artworkVariables('dark', '#08080a') as CSSProperties

/** The guest remote has no account player or library context. */
export function GuestVisualizer({ display, player, onExit, lyrics: lines }: {
  display: VisualizerDisplay
  player: GuestPlayer
  onExit: () => void
  lyrics: ReactNode
}) {
  const { state, controls } = player
  useMilkdropAutoCycle(display, state.playing)
  const item = state.current
  const artwork = item?.track.album?.artwork ?? null
  const centered = display.artwork === 'center'
  const { pane, lyrics, queue, toggle, tv } = useStagePane(true, 'art')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [idle, onKeyDownCapture] = useIdle(LEAN_BACK_IDLE_MS, !state.playing || pickerOpen)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => root.current?.focus({ preventScroll: true }), [])
  useEffect(() => { if (idle) closeTooltips() }, [idle])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.shiftKey || letterIsTaken(event.nativeEvent)) return
    handlePresetKey(event, display)
    const key = event.key.toLowerCase()
    if (key === 'enter' && event.target === root.current && item) {
      event.preventDefault()
      if (!event.repeat) controls.togglePlay()
      return
    }
    if (!['v', 'l', 'y', 'q'].includes(key)) return
    event.preventDefault()
    if (event.repeat) return
    if (key === 'v') onExit()
    else if (key === 'q') toggle('queue')
    else toggle('lyrics')
  }

  const presetCaption = usePresetCaption(display, idle, pane !== 'art')
  const pill = presetCaption && <PresetCaption caption={presetCaption} idle={idle} />
  const caption = centered && tv
  const trackInfo = (
    <div className="now-playing-track mb-4 flex items-center gap-3">
      {display.artwork === 'corner' && <Cover artwork={artwork} size={96} crossfade className="size-14 shrink-0 rounded-cover-sm" />}
      <div className="min-w-0">
        <h2 dir="auto" className="truncate text-2xl font-semibold">{item?.track.title}</h2>
        <p dir="auto" className="truncate text-muted-foreground">{item?.track.artistCredit}</p>
      </div>
    </div>
  )

  return (
    <div
      ref={root} tabIndex={-1} aria-label="Full screen player"
      data-lean-back="" data-idle={idle || undefined} data-no-cover={display.artwork === 'hidden' || undefined}
      data-compact-cover={display.artwork === 'corner' || undefined}
      onKeyDownCapture={onKeyDownCapture}
      onKeyDown={onKeyDown} style={onVisuals}
      className="absolute inset-0 isolate flex flex-col overflow-clip text-foreground outline-none"
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <Visualizer mode={display.mode} presetId={display.presetId} blendSeconds={display.blendSeconds} dim={pane !== 'art' ? 0.68 : idle ? 0 : 0.12} guest={player} />
        <div className="now-playing-shade absolute inset-0 bg-linear-to-b from-black/65 via-transparent via-30% to-black/85" />
      </div>
      <div data-own-keys="" onKeyDown={onRowKeyDown} className="now-playing-toolbar flex h-14 shrink-0 items-center justify-end gap-2 px-4">
        {presetCaption?.inline && <div className="mr-auto min-w-0">{pill}</div>}
        <VisualizerMenu guest display={display} onMenuChange={setPickerOpen} />
        <ArtworkMenu display={display} onMenuChange={setPickerOpen} />
        <IconButton label="Exit full screen" className="text-foreground max-md:size-11 pointer-coarse:size-11" onClick={onExit}><Minimize2 /></IconButton>
      </div>
      {!presetCaption?.inline && pill}
      <NowPlayingStage tv={tv} caption={caption ? trackInfo : null} guest lines={lines} centered={centered} player={player} open pane={pane} artwork={artwork} onClose={onExit} />
      <div className="now-playing-controls mx-auto w-full max-w-3xl shrink-0 px-6 pb-6">
        {!caption && trackInfo}
        <div className="now-playing-playback">
          <SeekBar stacked durationMs={item?.entry.durationMs ?? 0} onSeek={controls.seek} disabled={!item} />
          <div data-own-keys="" onKeyDown={onRowKeyDown} className="now-playing-transport mt-3 flex flex-col-reverse items-center gap-2 md:grid md:grid-cols-[1fr_auto_1fr]">
            <div className="flex gap-2"><PaneButtons lyrics={lyrics} queue={queue} toggle={toggle} /></div>
            <TransportButtons player={player} large disabled={!item} />
          </div>
        </div>
      </div>
    </div>
  )
}
