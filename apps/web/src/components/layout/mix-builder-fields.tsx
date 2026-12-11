import { adjustAdjacentSourceWeights } from '@squirmy/client-core'
import { X } from 'lucide-react'
import { Slider as SliderPrimitive } from 'radix-ui'
import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { inputClass } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** Controls of the mix builder the app has no other use for. Each is pressed as 44 px on a touch screen. */

/**
 * A slider with two ends, for a range such as BPM or energy. The ends cannot cross. `format`
 * words a value for the readout and for screen readers.
 */
export function RangeSlider({ label, min, max, step = 1, value, onValueChange, format }: {
  label: string
  min: number
  max: number
  step?: number
  value: [number, number]
  onValueChange: (value: [number, number]) => void
  format: (value: number) => string
}) {
  return (
    <SliderPrimitive.Root
      value={value}
      min={min}
      max={max}
      step={step}
      minStepsBetweenThumbs={1}
      onValueChange={([low, high]) => onValueChange([low, high])}
      className="group relative flex h-4 w-full touch-none select-none items-center pointer-coarse:h-11"
    >
      <SliderPrimitive.Track className="relative h-1 grow overflow-hidden rounded-full bg-input">
        {/* As the app's one-ended slider: the action color while it is pointed at or focused. */}
        <SliderPrimitive.Range className="absolute h-full rounded-full bg-foreground/70 transition-colors duration-150 group-hover:bg-primary group-has-focus-visible:bg-primary" />
      </SliderPrimitive.Track>
      {value.map((end, index) => (
        <SliderPrimitive.Thumb
          key={index}
          aria-label={`${index === 0 ? 'Lowest' : 'Highest'} ${label}`}
          aria-valuetext={format(end)}
          className="block size-3.5 rounded-full border border-primary bg-background shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      ))}
    </SliderPrimitive.Root>
  )
}

export type ChipOption = { id: string; label: string; detail?: string; art?: ReactNode }

/**
 * Chips with a field to add more, offering matches as the field is typed in: a combobox. Arrow
 * keys move through the matches, Enter adds the one picked (or, with `free`, what is typed),
 * Backspace in an empty field removes the last chip.
 */
export function ChipField({ label, placeholder, chips, options, query, onQueryChange, onAdd, onRemove, free, loading, max, invalid, empty }: {
  label: string
  placeholder: string
  chips: ChipOption[]
  /** The matches for what is typed, chips already added left out. */
  options: ChipOption[]
  query: string
  onQueryChange: (query: string) => void
  onAdd: (option: ChipOption) => void
  onRemove: (id: string) => void
  /** What is typed, as a chip of its own when nothing is picked (a genre the server has not seen). */
  free?: (text: string) => ChipOption | null
  loading?: boolean
  max?: number
  invalid?: boolean
  /** Said in the list when nothing matches. */
  empty?: string
}) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const full = max !== undefined && chips.length >= max
  const typed = query.trim()
  const shown = open && typed.length > 0 && !full
  const highlighted = shown ? options[Math.min(active, options.length - 1)] : undefined

  const add = (option: ChipOption) => {
    onAdd(option)
    onQueryChange('')
    setActive(0)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && options.length) {
      event.preventDefault()
      setOpen(true)
      setActive(index => (index + 1) % options.length)
    } else if (event.key === 'ArrowUp' && options.length) {
      event.preventDefault()
      setActive(index => (index - 1 + options.length) % options.length)
    } else if (event.key === 'Enter') {
      // Enter adds here; it never sends the form.
      event.preventDefault()
      const pick = highlighted ?? (typed ? free?.(typed) : null)
      if (pick && !full) add(pick)
    } else if (event.key === 'Escape' && shown) {
      // Closes the list, not the dialog.
      event.stopPropagation()
      event.preventDefault()
      setOpen(false)
    } else if (event.key === 'Backspace' && !query && chips.length) {
      onRemove(chips[chips.length - 1].id)
    }
  }

  return (
    <div className="relative">
      <div className={cn(inputClass, 'h-auto min-h-9 flex-wrap items-center gap-1.5 py-1.5 pl-1.5 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring', invalid && 'border-destructive')}>
        {chips.map(chip => (
          <span key={chip.id} className="inline-flex h-7 max-w-full items-center gap-1 rounded-full bg-secondary pl-2.5 pr-0.5 text-sm text-secondary-foreground">
            <span className="truncate">{chip.label}</span>
            <IconButton label={`Remove ${chip.label}`} tooltip={false} size="xs" shape="round" onClick={() => onRemove(chip.id)}><X /></IconButton>
          </span>
        ))}
        <input
          role="combobox"
          aria-label={label}
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={invalid || undefined}
          aria-activedescendant={highlighted ? `${listId}-${highlighted.id}` : undefined}
          value={query}
          disabled={full}
          placeholder={full ? `Up to ${max}` : placeholder}
          onChange={event => {
            onQueryChange(event.target.value)
            setOpen(true)
            setActive(0)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          className="h-7 min-w-28 flex-1 bg-transparent px-1.5 text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-sm"
        />
      </div>
      {shown && (
        <ul id={listId} role="listbox" aria-label={label} className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          {options.map((option, index) => (
            <li
              key={option.id}
              id={`${listId}-${option.id}`}
              role="option"
              aria-selected={option === highlighted}
              // Picked before the field loses focus.
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => add(option)}
              className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-sm px-2 py-1 text-sm pointer-coarse:min-h-11 aria-selected:bg-accent aria-selected:text-accent-foreground"
            >
              {option.art}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{option.label}</span>
                {option.detail && <span className="block truncate text-xs text-muted-foreground">{option.detail}</span>}
              </span>
            </li>
          ))}
          {loading && !options.length && <li className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground"><Spinner label={null} className="size-4" />Searching…</li>}
          {!loading && !options.length && (
            <li className="px-2 py-2 text-sm text-muted-foreground">
              {free?.(typed) ? <>Press Enter to add “{typed}”</> : (empty ?? 'Nothing matches')}
            </li>
          )}
        </ul>
      )}
    </div>
  )
}

export type BlendPart = { key: string; label: string; percent: number }

/** The least share a source keeps while its divider is dragged. */
const BLEND_MIN = 5
/** Shades of the action color, one a source, the first the strongest: one color, never a rainbow. */
const blendShades = [80, 58, 42, 30, 22, 16, 12]

/**
 * A mix's sources as one bar, each as wide as its share, with a divider between each two to
 * drag or move with the arrow keys: what one gains its neighbour gives up, so the bar always
 * makes the whole mix. `onChange` gets every source's new share, in order.
 */
export function BlendBar({ parts, onChange }: { parts: BlendPart[]; onChange: (percents: number[]) => void }) {
  const barRef = useRef<HTMLDivElement>(null)
  const dragging = useRef<number | null>(null)
  if (parts.length < 2) return null
  const percents = parts.map(part => part.percent)
  const move = (divider: number, delta: number) => {
    if (!delta) return
    const next = adjustAdjacentSourceWeights(percents.map(weight => ({ weight })), divider, delta, BLEND_MIN)
    if (next.some((value, index) => value !== percents[index])) onChange(next)
  }
  const onKeyDown = (divider: number) => (event: KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10, Home: -100, End: 100 }
    const step = steps[event.key]
    if (step === undefined) return
    event.preventDefault()
    move(divider, step)
  }
  const onPointerMove = (divider: number) => (event: PointerEvent<HTMLDivElement>) => {
    const bar = barRef.current
    if (dragging.current !== divider || !bar) return
    const rect = bar.getBoundingClientRect()
    if (!rect.width) return
    const at = ((event.clientX - rect.left) / rect.width) * 100
    const before = percents.slice(0, divider).reduce((sum, value) => sum + value, 0)
    move(divider, Math.round(at - before - percents[divider]))
  }
  const offsets = percents.map((_, index) => percents.slice(0, index + 1).reduce((sum, value) => sum + value, 0))
  return (
    <div ref={barRef} role="group" aria-label="Blend" className="relative flex h-8 w-full touch-none select-none overflow-hidden rounded-md pointer-coarse:h-11">
      {parts.map((part, index) => {
        const shade = blendShades[Math.min(index, blendShades.length - 1)]
        return (
          <div
            key={part.key}
            aria-hidden
            className={cn('flex min-w-0 items-center px-2 text-xs font-medium transition-[width] duration-150', shade >= 58 ? 'text-primary-foreground' : 'text-foreground')}
            style={{ width: `${part.percent}%`, backgroundColor: `color-mix(in oklab, var(--primary) ${shade}%, var(--background))` }}
          >
            <span className="truncate">{part.label}</span>
            <span className="ml-auto shrink-0 pl-1.5 tabular opacity-80">{part.percent}%</span>
          </div>
        )
      })}
      {parts.slice(0, -1).map((part, index) => {
        const next = parts[index + 1]
        const left = part.percent
        const right = next.percent
        return (
          <div
            key={part.key}
            role="slider"
            tabIndex={0}
            aria-label={`${part.label} and ${next.label}`}
            aria-orientation="horizontal"
            aria-valuemin={Math.min(BLEND_MIN, left)}
            aria-valuemax={left + right - Math.min(BLEND_MIN, right)}
            aria-valuenow={left}
            aria-valuetext={`${part.label} ${left}%, ${next.label} ${right}%`}
            onKeyDown={onKeyDown(index)}
            onPointerDown={event => {
              event.preventDefault()
              event.currentTarget.setPointerCapture?.(event.pointerId)
              event.currentTarget.focus()
              dragging.current = index
            }}
            onPointerMove={onPointerMove(index)}
            onPointerUp={() => { dragging.current = null }}
            onPointerCancel={() => { dragging.current = null }}
            className="group absolute inset-y-0 flex w-4 -translate-x-1/2 cursor-col-resize items-center justify-center outline-none pointer-coarse:w-11"
            style={{ left: `${offsets[index]}%` }}
          >
            <span aria-hidden className="h-full w-0.5 bg-background transition-[width] group-hover:w-1 group-focus-visible:w-1 group-focus-visible:bg-ring" />
          </div>
        )
      })}
    </div>
  )
}
