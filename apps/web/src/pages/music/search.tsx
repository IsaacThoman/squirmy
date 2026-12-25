import { filterKind, searchFilters, searchItemsOfKind, type SearchFilter } from '@squirmy/client-core'
import type { SearchFacets } from '@squirmy/contracts'
import { useMemo } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useGenres } from '@/api/queries'
import { useMergedSearch, useSearchPages } from '@/api/use-search'
import { useIsExternal } from '@/auth/external'
import { SearchView, type SearchList } from '@/components/views/SearchView'
import { useUrlDraft } from '@/lib/use-url-draft'
import { useSearchChoice } from '@/pages/use-search-choice'
import { useLibrary } from '@/player/library-context'

const filterOf = (value: string | null): SearchFilter => (searchFilters as readonly string[]).includes(value ?? '') ? value as SearchFilter : 'all'
const EXTERNAL_SEARCH_FILTERS: readonly SearchFilter[] = ['all', 'track', 'album', 'artist', 'playlist']
const TRUTHY = new Set(['true', '1', 'yes', 'on', 'y', 'enabled'])
const FALSY = new Set(['false', '0', 'no', 'off', 'n', 'disabled'])

function parseSearchFacets(params: URLSearchParams): SearchFacets {
  const facets: SearchFacets = {}
  const quality = params.get('quality')
  if (quality !== null) {
    if (quality !== 'lossless' && quality !== 'hi-res') return {}
    facets.quality = quality
  }
  const rawDecade = params.get('decade')
  if (rawDecade !== null) {
    const decade = rawDecade.trim() === '' ? Number.NaN : Number(rawDecade)
    if (!Number.isInteger(decade) || decade < 1000 || decade > 2990 || decade % 10 !== 0) return {}
    facets.decade = decade
  }
  const rawLiked = params.get('liked')
  if (rawLiked !== null) {
    const lowered = rawLiked.toLowerCase()
    if (TRUTHY.has(lowered)) facets.liked = true
    else if (FALSY.has(lowered)) facets.liked = false
    else return {}
  }
  return facets
}

/**
 * `/search?q=…&type=…`: what is typed and the filter live in the URL, so Back returns to the
 * same results (the answers are cached) at the same place (the shell restores the scroll).
 */
export function SearchPage() {
  const isExternal = useIsExternal()
  const navigate = useNavigate()
  const library = useLibrary()
  const [params, setParams] = useSearchParams()
  const genreList = useGenres()
  // Null until known, so the page's guidance does not flash before the genres arrive; none if they did not load.
  const genres = useMemo(() => genreList.data?.items.map(genre => genre.name) ?? (genreList.isError ? [] : null), [genreList.data, genreList.isError])
  const query = params.get('q') ?? ''
  const rawFilter = filterOf(params.get('type'))
  const filter: SearchFilter = isExternal && !EXTERNAL_SEARCH_FILTERS.includes(rawFilter) ? 'all' : rawFilter
  const [typed, setTyped] = useUrlDraft(query)
  const term = typed.trim()
  const facets = useMemo(() => (isExternal ? {} : parseSearchFacets(params)), [isExternal, params])
  const all = useMergedSearch(typed, { active: filter === 'all', playlists: library.ownPlaylists, facets })
  const pages = useSearchPages(typed, filterKind(filter), filter === 'playlist' || filter === 'mix' ? {} : facets)
  const { choose, reasonFor, recents } = useSearchChoice(term, 'page')
  const show = (q: string, next: SearchFilter, selected = facets) => {
    const nextParams = new URLSearchParams()
    if (q) nextParams.set('q', q)
    if (next !== 'all') nextParams.set('type', next)
    if (selected.quality) nextParams.set('quality', selected.quality)
    if (selected.decade) nextParams.set('decade', String(selected.decade))
    if (selected.liked) nextParams.set('liked', 'true')
    setParams(nextParams, { replace: true })
  }

  const list = useMemo<SearchList>(() => {
    const allItems = all.results?.items ?? null
    if (filter === 'all') {
      return {
        items: allItems, creditItems: all.results?.creditItems, stale: all.stale, pending: Boolean(allItems) && !all.stale && all.catalogPending,
        failed: all.failed, catalogFailed: all.catalogFailed, retry: all.retry, retrying: all.retrying,
      }
    }
    // Until the filter's own first page arrives, the mixed list's rows of that kind stand in. The
    // mixed list has no lyric snippets (its lyric matches are songs), so Lyrics waits for its page.
    const standIn = pages.items === null && all.results && !all.stale
      ? (filter === 'lyrics' || filter === 'credits'
          ? searchItemsOfKind(all.results, filter)
          : all.results.items.filter(item => item.type === filter))
      : null
    return {
      items: pages.items ?? standIn, stale: pages.items !== null && pages.stale, pending: pages.loadingMore || pages.catalogPending || (standIn !== null && pages.loading),
      failed: pages.failed, catalogFailed: pages.catalogFailed, retry: pages.retry, retrying: pages.loading,
      hasMore: pages.hasMore, loadMore: pages.loadMore, moreFailed: pages.moreFailed, moreError: pages.error,
    }
  }, [all, pages, filter])

  return (
    <SearchView
      query={typed}
      onQueryChange={q => {
        setTyped(q)
        show(q, filter)
      }}
      filter={filter}
      filters={isExternal ? EXTERNAL_SEARCH_FILTERS : undefined}
      onFilterChange={next => show(typed, next)}
      facets={isExternal ? undefined : facets}
      onFacetsChange={isExternal ? undefined : next => show(typed, filter, next)}
      list={list}
      recents={recents.list}
      onRemoveRecent={recents.remove}
      onClearRecents={recents.clear}
      genres={genres}
      onBrowseGenre={genre => void navigate(`/search/genre/${encodeURIComponent(genre)}`)}
      onChoose={choose}
      reasonFor={reasonFor}
    />
  )
}
