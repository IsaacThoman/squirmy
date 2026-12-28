import { ApiError } from '@squirmy/client-core'
import { COMMAND_TRACK_LIMIT } from '@squirmy/contracts/runtime'
import type { JamPlaylistDetail, LibrarySort, TrackSummary } from '@squirmy/contracts'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Ellipsis, Heart, ListMusic, Play, Shuffle, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ActionError } from '@/api/errors'
import { itemsOf, loadItems, useNextPage } from '@/api/queries'
import { LikedCover, MixCover, PlaylistCover } from '@/components/music/CollectionArt'
import { VirtualGrid } from '@/components/music/VirtualGrid'
import { Button } from '@/components/ui/button'
import { Badge, EmptyState, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { LoadError, QueryState } from '@/components/ui/query-state'
import { isPlayable } from '@/lib/catalog'
import { formatTotalDuration, plural } from '@/lib/format'
import { playlistAction, queueActions, type Destination, type HostLibrary, type LoadSongs, type MusicActions } from './actions'
import { GuestHeart } from './GuestHeart'
import { guestViewer, type GuestContext } from './remote'
import { Result } from './Result'

type SongsProps = {
  tracks: TrackSummary[]
  actions: MusicActions
  context: GuestContext
  onPlay?: (track?: TrackSummary, shuffle?: boolean) => void
}

export function CollectionControls({ tracks, actions, context, onPlay, load }: SongsProps & { load?: LoadSongs }) {
  if (!tracks.length) return null
  const disabled = !tracks.some(track => isPlayable(track, guestViewer))
  const play = onPlay ?? ((track, shuffle) => actions.controls.play(tracks, context, track, shuffle))
  return (
    <div className="my-4 flex items-center gap-2 px-2">
      <Button className="flex-1" variant="primary" disabled={disabled} onClick={() => play(undefined, false)}><Play fill="currentColor" />Play</Button>
      <Button className="flex-1" disabled={disabled} onClick={() => play(undefined, true)}><Shuffle />Shuffle</Button>
      <DropdownMenu trigger={<IconButton label={'More options for ' + context.title} className="size-11"><Ellipsis /></IconButton>}
        entries={[...queueActions(actions, tracks, load), ...playlistAction(actions, tracks, load)]} />
    </div>
  )
}

function playlistEdits({ id, items, editable }: JamPlaylistDetail, index: number, edit?: HostLibrary['edit']): MenuEntry[] {
  if (!edit || !editable) return []
  const { itemId } = items[index]
  const move = (toIndex: number) => edit.change(editor => editor.move(id, {
    itemId, toIndex, anchor: { itemId: items[toIndex].itemId, side: toIndex > index ? 'after' : 'before' },
  }))
  return [
    { label: 'Move up', icon: <ArrowUp />, disabled: index === 0, onSelect: () => move(index - 1) },
    { label: 'Move down', icon: <ArrowDown />, disabled: index === items.length - 1, onSelect: () => move(index + 1) },
    { label: 'Remove from playlist', icon: <Trash2 />, onSelect: () => edit.change(editor => editor.remove(id, itemId)) },
  ]
}

function SongList({ actions, context, tracks, playlist, onEndReached, onPlay }: SongsProps & {
  playlist?: JamPlaylistDetail; onEndReached?: () => void
}) {
  // A playlist may have multiple copies of a recording, each with its own id.
  const items = tracks.map((track, index) => ({ track, index, key: playlist?.items[index].itemId ?? track.id }))
  return (
    <VirtualGrid list label={context.title ?? 'Songs'} items={items} getKey={item => item.key} onEndReached={onEndReached}
      renderItem={({ track, index }) => (
        <Result item={{ type: 'track', track }} list={tracks} context={context} actions={actions}
          onPlay={onPlay && (() => onPlay(track))}
          extra={playlist && playlistEdits(playlist, index, actions.library?.edit)} />
      )}
    />
  )
}

type LibraryProps = { actions: MusicActions; library: HostLibrary }
const loading = <Spinner className="mx-auto my-6" />
const SONGS_AFTER = 300

/** Liked Songs and the broader Songs list are distinct, just as in the regular player. */
export function PagedSongs({ actions, library, sort, shown = true }: LibraryProps & { sort?: LibrarySort; shown?: boolean }) {
  const liked = !sort
  const context: GuestContext = liked
    ? { type: 'liked', id: null, title: 'Liked Songs' }
    : { type: 'search', id: null, title: 'Songs' }
  const query = useInfiniteQuery({
    queryKey: ['guest-library', liked ? 'liked' : 'tracks', sort],
    queryFn: ({ pageParam, signal }) => {
      const options = { cursor: pageParam, signal }
      return sort ? library.read.tracks(options, sort) : library.read.liked(options)
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    enabled: shown,
  })
  const { onEndReached, loadingMore, moreFailure } = useNextPage(query, !shown)
  const [partial, setPartial] = useState(false)
  const round = useRef(0)
  useEffect(() => () => { round.current++ }, [shown])
  const tracks = itemsOf(query.data)
  // Collection actions refer to the entire list, even before the user scrolls
  // to the next page. Never append a partial playlist if a page fails.
  const load: LoadSongs = async limit => {
    const { items, complete } = await loadItems(query, limit + 1)
    if (!complete) throw new ActionError('Some songs didn’t load. Try again.')
    if (items.length > limit) throw new ActionError(`You can add up to ${limit.toLocaleString()} songs at a time.`)
    return items
  }
  const play = async (track?: TrackSummary, shuffle?: boolean) => {
    const request = ++round.current
    const index = track ? tracks.indexOf(track) : 0
    const limit = !track
      ? COMMAND_TRACK_LIMIT
      : Math.max(tracks.length, liked ? COMMAND_TRACK_LIMIT : 0, index + SONGS_AFTER)
    const { items, complete } = await loadItems(query, limit)
    if (round.current !== request) return
    const selected = track && items.find(item => item.id === track.id)
    if (track && !selected) return
    setPartial(!complete)
    actions.controls.play(items, context, selected, shuffle)
  }
  return (
    <>
      {liked && <div className="flex items-center gap-4 px-2">
        <LikedCover className="w-[31%] max-w-36 rounded-cover-lg shadow-lg" />
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight">Liked Songs</h2>
          <p className="truncate text-sm text-muted-foreground">{library.host}’s Library</p>
        </div>
      </div>}
      <QueryState query={query} loading={loading} errorTitle="Couldn’t load songs">
        {() => tracks.length ? (
          <>
            <CollectionControls tracks={tracks} actions={actions} context={context} onPlay={play} load={query.hasNextPage ? load : undefined} />
            {partial && <p role="status" className="mx-2 mb-2 text-sm text-muted-foreground">Playing the songs loaded so far.</p>}
            <SongList tracks={tracks} actions={actions} context={context} onEndReached={onEndReached} onPlay={play} />
            {moreFailure
              ? <LoadError title="More songs didn’t load" {...moreFailure} />
              : loadingMore && <Spinner className="mx-auto my-4" label="Loading more songs" />}
          </>
        ) : (
          <EmptyState icon={<Heart />} title={liked ? 'No liked songs yet' : 'No songs yet'}
            description={library.edit ? `Tap a heart to save a song to ${library.host}’s library.` : undefined} />
        )}
      </QueryState>
    </>
  )
}

type CollectionPage = Extract<Destination, { kind: 'playlist' | 'mix' | 'liked' }>

export function LibraryDetail({ page, actions, library, back }: LibraryProps & { page: CollectionPage; back: () => void }) {
  if (page.kind === 'liked') return <PagedSongs actions={actions} library={library} />
  return <Collection page={page} actions={actions} library={library} back={back} />
}

function missingCollection(error: unknown) {
  return error instanceof ApiError && (error.code === 'mix_not_found' || error.code === 'playlist_not_found')
}

function Collection({ page, actions, library, back }: LibraryProps & { page: Exclude<CollectionPage, { kind: 'liked' }>; back: () => void }) {
  const query = useQuery({
    queryKey: ['guest-library', page.kind, page.id],
    queryFn: async ({ signal }) => page.kind === 'playlist'
      ? library.read.playlist(page.id, signal) : library.read.mix(page.id, signal),
    retry: (attempt, error) => attempt < 1 && !missingCollection(error),
  })
  // A guest or the host can remove a mix or playlist while someone else is
  // looking at it. Don't leave stale cached songs on screen after it is gone.
  const removed = query.isFetchedAfterMount && !query.isFetching && missingCollection(query.error)
  useEffect(() => { if (removed) back() }, [removed, back])
  if (removed) return null
  return (
    <QueryState query={query} loading={loading} errorTitle={'Couldn’t load this ' + page.kind}>
      {data => {
        const tracks = 'items' in data ? data.items.map(item => item.track) : data.tracks
        const playlist = 'items' in data ? data : undefined
        const context: GuestContext = { type: page.kind, id: data.id, title: data.name }
        const cover = 'w-[31%] max-w-36 rounded-cover-lg shadow-lg'
        return (
          <>
            <div className="flex items-center gap-4 px-2">
              {playlist ? <PlaylistCover {...playlist} className={cover} /> : <MixCover {...data} className={cover} />}
              <div className="min-w-0 flex-1">
                <h2 dir="auto" className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{data.name}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{plural(data.trackCount, 'song')}{data.durationMs > 0 && ' · ' + formatTotalDuration(data.durationMs)}</p>
                {playlist && (!playlist.editable || !library.edit) && <Badge className="mt-2">View only</Badge>}
              </div>
              {'custom' in data && !data.custom && <GuestHeart library={library} type="mix" item={data} />}
            </div>
            <CollectionControls tracks={tracks} actions={actions} context={context} />
            {tracks.length
              ? <SongList tracks={tracks} actions={actions} context={context} playlist={playlist} />
              : <EmptyState icon={<ListMusic />} title="No songs yet"
                  description={library.edit && playlist?.editable ? 'Choose Add to playlist from a song’s menu.' : undefined} />}
          </>
        )
      }}
    </QueryState>
  )
}
