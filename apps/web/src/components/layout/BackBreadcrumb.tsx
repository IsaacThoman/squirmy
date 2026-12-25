import { ChevronLeft } from 'lucide-react'
import { useState } from 'react'
import { matchPath, useLocation, useNavigate, useNavigationType } from 'react-router'

function pageLabel(pathname: string): string | undefined {
  switch (pathname.split('/')[1]) {
    case '': return 'Home'
    case 'search': return 'Search'
    case 'library': return 'Library'
    case 'collection': return 'On this server'
    case 'downloads': return 'Downloads'
    case 'liked': return 'Liked Songs'
    case 'home': return homeSongsLabel(pathname)
    case 'wantlist': return 'Wantlist'
    case 'album': return 'album'
    case 'artist': return matchPath('/artist/:id/releases/:section', pathname) ? 'releases' : 'artist'
    case 'playlist': return 'playlist'
    case 'mix':
    case 'similar': return 'mix'
  }
}

/**
 * A Home song row's page (`/home/most-played`) by its row's name ("Most played"): the server's
 * ids are its titles, lower-cased and hyphenated, and the address is all the breadcrumb has.
 */
function homeSongsLabel(pathname: string): string | undefined {
  const id = matchPath('/home/:section', pathname)?.params.section
  if (!id) return undefined
  const words = id.replaceAll('-', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** Pages a breadcrumb leads back from: the ones opened from a list, Liked Songs and Home's song rows among the playlists. */
const detailPages = ['/album/:id', '/artist/:id', '/playlist/:id', '/liked', '/home/:section', '/mix/preset/:slug', '/mix/:id', '/similar/track/:id', '/similar/album/:id', '/similar/artist/:id']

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
    <nav data-back-breadcrumb aria-label="Back navigation" className="pointer-events-none absolute left-(--gutter) right-(--gutter) top-2.5 z-10 max-md:left-13 max-md:right-56 short-landscape:right-56">
      <button type="button" onClick={() => void navigate(-1)} className="pointer-events-auto relative -ml-1 inline-flex min-h-8 pointer-coarse:min-w-11 max-w-full items-center gap-1 rounded-md pr-1.5 touch-target text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronLeft aria-hidden className="size-4 shrink-0" /><span className="truncate max-[360px]:sr-only">Back<span className="max-[395px]:sr-only"> to {label}</span></span>
      </button>
    </nav>
  )
}
