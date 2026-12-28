import { mergeSearch, searchItemKey, searchItemsOfKind, searchPageItems, searchPollMs, tooShortToSearch, type SearchFilter } from '@squirmy/client-core'
import type { SearchFacets, SearchResultKind } from '@squirmy/contracts'
import { useQuery } from '@tanstack/react-query'
import { Search, SlidersHorizontal } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useApi } from '@/api/services'
import { SEARCH_PAGE_SIZE } from '@/api/use-search'
import { FacetControls, Filters } from '@/components/music/SearchFilters'
import { Button } from '@/components/ui/button'
import { EmptyState, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { LoadError, QueryState } from '@/components/ui/query-state'
import { SearchField } from '@/components/ui/search-field'
import { useDebounced } from '@/lib/use-debounced'
import type { MusicActions } from './actions'
import { guestViewer, type GuestContext } from './remote'
import { Result } from './Result'

type SearchProps = { actions: MusicActions; shown: boolean }
type ResultsProps = SearchProps & {
  term: string
  filter: SearchFilter
  facets: SearchFacets
  offset: number
  seen: Set<string>
}

const catalogWait = 15_000
const spinner = <Spinner label="Searching" className="mx-auto my-6" />

/** Each page follows only its own pending catalog lookup. A slow page never hides the
 * collection results, or causes all preceding pages to be downloaded again. */
function Results(props: ResultsProps) {
  const { actions, shown, term, filter, facets, offset, seen } = props
  const api = useApi()
  const [round, setRound] = useState(0)
  const [late, setLate] = useState(false)
  const [more, setMore] = useState(false)
  const type = filter === 'all' || filter === 'playlist' || filter === 'mix' ? undefined : filter
  const query = useQuery({
    queryKey: ['guest-search', term, filter, facets, offset, round],
    queryFn: ({ signal }) => api.search.find({ q: term, type, offset, limit: SEARCH_PAGE_SIZE, ...facets }, { signal }),
    enabled: shown,
    refetchInterval: ({ state }) => shown && !late && state.data?.catalogStatus === 'pending' && !state.error && searchPollMs,
  })
  const data = query.data
  const pending = data?.catalogStatus === 'pending'
  useEffect(() => {
    if (!pending || !shown) return
    const timer = setTimeout(() => setLate(true), catalogWait)
    return () => clearTimeout(timer)
  }, [pending, shown, round])
  const merged = useMemo(() => data && mergeSearch(data.library, data.catalog, guestViewer, { query: term }), [data, term])
  return (
    <QueryState query={query} loading={spinner} errorTitle={offset ? 'More results didn’t load' : 'Couldn’t search for music'}>
      {page => {
        if (!merged) return null
        const failed = page.catalogStatus === 'failed' || (pending && (query.isError || late))
        const kinds: SearchResultKind[] = type ? [type] : ['artist', 'album', 'track']
        const next = offset + SEARCH_PAGE_SIZE
        const full = [page.library, page.catalog].some(answer => kinds.some(kind => searchPageItems(answer, kind).length >= SEARCH_PAGE_SIZE))
        const all = filter === 'all' ? [...merged.items, ...merged.creditItems] : searchItemsOfKind(merged, filter)
        const keys = new Set(seen)
        const items = all.filter(item => {
          const key = searchItemKey(item)
          if (keys.has(key)) return false
          keys.add(key)
          return item.type !== 'playlist' && item.type !== 'mix'
        })
        const context: GuestContext = { type: 'search', title: term, id: null }
        return (
          <>
            {items.map(item => <Result key={searchItemKey(item)} item={item} actions={actions} context={context} />)}
            {failed
              ? <LoadError title="The catalog didn’t respond" description="Results from the host’s collection are still available." onRetry={() => { setLate(false); setRound(value => value + 1) }} />
              : pending
                ? <p role="status" className="flex items-center justify-center gap-2 py-4 text-sm text-muted-foreground"><Spinner label={null} className="size-4" />Searching the catalog…</p>
                : !offset && !items.length && <EmptyState icon={<Search />} title={tooShortToSearch(term) ? 'Type a little more' : 'No matches'} description="Try a different name or filter." />}
            {full && next <= 450 && !pending && (more
              ? <Results {...props} offset={next} seen={keys} />
              : <Button onClick={() => setMore(true)} className="mx-auto my-4 flex">Show more</Button>)}
          </>
        )
      }}
    </QueryState>
  )
}

export function MusicSearch({ actions, shown }: SearchProps) {
  const [typed, setTyped] = useState('')
  const [filter, setFilter] = useState<SearchFilter>('all')
  const [facets, setFacets] = useState<SearchFacets>({})
  const [advanced, setAdvanced] = useState(false)
  const term = useDebounced(typed, 250, '').trim()
  const input = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (shown && !typed) input.current?.querySelector('input')?.focus({ preventScroll: true })
  }, [shown, typed])
  const key = JSON.stringify([term, filter, facets])
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-4 pb-2 pt-1">
        <div ref={input} className="flex items-center gap-1">
          <SearchField size="lg" aria-label="Search music" value={typed} maxLength={200} placeholder="Songs, artists and albums" onValueChange={setTyped} className="min-w-0 flex-1" />
          <IconButton label="Filter music" pressed={advanced || Boolean(facets.quality || facets.decade)} aria-expanded={advanced} onClick={() => setAdvanced(!advanced)} className="size-11"><SlidersHorizontal /></IconButton>
        </div>
        <Filters guest value={filter} onChange={setFilter} />
        {advanced && <FacetControls guest value={facets} onChange={setFacets} />}
      </div>
      <div key={key} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
        {!typed.trim()
          ? <EmptyState icon={<Search />} title="Find music" description="Search the host’s collection and the catalog. Play a song now or add it to the queue." />
          : term !== typed.trim()
            ? spinner
            : <Results actions={actions} shown={shown} offset={0} term={term} filter={filter} facets={facets} seen={new Set()} />}
      </div>
    </div>
  )
}
