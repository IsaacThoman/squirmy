import { DownloadedBadge } from '@/offline/DownloadedBadge'
import { useDownloadMenu } from '@/offline/use-download-menu'
import type { Artwork, MixDetail, PlaybackContext, PlaylistDetail, TrackSummary } from '@squirmy/contracts'
import { formatMixSchedule } from '@squirmy/client-core'
import { AudioLines, CalendarClock, CircleAlert, EyeOff, Globe, Heart, ListMusic, Lock, MoreHorizontal, Pencil, Play, RefreshCw, SearchX, Share2, Shuffle, Trash2 } from 'lucide-react'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { MoreFailure } from '@/api/queries'
import { LikedCover, MixCover, PlaylistCover } from '@/components/music/CollectionArt'
import { cachePinEntry } from '@/components/music/library-save-entry'
import { mixSlot } from '@/components/music/mix-menu'
import { CollectionHeader, PlayActions } from '@/components/music/CollectionHeader'
import { VirtualTrackList } from '@/components/music/TrackList'
import { Button } from '@/components/ui/button'
import { Badge, EmptyState, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { FormError } from '@/components/ui/input'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { LoadError } from '@/components/ui/query-state'
import { SearchField } from '@/components/ui/search-field'
import { Select } from '@/components/ui/select'
import { useAppearance } from '@/lib/appearance'
import { collectionBackdrop, gradientArtwork, likedGradientColors, MIX_GRADIENT, PLAYLIST_GRADIENT } from '@/lib/backdrop'
import { isPlayable } from '@/lib/catalog'
import { findColorTheme, resolvePalette } from '@/lib/color-themes'
import { formatRelative, formatTotalDuration, plural } from '@/lib/format'
import { useMediaQuery } from '@/lib/use-media-query'
import { useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls, type PlayOptions } from '@/player/player-context'
import { useTrackActions } from '@/player/use-track-actions'
import { cn } from '@/lib/utils'
import { playlistOrder, playlistSortOptions, type PlaylistSort } from './playlist-order'

type PlaylistViewProps = {
  playlist: PlaylistDetail
  /** The owner's controls: edit, delete, reorder, remove. */
  owned: boolean
  /** Edits the details. */
  onEdit: () => void
  /** Its menu entry waits for the server, and says on itself when it refused. */
  onTogglePublic: () => Promise<unknown>
  onDelete: () => void
  onMove: (from: number, to: number) => void
  onRemove: (index: number) => void
  /** Removes the picked songs. */
  onRemoveMany: (indexes: number[]) => Promise<unknown>
  /** A move or removal the server refused, said above the songs it went back among. */
  extraMenu?: MenuEntry[]
  failure?: string
}

export function PlaylistView({ playlist, owned, onEdit, onTogglePublic, onDelete, onMove, onRemove, onRemoveMany, extraMenu, failure }: PlaylistViewProps) {
  // Finding and sorting only change what is listed here: the playlist keeps its own order.
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<PlaylistSort>('custom')
  const shown = useMemo(() => playlistOrder(playlist.items, query, sort), [playlist.items, query, sort])
  const tracks = useMemo(() => shown.map(index => playlist.items[index].track), [playlist.items, shown])
  const getItemKey = useCallback((index: number) => playlist.items[shown[index]].itemId, [playlist.items, shown])
  // A finger cannot drag a song onto the sidebar (on a phone it is a drawer over the songs), so touch screens are told the menu's way.
  const touch = useMediaQuery('(pointer: coarse)')
  const library = useLibrary()
  // Anyone who can see the playlist can share it; the link follows its songs as they change.
  const share: MenuEntry[] = library.sharingEnabled && (owned || playlist.isPublic)
    ? [{ label: 'Share…', icon: <Share2 />, onSelect: () => library.share({ kind: 'playlist', id: playlist.id, title: playlist.name }) }]
    : []
  const target = { kind: 'playlist', summary: playlist } as const
  const download = useDownloadMenu(target, () => playlist.items.map(item => item.track), playlist.items.length > 0)
  const cachePinned = library.isCachePinned('playlist', playlist.id)
  const cachePin: MenuEntry[] = library.cachePinsEnabled
    ? [cachePinEntry(cachePinned, () => library.setCachePinned({ type: 'playlist', id: playlist.id, title: playlist.name }, !cachePinned))]
    : []
  const canAdd = owned || Boolean(playlist.collaboratorRole)
  const changesItems = owned || playlist.collaboratorRole === 'edit'
  // Songs are dragged only in the playlist's own order, all of them showing.
  const asStored = !query.trim() && sort === 'custom'
  return (
    <TrackCollection
      kind={playlist.collaborative ? 'Collaborative playlist' : playlist.isPublic ? 'Public playlist' : 'Playlist'}
      title={playlist.name}
      art={<PlaylistCover artworks={playlist.artworks} />}
      backdrop={collectionBackdrop(playlist.artworks, PLAYLIST_GRADIENT)}
      byline={<><span className="text-muted-foreground">{playlist.ownerName}</span><DownloadedBadge target={target} /></>}
      description={playlist.description}
      tracks={tracks}
      addedAt={shown.map(index => playlist.items[index].addedAt)}
      addedByNames={playlist.collaborative ? shown.map(index => playlist.items[index].addedByName) : undefined}
      count={playlist.items.length ? plural(playlist.items.length, 'song') : undefined}
      getItemKey={getItemKey}
      durationMs={playlist.durationMs}
      context={{ type: 'playlist', id: playlist.id, title: playlist.name }}
      onMove={changesItems && asStored ? onMove : undefined}
      onRemove={changesItems ? index => onRemove(shown[index]) : undefined}
      onRemoveMany={changesItems ? indexes => onRemoveMany(indexes.map(index => shown[index])) : undefined}
      toolbar={playlist.items.length > 1 && (
        <>
          <SearchField value={query} onValueChange={setQuery} placeholder="Find in playlist" className="w-full sm:w-64" />
          <Select label="Sort songs" prefix="Sort:" value={sort} options={playlistSortOptions} onValueChange={setSort} className="ml-auto" />
        </>
      )}
      failure={failure}
      menuEntries={owned ? [
        { label: 'Edit details', icon: <Pencil />, onSelect: onEdit },
        playlist.isPublic
          ? { label: 'Make private', icon: <Lock />, onSelect: onTogglePublic }
          : { label: 'Make public', icon: <Globe />, onSelect: onTogglePublic },
        ...share,
        ...cachePin,
        ...download,
        ...(extraMenu ?? []),
        { kind: 'separator' },
        { label: 'Delete playlist', icon: <Trash2 />, danger: true, onSelect: onDelete },
      ] : [...share, ...cachePin, ...download, ...(extraMenu ?? [])]}
      empty={playlist.items.length ? (
        <EmptyState icon={<SearchX />} title="No songs match" description={`Nothing in this playlist matches “${query.trim()}”.`} action={<Button variant="outline" onClick={() => setQuery('')}>Show every song</Button>} />
      ) : (
        <EmptyState
          icon={<ListMusic />}
          title="This playlist is empty"
          description={!canAdd ? undefined
            : touch ? 'Add songs from any album, artist or search: open a song’s menu and choose Add to playlist.'
              : 'Add songs from any album, artist or search with the track menu, or drag them onto the playlist in the sidebar.'}
          action={canAdd && <Button asChild variant="primary"><Link to="/search">Find something</Link></Button>}
        />
      )}
    />
  )
}

/** A custom mix's own controls on its page. */
export type CustomMixControls = {
  /** A refresh is on its way, from here or from the mix's card. */
  refreshing: boolean
  onRefresh: () => void
  onEdit: () => void
  /** A refresh started here that failed, said above the songs. */
  refreshFailure?: string
}

type MixViewProps = {
  mix: MixDetail
  /** The ⋯ menu's entries, from `mixMenuEntries` (mix-menu.tsx). */
  menu: MenuEntry[]
  /** Saves or removes the mix from the library with the heart. A custom mix is always in it, so it has none. */
  onToggleSaved?: () => void
  /** For a custom mix: refresh and edit it from its page. */
  custom?: CustomMixControls
}

/**
 * A mix made for the user, or one of the user's custom mixes: read-only, its songs in the order
 * they were picked. A custom mix says when it refreshes, and has its own Refresh and Edit.
 */
export function MixView({ mix, menu, onToggleSaved, custom }: MixViewProps) {
  const failure = custom?.refreshFailure ?? mix.lastRunError
  return (
    <TrackCollection
      kind={mix.custom ? 'Custom mix' : 'Mix'}
      title={mix.name}
      art={<MixCover artworks={mix.artworks} label={mixSlot(mix)} />}
      backdrop={collectionBackdrop(mix.artworks, MIX_GRADIENT)}
      byline={mix.description ? <span className="text-muted-foreground">{mix.description}</span> : undefined}
      details={mix.custom && <CustomMixDetails mix={mix} refreshing={custom?.refreshing ?? false} />}
      tracks={mix.tracks}
      durationMs={mix.durationMs}
      context={{ type: 'mix', id: mix.id, title: mix.name }}
      likeId={mix.custom ? undefined : mix.id}
      liked={mix.liked}
      onLike={mix.custom ? undefined : onToggleSaved}
      actions={custom && (
        <>
          <IconButton label="Refresh now" size="lg" disabled={custom.refreshing} onClick={custom.onRefresh}>
            <RefreshCw className={cn(custom.refreshing && 'animate-spin motion-reduce:animate-[spin_3s_linear_infinite]')} />
          </IconButton>
          <IconButton label="Edit mix" size="lg" onClick={custom.onEdit}><Pencil /></IconButton>
        </>
      )}
      menuEntries={menu}
      notice={mix.custom && failure && !custom?.refreshing && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm">
          <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
          <p className="min-w-0 flex-1"><span className="font-medium">The last refresh didn’t finish.</span> <span className="text-muted-foreground">{failure}</span></p>
          {custom && <Button variant="outline" size="sm" onClick={custom.onRefresh}>Try again</Button>}
        </div>
      )}
      empty={mix.custom
        ? (
            <EmptyState
              icon={<AudioLines />}
              title="Nothing in this mix yet"
              description="Refresh it to pick songs, or loosen its recipe if nothing fits."
              action={custom && (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="primary" pending={custom.refreshing} onClick={custom.onRefresh}><RefreshCw />Refresh now</Button>
                  <Button variant="outline" onClick={custom.onEdit}><Pencil />Edit mix</Button>
                </div>
              )}
            />
          )
        : <EmptyState icon={<AudioLines />} title="Nothing in this mix plays right now" description="Its songs are back once their music is on the server again." />}
    />
  )
}

