import { searchFilters, searchItemKey, tooShortToSearch, type RecentSearch, type SearchFilter, type SearchItem } from '@squirmy/client-core'
import type { SearchFacets, TrackSummary } from '@squirmy/contracts'
import { Download, Play, RotateCw, Search, SlidersHorizontal, WifiOff, X } from 'lucide-react'
import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { Page, PageHeader } from '@/components/layout/Page'
import { useScrollContainer } from '@/components/layout/scroll-context'
import { GenreTile } from '@/components/music/Cards'
import { Equalizer } from '@/components/music/Equalizer'
import { SaveHeart } from '@/components/music/LibrarySave'
import { PrefetchLink } from '@/components/music/PrefetchLink'
import { useResultMenus } from '@/components/music/result-menus'
import { downloadsPath, filterLabels, searchItemText, searchRowClass } from '@/components/music/search-row'
import { SearchItemArt, SearchRowBody } from '@/components/music/SearchRow'
import { FacetControls, Filters } from '@/components/music/SearchFilters'
import { SelectionContext } from '@/components/music/selection'
import { SectionHeader } from '@/components/music/SectionHeader'
import { trackMenuEntries } from '@/components/music/track-menu'
import { useTrackRowMenu } from '@/components/music/TrackRowMenu'
import { usePickedTracks, useTrackSelection } from '@/components/music/track-selection'
import { commandKey } from '@/components/music/use-list-selection'
import { useSearchRows } from '@/components/music/use-search-rows'
import { useVirtualRows } from '@/components/music/use-virtual-rows'
import { Button } from '@/components/ui/button'
import { EmptyState, Skeleton, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import type { MenuEntry } from '@/components/ui/menu'
import { LoadError } from '@/components/ui/query-state'
import { SearchField } from '@/components/ui/search-field'
import { Select } from '@/components/ui/select'
import { genreColor, UNAVAILABLE_LABEL } from '@/lib/catalog'
import { mixPath } from '@/lib/mix-recipe'
import { localStorageLocation } from '@/lib/device'
import { formatDuration } from '@/lib/format'
import { downloadedTrack } from '@/lib/offline-downloads'
import { useEventCallback } from '@/lib/use-event-callback'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { useOffline, useOfflineDownloads } from '@/offline/context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls, useTrackPlayback } from '@/player/player-context'
import { useTrackActions } from '@/player/use-track-actions'
import { useRealtime } from '@/realtime/realtime-context'

/** The results for what is typed and the filter chosen, however they were found. */
export type SearchList = {
  /** Null until an answer that may be shown has arrived. */
  items: SearchItem[] | null
  /** Songs found by their credits, listed after `items` (All only). Songs whose lyrics match strongly are among `items`. */
  creditItems?: SearchItem[]
  /** The items answer an earlier query or filter and stay, faded, while the new answer loads. */
  stale: boolean
  /** More results for what is typed are on their way (the catalog's, or the next page). */
  pending: boolean
  failed: boolean
  /** The catalog could not be searched; what is listed is the server's own music. */
  catalogFailed: boolean
  retry: () => void
  /** The failed search is being asked again. */
  retrying?: boolean
  /** A filter's list goes on: called as its end comes into view. */
  loadMore?: () => void
  hasMore?: boolean
  /** The next page did not load: the list ends with the failure and Try again (`loadMore`), not more requests. */
  moreFailed?: boolean
  moreError?: unknown
}


type SearchViewProps = {
  query: string
  onQueryChange: (query: string) => void
  filter: SearchFilter
  /** Subset of filter chips to offer; defaults to every filter. */
  filters?: readonly SearchFilter[]
  onFilterChange: (filter: SearchFilter) => void
  facets?: SearchFacets
  onFacetsChange?: (facets: SearchFacets) => void
  list: SearchList
  recents: RecentSearch[]
  onRemoveRecent: (key: string) => void
  onClearRecents: () => void
  /** Null while they load. */
  genres: string[] | null
  onBrowseGenre: (genre: string) => void
  reasonFor: (item: SearchItem) => string | undefined
  /** Opens an artist, album or playlist; plays a song (on its own, so autoplay follows it), or opens the album of one that does not play. */
  onChoose: (item: SearchItem) => void
}

/** How many recently viewed results the page offers. */
const RECENT_ITEMS = 10
/** Above this count, search results virtualize inside the page scroller. */
const SEARCH_VIRTUALIZE_AT = 60

/**
 * One list of results for what is typed, every kind mixed and ranked by the server, with
 * chips that narrow it to one kind and page further. Music on the server and music it can
 * fetch look the same; what does not play is gray. Enter in the field opens or plays the best
 * match; the arrow keys move from the field down through the rows (and back up to it), each
 * row a link or button of its own beside its heart and menu. With nothing typed it offers
 * recently viewed results and genres, or says what to do.
 */
export function SearchView(props: SearchViewProps) {
  const { query, onQueryChange, filter, filters, onFilterChange, facets, onFacetsChange, list, recents, onRemoveRecent, onClearRecents, genres, onBrowseGenre, onChoose, reasonFor } = props
  const term = query.trim()
  const touch = useMediaQuery('(pointer: coarse)')
  const offline = useOffline()
  const { down } = useRealtime()
  const downloads = useOfflineDownloads()
  const canBrowse = downloads && !downloads.error
  // A paused query may never answer while offline. Retain any usable cached results.
  const best = term && !list.stale ? (list.items?.[0] ?? list.creditItems?.[0]) : undefined
  const localOnly = offline && !best
  const { fieldId, rows, onFieldKeyDown, onRowsKeyDown } = useSearchRows(
    best ? () => onChoose(best) : term && localOnly && canBrowse ? first => first.click() : undefined,
  )
  const recentItems = useMemo(() => recents.slice(0, RECENT_ITEMS), [recents])
  const hasRecents = recentItems.length > 0

  return (
    <>
      {/* The field follows the title and takes the room there is, instead of sitting at the far end like a page's controls. */}
      <PageHeader title="Search" controls="fill">
        <SearchField
          id={fieldId}
          value={query}
          onValueChange={onQueryChange}
          onKeyDown={onFieldKeyDown}
          aria-label="Search"
          placeholder="Songs, albums, artists, playlists, mixes"
          autoFocus={!touch}
          className="w-full max-w-md"
        />
      </PageHeader>
      <Page className="flex flex-col gap-6">
        <div ref={rows} onKeyDown={onRowsKeyDown} className="contents">
          {/* Keep the controls available offline to get back to a cached filter. */}
          {term && <SearchControls filter={filter} filters={filters} onFilterChange={onFilterChange} facets={facets} onFacetsChange={onFacetsChange} />}
          {localOnly ? (
            <EmptyState
              icon={<WifiOff />} title="You’re offline" headingLevel={2}
              description={canBrowse ? `Find and play music downloaded ${localStorageLocation()}.` : 'Reconnect to search music on the server.'}
              action={canBrowse && <DownloadsLink term={term} primary />}
            />
          ) : canBrowse && (offline || down) && !list.failed && (
            <div><DownloadsLink term={term} /></div>
          )}
          {term ? !localOnly && (
            <Results term={term} filter={filter} list={list} onChoose={onChoose} reasonFor={reasonFor} filtered={filter !== 'all' || !!facetCount(facets)} />
          ) : hasRecents && (
            <RecentlyViewed
              items={recentItems}
              reasonFor={reasonFor}
              onChoose={onChoose}
              onRemove={onRemoveRecent}
              onClear={onClearRecents}
            />
          )}
        </div>
        {!term && (
          <>
            {!offline && !hasRecents && genres?.length === 0 && (
              // Nothing searched yet and no genres to browse: say what the page is for.
              <EmptyState icon={<Search />} title="Search your music" description="Find songs, albums, artists and playlists by name." headingLevel={2} />
            )}
            {genres && genres.length > 0 && (
              <section>
                <SectionHeader title="Browse by genre" />
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                  {genres.map(genre => <GenreTile key={genre} name={genre} color={genreColor(genre)} onClick={() => onBrowseGenre(genre)} />)}
                </div>
              </section>
            )}
          </>
        )}
      </Page>
    </>
  )
}

function DownloadsLink({ term, primary }: { term: string; primary?: boolean }) {
  return (
    <Button asChild variant={primary ? 'primary' : 'outline'}>
      <Link to={downloadsPath(term)} data-search-row={primary ? '' : undefined}><Download />Search downloads</Link>
    </Button>
  )
}

const facetCount = (facets?: SearchFacets) => [facets?.quality, facets?.decade, facets?.liked].filter(Boolean).length

function SearchControls({ filter, filters = searchFilters, onFilterChange, facets, onFacetsChange }: Pick<SearchViewProps, 'filter' | 'filters' | 'onFilterChange' | 'facets' | 'onFacetsChange'>) {
  const scopeOptions = useMemo(() => filters.map(value => ({
    value, label: value === 'all' ? 'All results' : filterLabels[value],
  })), [filters])
  const narrow = useMediaQuery('(width < 768px)')
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const count = facetCount(facets)
  const controls = filter !== 'playlist' && filter !== 'mix' && facets && onFacetsChange && <FacetControls value={facets} onChange={onFacetsChange} />
  return (
    <div className="flex flex-col gap-3">
      {narrow ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select label="Show" size="sm" value={filter} onValueChange={onFilterChange} options={scopeOptions} className="min-w-32 flex-1" />
          {controls && (
            <Button size="sm" variant={expanded || count ? 'secondary' : 'outline'} aria-controls={id}
              aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
              <SlidersHorizontal />Filters{count > 0 && ` (${count})`}
            </Button>
          )}
        </div>
      ) : <Filters value={filter} filters={filters} onChange={onFilterChange} />}
      {controls && <div id={id} hidden={narrow && !expanded}>{controls}</div>}
    </div>
  )
}

