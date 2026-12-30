import type { CSSProperties, ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Keep the art, title and actions in place while the collection loads. */
export function CollectionFrame({ art, playback, actions, children, className, style }: {
  art: ReactNode
  /** Play and Shuffle: a row of their own under the title on a phone, before `actions` elsewhere. */
  playback?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
  return (
    <header
      className={cn('relative px-(--gutter) pb-4 pt-14 md:pb-8 md:pt-[calc(2.5rem+var(--breadcrumb-space,0px))] short-landscape:pb-2! short-landscape:pt-13!', className)}
      style={style}
    >
      <div className="grid grid-cols-[min(36vw,11rem)_minmax(0,1fr)] items-center gap-x-3.5 gap-y-3 md:flex md:items-end md:gap-7 short-landscape:grid! short-landscape:grid-cols-[4rem_minmax(0,1fr)] short-landscape:items-center! short-landscape:gap-3!">
        {/* Covers here, a playlist's mosaic too, take a big cover's corners (`--radius-cover-lg`). */}
        <div className="min-w-0 shrink-0 [--cover-radius:12px] md:w-48 lg:w-56 short-landscape:w-16! [&>*]:shadow-cover">{art}</div>
        {/* A name with no spaces (a long unbroken title) breaks anywhere rather than run past the edge. */}
        <div className="contents min-w-0 max-w-full wrap-anywhere md:flex md:flex-col md:items-start md:gap-1.5">
          {children}
          {/* On a touch screen the 44 px targets of the 40 px buttons keep a gap between them. */}
          {(playback || actions) && (
            <div className="contents md:mt-3 md:flex md:flex-wrap md:items-center md:gap-2 short-landscape:absolute short-landscape:right-2 short-landscape:top-1 short-landscape:m-0! short-landscape:flex! short-landscape:items-center short-landscape:gap-2">
              {playback && <div data-collection-playback="" className="col-span-2 flex items-center gap-2 max-md:[&>*]:flex-1 short-landscape:[&>*]:flex-none!">{playback}</div>}
              {actions && <div data-collection-actions="" className={cn('flex items-center gap-1 pointer-coarse:gap-2 max-md:absolute max-md:right-2 max-md:top-1 short-landscape:static!', !playback && 'md:-ml-2')}>{actions}</div>}
            </div>
          )}
        </div>
      </div>
    </header>
  )
}
