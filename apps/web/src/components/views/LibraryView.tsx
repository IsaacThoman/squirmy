import type { AlbumSummary, ArtistSummary, LibraryItemsSort, LibraryShow, MixDiscoverSection, MixPresetCategory, MixSummary, PlaybackContext, PlaylistSummary, TrackSummary } from '@squirmy/contracts'
import { ArrowDownUp, CloudOff, Disc3, FolderPlus, LayoutGrid, List, ListMusic, MicVocal, Plus, Search, SearchX, Sparkles, X } from 'lucide-react'
import { RadioGroup } from 'radix-ui'
import { useCallback, useState } from 'react'
import { Link } from 'react-router'
import { errorMessage } from '@/api/errors'
import { usePrefetch } from '@/api/prefetch'
import { searchesServer } from '@/api/queries'
import { BrowseHeader, HeaderNav, Page, PageHeader } from '@/components/layout/Page'
import { AlbumCard, AlbumRow, ArtistAnchoredMenu, ArtistCard, CollectionRow, LikedCard, MixCard, MixRow, Monogram, PlaylistCard, PlaylistRow, type CardMenu, type CardPin } from '@/components/music/Cards'
import { LikedCover } from '@/components/music/CollectionArt'
import { Cover } from '@/components/music/Cover'
import { GridSkeleton, TrackRowsSkeleton } from '@/components/music/Skeletons'
import { SectionHeader } from '@/components/music/SectionHeader'
import { TrackList, VirtualTrackList } from '@/components/music/TrackList'
import { appendMenuEntries, type AnchoredMenuState } from '@/components/music/TrackRowMenu'
import { VirtualGrid } from '@/components/music/VirtualGrid'
import { Button } from '@/components/ui/button'
import { EmptyState, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { AnchoredMenu, type MenuEntry } from '@/components/ui/menu'
import { SearchField } from '@/components/ui/search-field'
import { LoadError } from '@/components/ui/query-state'
import { Select, type SelectOption } from '@/components/ui/select'
import { pillClass } from '@/components/ui/tabs'
import { canFetch, isArtistBlocked } from '@/lib/catalog'
import { useEventCallback } from '@/lib/use-event-callback'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { useViewer } from '@/player/on-demand-context'
import { useMixMenu } from '@/player/use-mix-menu'
import { useAlbumWants, useTrackActions } from '@/player/use-track-actions'
import { filterLabels, LIBRARY_FILTERS, showLabels, type LibraryFilterName, type LibraryLayout } from './library-state'

const sortLabels: Record<LibraryItemsSort, string> = { played: 'Recently played', recent: 'Recently added', title: 'Title', artist: 'Artist', year: 'Year' }

/**
 * One tile or row of the Library: Liked Songs, a playlist, a saved mix, an album or an artist.
 * `pinned` is known for All's own list (not its search), whose first page starts with the pins.
 */
export type LibraryItem =
  | { kind: 'liked'; pinned?: boolean }
  | { kind: 'playlist'; playlist: PlaylistSummary; pinned?: boolean }
  | { kind: 'mix'; mix: MixSummary; pinned?: boolean }
  | { kind: 'album'; album: AlbumSummary; pinned?: boolean }
  | { kind: 'artist'; artist: ArtistSummary; pinned?: boolean }

/** A request that failed, and how to ask again. */
export type Failure = { error: unknown; onRetry: () => void; retrying?: boolean }

/** A phone keeps its filters in a row below the title. */
const NARROW_QUERY = '(width < 768px)'

const itemKey = (item: LibraryItem) => (item.kind === 'liked' ? 'liked' : item.kind === 'playlist' ? item.playlist.id : item.kind === 'mix' ? item.mix.id : item.kind === 'album' ? item.album.id : item.artist.id)

export type LibraryViewProps = {
  /**
   * `server`: the server's music (`/collection`, Home's See all) rather than the user's
   * library, with its own title and wording, the Albums, Artists and Songs chips, and no pins.
   */
  server?: boolean
  /** Everything or only what the user saved, for the switch at the top; undefined where there is no such choice. */
  show?: LibraryShow
  onShowChange?: (show: LibraryShow) => void
  filter: LibraryFilterName
  /** Subset of filter chips to offer; defaults to all library (or server) filters. */
  filters?: readonly LibraryFilterName[]
  /** Where each filter chip goes, keeping the query and sort. */
  filterHref: (filter: LibraryFilterName) => string
  /** The order shown, and the ones this filter offers (none for artists and playlists). */
  sort: LibraryItemsSort
  sorts: LibraryItemsSort[]
  onSortChange: (sort: LibraryItemsSort) => void
  layout: LibraryLayout
  onLayoutChange: (layout: LibraryLayout) => void
  /** "Find in your library": two characters or more search the whole library, one filters what is loaded. */
  query: string
  onQueryChange: (query: string) => void
  /** A genre the albums and songs are narrowed to, from Search's genres. */
  genre?: string
  onClearGenre: () => void
  /** What the filter shows, undefined while it loads. Songs fill `tracks` instead. */
  items?: LibraryItem[]
  /** The day's suggestions under Mixes, separate from the user's own mixes. */
  madeForYou?: Extract<LibraryItem, { kind: 'mix' }>[]
  madeForYouFailure?: Failure
  /** Categorized preset mixes for Library → Mixes discovery (`GET /mixes/discover`). */
  discoverSections?: MixDiscoverSection[]
  tracks?: TrackSummary[]
  /** Under All, the songs a search of the whole library matched, shown after the collections. */
  songMatches?: TrackSummary[]
  /** The playlists did not load: Liked Songs and the albums still show, with a way to ask again. */
  playlistsFailure?: Failure
  /**
   * The filter's own list (All's, albums, artists or songs) did not load. The chips and the
   * toolbar stay, and under Albums the playlists that loaded show above the message.
   */
  listFailure?: Failure
  /** A page after the first did not load: the list stops there and offers to try again. */
  moreFailure?: Failure
  /** The search of the whole library failed. It says so in place of the matches, even when the list itself loaded. */
  searchFailure?: Failure
  /** "60+ albums" for one kind; nothing for All or while searching. */
  count?: string
  /** "24 songs" under Liked Songs. */
  likedCount?: string
  /** The search's answer for what is typed is on its way. */
  pending: boolean
  /** The rows still belong to an earlier search and cannot be played or opened. */
  stale?: boolean
  /** The search hit its limit: more letters narrow it. */
  capped: boolean
  /** The next page is loading. */
  loadingMore: boolean
  onEndReached?: () => void
  /** Admins are also pointed at the library settings when the server has no music. */
  canAddMusic: boolean
  /** True when the user's personal library has no saved music yet while the server collection does. */
  showServerMusicHint?: boolean
  onPlayAlbum: (album: AlbumSummary) => void
  onPlayPlaylist: (playlist: PlaylistSummary) => void
  onPlayMix?: (mix: MixSummary) => void
  onPlayLiked: () => void
  onPlaySong: (index: number) => void
  playlistFolders?: React.ReactNode
  onNewPlaylist: () => void
  /** Opens the mix builder, from Mixes. */
  onNewMix: () => void
  /** Pins an item whose `pinned` is known to the top of All, or unpins it; a failure is said on the menu entry. */
  onPin?: (item: LibraryItem, pinned: boolean) => Promise<unknown>
}

const serverEmpty = { icon: <Disc3 />, title: 'Nothing on this server yet', description: 'Music scanned from the server’s folders, uploaded or dropped in its inbox shows up here.' }

/** The server's music has no playlists of its own, and no All: its lists are the albums, their artists and the songs. */
const SERVER_FILTERS = ['albums', 'artists', 'songs'] as const satisfies readonly LibraryFilterName[]

/** An item's pin, where it is known. */
function itemPin(item: LibraryItem, onPin: LibraryViewProps['onPin']): CardPin | undefined {
  if (item.pinned === undefined || !onPin) return undefined
  const pinned = item.pinned
  return { pinned, onToggle: () => onPin(item, !pinned) }
}

const empties = {
  all: { icon: <Disc3 />, title: 'Nothing here yet', description: 'Music you save shows up here.' },
  playlists: { icon: <ListMusic />, title: 'No playlists yet', description: 'Playlists you make or save show up here.' },
  mixes: { icon: <Sparkles />, title: 'No mixes yet', description: 'Make one that picks new songs for you, or save one from Home or Similar songs.' },
  albums: { icon: <Disc3 />, title: 'No albums yet', description: 'Albums you save show up here, with the albums you upload.' },
  artists: { icon: <MicVocal />, title: 'No artists yet', description: 'Save an artist from their page to see them here.' },
  songs: { icon: <ListMusic />, title: 'No songs yet', description: 'Songs you save, and the songs of albums you save, show up here.' },
}

/**
 * The library in one place: filter chips (All, Playlists, Albums, Artists, Songs), a sort where
 * the filter has one, grid or list, and a search of the library. All is Liked Songs, the
 * playlists, the albums and the artists in one grid, in the sort's order, as the iOS app's
 * Library (which has no chips) is; searched, the songs that match follow them, as on iOS.
 */
export function LibraryView(props: LibraryViewProps) {
  const { filter, filterHref, query, onQueryChange, genre, onClearGenre, count, sort, sorts, onSortChange, layout, onLayoutChange, capped, loadingMore, pending } = props
  const songs = filter === 'songs'
  const daily = props.madeForYou?.length ? props.madeForYou : undefined
  const discover = props.discoverSections?.length ? props.discoverSections : undefined
  const [discoverCategory, setDiscoverCategory] = useState<MixPresetCategory | 'all'>('all')
  const activeDiscoverCategory = discoverCategory === 'all' || discover?.some(section => section.category === discoverCategory) ? discoverCategory : 'all'
  const shown = songs ? props.tracks : props.items
  const searching = query.trim().length > 0
  const songMatches = songs ? [] : props.songMatches ?? []
  const { playlistsFailure, searchFailure, listFailure, madeForYouFailure } = props
  const narrow = useMediaQuery(NARROW_QUERY)
  const server = props.server ?? false
  const title = server ? 'On this server' : 'Library'
  const filterLabel = server ? 'Filters' : 'Library filters'
  const visibleFilters = props.filters ?? (server ? SERVER_FILTERS : LIBRARY_FILTERS)
  const chips = visibleFilters.map(name => (
    <Link key={name} to={filterHref(name)} aria-current={name === filter ? 'page' : undefined} className={cn(pillClass, narrow && 'min-h-11 min-w-11 px-1.5 text-[13px] max-[360px]:px-0.5 max-[360px]:text-xs')}>{filterLabels[name]}</Link>
  ))
  // The list failed. Under All, what did load (Liked Songs, the playlists) still shows above the message.
  // A Mixes search filters the loaded lists, so a failure still matters while typing.
  const listFailed = Boolean(listFailure) && (!searching || filter === 'mixes') && !searchFailure
  const failedList = listFailed && (
    <LoadError
      title={server ? `This server’s ${filterLabels[filter].toLowerCase()} didn’t load` : filter === 'all' ? 'Your library didn’t load' : `Your ${filterLabels[filter].toLowerCase()} didn’t load`}
      error={listFailure!.error}
      onRetry={listFailure!.onRetry}
      retrying={listFailure!.retrying}
      className={filter === 'all' && shown?.length ? 'mt-6' : undefined}
    />
  )

  const showSwitch = props.show && props.onShowChange && <ShowSwitch show={props.show} onShowChange={props.onShowChange} />

  const action = filter === 'playlists'
    ? <Button variant={narrow ? 'ghost' : 'outline'} size="sm" onClick={props.onNewPlaylist}><Plus />New playlist</Button>
    : filter === 'mixes' && !server
      ? <Button variant={narrow ? 'ghost' : 'outline'} size="sm" onClick={props.onNewMix}><Plus />New mix</Button>
      // Matches from the server come best first, whatever the sort.
      : sorts.length > 0 && !searchesServer(query) && (
        <Select
          label="Sort by"
          prefix={narrow ? <ArrowDownUp aria-hidden className="size-4 shrink-0" /> : 'Sort:'}
          value={sort}
          onValueChange={onSortChange}
          options={sorts.map((value): SelectOption<LibraryItemsSort> => ({ value, label: sortLabels[value] }))}
          size="sm"
          className={narrow ? cn('-mr-2 min-w-0 border-transparent px-2 font-medium shadow-none dark:bg-transparent', server && 'max-[420px]:[&_[data-slot=select-value]]:sr-only', showSwitch && '[&_[data-slot=select-value]]:sr-only') : undefined}
        />
      )

  return (
    <>
      {narrow
        ? <BrowseHeader title={title}>{showSwitch ?? action}</BrowseHeader>
        : <PageHeader title={title} nav={chips} navLabel={filterLabel}>{showSwitch}</PageHeader>}
      <Page className="max-md:pt-0">
        {narrow && <HeaderNav label={filterLabel} className="-mx-2 mb-2 justify-between gap-0">{chips}</HeaderNav>}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <SearchField value={query} onValueChange={onQueryChange} aria-label={server ? 'Find on this server' : 'Find in your library'} placeholder={server ? 'Find on this server' : filter === 'mixes' ? 'Find mixes, genres, moods' : 'Find in your library'} className="min-w-32 flex-1 md:w-64 md:flex-none" />
          {genre && (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-input pl-2.5 pr-1 text-sm max-md:order-last max-md:h-11 md:h-8">
              <span className="text-muted-foreground">Genre:</span><span className="truncate">{genre}</span>
              <IconButton label="Show every genre" size="xs" onClick={onClearGenre}><X /></IconButton>
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {count && !searching && <span className="shrink-0 text-xs tabular text-muted-foreground max-[375px]:sr-only">{count}</span>}
            {(!narrow || showSwitch) && action}
            {!songs && (
              <IconButton label={layout === 'grid' ? 'Show list view' : 'Show grid view'} size="sm" className="max-md:size-11 max-md:[&_svg]:size-5" variant="outline" onClick={() => onLayoutChange(layout === 'grid' ? 'list' : 'grid')}>
                {layout === 'grid' ? <List /> : <LayoutGrid />}
              </IconButton>
            )}
          </div>
        </div>

        {props.playlistFolders}
        {playlistsFailure && !searchFailure && <PlaylistsFailed {...playlistsFailure} />}

        {searchFailure
          ? <EmptyState icon={<CloudOff />} title={server ? 'Couldn’t search this server' : 'Couldn’t search your library'} description={errorMessage(searchFailure.error)} action={<Button variant="primary" onClick={searchFailure.onRetry}>Try again</Button>} />
          // Nothing else to show: the message takes the list's place.
          : listFailed && !shown?.length && !daily && !discover && !madeForYouFailure
            ? failedList
          : shown === undefined
            ? (songs || layout === 'list' ? <TrackRowsSkeleton rows={12} art /> : <GridSkeleton round={filter === 'artists'} />)
            : shown.length === 0 && !daily && !discover && !madeForYouFailure && songMatches.length === 0
              ? (
                <>
                  <Nothing {...props} searching={searching} />
                  {props.showServerMusicHint && !server && !searching && !genre && <ServerMusicHint onShow={() => props.onShowChange?.('everything')} />}
                </>
              )
              : (
                <div inert={props.stale} className={cn(props.stale && 'opacity-60')}>
                  {songs
                    ? <Songs tracks={props.tracks!} onPlay={props.onPlaySong} onEndReached={props.onEndReached} />
                    : (
                      <>
                        {shown.length > 0 && (daily || discover) && <SectionHeader title="Your mixes" />}
                        {shown.length > 0 && <Collections {...props} items={props.items!} />}
                        {props.showServerMusicHint && !server && !searching && !genre && <ServerMusicHint onShow={() => props.onShowChange?.('everything')} />}
                        {failedList}
                        {madeForYouFailure && <LoadError title="Made for you didn’t load" {...madeForYouFailure} className={shown.length || listFailed ? 'mt-6' : undefined} />}
                        {daily && (
                          <section aria-labelledby="daily-mixes" className={cn((shown.length > 0 || listFailed) && 'mt-7')}>
                            <SectionHeader id="daily-mixes" title="Made for you" />
                            <Collections {...props} items={daily} label="Made for you" />
                          </section>
                        )}
                        {discover && (
                          <MixDiscovery
                            props={props}
                            sections={discover}
                            category={activeDiscoverCategory}
                            onCategoryChange={setDiscoverCategory}
                            searching={searching}
                            spaced={Boolean(shown.length > 0 || daily || listFailed)}
                          />
                        )}
                        {songMatches.length > 0 && <SongMatches tracks={songMatches} />}
                      </>
                    )}
                </div>
              )}

        {(loadingMore || (searching && pending && (shown?.length ?? 0) > 0)) && <div className="flex justify-center py-6"><Spinner /></div>}
        {props.moreFailure && !searching && !listFailed && Boolean(shown?.length) && (
          <LoadError title={`More ${filter === 'all' ? 'of your library' : filterLabels[filter].toLowerCase()} didn’t load`} {...props.moreFailure} className="mt-4" />
        )}
        {capped && !props.stale && !searchFailure && <p className="py-6 text-center text-sm text-muted-foreground">Showing the best matches. Type more to narrow them down.</p>}
      </Page>
    </>
  )
}

/** How many cards each category shows under "All" before offering "Show all". */
const DISCOVER_PREVIEW = 12

/** Browsable catalog of lazy preset mixes under Library → Mixes, grouped by category with filter chips. */
function MixDiscovery({ props, sections, category, onCategoryChange, searching, spaced }: {
  props: LibraryViewProps
  sections: MixDiscoverSection[]
  category: MixPresetCategory | 'all'
  onCategoryChange: (next: MixPresetCategory | 'all') => void
  searching: boolean
  spaced: boolean
}) {
  const total = sections.reduce((sum, section) => sum + section.items.length, 0)
  const visible = category === 'all' ? sections : sections.filter(section => section.category === category)
  return (
    <section aria-labelledby="explore-mixes" className={cn(spaced && 'mt-8')}>
      <SectionHeader id="explore-mixes" title="Explore mixes" />
      {sections.length > 1 && (
        <div role="group" aria-label="Mix categories" className="mb-5 flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={category === 'all'}
            onClick={() => onCategoryChange('all')}
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
              category === 'all' ? 'border-foreground bg-foreground text-background' : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            All <span className="tabular opacity-75">{total}</span>
          </button>
          {sections.map(section => (
            <button
              key={section.category}
              type="button"
              aria-pressed={category === section.category}
              onClick={() => onCategoryChange(section.category)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
                category === section.category ? 'border-foreground bg-foreground text-background' : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {section.title} <span className="tabular opacity-75">{section.items.length}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-7">
        {visible.map(section => {
          const previewing = category === 'all' && !searching && section.items.length > DISCOVER_PREVIEW
          const shownItems = (previewing ? section.items.slice(0, DISCOVER_PREVIEW) : section.items)
            .map(mix => ({ kind: 'mix' as const, mix }))
          return (
            <div key={section.category}>
              <SectionHeader
                title={section.title}
                action={previewing
                  ? <Button variant="ghost" size="sm" onClick={() => onCategoryChange(section.category)}>Show all {section.items.length}</Button>
                  : undefined}
              />
              <Collections {...props} items={shownItems} label={section.title} />
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** The playlists did not load. A line over the rest, which does not need them, with a way to ask again. */
function PlaylistsFailed({ error, onRetry }: Failure) {
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-4 py-3 text-sm">
      <CloudOff aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1"><span className="font-medium">Your playlists didn’t load.</span> <span className="text-muted-foreground">{errorMessage(error)}</span></p>
      <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>
    </div>
  )
}

const songsContext: PlaybackContext = { type: 'other', id: null, title: 'Songs' }

/** Under All, the songs a search matched: what is played is these matches, from the one chosen. */
function SongMatches({ tracks }: { tracks: TrackSummary[] }) {
  const actions = useTrackActions(tracks, songsContext)
  return (
    <section aria-labelledby="library-songs" className="mt-8">
      <SectionHeader id="library-songs" title="Songs" className="mb-1" />
      <div className="-mx-2"><TrackList label="Songs" tracks={tracks} variant="compact" header={false} {...actions} /></div>
    </section>
  )
}

function Songs({ tracks, onPlay, onEndReached }: { tracks: TrackSummary[]; onPlay: (index: number) => void; onEndReached?: () => void }) {
  const actions = useTrackActions(tracks, songsContext, { onPlay })
  return <div className="-mx-2"><VirtualTrackList label="Songs" tracks={tracks} variant="compact" onEndReached={onEndReached} {...actions} /></div>
}

function Collections({ items, layout, filter, label = filter === 'all' ? 'Library' : filterLabels[filter], likedCount, onEndReached, onPlayAlbum, onPlayPlaylist, onPlayMix, onPlayLiked, onPin }: LibraryViewProps & { items: LibraryItem[]; label?: string }) {
  const wants = useAlbumWants()
  const list = layout === 'list'
  const playAlbum = useEventCallback(onPlayAlbum)
  const playPlaylist = useEventCallback(onPlayPlaylist)
  const playMix = useEventCallback((mix: MixSummary) => onPlayMix?.(mix))
  const playLiked = useEventCallback(onPlayLiked)
  const pinItem = useEventCallback((item: LibraryItem, pinned: boolean) => onPin!(item, pinned))
  const hasPlayMix = Boolean(onPlayMix)
  const hasPin = Boolean(onPin)
  const renderItem = useCallback((item: LibraryItem) => {
    const pin = hasPin ? itemPin(item, pinItem) : undefined
    if (list) return <ItemRow item={item} pin={pin} likedCount={likedCount} onPlayAlbum={playAlbum} onPlayPlaylist={playPlaylist} onPlayMix={hasPlayMix ? playMix : undefined} onPlayLiked={playLiked} />
    switch (item.kind) {
      case 'liked': return <LikedCard count={likedCount} onPlay={playLiked} pin={pin} />
      case 'playlist': return <PlaylistCard playlist={item.playlist} onPlay={() => playPlaylist(item.playlist)} pin={pin} />
      case 'mix': return <LibraryMixCard mix={item.mix} onPlay={hasPlayMix ? () => playMix(item.mix) : undefined} pin={pin} />
      case 'album': return <AlbumCard album={item.album} onPlay={() => playAlbum(item.album)} pin={pin} {...wants(item.album)} />
      case 'artist': return <ArtistCard artist={item.artist} pin={pin} />
    }
  }, [list, likedCount, hasPin, hasPlayMix, playAlbum, playPlaylist, playMix, playLiked, pinItem, wants])
  return (
    <div className={cn(list && '-mx-2')}>
      <VirtualGrid
        label={label}
        list={list}
        items={items}
        getKey={itemKey}
        onEndReached={onEndReached}
        renderItem={renderItem}
      />
    </div>
  )
}

const rowArt = 'size-11 rounded-md'

function MixAnchoredMenu({ mix, append, menuProps }: { mix: MixSummary; append: MenuEntry[]; menuProps: AnchoredMenuState }) {
  const menu = useMixMenu(mix)
  const entries = 'entries' in menu ? menu.entries : []
  return <AnchoredMenu {...menuProps} entries={appendMenuEntries(entries, append)} />
}

const lazyMixMenu = (mix: MixSummary): CardMenu => ({
  render: (menuProps, append) => <MixAnchoredMenu mix={mix} append={append} menuProps={menuProps} />,
})

function LibraryMixCard({ mix, onPlay, pin }: { mix: MixSummary; onPlay?: () => void; pin?: CardPin }) {
  return <MixCard mix={mix} onPlay={onPlay} menu={lazyMixMenu(mix)} pin={pin} />
}

function LibraryMixRow({ mix, onPlay, className, pin }: { mix: MixSummary; onPlay?: () => void; className?: string; pin?: CardPin }) {
  return <MixRow mix={mix} onPlay={onPlay} menu={lazyMixMenu(mix)} className={className} pin={pin} />
}

/** A row of the list layout, with the same play button (and, for albums, menu) as its card. */
function ItemRow({ item, pin, likedCount, onPlayAlbum, onPlayPlaylist, onPlayMix, onPlayLiked }: Pick<LibraryViewProps, 'likedCount' | 'onPlayAlbum' | 'onPlayPlaylist' | 'onPlayMix' | 'onPlayLiked'> & { item: LibraryItem; pin?: CardPin }) {
  switch (item.kind) {
    case 'liked': return <CollectionRow to="/liked" title="Liked Songs" subtitle={likedCount ? `Playlist · ${likedCount}` : 'Playlist'} art={<LikedCover className={rowArt} />} onPlay={onPlayLiked} pin={pin} />
    case 'playlist': return <PlaylistRow playlist={item.playlist} onPlay={() => onPlayPlaylist(item.playlist)} className={rowArt} pin={pin} />
    case 'mix': return <LibraryMixRow mix={item.mix} onPlay={onPlayMix ? () => onPlayMix(item.mix) : undefined} className={rowArt} pin={pin} />
    case 'album': return <AlbumRow album={item.album} onPlay={() => onPlayAlbum(item.album)} className={rowArt} pin={pin} />
    case 'artist': return <ArtistRow artist={item.artist} pin={pin} />
  }
}

function ArtistRow({ artist, pin }: { artist: ArtistSummary; pin?: CardPin }) {
  const viewer = useViewer()
  const prefetch = usePrefetch({ kind: 'artist', id: artist.id })
  const blocked = Boolean(artist.blocked) || isArtistBlocked(artist.id, viewer)
  // The same rule as `ArtistCard`.
  const dimmed = blocked || (!artist.inLibrary && !canFetch(viewer))
  const menu: CardMenu = {
    render: (menuProps, append) => <ArtistAnchoredMenu artist={artist} append={append} menuProps={menuProps} />,
  }
  const art = artist.image ? <Cover artwork={artist.image} size={96} round dimmed={dimmed} className="size-11" /> : <Monogram name={artist.name} className={cn('size-11 text-base', dimmed && 'opacity-55')} />
  return <CollectionRow to={`/artist/${artist.id}`} title={artist.name} subtitle={blocked ? 'Artist · Blocked' : 'Artist'} dimmed={dimmed} prefetch={prefetch} art={art} menu={menu} pin={pin} />
}

/** Nothing to list: a search or a genre that matched nothing, or a library with nothing in it yet. */
function Nothing({ show, filter, searching, pending, genre, onClearGenre, canAddMusic, server, onNewMix }: LibraryViewProps & { searching: boolean }) {
  if (searching) {
    if (pending) return <TrackRowsSkeleton rows={6} art />
    return <EmptyState icon={<SearchX />} title="Nothing found" description="Try another search or filter." />
  }
  if (genre) {
    return <EmptyState icon={<SearchX />} title={`Nothing tagged “${genre}”`} action={<Button variant="primary" onClick={onClearGenre}>Show every genre</Button>} />
  }
  if (server || show === 'everything') return <ServerEmpty canAddMusic={canAddMusic} />
  if (filter === 'mixes') return <EmptyState {...empties.mixes} action={<Button variant="primary" onClick={onNewMix}><Plus />Create a mix</Button>} />
  return <EmptyState {...empties[filter]} />
}

/** A server with no music yet: Search finds some, and an admin can add a folder. */
function ServerEmpty({ canAddMusic }: { canAddMusic: boolean }) {
  return (
    <EmptyState
      {...serverEmpty}
      action={(
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild variant="primary"><Link to="/search"><Search />Find music</Link></Button>
          {canAddMusic && <Button asChild variant="outline"><Link to="/admin/library"><FolderPlus />Add a music folder</Link></Button>}
        </div>
      )}
    />
  )
}

/** First-time hint when the user has not saved any music yet, but the server collection already has albums. */
function ServerMusicHint({ onShow }: { onShow: () => void }) {
  return (
    <div role="note" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3.5 text-sm">
      <p>This server has music you haven’t saved.</p>
      <Button size="sm" variant="outline" onClick={onShow}>Show everything</Button>
    </div>
  )
}

const SHOWS = ['everything', 'saved'] as const satisfies readonly LibraryShow[]

/** Everything on the server or only what the user saved. One stop for Tab; the arrow keys choose. */
function ShowSwitch({ show, onShowChange }: { show: LibraryShow; onShowChange: (show: LibraryShow) => void }) {
  return (
    <RadioGroup.Root
      aria-label="Show"
      orientation="horizontal"
      value={show}
      onValueChange={value => onShowChange(value as LibraryShow)}
      className="inline-flex h-8 shrink-0 rounded-md border p-0.5 pointer-coarse:h-11"
    >
      {SHOWS.map(value => (
        <RadioGroup.Item
          key={value}
          value={value}
          className="rounded px-2.5 text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=checked]:bg-accent data-[state=checked]:text-foreground"
        >
          {showLabels[value]}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  )
}