type ResultsProps = {
  term: string
  filter: SearchFilter
  filtered: boolean
  list: SearchList
  reasonFor: SearchViewProps['reasonFor']
  onChoose: (item: SearchItem) => void
}

function Results({ term, filter, filtered, list, reasonFor, onChoose }: ResultsProps) {
  const { items, creditItems, stale, pending, failed, catalogFailed, retry, retrying = false, loadMore, hasMore, moreFailed, moreError } = list
  // Every song found, in the order the page lists them (the list, then credit matches), each
  // once: a song whose title and credits both match is one song to pick, play or queue.
  const tracks = useMemo(() => {
    const seen = new Set<string>()
    return [...(items ?? []), ...(creditItems ?? [])].flatMap(item => {
      if (item.type !== 'track' || seen.has(item.track.id)) return []
      seen.add(item.track.id)
      return [item.track]
    })
  }, [items, creditItems])
  const songIndexes = useMemo(() => new Map(tracks.map((track, index) => [track.id, index])), [tracks])
  const resultMenu = useResultMenus()
  const viewer = useViewer()
  const offline = useOffline()
  const downloads = useOfflineDownloads()
  // A cached on-demand result would wait for the server. Play the exact saved copy,
  // skipping missing or restricted songs even when they are part of a mixed selection.
  const actions = useTrackActions(tracks, undefined, {
    playbackCopy: offline ? track => {
      if (!downloads || reasonFor({ type: 'track', track })) return undefined
      return downloadedTrack(downloads.store.getIndex(), track.id, track.album?.id)?.track
    } : undefined,
  })
  const navigate = useNavigate()
  // Songs found can be picked with ⌘/Ctrl-click and Shift-click, as in a track list, across the
  // list and its Credits section; a click plays one.
  const rowsList = useRef<HTMLDivElement>(null)
  const keys = useMemo(() => tracks.map(track => track.id), [tracks])
  // The selection menu checks availability too. Keep this overlay out of the cache and commands.
  const selectionTracks = offline ? tracks.map<TrackSummary>(track => ({
    ...track, availability: reasonFor({ type: 'track', track }) ? 'none' : 'server',
  })) : tracks
  const selection = useTrackSelection({ tracks: selectionTracks, keys, batch: actions.batch, list: rowsList })

  const stableChoose = useEventCallback(onChoose)
  const stableResultMenu = useEventCallback(resultMenu)
  const stableTrackMenu = useEventCallback((track: TrackSummary, unavailable: boolean, songIndex: number) => trackMenuEntries(track, {
    unavailable,
    wanted: offline ? undefined : actions.isWanted?.(track),
    playlists: actions.playlists,
    canShare: actions.canShare,
    canDownloadFile: actions.canDownloadFile,
    canBlock: actions.canBlock,
    offline,
    ratings: actions.ratings,
    act: action => actions.onAction(action, track, songIndex),
    navigate: to => void navigate(to),
    blockedArtistIds: viewer?.blockedArtistIds,
  }))
  const stableLike = useEventCallback((track: TrackSummary, songIndex: number) => actions.onAction('like', track, songIndex))

  if (failed) {
    return (
      <EmptyState
        icon={<Search />}
        title="Search didn’t work"
        description="The server could not be reached. Check your connection and try again."
        action={<div className="flex flex-wrap justify-center gap-2">
          <Button variant="secondary" pending={retrying} onClick={retry}>{!retrying && <RotateCw />}Try again</Button>
          {downloads && !downloads.error && <DownloadsLink term={term} />}
        </div>}
      />
    )
  }
  if (tooShortToSearch(term) && filter !== 'playlist' && filter !== 'mix') return <p className="text-sm text-muted-foreground">Keep typing: search needs at least two letters or digits.</p>
  if (!items || (!items.length && !creditItems?.length && pending && !stale && !catalogFailed)) return <ResultsSkeleton />
  const kind = filter === 'all' ? 'results' : filterLabels[filter].toLowerCase()
  // A catalog that could not be searched is no answer: "No results" would say there is nothing to find.
  if (!items.length && !creditItems?.length && !pending && !stale && !catalogFailed) {
    return (
      <EmptyState
        icon={<Search />}
        title={`No ${kind} for “${term}”`}
        description={filter === 'lyrics' ? 'Try another line from the song.' : filter === 'credits' ? 'Try a composer or producer’s name.' : filter === 'all' ? 'Check the spelling, or try another search.' : 'Try All, or another spelling.'}
        action={filtered && <Button asChild><Link replace to={`/search?${new URLSearchParams({ q: term })}`}>Search all music</Link></Button>}
      />
    )
  }
  const resultRows = (entries: SearchItem[]) => entries.map(item => {
    const songIndex = item.type === 'track' ? (songIndexes.get(item.track.id) ?? -1) : undefined
    return (
      <ResultRow
        key={searchItemKey(item)}
        item={item}
        reason={reasonFor(item)}
        songIndex={songIndex}
        stale={stale}
        onChoose={stableChoose}
        trackMenu={item.type === 'track' ? stableTrackMenu : undefined}
        resultMenu={stableResultMenu}
        onLike={item.type === 'track' ? stableLike : undefined}
      />
    )
  })
  return (
    // A row reads across: past this width its duration and menu drift away from its title.
    <div aria-busy={(!offline && (stale || pending)) || undefined} className="flex max-w-4xl flex-col gap-3">
      {catalogFailed && !stale && (
        <LoadError
          title="Couldn’t search the catalog"
          description={items.length ? 'Only music on this server is listed.' : `Nothing on this server matches “${term}”.`}
          retrying={retrying}
          onRetry={retry}
          className="[overflow-wrap:anywhere]"
        />
      )}
      {selection.provide(
        // One region for the songs of every section, so a press in any of them keeps the picked songs.
        <div ref={rowsList} onKeyDown={selection.onListKeyDown} className="contents">
          {items.length > 0 && (
            items.length > SEARCH_VIRTUALIZE_AT ? (
              <VirtualSearchList
                term={term}
                items={items}
                songIndexes={songIndexes}
                reasonFor={reasonFor}
                stale={stale}
                onChoose={stableChoose}
                trackMenu={stableTrackMenu}
                resultMenu={stableResultMenu}
                onLike={stableLike}
              />
            ) : (
              // Results of an earlier query stay, faded, while this one's load, but are not there to be opened.
              <ol aria-label={`Results for ${term}`} inert={stale || undefined} className="@container -mx-2.5 flex flex-col">
                {resultRows(items)}
              </ol>
            )
          )}
          {creditItems?.length ? (
            <section inert={stale || undefined}>
              <SectionHeader title="Credits" />
              <ol aria-label="Matching credits" className="@container -mx-2.5 flex flex-col">{resultRows(creditItems)}</ol>
            </section>
          ) : null}
          {selection.bar}
        </div>,
      )}
      {moreFailed && !stale && loadMore
        ? <LoadError title="More results didn’t load" error={moreError} retrying={pending} onRetry={loadMore} />
        : !offline && (pending || hasMore) && <MoreResults loading={pending} onEndReached={hasMore ? loadMore : undefined} />}
    </div>
  )
}

