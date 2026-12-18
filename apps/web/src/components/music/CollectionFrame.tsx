import type { CSSProperties, ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Keep the art, title and actions in place while the collection loads. */
export function CollectionFrame({ art, actions, children, className, style }: {
  art: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
  return (
    <header
      className={cn('@container relative px-(--gutter) pb-4 pt-14 md:pb-8 md:pt-[calc(2.5rem+var(--breadcrumb-space,0px))] short-landscape:pb-2! short-landscape:pt-13!', className)}
      style={style}
    >
      <div className="grid grid-cols-[min(36vw,11rem)_minmax(0,1fr)] items-center gap-x-3.5 gap-y-3 md:flex md:items-end md:gap-7 short-landscape:grid! short-landscape:grid-cols-[4rem_minmax(0,1fr)] short-landscape:items-center! short-landscape:gap-3!">
        {/* Covers here, a playlist's mosaic too, take a big cover's corners (`--radius-cover-lg`). */}
        <div className="min-w-0 shrink-0 [--cover-radius:12px] md:w-[clamp(10rem,19cqi,15rem)] short-landscape:w-16! [&>*]:shadow-cover">{art}</div>
        {/* A name with no spaces (a long unbroken title) breaks anywhere rather than run past the edge. */}
        <div className="contents min-w-0 max-w-full wrap-anywhere md:flex md:flex-col md:items-start md:gap-1.5">
          {children}
          {/* On a touch screen the 44 px targets of the 40 px buttons keep a gap between them. */}
          {actions && <div className="flex items-center gap-1 pointer-coarse:gap-2 max-md:absolute max-md:right-2 max-md:top-1 md:-ml-2 md:mt-3 short-landscape:absolute short-landscape:top-1 short-landscape:right-2 short-landscape:m-0!">{actions}</div>}
        </div>
      </div>
    </header>
  )
}
