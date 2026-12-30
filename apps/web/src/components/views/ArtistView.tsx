import { artistSongEmpty, artistSongKinds, artistSongTitles, type ArtistSongKind } from '@squirmy/client-core'
import type { AlbumSummary, ArtistDetail, ArtistSectionKey, ArtistSummary } from '@squirmy/contracts'
import { AudioWaveform, Ban, ChevronDown, ChevronLeft, Disc3, ExternalLink } from 'lucide-react'
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useIsExternal } from '@/auth/external'
import { useArtistSongs, type MoreFailure } from '@/api/queries'
import { Page, PageHeader } from '@/components/layout/Page'
import { AlbumCard, ArtistCard, Monogram } from '@/components/music/Cards'
import { CollectionHeader, CollectionMenu, PlayActions, PlayButtons } from '@/components/music/CollectionHeader'
import { Cover } from '@/components/music/Cover'
import { Rail, RailItem } from '@/components/music/Rail'
import { SectionHeader } from '@/components/music/SectionHeader'
import { GridSkeleton } from '@/components/music/Skeletons'
import { TrackList } from '@/components/music/TrackList'
import { useArtworkTint } from '@/components/music/use-artwork-pixels'
import { VirtualGrid } from '@/components/music/VirtualGrid'
import { Button } from '@/components/ui/button'
import { Badge, EmptyState, Spinner } from '@/components/ui/feedback'
import { DropdownMenu } from '@/components/ui/menu'
import { LoadError } from '@/components/ui/query-state'
import { ARTIST_BLOCKED_LABEL, artistAvailabilityNote, artistReleaseCounts, artistReleasesPath, artistSectionTitle, canFetch, isArtistBlocked, isPlayable } from '@/lib/catalog'
import { plural } from '@/lib/format'
import { useEventCallback } from '@/lib/use-event-callback'
import { cn } from '@/lib/utils'
import { useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'
import { useAlbumWants, useTrackActions } from '@/player/use-track-actions'

/** Prominent notice shown at the top of a blocked artist's profile and release pages. */
function BlockedArtistBanner({ name, onUnblock }: { name: string; onUnblock: () => Promise<void> }) {
  const [pending, setPending] = useState(false)
  const unblock = async () => {
    setPending(true)
    try {
      await onUnblock()
    } finally {
      setPending(false)
    }
  }
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-muted/60 px-4 py-3.5 sm:px-5">
      <div className="flex min-w-0 items-start gap-3">
        <Ban aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">You’ve blocked this artist</p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Songs by {name} won’t play and will be skipped in queues, mixes, and autoplay.
          </p>
        </div>
      </div>
      <Button variant="outline" size="sm" pending={pending} onClick={() => void unblock()} className="shrink-0">
        Unblock artist
      </Button>
    </div>
  )
}

