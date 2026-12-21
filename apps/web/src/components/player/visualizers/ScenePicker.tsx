import { VISUALIZER_SCENES, visualizerPalette } from '@squirmy/client-core'
import type { Artwork } from '@squirmy/contracts'
import { Check, LayoutGrid } from 'lucide-react'
import { useEffect, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { closeTooltips } from '@/components/ui/tooltip-signal'
import type { VisualizerDisplay } from '../use-visualizer-preference'

type Props = {
  display: VisualizerDisplay
  artwork: Artwork | null
  onMenuChange: (open: boolean) => void
}

function useScenePreviews(open: boolean, artwork: Artwork | null) {
  const key = artwork?.thumbhash || artwork?.color || ''
  const [sheet, setSheet] = useState<{ key: string; image: string | null }>()
  const available = typeof WebGL2RenderingContext !== 'undefined'
  useEffect(() => {
    if (!open || !available || sheet?.key === key) return
    let cancelled = false
    void import('./gpu').then(({ renderScenePreviews }) => {
      if (!cancelled) setSheet({ key, image: renderScenePreviews(visualizerPalette(artwork)) })
    }).catch(() => {
      // The names and selection are still usable if the browser declines a second context.
      if (!cancelled) setSheet({ key, image: null })
    })
    return () => { cancelled = true }
  }, [open, available, key, sheet, artwork])
  if (!available) return null
  return sheet?.key === key ? sheet.image : undefined
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const grid = event.currentTarget
  const choices = [...grid.querySelectorAll('button')]
  const at = choices.indexOf(event.target as HTMLButtonElement)
  const row = getComputedStyle(grid).gridTemplateColumns.split(' ').length
  const next = {
    ArrowLeft: at - 1, ArrowRight: at + 1, ArrowUp: at - row, ArrowDown: at + row,
    Home: 0, End: choices.length - 1,
  }[event.key]
  if (next === undefined) return
  event.preventDefault()
  choices[next]?.focus()
}

export function ScenePicker({ display, artwork, onMenuChange }: Props) {
  const [open, setOpen] = useState(false)
  const image = useScenePreviews(open, artwork)
  const change = (next: boolean) => {
    setOpen(next)
    onMenuChange(next)
  }

  return (
    <Popover modal open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <IconButton label="Visualizer scenes" aria-description={display.scene.name} className="text-foreground max-md:size-11 pointer-coarse:size-11">
          <LayoutGrid />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent
        align="end" aria-label="Visualizer scenes"
        className="max-h-(--radix-popover-content-available-height) w-[32rem] overflow-y-auto overscroll-contain rounded-xl p-3"
        onCloseAutoFocus={() => queueMicrotask(closeTooltips)}
        onOpenAutoFocus={event => {
          event.preventDefault()
          if (!(event.currentTarget instanceof HTMLElement)) return
          const choice = event.currentTarget.querySelector<HTMLElement>('[aria-selected=true]')
          choice?.focus()
          // Radix measures the available height after moving the popover into place.
          requestAnimationFrame(() => choice?.scrollIntoView({ block: 'nearest' }))
        }}
      >
        <h3 className="mb-2 px-1 text-sm font-semibold">Visualizer scenes</h3>
        <div
          role="listbox" aria-label="Scenes" onKeyDown={navigate}
          className="grid grid-cols-2 gap-1 min-[340px]:grid-cols-3 min-[460px]:grid-cols-4"
          style={image ? { '--scene-image': `url(${image})` } as CSSProperties : undefined}
        >
          {VISUALIZER_SCENES.map(({ id, name, index }) => {
            const selected = display.scene.id === id
            return (
              <button
                key={id} type="button" role="option" aria-selected={selected} tabIndex={selected ? 0 : -1}
                onClick={() => { display.saveScene(id); change(false) }}
                className="flex min-h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg p-1 pb-1.5 text-xs font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-selected:bg-primary aria-selected:text-primary-foreground"
              >
                {image !== null && <span
                  aria-hidden
                  className="block aspect-video w-full rounded-md bg-muted"
                  style={{
                    backgroundImage: 'var(--scene-image)',
                    backgroundSize: `100% ${VISUALIZER_SCENES.length * 100}%`,
                    backgroundPositionY: `${100 * index / (VISUALIZER_SCENES.length - 1)}%`,
                  }}
                />}
                <span className="flex items-center gap-1">
                  {selected && <Check aria-hidden className="size-3 shrink-0" strokeWidth={3} />}
                  {name}
                </span>
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
