import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { cn } from '@/lib/utils'

type SectionHeaderProps = {
  title: ReactNode
  /** Where "See all" leads. */
  href?: string
  action?: ReactNode
  /** A heading inside a titled group, such as "Albums" under "In your library". */
  quiet?: boolean
  className?: string
  id?: string
}

/** The heading of a section of a page, with room for its controls on the right. */
export function SectionHeader({ title, href, action, quiet, className, id }: SectionHeaderProps) {
  return (
    <div className={cn('mb-3 flex min-h-8 items-center justify-between gap-3', className)}>
      <div className="flex min-w-0 items-center gap-1">
        <h2 id={id} className={cn('min-w-0 truncate', quiet ? 'text-sm font-medium text-muted-foreground' : 'text-xl font-semibold tracking-tight')}>{title}</h2>
        {href && (
          <Link to={href} className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-11">
            <span className="sr-only">See all</span>
            <ChevronRight aria-hidden className="size-5" />
          </Link>
        )}
      </div>
      {action}
    </div>
  )
}