export function ArtistView({ artist, onPlayAlbum }: { artist: ArtistDetail; onPlayAlbum: (album: AlbumSummary) => void }) {
  const library = useLibrary()
  const viewer = useViewer()
  const navigate = useNavigate()
  const blocked = Boolean(artist.blocked) || isArtistBlocked(artist.id, viewer)
  const context = { type: 'artist' as const, id: artist.id, title: artist.name }
  const external = useIsExternal()
  const [params, setParams] = useSearchParams()
  const kind = external ? 'top' : artistSongKinds.find(value => value === params.get('songs')) ?? 'top'
  const choose = (value: ArtistSongKind) => {
    const next = new URLSearchParams(params)
    if (value === 'top') next.delete('songs')
    else next.set('songs', value)
    setParams(next, { replace: true, preventScrollReset: true })
  }
  const personal = useArtistSongs(artist.id, kind, kind !== 'top')
  const songs = kind === 'top' ? artist.topTracks : personal.data?.tracks
  const title = artistSongTitles[kind]
  const controls = usePlayerControls()
  // As on iOS, Android and the TV: the artist plays the songs listed on their page, all of them and not just the first five.
  const songsPlay = !blocked && Boolean(songs?.some(track => isPlayable(track, viewer)))
  const actions = useTrackActions(songs ?? [], context)
  const contributions = artist.composedOrProduced ?? []
  const creditActions = useTrackActions(contributions, context)
  const wants = useAlbumWants()
  // A requester plays everything here, so only someone who may not fetch music is told how much plays.
  const { total } = artistReleaseCounts(artist)
  const note = artistAvailabilityNote(artist, viewer)
  const { sections } = artist
  const hasTop = artist.topTracks.length > 0
  const hasAbout = Boolean(artist.bio) || artist.genres.length > 0
  const playable = !blocked && (artist.topTracks.some(track => isPlayable(track, viewer)) || artist.ownedReleaseCount > 0 || (canFetch(viewer) && total > 0))
  const toggleBlocked = () => library.setArtistBlocked({ id: artist.id, name: artist.name }, !blocked)

  return (
    <div>
      <ArtistHeader
        artist={artist}
        blocked={blocked}
        line={note ?? plural(total, 'release')}
        playback={songsPlay && songs && (
          <PlayButtons
            context={context}
            within={kind === 'top' ? undefined : songs}
            onPlay={shuffle => controls.playTracks(songs, 0, context, { collection: true, shuffle })}
          />
        )}
        actions={(
          <PlayActions
            id={artist.id}
            liked={artist.liked}
            onLike={() => library.setSaved({ type: 'artist', id: artist.id, title: artist.name }, !artist.liked)}
          >
            <CollectionMenu
              entries={[
                {
                  label: 'Similar songs',
                  icon: <AudioWaveform />,
                  disabled: !playable,
                  onSelect: () => navigate(`/similar/artist/${artist.id}`),
                },
                ...(library.canBlock ? [{
                  label: blocked ? 'Unblock artist' : 'Block artist',
                  icon: <Ban />,
                  onSelect: toggleBlocked,
                  done: blocked ? 'Artist unblocked' : 'Artist blocked',
                }] : []),
              ]}
            />
          </PlayActions>
        )}
      />

      {/* As in the iOS app: the songs, then the releases, and what is written about the artist last. */}
      <div className="@container flex flex-col gap-10 px-(--gutter) pb-10">
        {blocked && <BlockedArtistBanner name={artist.name} onUnblock={() => library.setArtistBlocked({ id: artist.id, name: artist.name }, false)} />}

        {(hasTop || kind !== 'top') && (
          <section aria-label={title}>
            <SectionHeader
              title={external ? title : (
                <DropdownMenu
                  align="start"
                  trigger={(
                    <button type="button" className="inline-flex items-center gap-1 rounded-md outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">
                      {title}<ChevronDown aria-hidden className="size-4 text-muted-foreground" />
                    </button>
                  )}
                  entries={artistSongKinds.map(value => ({ label: artistSongTitles[value], checked: value === kind, onSelect: () => choose(value) }))}
                />
              )}
              href={songs ? `/artist/${artist.id}/songs/${kind}` : undefined}
            />
            {songs === undefined
              ? personal.error
                ? <LoadError title="These songs didn’t load" error={personal.error} retrying={personal.isFetching} onRetry={() => void personal.refetch()} />
                : <Spinner label="Loading songs" />
              : songs.length
                ? <div className="-mx-2"><TrackList key={kind} label={title} tracks={songs.slice(0, 5)} variant="compact" header={false} forceUnavailable={blocked ? ARTIST_BLOCKED_LABEL : undefined} {...actions} /></div>
                : <p role="status" className="text-sm text-muted-foreground">{artistSongEmpty[kind]}</p>}
          </section>
        )}

        {contributions.length > 0 && (
          <section>
            <SectionHeader title="Composed / Produced" />
            <div className="-mx-2"><TrackList label="Composed / Produced" tracks={contributions} variant="compact" header={false} forceUnavailable={blocked ? ARTIST_BLOCKED_LABEL : undefined} {...creditActions} /></div>
          </section>
        )}

        {/* The rest of a large discography comes in after the page opens; the page refreshes as it does. */}
        {artist.detailPending && (
          <p role="status" className="-mb-6 flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner label={null} className="size-4" />Loading discography…
          </p>
        )}

        {/* One row per section, newest first; "See all" pages the rest of a section on its own page. */}
        {sections.map(section => (
          <Rail
            key={section.key}
            title={artistSectionTitle(section.key, section.title)}
            href={section.total > section.items.length ? artistReleasesPath(artist.id, section.key) : undefined}
          >
            {section.items.map(album => (
              <RailItem key={album.id}>
                <AlbumCard
                  album={album}
                  // A record of someone else's says whose it is.
                  subtitle={section.key === 'appears_on' ? 'artist-year' : 'year'}
                  onPlay={blocked ? undefined : () => onPlayAlbum(album)}
                  forceDimmed={blocked ? ARTIST_BLOCKED_LABEL : undefined}
                  {...wants(album)}
                />
              </RailItem>
            ))}
          </Rail>
        ))}

        {artist.similar.length > 0 && (
          <Rail title="Similar artists">
            {artist.similar.map(similar => <RailItem key={similar.id}><ArtistCard artist={similar} /></RailItem>)}
          </Rail>
        )}

        {hasAbout && <ArtistAbout artist={artist} />}
      </div>
    </div>
  )
}

/**
 * The biography, three lines of it until More shows the rest (as the iOS app does), its source and
 * the artist's genres.
 */
