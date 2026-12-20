import { visualizerModes } from '@squirmy/client-core'
import { AudioWaveform, ChevronDown, MessageSquareQuote, Minimize2 } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu } from '@/components/ui/menu'
import { cn } from '@/lib/utils'

type VisualizerControlsProps = {
  enabled: boolean
  mode: number
  lyrics: boolean
  onToggle: () => void
  onMode: (mode: number) => void
  onMenuChange: (open: boolean) => void
  onLyrics: () => void
  onExit: () => void
  guest: boolean
}

export function VisualizerControls({ enabled, mode, lyrics, onToggle, onMode, onMenuChange, onLyrics, onExit, guest }: VisualizerControlsProps) {
  const name = visualizerModes[mode]
  const pill = 'flex min-w-0 items-center rounded-full bg-foreground/10 ring-1 ring-inset ring-foreground/10'
  return (
    <>
      <div className={pill}>
        {!guest && (
          <IconButton
            label={enabled ? 'Hide visualizer' : 'Show visualizer'} aria-keyshortcuts="V" pressed={enabled}
            shape="round" size="lg" className={cn('size-11 text-foreground', !enabled && 'w-auto gap-2 px-4 text-sm font-medium')}
            onClick={onToggle}
          >
            <AudioWaveform />{!enabled && 'Visualizer'}
          </IconButton>
        )}
        {enabled && (
          <DropdownMenu
            align="start" onOpenChange={onMenuChange} contentClassName="min-w-52 rounded-xl"
            trigger={(
              <button
                type="button" aria-label={`Visualizer mode, ${name}`} aria-keyshortcuts="[ ]"
                className="flex h-11 min-w-0 items-center gap-2 rounded-full px-3 text-sm font-medium outline-none max-[360px]:gap-1 max-[360px]:px-2 max-[360px]:text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              >
                {guest && <AudioWaveform aria-hidden className="size-5 shrink-0" />}
                <span className="truncate">{name}</span><ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </button>
            )}
            entries={visualizerModes.map((label, index) => ({ label, checked: mode === index, onSelect: () => onMode(index) }))}
          />
        )}
      </div>
      <span className="sr-only" role="status">{enabled ? name : 'Album artwork'}</span>
      <div className={cn(pill, 'shrink-0')}>
        <IconButton
          label={lyrics ? 'Hide lyrics' : 'Show lyrics'} aria-keyshortcuts="L" pressed={lyrics}
          shape="round" size="lg" className="size-11 text-foreground" onClick={onLyrics}
        >
          <MessageSquareQuote />
        </IconButton>
        <IconButton label="Exit full screen" shape="round" size="lg" className="size-11 text-foreground" onClick={onExit}><Minimize2 /></IconButton>
      </div>
    </>
  )
}
