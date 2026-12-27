import { cva, type VariantProps } from 'class-variance-authority'
import { useRef, useState, type ComponentProps, type Ref } from 'react'
import { cn } from '@/lib/utils'
import { AnchoredTooltip, Tooltip } from './tooltip'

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
   * beside it as its tooltip, held open in the error color. When `tooltip` is false, the refusal
   * tooltip mounts as a sibling anchored to the button so closed rows avoid Radix overhead while
   * keeping the `<button>` DOM node and focus intact when a failure arrives.
   */
  failure?: string | null
}

function buttonClass(variant: IconButtonProps['variant'], size: IconButtonProps['size'], shape: IconButtonProps['shape'], className?: string) {
  const base = iconButtonVariants({ variant, size, shape })
  return className ? cn(base, className) : base
}

function assignRef(target: Ref<HTMLButtonElement> | undefined, node: HTMLButtonElement | null) {
  if (typeof target === 'function') target(node)
  else if (target) target.current = node
}

export function IconButton({ label, tooltip = true, pressed, failure, variant, size, shape, className, children, type = 'button', ref, ...props }: IconButtonProps) {
  const ownRef = useRef<HTMLButtonElement | null>(null)
  if (!tooltip) {
    const classes = buttonClass(variant, size, shape, className)
    if (failure === undefined) {
      return (
        <button
          ref={ref}
          type={type}
          aria-label={label}
          aria-pressed={pressed}
          className={classes}
          {...props}
        >
          {children}
        </button>
      )
    }
    return (
      <>
        <button
          ref={ref ? node => { ownRef.current = node; assignRef(ref, node) } : ownRef}
          type={type}
          aria-label={label}
          aria-pressed={pressed}
          className={classes}
          {...props}
        >
          {children}
        </button>
        {failure && <AnchoredTooltip anchor={ownRef} label={failure} tone="error" />}
      </>
    )
  }
  return (
    <TooltipIconButton
      ref={ref}
      label={label}
      pressed={pressed}
      failure={failure}
      variant={variant}
      size={size}
      shape={shape}
      className={className}
      type={type}
      {...props}
    >
      {children}
    </TooltipIconButton>
  )
}

function TooltipIconButton({ label, pressed, failure, variant, size, shape, className, children, type = 'button', ref, ...props }: Omit<IconButtonProps, 'tooltip'>) {
  const [hovered, setHovered] = useState(false)
  const watched = failure !== undefined
  return (
    <Tooltip
      label={failure ?? label}
      open={watched ? Boolean(failure) || hovered : undefined}
      onOpenChange={watched ? setHovered : undefined}
      tone={failure ? 'error' : undefined}
    >
      <button
        ref={ref}
        type={type}
        aria-label={label}
        aria-pressed={pressed}
        className={buttonClass(variant, size, shape, className)}
        {...props}
      >
        {children}
      </button>
    </Tooltip>
  )
}
