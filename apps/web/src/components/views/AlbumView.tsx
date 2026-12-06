import { queryKeys, type AcquirableFormat, type AlbumDetail, type AlbumSummary, type ArtistDetail, type MixDetail } from '@squirmy/contracts'
import { ApiError, acquirableFormatLabel, albumFormat, canFetch, songCountLabel } from '@squirmy/client-core'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download, MoreHorizontal, Music, Tags, Wand2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { errorMessage } from '@/api/errors'
import { TRACK_LIST_FOLLOW_MS } from '@/api/queries'
import { useApi } from '@/api/services'
import { useCurrentUser } from '@/auth/session'
import { TagEditor } from '@/components/admin/TagEditor'
import { FixMatch } from '@/components/admin/FixMatch'
import { AcquireFormatsDialog } from '@/components/music/AcquireFormatsDialog'
import { ArtistLinks } from '@/components/music/ArtistLinks'
import { AlbumCard } from '@/components/music/Cards'
import { CollectionHeader, HeaderCaps, PlayActions } from '@/components/music/CollectionHeader'
import { Cover } from '@/components/music/Cover'
import { albumMenuEntries } from '@/components/music/album-menu'
import { Rail, RailItem } from '@/components/music/Rail'
import { SimilarSongs } from '@/components/music/SimilarSongs'
import { TrackRowsSkeleton } from '@/components/music/Skeletons'
import { TrackList } from '@/components/music/TrackList'
import { VersionsMenu } from '@/components/music/VersionsMenu'
import { Button } from '@/components/ui/button'
import { Badge, EmptyState } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { useDownloadMenu } from '@/offline/use-download-menu'
import { DownloadedBadge } from '@/offline/DownloadedBadge'
import { albumNote, albumPresentation, albumTypeLabel, artistBlocked, awaitsTrackList, isPlayable, relatedAlbums } from '@/lib/catalog'
import { formatReleaseDate } from '@/lib/format'
import { useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'
import { useTrackActions } from '@/player/use-track-actions'

/**
 * How long a track list may stay "loading" before the page stops waiting on screen: as long as
 * the page follows the lookup on the server (`useAlbum`). The server's invalidation still brings the
 * songs when they come.
 */
export const TRACK_LIST_WAIT_MS = TRACK_LIST_FOLLOW_MS

type AlbumViewProps = {
  album: AlbumDetail
  /** The lead artist's page, once loaded: other versions of the album and more by them follow the songs. */
  artist?: ArtistDetail
  /** The album's Similar songs mix, once loaded: its first songs end the page. */
  similar?: MixDetail
  onPlayAlbum?: (album: AlbumSummary) => void
  /**
   * Asks the server for the album again, from the "still looking" state, and keeps asking for
   * another minute (`useAlbum`). The button is busy until this answer is in.
   */
  onRefresh?: () => Promise<unknown> | void
}

/**
 * One layout for every album, wherever its music is: the header, the heart (which saves it to
 * the library), the menu (which plays or shuffles it), and the full track list. Nothing says what is on the server; a member who may not
 * fetch music sees gray rows and, for a partial album, one line of how much plays.
 */
export function AlbumView({ album, artist, similar, onPlayAlbum, onRefresh }: AlbumViewProps) {
  const navigate = useNavigate()
  const api = useApi()
  const queryClient = useQueryClient()
  const library = useLibrary()
  const viewer = useViewer()
  const user = useCurrentUser()
  const controls = usePlayerControls()
  const [editingTags, setEditingTags] = useState(false)
  const [fixing, setFixing] = useState(false)
  const [choosingFormat, setChoosingFormat] = useState(false)
  const acquire = useMutation({
    mutationFn: ({ id, tier }: { id: string; tier: AcquirableFormat['tier']; label: string }) =>
      api.acquisition.acquireAlbum(id, { origin: 'library', tier }),
    onSettled: (_response, _error, { id }) => { void queryClient.invalidateQueries({ queryKey: queryKeys.album(id) }) },
  })
  const acquireFormat = canFetch(viewer) && album.canAcquireFormats ? {
    label: 'Get another format…', icon: <Download />,
    onSelect: () => setChoosingFormat(true),
  } : undefined
  const requestFormat = (format: AcquirableFormat) => {
    setChoosingFormat(false)
    acquire.mutate({ id: album.id, tier: format.tier, label: acquirableFormatLabel(format) })
  }
  const requestedLabel = acquire.variables?.id === album.id ? acquire.variables.label : null
  const formatStatus = requestedLabel
    ? acquire.isPending ? `Fetching ${requestedLabel}…`
      : acquire.isSuccess ? `${requestedLabel} requested.` : formatFailure(requestedLabel, acquire.error)
    : null
  const tracks = album.discs.flatMap(disc => disc.tracks)
  const target = { kind: 'album', summary: album } as const
  const download = useDownloadMenu(target, () => tracks, tracks.some(track => track.availability === 'server' && isPlayable(track, viewer)))
  const context = { type: 'album' as const, id: album.id, title: album.title }
  const actions = useTrackActions(tracks, context)
  const wanted = library.isWanted(album.id, album.wanted)
  const playable = tracks.filter(track => isPlayable(track, viewer))
  const dimmed = albumPresentation(album, viewer) === 'dimmed'
  // The songs are on their way. Play can be pressed already, for music that plays; it starts once they arrive.
  const awaiting = awaitsTrackList(album)
  const overdue = useOverdue(awaiting, album.id)
  const [checking, setChecking] = useState(false)
  const checkAgain = async () => {
    setChecking(true)
    try {
      await onRefresh?.()
    } finally {
      setChecking(false)
    }
  }
  const listing = awaiting && !overdue
  const { versions, more } = relatedAlbums(album, artist)
  const owned = album.availability === 'full' || album.availability === 'partial'

  const play = (shuffle: boolean) => controls.playTracks(tracks, 0, context, { shuffle, collection: true })

  // The header's buttons show the change; the menu's entries wait for the server and say it worked.
  const want = () => library.setWanted({ type: 'album', album }, !wanted)
  const toggleSaved = () => library.setSaved({ type: 'album', id: album.id, title: album.title }, !album.liked)
  const cachePinned = library.isCachePinned('album', album.id)
  const toggleCachePin = () => library.setCachePinned({ type: 'album', id: album.id, title: album.title }, !cachePinned)
  const enqueue = (placement: 'next' | 'last') => controls.enqueue(playable, placement)
  const note = albumNote(album, viewer)

  return (
    <div>
      <CollectionHeader
        title={album.title}
        backdrop={album.artwork}
        art={<Cover artwork={album.artwork} size={600} alt={`${album.title} cover`} dimmed={dimmed} />}
        byline={<><ArtistLinks credit={album} /><DownloadedBadge target={target} /></>}
        // "Album" goes without saying on an album's page; a single, an EP or a live record says what it is.
        meta={[album.type !== 'album' && albumTypeLabel(album.type), album.genres[0], album.year ? String(album.year) : null]}
        details={<AlbumDetails album={album} songs={tracks.length} note={note} />}
        actions={(
          <PlayActions
            id={album.id}
            liked={album.liked}
            onLike={toggleSaved}
            wanted={wanted}
            onWant={library.wantlistEnabled && dimmed && !artistBlocked(album, viewer) ? want : undefined}
          >
            <DropdownMenu
              align="start"
              entries={[
                ...albumMenuEntries({
                  artists: album.artists,
                  playable: playable.length > 0,
                  onPlay: () => play(false),
                  onShuffle: () => play(true),
                  onSimilarSongs: () => void navigate(`/similar/album/${album.id}`),
                  onEnqueue: enqueue,
                  playlists: library.playlists,
                  onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, tracks) : library.newPlaylist(tracks)),
                  songsKnown: tracks.length > 0,
                  liked: album.liked,
                  onToggleSaved: toggleSaved,
                  cachePin: library.cachePinsEnabled && (!dimmed || cachePinned) ? { pinned: cachePinned, onToggle: toggleCachePin } : undefined,
                  want: library.wantlistEnabled && dimmed && !artistBlocked(album, viewer) ? { wanted, onToggle: want } : undefined,
                  onGoToArtist: artist => void navigate(`/artist/${artist.id}`),
                  blockedArtistIds: viewer?.blockedArtistIds,
                  onToggleBlockArtist: (artist, blocked) => library.setArtistBlocked(artist, blocked),
                  onShare: library.sharingEnabled ? () => library.share({ kind: 'album', id: album.id, title: album.title }) : undefined,
                }),
                ...download,
                ...(acquireFormat ? [acquireFormat] : []),
                ...(user.role === 'admin' && owned ? [{ kind: 'separator' }, { label: 'Fix match…', icon: <Wand2 />, onSelect: () => setFixing(true) }, { label: 'Edit tags…', icon: <Tags />, onSelect: () => setEditingTags(true) }] satisfies MenuEntry[] : []),
              ]}
              trigger={<IconButton label="More options" size="lg"><MoreHorizontal /></IconButton>}
            />
            <VersionsMenu album={album} acquireFormat={acquireFormat} />
          </PlayActions>
        )}
      />

      <div className="px-(--gutter) pb-10">
        {formatStatus && <p role="status" className="mb-3 text-sm text-muted-foreground">{formatStatus}</p>}
        {listing
          ? <div role="status" aria-label="Loading songs" className="px-2 pt-2"><TrackRowsSkeleton rows={Math.min(Math.max(album.trackCount, 6), 14)} /></div>
          : tracks.length
            ? <div className="-mx-2"><TrackList label={`${album.title} tracks`} tracks={tracks} discs={album.discs} variant="album" albumCredit={album.artistCredit} {...actions} /></div>
            : overdue
              ? (
                <EmptyState
                  icon={<Music />}
                  title="Still looking for the songs"
                  description="This is taking longer than usual. They will show up here when they arrive."
                  action={onRefresh && <Button variant="outline" pending={checking} onClick={() => void checkAgain()}>Check again</Button>}
                />
              )
              : <EmptyState icon={<Music />} title="No songs listed" description="The server doesn’t know this album’s songs yet." />}

        {/* Under the songs, as in the iOS app: the facts first, then what is written about the album. */}
        <footer className="mt-8 flex flex-col gap-4 md:max-w-2xl">
          {(album.releaseDate || album.label) && (
            <div className="text-xs leading-relaxed text-muted-foreground">
              {album.releaseDate && <p>{formatReleaseDate(album.releaseDate)}</p>}
              {album.label && <p>℗ {album.year} {album.label}</p>}
            </div>
          )}
          {album.genres.length > 0 && (
            <div className="flex flex-wrap gap-1.5">{album.genres.map(genre => <Badge key={genre} tone="outline">{genre}</Badge>)}</div>
          )}
          {album.description && <p className="text-pretty text-sm leading-relaxed text-muted-foreground">{album.description}</p>}
        </footer>

        {(versions.length > 0 || (more.length > 0 && artist) || similar) && (
          <div className="mt-10 flex flex-col gap-8">
            {versions.length > 0 && <AlbumRail title="Other versions" albums={versions} onPlayAlbum={onPlayAlbum} />}
            {more.length > 0 && artist && <AlbumRail title={`More by ${artist.name}`} href={`/artist/${artist.id}`} albums={more} onPlayAlbum={onPlayAlbum} />}
            {similar && <SimilarSongs mix={similar} albumId={album.id} />}
          </div>
        )}
      </div>
      {acquireFormat && (
        <AcquireFormatsDialog albumId={album.id} open={choosingFormat} onOpenChange={setChoosingFormat}
          requesting={acquire.isPending} onSelect={requestFormat} />
      )}
      {editingTags && <TagEditor key={album.id} albumId={album.id} onClose={() => setEditingTags(false)} />}
      {fixing && (
        <FixMatch
          albumId={album.id}
          onOpenChange={setFixing}
          onDone={result => { if (result.albumId && result.albumId !== album.id) void navigate(`/album/${result.albumId}`, { replace: true }) }}
        />
      )}
    </div>
  )
}

