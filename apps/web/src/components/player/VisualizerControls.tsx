import { VISUALIZER_MODES, visualizerMode } from '@squirmy/client-core'
import { AudioWaveform, ChevronDown, Image, ListMusic, MessageSquareQuote } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu } from '@/components/ui/menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { pillClass } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { MilkdropPresetPicker } from './MilkdropPresetPicker'
import { useVisualizerSyncOffset, type usePresetCaption, type VisualizerDisplay } from './use-visualizer-preference'

function formatOffset(ms: number) {
  return ms === 0 ? '0 ms' : `${ms > 0 ? '+' : ''}${ms} ms`
}

export function ArtworkMenu({ display, onMenuChange }: {
  display: VisualizerDisplay
  onMenuChange: (open: boolean) => void
}) {
  const { artwork, saveArt } = display
  const [offsetMs, setOffsetMs] = useVisualizerSyncOffset()
  return (
    <DropdownMenu
      align="end" onOpenChange={onMenuChange}
      trigger={<IconButton label="Album artwork" className="text-foreground max-md:size-11 pointer-coarse:size-11"><Image /></IconButton>}
      entries={[
        { kind: 'label', label: 'Album artwork' },
        { label: 'Hidden', checked: artwork === 'hidden', onSelect: () => saveArt('hidden') },
        { label: 'Centered', checked: artwork === 'center', onSelect: () => saveArt('center') },
        { label: 'Compact', checked: artwork === 'corner', onSelect: () => saveArt('corner') },
        { kind: 'separator' },
        { kind: 'label', label: `Sync offset (${formatOffset(offsetMs)})` },
        { label: 'Earlier (−25 ms)', onSelect: () => setOffsetMs(offsetMs - 25) },
        { label: 'Later (+25 ms)', onSelect: () => setOffsetMs(offsetMs + 25) },
        ...(offsetMs !== 0 ? [{ label: 'Reset sync offset', onSelect: () => setOffsetMs(0) }] : []),
      ]}
    />
  )
}

export function PaneButtons({ lyrics, queue, toggle }: {
  lyrics: boolean
  queue: boolean
  toggle: (pane: 'lyrics' | 'queue') => void
}) {
  return (
    <>
      <IconButton label={lyrics ? 'Hide lyrics' : 'Show lyrics'} aria-controls="now-playing-lyrics" pressed={lyrics} onClick={() => toggle('lyrics')} className="max-md:size-11 pointer-coarse:size-11"><MessageSquareQuote /></IconButton>
      <IconButton label={queue ? 'Hide queue' : 'Show queue'} aria-controls="now-playing-queue" pressed={queue} onClick={() => toggle('queue')} className="max-md:size-11 pointer-coarse:size-11"><ListMusic /></IconButton>
    </>
  )
}

/** Keep the one-press toggle next to the mode selector. Guest playback is already in visualizer mode. */
export function VisualizerMenu({ display, onMenuChange, guest }: {
  display: VisualizerDisplay
  onMenuChange: (open: boolean) => void
  guest?: boolean
}) {
  const mode = visualizerMode(display.mode)
  const milkdrop = display.enabled && mode.id === 'milkdrop'
  return (
    <div className={cn('flex shrink-0 items-center rounded-md', display.enabled && 'bg-white/10')}>
      {!guest && (
        <IconButton label={display.enabled ? 'Hide visualizer' : 'Show visualizer'} aria-keyshortcuts="V"
          pressed={display.enabled} onClick={display.toggle} className="text-foreground max-md:size-11 pointer-coarse:size-11">
          <AudioWaveform />
        </IconButton>
      )}
      <Popover modal onOpenChange={onMenuChange}>
        <PopoverTrigger asChild>
          <IconButton label={milkdrop ? 'MilkDrop presets' : 'Visualizer mode'} className="gap-1 text-foreground max-md:size-11 pointer-coarse:size-11 xl:w-auto xl:px-2">
            {guest && <AudioWaveform />}
            <span className="hidden text-xs font-medium xl:inline">{display.enabled ? mode.name : 'Mode'}</span>
            <ChevronDown className="size-4!" />
          </IconButton>
        </PopoverTrigger>
        <PopoverContent align="end" aria-label="Visualizer settings"
          className={cn('dark flex max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-1.5rem)] flex-col gap-2 overflow-y-auto overscroll-contain rounded-xl bg-popover/90 p-3 shadow-xl backdrop-blur-xl [&>*]:shrink-0', milkdrop ? 'w-96' : 'w-64')}>
          <div role="group" aria-label="Visualizer mode" className="flex gap-1 rounded-lg bg-white/5 p-1">
            {VISUALIZER_MODES.map(({ id, name }) => (
              <button key={id} type="button" aria-pressed={display.enabled && display.mode === id}
                className={cn(pillClass, 'flex-1 aria-pressed:bg-white/15 aria-pressed:font-semibold aria-pressed:text-foreground')}
                onClick={() => display.setMode(id)}>{name}</button>
            ))}
          </div>
          {milkdrop && <MilkdropPresetPicker display={display} />}
        </PopoverContent>
      </Popover>
    </div>
  )
}

// Borrow the source label's space while a pane is open, leaving the lyrics and queue unobstructed.
export function PresetCaption({ caption, idle }: {
  caption: NonNullable<ReturnType<typeof usePresetCaption>>
  idle: boolean
}) {
  const { preset, fading, inline } = caption
  const pill = (
    <div key={preset.id} className={cn(
      'pointer-events-none mx-auto flex w-fit max-w-full items-baseline gap-2 rounded-full bg-black/55 px-4 py-2 text-sm text-white shadow-sm backdrop-blur-md motion-safe:transition-opacity motion-safe:duration-500',
      fading && 'opacity-0',
    )}>
      <span className="truncate font-medium">{preset.name}</span>
      <span className="truncate text-xs text-white/70">{preset.author}</span>
    </div>
  )
  if (inline) return pill
  return (
    <div className="pointer-events-none relative z-10 h-0 shrink-0">
      <div className={cn('absolute inset-x-4', idle ? 'bottom-1.5' : 'top-2')}>{pill}</div>
    </div>
  )
}