type VirtualSearchListProps = {
  term: string
  items: SearchItem[]
  songIndexes: Map<string, number>
  reasonFor: SearchViewProps['reasonFor']
  stale: boolean
  onChoose: (item: SearchItem) => void
  trackMenu: (track: TrackSummary, unavailable: boolean, songIndex: number) => MenuEntry[]
  resultMenu: ReturnType<typeof useResultMenus>
  onLike: (track: TrackSummary, songIndex: number) => void
}

function VirtualSearchList({ term, items, songIndexes, reasonFor, stale, onChoose, trackMenu, resultMenu, onLike }: VirtualSearchListProps) {
  const scroller = useScrollContainer()
  const list = useRef<HTMLOListElement>(null)
  const [focused, setFocused] = useState<number>()
  const [menuRow, setMenuRow] = useState<number>()
  const hasSnippets = useMemo(() => items.some(item => item.type === 'track' && Boolean(item.matchDetail)), [items])
  const rowHeight = hasSnippets ? 76 : 56
  const getItemKey = useCallback((index: number) => searchItemKey(items[index]!), [items])
  const virtualizer = useVirtualRows({
    list,
    scroller,
    count: items.length,
    rowHeight,
    focused,
    pinned: menuRow,
    getItemKey,
  })
  const measureRow = useCallback((element: HTMLLIElement | null) => {
    if (element && element.getBoundingClientRect().height > 0) virtualizer.measureElement(element)
  }, [virtualizer])
  const visible = virtualizer.getVirtualItems()
  return (
    <ol
      ref={list}
      aria-label={`Results for ${term}`}
      inert={stale || undefined}
      className="@container relative -mx-2.5"
      style={{ height: virtualizer.getTotalSize() }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined)
      }}
    >
      {visible.map(row => {
        const item = items[row.index]!
        const songIndex = item.type === 'track' ? (songIndexes.get(item.track.id) ?? -1) : undefined
        return (
          <VirtualResultRow
            key={row.key}
            item={item}
            reason={reasonFor(item)}
            songIndex={songIndex}
            stale={stale}
            onChoose={onChoose}
            trackMenu={item.type === 'track' ? trackMenu : undefined}
            resultMenu={resultMenu}
            onLike={item.type === 'track' ? onLike : undefined}
            y={row.start - virtualizer.options.scrollMargin}
            rowIndex={row.index}
            setSize={items.length}
            onFocusRow={setFocused}
            onMenuRow={setMenuRow}
            measureRef={hasSnippets ? measureRow : undefined}
          />
        )
      })}
    </ol>
  )
}

