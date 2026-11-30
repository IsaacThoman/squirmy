import { cva, type VariantProps } from 'class-variance-authority'
import { useState, type ComponentProps } from 'react'
import { cn } from '@/lib/utils'
import { Tooltip } from './tooltip'

/**
 * Every size is pressed as at least 44 px on a touch screen (`touch-target`), whatever it is drawn
 * at; next to another icon button, keep them 44 px apart center to center (a gap of 4 px at `lg`).
 */
const iconButtonVariants = cva(
  'touch-target relative inline-flex shrink-0 select-none items-center justify-center outline-none transition-[color,background-color,transform,opacity] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        // Over a cover's colors the action color is the text's, so a pressed button is also filled there (`--pressed-fill`, lib/backdrop.ts).
        ghost: 'text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-[var(--pressed-fill,transparent)] aria-pressed:text-primary',
        solid: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        outline: 'border bg-background text-foreground shadow-xs hover:bg-accent dark:border-input dark:bg-input/15 dark:hover:bg-input/25',
        /** Over artwork, whatever the theme. */
        glass: 'bg-black/35 text-white backdrop-blur-md hover:bg-black/50',
        // Filled: the focus ring stands off by a gap, since in some themes it is the fill's own color.
        primary: 'bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-95',
        contrast: 'bg-foreground text-background hover:bg-foreground/90 focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-95',
      },
      size: {
        xs: 'size-6 [&_svg]:size-3.5',
        sm: 'size-8 [&_svg]:size-4',
        md: 'size-9 [&_svg]:size-[18px]',
        lg: 'size-10 [&_svg]:size-5',
        xl: 'size-12 [&_svg]:size-6',
      },
      shape: {
        square: 'rounded-md',
        round: 'rounded-full',
      },
    },
    defaultVariants: { variant: 'ghost', size: 'md', shape: 'square' },
  },
)

export type IconButtonProps = Omit<ComponentProps<'button'>, 'aria-label'> & VariantProps<typeof iconButtonVariants> & {
  /** Read by screen readers and shown as a tooltip. */
  label: string
  /** Hide the tooltip, for buttons whose purpose is obvious from nearby text. */
  tooltip?: boolean
  /** Toggle buttons: the on state is drawn in the theme's action color. */
  pressed?: boolean
  /**
   * For a control whose change the server may refuse (the heart): while set, the refusal shows
   * beside it as its tooltip, held open in the error color. Pass null rather than leave it out,
   * so the tooltip is there from the start and the button is not rebuilt (and its focus lost)
   * when a failure comes.
   */
  failure?: string | null
}

export function IconButton({ label, tooltip = true, pressed, failure, variant, size, shape, className, children, type = 'button', ...props }: IconButtonProps) {
  const [hovered, setHovered] = useState(false)
  const watched = failure !== undefined
  return (
    <Tooltip
      label={failure ?? (tooltip || watched ? label : null)}
      open={watched ? Boolean(failure) || (tooltip && hovered) : undefined}
      onOpenChange={watched ? setHovered : undefined}
      tone={failure ? 'error' : undefined}
    >
      <button
        type={type}
        aria-label={label}
        aria-pressed={pressed}
        className={cn(iconButtonVariants({ variant, size, shape }), className)}
        {...props}
      >
        {children}
      </button>
    </Tooltip>
  )
}