/** When a custom mix refreshes and last did, and whether it stays out of the user's taste. */
function CustomMixDetails({ mix, refreshing }: { mix: MixDetail; refreshing: boolean }) {
  const scheduled = mix.schedule && mix.schedule.cadence !== 'manual' && !mix.schedule.paused
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted-foreground md:justify-start">
      <span className="inline-flex items-center gap-1.5"><CalendarClock aria-hidden className="size-3.5" />{formatMixSchedule(mix.schedule)}</span>
      <span aria-hidden>·</span>
      <span role="status" className="inline-flex items-center gap-1.5">
        {refreshing
          ? <><Spinner label={null} className="size-3.5 text-current" />Refreshing…</>
          : <>Refreshed {formatRelative(mix.generatedAt)}{scheduled && mix.nextRunAt ? `, next ${formatRelative(mix.nextRunAt)}` : ''}</>}
      </span>
      {mix.config?.excludeFromTaste && (
        <Badge tone="outline" className="font-normal" title="Plays from this mix don’t affect your recommendations"><EyeOff aria-hidden />Taste excluded</Badge>
      )}
    </p>
  )
}

type HomeSongsViewProps = {
  /** A Home song row (Rediscover, Most played). */
  section: { id: string; title: string; tracks: TrackSummary[] }
  /** The ⋯ menu's entries after Play and Shuffle, from `mixMenuEntries` (mix-menu.tsx). */
  menu: MenuEntry[]
}

