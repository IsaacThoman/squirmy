import { collisionPadding } from '@/lib/desktop'
import { Tooltip as TooltipPrimitive } from 'radix-ui'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import { cn } from '@/lib/utils'
import { onCloseTooltips } from './tooltip-signal'

export const TooltipProvider = TooltipPrimitive.Provider

const contentClass = 'z-50 w-fit max-w-64 animate-fade-in text-balance rounded-md bg-foreground px-2.5 py-1.5 text-xs text-background'

type TooltipProps = {
  label: ReactNode
  side?: 'top' | 'bottom' | 'left' | 'right'
  /** Controls the tooltip from outside, as the folded sidebar does. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** `error`: says what went wrong with the control, in the error color. */
  tone?: 'error'
  children: ReactElement
}

/** Wraps a single focusable element. Pass `label={null}` to render the child alone without mounting Radix or tooltip hooks. */
export function Tooltip({ label, side = 'top', open, onOpenChange, tone, children }: TooltipProps) {
  if (label === null || label === undefined) return children
  return <ActiveTooltip label={label} side={side} open={open} onOpenChange={onOpenChange} tone={tone}>{children}</ActiveTooltip>
}

function ActiveTooltip({ label, side = 'top', open, onOpenChange, tone, children }: TooltipProps) {
  // Held here rather than left to Radix, so `closeTooltips()` can close it from outside.
  const [shown, setShown] = useState(false)
  const latest = useRef(onOpenChange)
  useEffect(() => { latest.current = onOpenChange })
  useEffect(() => onCloseTooltips(() => {
    setShown(false)
    latest.current?.(false)
  }), [])
  return (
    <TooltipPrimitive.Root open={open ?? shown} onOpenChange={next => { setShown(next); onOpenChange?.(next) }}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          collisionPadding={collisionPadding(8)}
          data-tone={tone}
          className={cn(contentClass, tone === 'error' && 'bg-destructive text-destructive-foreground')}
        >
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

/**
 * Held-open tooltip anchored to an existing element without wrapping it in a Radix Trigger,
 * so a button that normally has no tooltip never mounts Radix until a failure shows and keeps
 * its DOM node and focus intact when the tooltip appears or clears.
 */
export function AnchoredTooltip({ anchor, label, side = 'top', tone }: {
  anchor: RefObject<HTMLElement | null>
  label: ReactNode
  side?: 'top' | 'bottom' | 'left' | 'right'
  tone?: 'error'
}) {
  const [rect, setRect] = useState<DOMRect | null>(null)
  useLayoutEffect(() => {
    const measure = () => setRect(anchor.current?.getBoundingClientRect() ?? null)
    measure()
    window.addEventListener('scroll', measure, true)
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('scroll', measure, true)
      window.removeEventListener('resize', measure)
    }
  }, [anchor])
  const style = rect
    ? { position: 'fixed' as const, left: rect.left, top: rect.top, width: rect.width, height: rect.height, pointerEvents: 'none' as const }
    : { position: 'fixed' as const, width: 0, height: 0, pointerEvents: 'none' as const }
  return (
    <TooltipPrimitive.Root open>
      <TooltipPrimitive.Trigger asChild>
        <span aria-hidden style={style} />
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          collisionPadding={collisionPadding(8)}
          data-tone={tone}
          className={cn(contentClass, tone === 'error' && 'bg-destructive text-destructive-foreground')}
        >
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}