function ArtistAbout({ artist }: { artist: ArtistDetail }) {
  const bio = useRef<HTMLParagraphElement>(null)
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  // Whether three lines cut the biography short: only then is there more to show.
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const element = bio.current
    if (!element || expanded) return
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [artist.bio, expanded])
  return (
    <section className="max-w-2xl">
      <SectionHeader title="About" />
      {artist.bio && <p id={id} ref={bio} className={cn('text-pretty text-sm leading-relaxed text-muted-foreground', !expanded && 'line-clamp-3')}>{artist.bio}</p>}
      {((artist.bio && (cut || expanded)) || artist.bioUrl) && (
        <div className="mt-2 flex items-center gap-4">
          {artist.bio && (cut || expanded) && (
            <Button variant="link" size="sm" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>{expanded ? 'Less' : 'More'}</Button>
          )}
          {artist.bioUrl && (
            <a href={artist.bioUrl} target="_blank" rel="noreferrer" className="touch-target relative inline-flex items-center gap-1 rounded-sm text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
              Read more<ExternalLink className="size-3.5" />
            </a>
          )}
        </div>
      )}
      {artist.genres.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-1.5">{artist.genres.map(genre => <Badge key={genre} tone="outline">{genre}</Badge>)}</div>
      )}
    </section>
  )
}

/**
 * The top of an artist page. `line` says how much of them is in the library; a preview drawn from a
 * summary leaves it out. The disambiguation leads the line, so two artists of one name can be told apart.
 */
export function ArtistHeader({ artist, blocked = false, line, playback, actions }: { artist: ArtistSummary & { disambiguation?: string | null }; blocked?: boolean; line?: string; playback?: ReactNode; actions?: ReactNode }) {
  const tint = useArtworkTint(artist.image)
  return (
    <CollectionHeader
      kind={blocked ? 'Artist · Blocked' : artist.inLibrary ? 'Artist · In your library' : 'Artist'}
      title={artist.name}
      tint={tint}
      art={artist.image ? <Cover artwork={artist.image} round dimmed={blocked} size={300} alt={artist.name} /> : <Monogram name={artist.name} className={cn('text-6xl', blocked && 'opacity-55')} />}
      meta={[artist.disambiguation, line]}
      playback={playback}
      actions={actions}
    />
  )
}

type ArtistReleasesViewProps = {
  /** Undefined until the artist has loaded; the page then says only which section it is. */
  artist: ArtistSummary | undefined
  artistId: string
  section: ArtistSectionKey
  /** How many releases the section has, when the artist page said. */
  total?: number
  /** Undefined while the first page loads. */
  albums: AlbumSummary[] | undefined
  onEndReached: () => void
  /** The next page failed: the grid stops there and offers to try again. */
  moreFailure?: MoreFailure
  onPlayAlbum: (album: AlbumSummary) => void
}

const albumKey = (album: AlbumSummary) => album.id

/** Every release of one section of an artist page, a page at a time as it scrolls. */
export function ArtistReleasesView({ artist, artistId, section, total, albums, onEndReached, moreFailure, onPlayAlbum }: ArtistReleasesViewProps) {
  const library = useLibrary()
  const viewer = useViewer()
  const wants = useAlbumWants()
  const blocked = Boolean(artist?.blocked) || isArtistBlocked(artistId, viewer)
  const title = artistSectionTitle(section)
  const playAlbum = useEventCallback(onPlayAlbum)
  const renderAlbum = useCallback((album: AlbumSummary) => (
    <AlbumCard
      album={album}
      subtitle={section === 'appears_on' ? 'artist-year' : 'year'}
      onPlay={blocked ? undefined : () => playAlbum(album)}
      forceDimmed={blocked ? ARTIST_BLOCKED_LABEL : undefined}
      {...wants(album)}
    />
  ), [section, blocked, playAlbum, wants])
  return (
    <>
      <PageHeader title={artist ? `${artist.name} · ${title}` : title}>
        {total !== undefined && <span className="shrink-0 text-xs tabular text-muted-foreground">{plural(total, 'release')}</span>}
      </PageHeader>
      <Page className="flex flex-col gap-4">
        <Link
          to={`/artist/${artistId}`}
          className="-ml-1 inline-flex items-center gap-1 self-start rounded-md pr-1.5 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="size-4" />{artist?.name ?? 'Artist'}
        </Link>
        {blocked && <BlockedArtistBanner name={artist?.name ?? 'this artist'} onUnblock={() => library.setArtistBlocked({ id: artistId, name: artist?.name ?? 'this artist' }, false)} />}
        {!albums
          ? <GridSkeleton />
          : albums.length
            ? (
              <VirtualGrid
                label={title}
                items={albums}
                getKey={albumKey}
                onEndReached={onEndReached}
                renderItem={renderAlbum}
              />
            )
            : <EmptyState icon={<Disc3 />} title="Nothing here yet" />}
        {moreFailure && Boolean(albums?.length) && <LoadError title="More releases didn’t load" {...moreFailure} />}
      </Page>
    </>
  )
}