type ResultRowProps = {
  item: SearchItem
  reason?: string
  stale: boolean
  onChoose: (item: SearchItem) => void
  trackMenu?: (track: TrackSummary, unavailable: boolean, songIndex: number) => MenuEntry[]
  resultMenu: ReturnType<typeof useResultMenus>
  onLike?: (track: TrackSummary, songIndex: number) => void
  /** A song's place among the songs found, for picking it. */
  songIndex?: number
  style?: CSSProperties
  rowIndex?: number
  setSize?: number
  onFocusRow?: (index: number) => void
  onMenuRow?: (index: number | undefined) => void
  measureRef?: (element: HTMLLIElement | null) => void
}

const VirtualResultRow = memo(function VirtualResultRow({ y, ...props }: Omit<ResultRowProps, 'style'> & { y: number }) {
  return <ResultRow {...props} style={{ position: 'absolute', insetInline: 0, top: 0, transform: `translateY(${y}px)` }} />
})

const noSubscribe = () => () => {}

/** A row's highlight while the keyboard is on its own control, as the pointer's is on hover. */
const focusedRow = 'has-[[data-search-row]:focus-visible]:bg-accent'

/**
 * One result: its artwork, its name and "Kind · Artist". The row's own control (a link
 * over the whole row) opens an artist, album or playlist and plays a song; a song that does not
 * play is gray and opens its album. Its heart and its menu (the overflow button, or a right
 * click) are controls of their own beside it, the menu the one the same kind has everywhere.
 */