/**
 * All the songs of a Home song row, as a read-only playlist: its See all on Home. It plays under
 * the row's name, as the row does, so the queue says what it plays from.
 */
export function HomeSongsView({ section, menu }: HomeSongsViewProps) {
  return (
    <TrackCollection
      kind="Playlist"
      title={section.title}
      // Like the phone's, its tile is the playlist gradient rather than its songs' covers.
      art={<PlaylistCover artworks={[]} />}
      backdrop={gradientArtwork(PLAYLIST_GRADIENT)}
      byline={<span className="text-muted-foreground">From Home</span>}
      tracks={section.tracks}
      durationMs={section.tracks.reduce((sum, track) => sum + track.durationMs, 0)}
      context={{ type: 'other', id: section.id, title: section.title }}
      menuEntries={menu}
      empty={<EmptyState icon={<ListMusic />} title="Nothing here yet" description="Play some music and it shows up here." />}
    />
  )
}

type LikedViewProps = {
  tracks: TrackSummary[]
  /** Whether the list is complete; liked songs arrive a page at a time. */
  complete: boolean
  onEndReached: () => void
  /** The next page failed: the list stops there and offers to try again. */
  moreFailure?: MoreFailure
  /** Plays from a row once every song is loaded. */
  onPlay: (index: number, options?: PlayOptions) => void
}

export function LikedView({ tracks, complete, onEndReached, moreFailure, onPlay }: LikedViewProps) {
  // Its tile is the theme's action color, and so is its backdrop.
  const { theme, resolved } = useAppearance()
  const backdrop = useMemo(() => gradientArtwork(likedGradientColors(resolvePalette(findColorTheme(theme)[resolved]).action)), [theme, resolved])
  return (
    <TrackCollection
      kind="Playlist"
      title="Liked Songs"
      art={<LikedCover />}
      backdrop={backdrop}
      tracks={tracks}
      count={complete ? undefined : `${tracks.length.toLocaleString()}+ songs`}
      durationMs={complete ? tracks.reduce((sum, track) => sum + track.durationMs, 0) : null}
      context={{ type: 'liked', id: null, title: 'Liked Songs' }}
      onPlay={onPlay}
      onEndReached={onEndReached}
      moreFailure={moreFailure}
      empty={<EmptyState icon={<Heart />} title="Songs you like appear here" description="Tap the heart next to any song to save it." />}
    />
  )
}

