import { DownloadedBadge } from '@/offline/DownloadedBadge'
import { useDownloadMenu } from '@/offline/use-download-menu'
import type { Artwork, MixDetail, PlaybackContext, PlaylistDetail, TrackSummary } from '@squirmy/contracts'
import { artistSongEmpty, describeMixSources, headingTitle, mixRefreshPhrase, mostPlayedEmptyDescription } from '@squirmy/client-core'
import { ArrowDownUp, AudioLines, Globe, Heart, ListMusic, Lock, MoreHorizontal, Pencil, Play, SearchX, Share2, Shuffle, Trash2 } from 'lucide-react'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { MoreFailure } from '@/api/queries'
import { usePlaylistFields } from '@/auth/external'
import { LikedCover, MadeCover, MixCover, PlaylistCover } from '@/components/music/CollectionArt'
import { cachePinEntry } from '@/components/music/library-save-entry'
import { IconButton } from '@/components/ui/icon-button'
import { CollectionHeader, CollectionMenuButton, PlayActions } from '@/components/music/CollectionHeader'
import { VirtualTrackList } from '@/components/music/TrackList'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/feedback'
import { FormError } from '@/components/ui/input'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { LoadError } from '@/components/ui/query-state'
import { SearchField } from '@/components/ui/search-field'
import { Select } from '@/components/ui/select'
import { collectionBackdrop, gradientArtwork, LIKED_GRADIENT } from '@/lib/backdrop'
import { isPlayable } from '@/lib/catalog'
import { formatRelative, formatTotalDuration, plural } from '@/lib/format'
import { useMediaQuery } from '@/lib/use-media-query'
import { useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls, type PlayOptions } from '@/player/player-context'
import { useTrackActions } from '@/player/use-track-actions'
import { playlistOrder, playlistQueryKey, playlistSortOptions, type PlaylistSort } from './playlist-order'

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
  const queryKey = useMemo(() => playlistQueryKey(query), [query])
  const shown = useMemo(() => playlistOrder(playlist.items, queryKey, sort), [playlist.items, queryKey, sort])
  const { tracks, addedAt, addedByNames } = useMemo(() => {
    const count = shown.length
    const nextTracks = new Array<TrackSummary>(count)
    const nextAddedAt = new Array<string>(count)
    const nextAddedByNames = playlist.collaborative ? new Array<string | null | undefined>(count) : undefined
    for (let i = 0; i < count; i++) {
      const item = playlist.items[shown[i]!]!
      nextTracks[i] = item.track
      nextAddedAt[i] = item.addedAt
      if (nextAddedByNames) nextAddedByNames[i] = item.addedByName
    }
    return { tracks: nextTracks, addedAt: nextAddedAt, addedByNames: nextAddedByNames }
  }, [playlist.collaborative, playlist.items, shown])
  const context = useMemo<PlaybackContext>(() => ({ type: 'playlist', id: playlist.id, title: playlist.name }), [playlist.id, playlist.name])
  const getItemKey = useCallback((index: number) => playlist.items[shown[index]].itemId, [playlist.items, shown])
  const handleRemove = useCallback((index: number) => onRemove(shown[index]), [onRemove, shown])
  const handleRemoveMany = useCallback((indexes: number[]) => onRemoveMany(indexes.map(index => shown[index])), [onRemoveMany, shown])
  // A finger cannot drag a song onto the sidebar (on a phone it is a drawer over the songs), so touch screens are told the menu's way.
  const touch = useMediaQuery('(pointer: coarse)')
  const library = useLibrary()
  const fields = usePlaylistFields()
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
      art={<PlaylistCover artworks={playlist.artworks} name={playlist.name} />}
      backdrop={collectionBackdrop(playlist.artworks)}
      byline={<><span className="text-muted-foreground">{playlist.ownerName}</span><DownloadedBadge target={target} /></>}
      description={playlist.description}
      tracks={tracks}
      addedAt={addedAt}
      addedByNames={addedByNames}
      count={playlist.items.length ? plural(playlist.items.length, 'song') : undefined}
      getItemKey={getItemKey}
      durationMs={playlist.durationMs}
      context={context}
      onMove={changesItems && asStored ? onMove : undefined}
      onRemove={changesItems ? handleRemove : undefined}
      onRemoveMany={changesItems ? handleRemoveMany : undefined}
      toolbar={playlist.items.length > 1 && (
        <>
          <SearchField value={query} onValueChange={setQuery} placeholder="Find in playlist" className="min-w-0 flex-1 sm:w-64 sm:flex-none" />
          <Select
            label="Sort songs"
            prefix={<span className="inline-flex items-center gap-1.5">
              <ArrowDownUp aria-hidden className="size-4 sm:hidden" />
              <span className="max-sm:hidden">Sort:</span>
              <span aria-hidden className="text-foreground min-[420px]:hidden">
                {sort === 'custom' ? 'Custom' : sort === 'added' ? 'Added' : playlistSortOptions.find(option => option.value === sort)?.label}
              </span>
            </span>}
            value={sort}
            options={playlistSortOptions}
            onValueChange={setSort}
            className="ml-auto max-[420px]:gap-1 max-[420px]:px-2 max-[420px]:[&_[data-slot=select-value]]:sr-only"
          />
        </>
      )}
      failure={failure}
      menuEntries={owned ? [
        { label: 'Edit details', icon: <Pencil />, onSelect: onEdit },
        ...(fields.visibility ? [playlist.isPublic
          ? { label: 'Make private', icon: <Lock />, onSelect: onTogglePublic }
          : { label: 'Make public', icon: <Globe />, onSelect: onTogglePublic }] : []),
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
  /** Optional inline control after the header's meta line (such as Most played's time-range picker). */
  metaAction?: ReactNode
}

/** "Updated today", "Updated yesterday", "Updated 3 days ago". */
function updatedPhrase(iso: string, now = Date.now()): string {
  return new Date(iso).toDateString() === new Date(now).toDateString() ? 'Updated today' : `Updated ${formatRelative(iso, now)}`
}

/**
 * A mix made for the user, or one of the user's custom mixes: read-only, its songs in the order
 * they were picked. A custom mix's page is a mix's, with what it is made from under its name and
 * when it was and will be refreshed beside its size; it is refreshed and edited from its menu.
 */
export function MixView({ mix, menu, onToggleSaved, custom, metaAction }: MixViewProps) {
  const failure = custom?.refreshFailure ?? mix.lastRunError
  const byline = mix.custom && mix.config ? describeMixSources(mix.config.sources) : mix.description
  const context = useMemo<PlaybackContext>(() => ({ type: 'mix', id: mix.id, title: mix.name }), [mix.id, mix.name])
  return (
    <TrackCollection
      kind="Mix"
      title={mix.name}
      art={<MixCover artworks={mix.artworks} name={mix.name} custom={mix.custom} />}
      backdrop={collectionBackdrop(mix.artworks)}
      byline={byline ? <span className="text-muted-foreground">{byline}</span> : undefined}
      meta={mix.custom ? [custom?.refreshing ? 'Refreshing…' : updatedPhrase(mix.generatedAt), mixRefreshPhrase(mix.schedule)] : undefined}
      metaAction={metaAction}
      tracks={mix.tracks}
      durationMs={mix.durationMs}
      context={context}
      likeId={mix.custom ? undefined : mix.id}
      liked={mix.liked}
      onLike={mix.custom ? undefined : onToggleSaved}
      menuEntries={menu}
      notice={mix.custom && failure && custom && (
        <LoadError title="The last refresh didn’t finish" description={failure} onRetry={custom.onRefresh} retrying={custom.refreshing} />
      )}
      empty={mix.custom
        ? (
            <EmptyState
              icon={<AudioLines />}
              title="Nothing in this mix yet"
              description="Refresh it to pick songs, or change what it’s made from if nothing fits."
              action={custom && (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="primary" pending={custom.refreshing} onClick={custom.onRefresh}>Refresh now</Button>
                  <Button variant="outline" onClick={custom.onEdit}>Edit mix</Button>
                </div>
              )}
            />
          )
        : mix.mostPlayedWindow
          ? <EmptyState icon={<AudioLines />} title="No songs yet" description={mostPlayedEmptyDescription(mix.mostPlayedWindow)} />
          : mix.artistSongs
            ? <EmptyState icon={<AudioLines />} title="No songs yet" description={artistSongEmpty[mix.artistSongs.kind]} />
            : <EmptyState icon={<AudioLines />} title="Nothing in this mix plays right now" description="Its songs are back once their music is on the server again." />}
    />
  )
}

type SongsViewProps = {
  artist?: { id: string; name: string }
  emptyMessage?: string
  /** A Home or artist song row. */
  section: { id: string; title: string; tracks: TrackSummary[] }
  /** The ⋯ menu's entries after Play and Shuffle, from `mixMenuEntries` (mix-menu.tsx). */
  menu: MenuEntry[]
}

/** See all for a song row, with the same playback context as the preview. */
export function SongsView({ section, menu, artist, emptyMessage }: SongsViewProps) {
  const artworks = useMemo(() => section.tracks.flatMap(track => track.album?.artwork ?? []), [section.tracks])
  const artistId = artist?.id
  const artistName = artist?.name
  const context = useMemo<PlaybackContext>(
    () => (artistId !== undefined && artistName !== undefined ? { type: 'artist', id: artistId, title: artistName } : { type: 'other', id: section.id, title: section.title }),
    [artistId, artistName, section.id, section.title],
  )
  return (
    <TrackCollection
      kind="Playlist"
      title={section.title}
      // As the phone's: a cover made of its name (titled as the phone's) and its songs' covers.
      art={<MadeCover name={headingTitle(section.title)} artworks={artworks} />}
      backdrop={collectionBackdrop(artworks)}
      byline={artist ? <Link to={`/artist/${artist.id}`} className="hover:underline">{artist.name}</Link> : <span className="text-muted-foreground">From Home</span>}
      tracks={section.tracks}
      durationMs={section.tracks.reduce((sum, track) => sum + track.durationMs, 0)}
      context={context}
      menuEntries={menu}
      empty={<EmptyState icon={<ListMusic />} title="Nothing here yet" description={emptyMessage ?? 'Play some music and it shows up here.'} />}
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

const likedContext: PlaybackContext = { type: 'liked', id: null, title: 'Liked Songs' }

export function LikedView({ tracks, complete, onEndReached, moreFailure, onPlay }: LikedViewProps) {
  return (
    <TrackCollection
      kind="Playlist"
      title="Liked Songs"
      art={<LikedCover />}
      // Its cover's fixed purple, in every theme.
      backdrop={gradientArtwork(LIKED_GRADIENT)}
      tracks={tracks}
      count={complete ? undefined : `${tracks.length.toLocaleString()}+ songs`}
      durationMs={complete ? tracks.reduce((sum, track) => sum + track.durationMs, 0) : null}
      context={likedContext}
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
  /** Said after the size, on the same line: when a custom mix was updated and refreshes. */
  meta?: (string | null | undefined)[]
  /** Optional inline control after `meta` on the same line. */
  metaAction?: ReactNode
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
  /** After Play and Shuffle in the collection's menu. */
  menuEntries?: MenuEntry[]
  /** A message about the whole collection, above its songs. */
  notice?: ReactNode
  empty: ReactNode
  failure?: string
}

function TrackCollection({ kind, title, art, backdrop, byline, description, meta, metaAction, tracks, addedAt, addedByNames, getItemKey, count, durationMs, context, onPlay, onMove, onRemove, onRemoveMany, onEndReached, moreFailure, toolbar, likeId, liked, onLike, menuEntries, notice, empty, failure }: TrackCollectionProps) {
  const controls = usePlayerControls()
  const viewer = useViewer()
  const play = onPlay ?? ((index: number, options?: PlayOptions) => controls.playTracks(tracks, index, context, options))
  const actions = useTrackActions(tracks, context, { onPlay: index => play(index), onMove, onRemove, onRemoveMany })
  // A list still loading (Liked Songs) plays once the rest is in, so its count says there is something to play.
  const playable = useMemo(() => tracks.some(track => isPlayable(track, viewer)) || (!!count && !!onPlay), [tracks, viewer, count, onPlay])
  // Play and Shuffle act on the list in its current order, including filters.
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
        meta={[size, ...(meta ?? [])]}
        metaAction={metaAction}
        description={description}
        actions={(entries.length > 0 || onLike) && (
          <PlayActions id={likeId} liked={liked} onLike={onLike}>
            {entries.length > 0 && (
              <DropdownMenu align="start" entries={entries} trigger={tracks.length ? <CollectionMenuButton /> : <IconButton label="More options" size="lg"><MoreHorizontal /></IconButton>} />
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
