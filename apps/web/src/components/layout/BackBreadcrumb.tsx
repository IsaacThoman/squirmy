import { ChevronLeft } from 'lucide-react'
import { useState } from 'react'
import { matchPath, useLocation, useNavigate, useNavigationType } from 'react-router'

function pageLabel(pathname: string): string | undefined {
  switch (pathname.split('/')[1]) {
    case '': return 'Home'
    case 'search': return 'Search'
    case 'library': return 'Library'
    case 'liked': return 'Liked Songs'
    case 'wantlist': return 'Wantlist'
    case 'album': return 'album'
    case 'artist': return matchPath('/artist/:id/releases/:section', pathname) ? 'releases' : 'artist'
    case 'playlist': return 'playlist'
    case 'mix':
    case 'similar': return 'mix'
  }
}

/** Pages a breadcrumb leads back from: the ones opened from a list, Liked Songs among the playlists. */
const detailPages = ['/album/:id', '/artist/:id', '/playlist/:id', '/liked', '/mix/:id', '/similar/track/:id', '/similar/album/:id']

/**
 * Keep the source of each history entry so the breadcrumb can go back through the router.
 * A POP restores the original entry and its scroll position, including a search's query and filters.
 */
export function BackBreadcrumb() {
  const { key, pathname } = useLocation()
  const type = useNavigationType()
  const navigate = useNavigate()
  const [history, setHistory] = useState(() => ({ key, pathname, sources: new Map<string, string>() }))
  if (key !== history.key) {
    const sources = new Map(history.sources)
    if (type === 'PUSH') {
      sources.set(key, history.pathname)
    } else if (type === 'REPLACE') {
      const source = sources.get(history.key)
      sources.delete(history.key)
      if (source !== undefined) sources.set(key, source)
    }
    if (sources.size > 100) sources.delete(sources.keys().next().value!)
    setHistory({ key, pathname, sources })
  }

  const source = history.sources.get(key)
  const label = source && source !== pathname ? pageLabel(source) : undefined
  const detail = detailPages.some(pattern => matchPath(pattern, pathname))
  if (!detail || !label) return null

  return (
    <nav data-back-breadcrumb aria-label="Back navigation" className="absolute left-(--gutter) top-2.5 z-10 max-md:left-13">
      <button type="button" onClick={() => void navigate(-1)} className="relative -ml-1 inline-flex min-h-8 items-center gap-1 rounded-md pr-1.5 touch-target text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronLeft aria-hidden className="size-4" />Back to {label}
      </button>
    </nav>
  )
}