const ResultRow = memo(function ResultRow({ item, reason: itemReason, stale, onChoose, trackMenu, resultMenu, onLike, songIndex, style, rowIndex, setSize, onFocusRow, onMenuRow, measureRef }: ResultRowProps) {
  const controls = usePlayerControls()
  const detailId = useId()
  const { rowProps, trigger, renderMenu, present } = useTrackRowMenu()
  useLayoutEffect(() => {
    if (!present || !onMenuRow || rowIndex === undefined) return
    onMenuRow(rowIndex)
    return () => onMenuRow(undefined)
  }, [present, rowIndex, onMenuRow])
  const { title, detail } = searchItemText(item)
  const snippet = item.type === 'track' ? item.matchDetail : undefined
  const track = item.type === 'track' ? item.track : null
  // Only this result's part of the session, so a volume or position change renders no rows.
  const playback = useTrackPlayback(track?.id ?? '')
  const reason = track && playback === 'failed' ? UNAVAILABLE_LABEL : itemReason
  const dimmed = Boolean(reason)
  const unavailable = Boolean(track) && dimmed
  const current = !unavailable && playback !== null && playback !== 'failed'
  const playing = playback === 'playing' || playback === 'loading'
  const loading = playback === 'loading'
  const rowSelection = useContext(SelectionContext)
  const picked = usePickedTracks()
  // How many songs are picked, while this one is: its menu then says and acts on all of them.
  const pickedCount = useSyncExternalStore(rowSelection?.selection.subscribe ?? noSubscribe, () => (track && rowSelection?.selection.has(track.id) ? rowSelection.selection.size : 0))
  const menu = () => (track ? (pickedCount > 1 && picked ? picked.menu() : trackMenu!(track, unavailable, songIndex!)) : resultMenu(item as Exclude<SearchItem, { type: 'track' }>))

  const overlay = 'absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring'
  // A plain click goes through `onChoose`, which records the result as recently viewed and
  // navigates; one that opens a new tab is left to the browser.
  const onLinkClick = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    onChoose(item)
  }
  const primary = item.type === 'track'
    ? (
      <button
        type="button"
        data-search-row=""
        // A song's name is what pressing it does; the row's "Song · Artist" says which one.
        aria-label={unavailable ? `${title}, ${reason}` : playing ? `Pause ${title}` : `Play ${title}`}
        aria-describedby={detailId}
        onClick={event => {
          if (rowSelection && songIndex !== undefined && (commandKey(event) || event.shiftKey)) return rowSelection.onRowClick(songIndex, event)
          if (current && !unavailable) controls.togglePlay()
          else onChoose(item)
        }}
        className={overlay}
      />
    )
    : item.type === 'playlist'
      ? <Link to={`/playlist/${item.playlist.id}`} data-search-row="" aria-label={`${title}, ${detail}`} onClick={onLinkClick} className={overlay} />
      : item.type === 'mix'
        ? <Link to={mixPath(item.mix)} data-search-row="" aria-label={`${title}, ${detail}`} onClick={onLinkClick} className={overlay} />
        : (
        <PrefetchLink
          kind={item.type}
          id={item.type === 'artist' ? item.artist.id : item.album.id}
          to={item.type === 'artist' ? `/artist/${item.artist.id}` : `/album/${item.album.id}`}
          data-search-row=""
          aria-label={[title, detail, reason].filter(Boolean).join(', ')}
          onClick={onLinkClick}
          className={overlay}
        />
      )

  return (
    <li
      ref={measureRef}
      {...rowProps}
      style={style}
      data-index={rowIndex}
      aria-posinset={setSize !== undefined && rowIndex !== undefined ? rowIndex + 1 : undefined}
      aria-setsize={setSize}
      onFocus={onFocusRow && rowIndex !== undefined ? () => onFocusRow(rowIndex) : undefined}
      // A song that does not play still opens its album, and its heart and menu work. Its control's name says "Not available".
      title={reason}
      data-selected={pickedCount > 0 || undefined}
      className={cn('group/row relative [-webkit-touch-callout:none]', snippet ? 'min-h-16 py-2' : 'h-14', searchRowClass(false, stale), focusedRow, pickedCount > 0 && 'bg-accent hover:bg-accent')}
    >
      <div className="relative size-10 shrink-0">
        <SearchItemArt item={item} dimmed={dimmed} className="size-10" />
        {track && !unavailable && (
          // Over a song's cover: the playing marker, the buffering spinner, or a play button on hover.
          // The markers are decoration, but music on its way is said, as a track row's spinner is.
          <div aria-hidden={!loading || undefined} className={cn('absolute inset-0 flex items-center justify-center rounded-cover-sm text-white transition-colors', current ? 'bg-black/50' : 'opacity-0 group-hover/row:bg-black/50 group-hover/row:opacity-100')}>
            {loading ? <Spinner label="Loading" className="size-4 text-white" />
              : current ? (playing ? <Equalizer playing className="text-white" /> : <Play className="size-3.5" fill="currentColor" />)
                : <Play className="size-3.5" fill="currentColor" />}
          </div>
        )}
      </div>
      <SearchRowBody art={null} title={title} detail={detail} snippet={snippet} detailId={detailId} dimmed={dimmed} current={current} explicit={track?.explicit ?? false} reason={reason} note={pickedCount > 0 ? 'Selected' : undefined} />
      {primary}
      {/* A finger gets 44 px for the heart and the menu, with no gap between them. */}
      <div className="relative z-10 flex shrink-0 items-center gap-1 pointer-coarse:gap-0">
        {track && onLike && (
          <SaveHeart id={track.id} liked={track.liked} onToggle={() => onLike(track, songIndex!)} title={title} tooltip={false} size="sm" className={cn('pointer-coarse:size-11', !track.liked && revealed)} />
        )}
        {track && <span className="hidden min-w-10 shrink-0 whitespace-nowrap text-right text-xs tabular text-muted-foreground @md:block">{track.durationMs ? formatDuration(track.durationMs) : '–'}</span>}
        {trigger(title, cn('pointer-coarse:size-11', revealed))}
        {renderMenu(menu)}
      </div>
    </li>
  )
})