type TrackCollectionProps = {
  kind: string
  title: string
  art: ReactNode
  /** The artwork the page sits on: its first cover, or its tile's gradient. */
  backdrop: Artwork
  byline?: ReactNode
  description?: string | null
  /** Lines under the size: a custom mix's schedule. */
  details?: ReactNode
  tracks: TrackSummary[]
  addedAt?: string[]
  addedByNames?: (string | null | undefined)[]
  getItemKey?: (index: number) => string
  /** Overrides "12 songs": while the list is still loading, or the whole playlist's count while a find narrows the list. */
  count?: string
  /** Null while unknown. */
  durationMs: number | null
  context: PlaybackContext
  /** Replaces playing `tracks` from a row, for lists that load the rest first. */
  onPlay?: (index: number, options?: PlayOptions) => void
  onMove?: (from: number, to: number) => void
  onRemove?: (index: number) => void
  onRemoveMany?: (indexes: number[]) => Promise<unknown>
  /** Loads another page when the end comes into view. */
  onEndReached?: () => void
  moreFailure?: MoreFailure
  /** Controls over the songs, such as finding and sorting them. */
  toolbar?: ReactNode
  /** Heart control beside the menu (for mixes). */
  likeId?: string
  liked?: boolean
  onLike?: () => void
  /** Buttons before the ⋯ menu. */
  actions?: ReactNode
  /** After Play and Shuffle in the collection's menu. */
  menuEntries?: MenuEntry[]
  /** A message about the whole collection, above its songs. */
  notice?: ReactNode
  empty: ReactNode
  failure?: string
}

function TrackCollection({ kind, title, art, backdrop, byline, description, details, tracks, addedAt, addedByNames, getItemKey, count, durationMs, context, onPlay, onMove, onRemove, onRemoveMany, onEndReached, moreFailure, toolbar, likeId, liked, onLike, actions: buttons, menuEntries, notice, empty, failure }: TrackCollectionProps) {
  const controls = usePlayerControls()
  const viewer = useViewer()
  const play = onPlay ?? ((index: number, options?: PlayOptions) => controls.playTracks(tracks, index, context, options))
  const actions = useTrackActions(tracks, context, { onPlay: index => play(index), onMove, onRemove, onRemoveMany })
  // A list still loading (Liked Songs) plays once the rest is in, so its count says there is something to play.
  const playable = tracks.some(track => isPlayable(track, viewer)) || (!!count && !!onPlay)
  // Like an album's, the menu plays or shuffles the collection; there are no Play and Shuffle buttons.
  const entries: MenuEntry[] = [
    ...(tracks.length > 0 ? [
      { label: 'Play', icon: <Play />, disabled: !playable, onSelect: () => play(0, { collection: true }) },
      { label: 'Shuffle', icon: <Shuffle />, disabled: !playable, onSelect: () => play(0, { collection: true, shuffle: true }) },
    ] : []),
    ...(tracks.length > 0 && menuEntries?.length ? [{ kind: 'separator' as const }] : []),
    ...(menuEntries ?? []),
  ]
  const size = tracks.length || count ? [count ?? plural(tracks.length, 'song'), durationMs !== null && formatTotalDuration(durationMs)].filter(Boolean).join(', ') : 'No songs yet'
  return (
    <div>
      <CollectionHeader
        kind={kind}
        title={title}
        art={art}
        backdrop={backdrop}
        byline={byline}
        meta={[size]}
        details={details}
        description={description}
        actions={(entries.length > 0 || onLike || buttons) && (
          <PlayActions id={likeId} liked={liked} onLike={onLike}>
            {buttons}
            {entries.length > 0 && (
              <DropdownMenu align="start" entries={entries} trigger={<IconButton label="More options" size="lg"><MoreHorizontal /></IconButton>} />
            )}
          </PlayActions>
        )}
      />
      <div className="px-(--gutter) pb-10">
        {notice && <div className="mb-4">{notice}</div>}
        {failure && <div className="mb-3"><FormError message={failure} /></div>}
        {toolbar && <div className="mb-3 flex flex-wrap items-center gap-2">{toolbar}</div>}
        {!tracks.length
          ? empty
          : <div className="-mx-2"><VirtualTrackList label={`${title} tracks`} tracks={tracks} addedAt={addedAt} addedByNames={addedByNames} getItemKey={getItemKey} variant="playlist" onEndReached={onEndReached} {...actions} /></div>}
        {moreFailure && <LoadError title="More songs didn’t load" {...moreFailure} className="mt-4" />}
      </div>
    </div>
  )
}
