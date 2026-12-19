import { LIKED_SONGS_ID } from '@squirmy/contracts/runtime'
import type { JamLibraryItem, JamLibraryItemPage, LibraryItemsSort } from '@squirmy/contracts'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ArrowUpDown, Disc3, Eye, LayoutGrid, List, Pencil, Pin, PinOff, Plus } from 'lucide-react'
import { useState } from 'react'
import { itemsOf, useNextPage } from '@/api/queries'
import { ScrollContainerContext } from '@/components/layout/scroll-context'
import { Monogram } from '@/components/music/Cards'
import { LikedCover, MixCover, PlaylistCover } from '@/components/music/CollectionArt'
import { Cover } from '@/components/music/Cover'
import { librarySaveEntry } from '@/components/music/library-save-entry'
import { useTrackRowMenu } from '@/components/music/TrackRowMenu'
import { VirtualGrid } from '@/components/music/VirtualGrid'
import { Badge, EmptyState, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { LoadError, QueryState } from '@/components/ui/query-state'
import { pillClass } from '@/components/ui/tabs'
import { filterLabels, LIBRARY_FILTERS, sortFor, sortsFor, type LibraryFilterName } from '@/components/views/library-state'
import { plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { Destination, HostLibrary, MusicActions } from './actions'
import { PagedSongs } from './Collections'

type LibraryProps = { actions: MusicActions; library: HostLibrary; shown: boolean }
type CollectionFilter = Exclude<LibraryFilterName, 'songs'>
const sorts: Record<LibraryItemsSort, string> = {
  played: 'Recently played', recent: 'Recently added', title: 'Title', artist: 'Artist', year: 'Year',
}

async function readPage(
  api: HostLibrary['read'], filter: CollectionFilter, sort: LibraryItemsSort, options: { cursor?: string; signal: AbortSignal },
): Promise<JamLibraryItemPage> {
  switch (filter) {
    case 'all': return api.items(options, sort)
    case 'albums': {
      const page = await api.albums(options, sort === 'played' ? 'recent' : sort)
      return { ...page, items: page.items.map(album => ({ kind: 'album', album, pinned: false })) }
    }
    case 'artists': {
      const page = await api.artists(options)
      return { ...page, items: page.items.map(artist => ({ kind: 'artist', artist, pinned: false })) }
    }
    case 'mixes': {
      const page = await api.mixes(options)
      return { ...page, items: page.items.map(mix => ({ kind: 'mix', mix, pinned: false })) }
    }
    case 'playlists': {
      const page = await api.playlists(options)
      const items: JamLibraryItem[] = page.items.map(playlist => ({ kind: 'playlist', playlist, pinned: false }))
      if (!options.cursor) items.unshift({ kind: 'liked', pinned: false })
      return { ...page, items }
    }
  }
}

function cardId(item: JamLibraryItem) {
  switch (item.kind) {
    case 'liked': return LIKED_SONGS_ID
    case 'playlist': return item.playlist.id
    case 'mix': return item.mix.id
    case 'album': return item.album.id
    case 'artist': return item.artist.id
  }
}

function summary(item: JamLibraryItem, list: boolean) {
  const size = list ? 'size-11 rounded-cover-sm' : 'w-full'
  switch (item.kind) {
    case 'liked': return { title: 'Liked Songs', detail: 'Playlist', art: <LikedCover className={size} /> }
    case 'playlist': return {
      title: item.playlist.name, detail: `Playlist · ${plural(item.playlist.trackCount, 'song')}`,
      art: <PlaylistCover {...item.playlist} className={size} />,
    }
    case 'mix': return {
      title: item.mix.name, detail: `Mix · ${plural(item.mix.trackCount, 'song')}`,
      art: <MixCover {...item.mix} className={size} />,
      liked: item.mix.custom ? undefined : item.mix.liked,
    }
    case 'album': return {
      title: item.album.title, detail: item.album.artistCredit, liked: Boolean(item.album.liked),
      art: <Cover artwork={item.album.artwork} size={list ? 96 : 300} dimmed={item.album.availability === 'none'} className={size} />,
    }
    case 'artist': return {
      title: item.artist.name, detail: 'Artist', liked: Boolean(item.artist.liked),
      art: item.artist.image
        ? <Cover artwork={item.artist.image} size={list ? 96 : 300} round className={size} />
        : <Monogram name={item.artist.name} className={list ? 'size-11 shrink-0 text-sm' : 'w-full'} />,
    }
  }
}

type CardProps = Pick<LibraryProps, 'library' | 'actions'> & { item: JamLibraryItem; list: boolean; all: boolean }

/** Regular Library cards link to account pages. A remote keeps navigation on its invitation. */
function LibraryCard({ item, list, actions, library: { edit }, all }: CardProps) {
  const { title, detail, art, liked } = summary(item, list)
  const id = cardId(item)
  const destination: Destination = item.kind === 'liked' ? { kind: 'liked' } : { kind: item.kind, id }
  const menu: MenuEntry[] = []
  if (edit && liked !== undefined && item.kind !== 'liked' && item.kind !== 'playlist') {
    const target = { type: item.kind, title, id }
    menu.push(librarySaveEntry({ liked }, () => edit.save(target, !liked)))
  }
  if (all && edit) menu.push({
    label: item.pinned ? 'Unpin' : 'Pin to top', icon: item.pinned ? <PinOff /> : <Pin />,
    onSelect: () => edit.change(editor => editor.pin(item.kind, id, !item.pinned)),
  })
  const { rowProps, trigger, renderMenu } = useTrackRowMenu({ enabled: Boolean(menu.length) })
  return (
    <div {...rowProps} className={cn('group/card relative flex min-w-0', list ? 'h-14 items-center gap-3 rounded-md px-2 hover:bg-accent/60' : 'flex-col')}>
      {art}
      <div className={cn('min-w-0 flex-1', !list && 'mt-2', !list && menu.length > 0 && 'pr-7')}>
        <button type="button" dir="auto" title={title} onClick={() => actions.open(destination)}
          className="block w-full truncate text-left text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-lg hover:underline focus-visible:after:ring-2 focus-visible:after:ring-ring">
          {title}
        </button>
        <span className="block truncate text-xs text-muted-foreground">
          {item.pinned && <><Pin aria-hidden className="mr-1 inline size-3 fill-current text-primary" /><span className="sr-only">Pinned, </span></>}
          {detail}
        </span>
      </div>
      {menu.length > 0 && trigger(title, cn('z-10 md:pointer-fine:opacity-0 md:pointer-fine:group-hover/card:opacity-100 md:pointer-fine:focus-visible:opacity-100 md:pointer-fine:data-[state=open]:opacity-100',
        list ? 'pointer-coarse:size-11' : 'absolute -right-1 bottom-1 size-8'))}
      {renderMenu(() => menu)}
    </div>
  )
}

function Collections({ actions, library, filter, sort, shown, list }: LibraryProps & { filter: CollectionFilter; sort: LibraryItemsSort; list: boolean }) {
  const query = useInfiniteQuery({
    queryKey: ['guest-library', 'cards', filter, sort],
    queryFn: ({ pageParam, signal }) => readPage(library.read, filter, sort, { cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    enabled: shown,
  })
  const { onEndReached, loadingMore, moreFailure } = useNextPage(query, !shown)
  return (
    <QueryState query={query} loading={<Spinner className="mx-auto my-6" />} errorTitle="Couldn’t load this library">
      {data => {
        const cards = itemsOf(data)
        return (
          <>
            {cards.length
              ? <VirtualGrid items={cards} label={filter === 'all' ? 'Library' : filterLabels[filter]} getKey={cardId}
                  renderItem={item => <LibraryCard item={item} actions={actions} library={library} all={filter === 'all'} list={list} />}
                  list={list} onEndReached={onEndReached} />
              : <EmptyState icon={<Disc3 />} title={filter === 'all' ? 'Nothing saved yet' : `No ${filterLabels[filter].toLowerCase()} yet`} />}
            {moreFailure
              ? <LoadError title="More items didn’t load" {...moreFailure} />
              : loadingMore && <Spinner label="Loading more" className="mx-auto my-4" />}
          </>
        )
      }}
    </QueryState>
  )
}

export function Library({ library, actions, shown }: LibraryProps) {
  const [filter, setFilter] = useState<LibraryFilterName>('all')
  const [order, setOrder] = useState<LibraryItemsSort | null>(null)
  const [list, setList] = useState(false)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const sort = sortFor(filter, order)
  const options = sortsFor(filter)
  const { edit, host } = library
  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 pt-1 @sm:px-4">
        <h2 aria-label={host + '’s Library'} className="mr-1 flex min-w-0 items-baseline whitespace-nowrap text-lg font-semibold tracking-tight @sm:text-xl">
          <span className="hidden min-w-0 @md:flex"><bdi className="truncate">{host}</bdi>’s&nbsp;</span>Library
        </h2>
        {edit
          ? <Badge tone="accent"><Pencil />Can edit</Badge>
          : <Badge><Eye />View only</Badge>}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {edit && (filter === 'all' || filter === 'playlists') &&
            <IconButton label="New playlist" className="pointer-coarse:size-11" onClick={() => edit.addToPlaylist([])}><Plus /></IconButton>}
          {options.length > 0 && <DropdownMenu
            trigger={<IconButton label="Sort library" className="pointer-coarse:size-11"><ArrowUpDown /></IconButton>}
            entries={options.map(value => ({ label: sorts[value], checked: sort === value, onSelect: () => setOrder(value) }))}
          />}
          {filter !== 'songs' && (
            <IconButton label={list ? 'Show grid view' : 'Show list view'} className="pointer-coarse:size-11" onClick={() => setList(!list)}>
              {list ? <LayoutGrid /> : <List />}
            </IconButton>
          )}
        </div>
      </div>
      <div role="group" aria-label="Library filters" className="scrollbar-none my-2 flex shrink-0 gap-1.5 overflow-x-auto px-4 py-1">
        {LIBRARY_FILTERS.map(key => (
          <button key={key} type="button" aria-pressed={key === filter} data-state={key === filter ? 'active' : undefined}
            className={cn(pillClass, 'rounded-full border px-3.5 data-[state=active]:border-transparent')}
            onClick={() => setFilter(key)}>
            {filterLabels[key]}
          </button>
        ))}
      </div>
      <div key={filter + sort + list} ref={setScroller} className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain py-1 pb-6', list || filter === 'songs' ? 'px-2' : 'px-4')}>
        <ScrollContainerContext value={scroller}>
          {filter === 'songs'
            ? <PagedSongs actions={actions} library={library} sort={sort === 'played' ? 'recent' : sort} shown={shown} />
            : <Collections actions={actions} library={library} sort={sort} filter={filter} shown={shown} list={list} />}
        </ScrollContainerContext>
      </div>
    </div>
  )
}