function formatFailure(label: string, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'not_available') return `${label} isn’t available for this album.`
    if (error.code === 'already_available') return `${label} is already on the server.`
  }
  return `Couldn’t fetch ${label}. ${errorMessage(error)}`
}

/**
 * Under an album's genre and year, as on iOS: the format of the version that plays, in plain words
 * like the facts above it (the pill is Now Playing's), why it does not all play, and how many songs
 * it has and how long they last, in small capitals.
 */
function AlbumDetails({ album, songs, note }: { album: AlbumDetail; songs: number; note: string | null }) {
  const format = albumFormat(album)
  return (
    <>
      {/* Read as its spoken name ("AAC, 320 kilobits per second"), not the abbreviations. */}
      {format && <p role="img" aria-label={format.accessibilityLabel} className="text-sm text-muted-foreground">{format.label}</p>}
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {/* The songs listed, as the iOS app counts them: `trackCount` can run ahead of the list while it fills in. */}
      {songs > 0 && <HeaderCaps>{songCountLabel(songs, { durationMs: album.durationMs })}</HeaderCaps>}
    </>
  )
}

function AlbumRail({ title, href, albums, onPlayAlbum }: { title: string; href?: string; albums: AlbumSummary[]; onPlayAlbum?: (album: AlbumSummary) => void }) {
  return (
    <Rail title={title} href={href}>
      {albums.map(other => (
        <RailItem key={other.id}><AlbumCard album={other} subtitle="year" onPlay={onPlayAlbum && (() => onPlayAlbum(other))} /></RailItem>
      ))}
    </Rail>
  )
}

/** True once the album has waited `TRACK_LIST_WAIT_MS` for its songs on this page. */
function useOverdue(awaiting: boolean, albumId: string): boolean {
  const [overdue, setOverdue] = useState<string | null>(null)
  useEffect(() => {
    if (!awaiting) return
    const timer = setTimeout(() => setOverdue(albumId), TRACK_LIST_WAIT_MS)
    return () => clearTimeout(timer)
  }, [awaiting, albumId])
  return awaiting && overdue === albumId
}