/** Controls that show when their row is hovered, holds the keyboard's focus or has its menu open; always on touch screens. */
const revealed = 'md:pointer-fine:opacity-0 md:pointer-fine:group-hover/row:opacity-100 md:pointer-fine:group-has-[:focus-visible]/row:opacity-100 md:pointer-fine:group-has-[[data-state=open]]/row:opacity-100'

/**
 * The end of a list: a spinner while more is on its way, and the next page loading as it comes
 * into view. A page that failed is the list's `LoadError` instead, so nothing here asks again.
 */
function MoreResults({ loading, onEndReached }: { loading: boolean; onEndReached?: () => void }) {
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = sentinel.current
    // Without an observer (an old browser) the button below loads the next page.
    if (!element || !onEndReached || loading || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) onEndReached()
    }, { rootMargin: '400px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [onEndReached, loading])
  return (
    <div ref={sentinel} className="flex h-14 items-center justify-center gap-2 text-sm text-muted-foreground">
      {loading ? <><Spinner label={null} className="size-4" />Searching for more…</>
        : onEndReached && <Button variant="ghost" size="sm" onClick={onEndReached}>Show more</Button>}
    </div>
  )
}

type RecentlyViewedProps = {
  items: RecentSearch[]
  reasonFor: SearchViewProps['reasonFor']
  onChoose: (item: SearchItem) => void
  onRemove: (key: string) => void
  onClear: () => void
}

