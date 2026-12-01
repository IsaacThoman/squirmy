import type { AlbumSummary } from '@squirmy/contracts'
import { ChevronLeft, Disc3 } from 'lucide-react'
import { Link } from 'react-router'
import { Page, PageHeader } from '@/components/layout/Page'
import { AlbumCard, CardGrid } from '@/components/music/Cards'
import { Rail, RailItem } from '@/components/music/Rail'
import { SectionHeader } from '@/components/music/SectionHeader'
import { GridSkeleton, RailSkeleton } from '@/components/music/Skeletons'
import { EmptyState } from '@/components/ui/feedback'
import { LoadError } from '@/components/ui/query-state'
import { useAlbumWants } from '@/player/use-track-actions'

type GenreViewProps = {
  genre: string
  /** Albums of the genre recommended for the user; undefined while they load. A failure leaves the row out. */
  recommended: AlbumSummary[] | undefined
  /** The first page of the user's own albums of the genre; undefined while it loads. */
  albums: AlbumSummary[] | undefined
  /** More of the user's albums than the page shows: "See all" opens them in the Library. */
  more: boolean
  /** The user's albums did not load. */
  albumsFailure?: { error: unknown; onRetry: () => void; retrying?: boolean }
  onPlayAlbum: (album: AlbumSummary) => void
}

/**
 * A genre from Search's tiles (`/search/genre/:genre`), as on iOS: albums of it recommended
 * for the user, then the user's own albums of it.
 */
export function GenreView({ genre, recommended, albums, more, albumsFailure, onPlayAlbum }: GenreViewProps) {
  const wants = useAlbumWants()
  const libraryHref = `/library?${new URLSearchParams({ filter: 'albums', genre })}`
  const nothing = recommended?.length === 0 && albums?.length === 0
  return (
    <>
      <PageHeader title={genre} />
      <Page className="flex flex-col gap-8">
        <Link
          to="/search"
          className="-mb-4 -ml-1 inline-flex items-center gap-1 self-start rounded-md pr-1.5 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="size-4" />Search
        </Link>
        {/* The header's title is for screen readers alone; this one is seen, as a collection page's is. */}
        <p aria-hidden dir="auto" className="-mt-4 text-balance text-3xl font-semibold tracking-tight lg:text-4xl">{genre}</p>
        {recommended === undefined
          ? <RailSkeleton />
          : recommended.length > 0 && (
            <Rail title="Recommended">
              {recommended.map(album => <RailItem key={album.id}><AlbumCard album={album} onPlay={() => onPlayAlbum(album)} {...wants(album)} /></RailItem>)}
            </Rail>
          )}
        {albumsFailure
          ? <LoadError title="Your albums didn’t load" {...albumsFailure} />
          : albums === undefined
            ? <GridSkeleton count={6} />
            : albums.length > 0 && (
              <section aria-label="In your library">
                <SectionHeader title="In your library" href={more ? libraryHref : undefined} />
                <CardGrid>{albums.map(album => <AlbumCard key={album.id} album={album} onPlay={() => onPlayAlbum(album)} {...wants(album)} />)}</CardGrid>
              </section>
            )}
        {nothing && <EmptyState icon={<Disc3 />} title="No albums yet" description={`Albums tagged ${genre} show up here.`} />}
      </Page>
    </>
  )
}
