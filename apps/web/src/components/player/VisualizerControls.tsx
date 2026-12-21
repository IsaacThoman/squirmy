import { visualizerModes } from '@squirmy/client-core'
import { AudioWaveform, ChevronDown, Image, MessageSquareQuote, Minimize2 } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu } from '@/components/ui/menu'
import type { VisualizerDisplay } from './use-visualizer-preference'
import { cn } from '@/lib/utils'

type VisualizerControlsProps = {
  display: VisualizerDisplay
  lyrics: boolean
  onMenuChange: (open: boolean) => void
  onLyrics: () => void
  onExit: () => void
  guest: boolean
}

const pill = 'flex min-w-0 items-center rounded-full bg-foreground/10 ring-1 ring-inset ring-foreground/10'

export function ScenePicker({ display, guest, onMenuChange, compact }: {
  compact?: boolean
  display: VisualizerDisplay
  guest?: boolean
  onMenuChange?: (open: boolean) => void
}) {
  const { enabled, mode, toggle, choose, artwork, saveArt } = display
  const name = visualizerModes[mode]
  return (
    <>
      <div className={compact && !enabled ? 'contents' : pill}>
        {!guest && (
          <IconButton
            label={enabled ? 'Hide visualizer' : 'Show visualizer'} aria-keyshortcuts="V" pressed={enabled}
            shape="round" size="lg" className={cn('size-11 text-foreground', !enabled && !compact && 'w-auto gap-2 px-4 text-sm font-medium')}
            onClick={toggle}
          >
            <AudioWaveform />{!enabled && !compact && 'Visualizer'}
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
            entries={visualizerModes.map((label, index) => ({ label, checked: mode === index, onSelect: () => choose(index) }))}
          />
        )}
        {enabled && (
          <DropdownMenu
            align="end" onOpenChange={onMenuChange}
            trigger={<IconButton label="Album artwork" shape="round" size="lg" className="size-11 text-foreground"><Image /></IconButton>}
            entries={[
              { kind: 'label', label: 'Album artwork' },
              { label: 'Hidden', checked: artwork === 'hidden', onSelect: () => saveArt('hidden') },
              { label: 'Centered', checked: artwork === 'center', onSelect: () => saveArt('center') },
              { label: 'Corner', checked: artwork === 'corner', onSelect: () => saveArt('corner') },
            ]}
          />
        )}
      </div>
      <span className="sr-only" role="status">{enabled ? name : 'Album artwork'}</span>
    </>
  )
}

export function VisualizerControls({ display, lyrics, onMenuChange, onLyrics, onExit, guest }: VisualizerControlsProps) {
  return (
    <>
      <ScenePicker display={display} guest={guest} onMenuChange={onMenuChange} />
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