/** Recently viewed results, each removable, with one button that clears them all. */
function RecentlyViewed({ items, reasonFor, onChoose, onRemove, onClear }: RecentlyViewedProps) {
  return (
    <section aria-labelledby="search-recent" className="max-w-4xl">
      <SectionHeader id="search-recent" title="Recently viewed" action={<Button aria-label="Clear all recently viewed" variant="ghost" size="sm" onClick={onClear}>Clear all</Button>} />
      <ol aria-labelledby="search-recent" className="-mx-2.5 flex flex-col">
        {items.map(entry => {
          const key = searchItemKey(entry)
          const { title, detail } = searchItemText(entry)
          const reason = reasonFor(entry)
          const dimmed = Boolean(reason)
          return (
            <li key={key} className={cn('group/row relative h-12', searchRowClass(false, false), focusedRow)}>
              <SearchRowBody art={<SearchItemArt item={entry} dimmed={dimmed} className="size-9" />} title={title} detail={detail} dimmed={dimmed} reason={reason} />
              <button type="button" data-search-row="" aria-label={[title, detail, reason].filter(Boolean).join(', ')} onClick={() => onChoose(entry)} className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              <IconButton label={`Remove ${title} from recently viewed`} tooltip={false} size="sm" onClick={() => onRemove(key)} className={cn('relative z-10 pointer-coarse:size-11', revealed)}>
                <X />
              </IconButton>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function ResultsSkeleton() {
  return (
    <div role="status" aria-label="Searching" className="flex flex-col">
      {Array.from({ length: 8 }, (_, row) => (
        <div key={row} aria-hidden className="flex h-14 items-center gap-3">
          <Skeleton className={cn('size-10 shrink-0', row === 0 ? 'rounded-full' : 'rounded-cover-sm')} />
          <div className="flex flex-col gap-2"><Skeleton className="h-3 w-40" /><Skeleton className="h-2.5 w-24" /></div>
        </div>
      ))}
    </div>
  )
}
