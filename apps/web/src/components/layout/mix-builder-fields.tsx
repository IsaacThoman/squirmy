import { X } from 'lucide-react'
import { Slider as SliderPrimitive } from 'radix-ui'
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'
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
