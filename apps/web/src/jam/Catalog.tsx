import { queryKeys } from '@squirmy/contracts/runtime'
import type { AlbumSummary, TrackSummary } from '@squirmy/contracts'
import { ChevronLeft } from 'lucide-react'
import { memo, useState, type ReactNode } from 'react'
import { useArtistReleases } from '@/api/queries'
import { useApi } from '@/api/services'
import { ScrollContainerContext } from '@/components/layout/scroll-context'
import { ArtistLinks } from '@/components/music/ArtistLinks'
import { Monogram } from '@/components/music/Cards'
import { Cover } from '@/components/music/Cover'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/feedback'
import { LoadError, QueryState } from '@/components/ui/query-state'
import { albumTypeLabel, artistSectionTitle } from '@/lib/catalog'
import { formatTotalDuration } from '@/lib/format'
import type { Destination, MusicActions } from './actions'
import { CollectionControls, LibraryDetail } from './Collections'
import { GuestHeart } from './GuestHeart'
import { Library } from './Library'
import { MusicSearch } from './MusicSearch'
import type { GuestContext } from './remote'
import { Result } from './Result'
import { useDetail } from './use-detail'

const loading = <Spinner className="mx-auto my-6" />

function Pending({ pending, late, retry }: { pending: boolean; late: boolean; retry: () => void }) {
  if (!pending) return null
  if (late) return <LoadError title="The rest of this page didn’t load" onRetry={retry} />
  return <p role="status" className="flex items-center justify-center gap-2 py-4 text-sm text-muted-foreground"><Spinner className="size-4" label={null} />Loading details…</p>
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-5">
      <div className="mb-2 flex items-center justify-between gap-2 px-2">
        <h3 className="text-base font-semibold tracking-tight">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function Albums({ albums, actions }: { albums: AlbumSummary[]; actions: MusicActions }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(8rem,42%),1fr))] gap-x-3 gap-y-4 px-2">
      {albums.map(album => (
        <button key={album.id} type="button" className="min-w-0 rounded-cover text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => actions.open({ kind: 'album', id: album.id })}>
          <Cover artwork={album.artwork} size={300} className="mb-1.5 w-full" />
          <span dir="auto" className="block truncate text-sm font-medium">{album.title}</span>
          <span className="block truncate text-xs text-muted-foreground">{album.year ?? albumTypeLabel(album.type)} · {album.artistCredit}</span>
        </button>
      ))}
    </div>
  )
}

type SongsProps = { tracks: TrackSummary[]; actions: MusicActions; context: GuestContext }

function Songs({ tracks, actions, context, list = tracks }: SongsProps & { list?: TrackSummary[] }) {
  return tracks.map((track, index) => <Result key={track.id + ':' + index} item={{ type: 'track', track }} list={list} actions={actions} context={context} />)
}

type PageProps = { id: string; actions: MusicActions }

function Album({ id, actions }: PageProps) {
  const api = useApi()
  const detail = useDetail(queryKeys.album(id), (wait, signal) => api.catalog.album(id, { wait }, { signal }), album => Boolean(album.detailPending))
  return (
    <QueryState query={detail.query} loading={loading} errorTitle="Couldn’t load this album">
      {album => {
        const tracks = album.discs.flatMap(disc => disc.tracks)
        const context: GuestContext = { type: 'album', id, title: album.title }
        return (
          <>
            <div className="flex items-center gap-4 px-2">
              <Cover artwork={album.artwork} size={300} className="w-[31%] max-w-36 rounded-cover-lg shadow-lg" />
              <div className="min-w-0 flex-1">
                <h2 dir="auto" className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{album.title}</h2>
                <p className="text-sm font-medium text-muted-foreground [overflow-wrap:anywhere]"><ArtistLinks credit={album} openArtist={id => actions.open({ kind: 'artist', id })} /></p>
                <p className="mt-1 text-xs text-muted-foreground">{[albumTypeLabel(album.type), album.year, album.durationMs ? formatTotalDuration(album.durationMs) : null].filter(Boolean).join(' · ')}</p>
              </div>
              <GuestHeart library={actions.library} type="album" item={album} />
            </div>
            <CollectionControls actions={actions} tracks={tracks} context={context} />
            {album.discs.map(disc => (
              <div key={disc.disc}>
                {album.discs.length > 1 && <h3 className="my-2 px-2 text-sm font-semibold">{disc.title || 'Disc ' + disc.disc}</h3>}
                <Songs tracks={disc.tracks} list={tracks} context={context} actions={actions} />
              </div>
            ))}
            {!tracks.length && !detail.pending && <p className="my-6 text-center text-sm text-muted-foreground">No songs available.</p>}
            <Pending {...detail} />
            {album.versions.length > 0 && <Section title="Other versions"><Albums albums={album.versions} actions={actions} /></Section>}
            {album.moreBy && <Section title={'More by ' + album.moreBy.artist.name}><Albums albums={album.moreBy.albums} actions={actions} /></Section>}
          </>
        )
      }}
    </QueryState>
  )
}

function Artist({ id, actions }: PageProps) {
  const api = useApi()
  const detail = useDetail(queryKeys.artist(id), (wait, signal) => api.catalog.artist(id, { wait }, { signal }), artist => Boolean(artist.detailPending))
  return (
    <QueryState query={detail.query} loading={loading} errorTitle="Couldn’t load this artist">
      {artist => {
        const context: GuestContext = { type: 'artist', id, title: artist.name }
        return (
          <>
            <div className="flex items-center gap-4 px-2">
              {artist.image
                ? <Cover artwork={artist.image} round size={300} className="size-24 shadow-lg" />
                : <Monogram name={artist.name} className="size-24 shrink-0" />}
              <div className="min-w-0 flex-1">
                <h2 dir="auto" className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">{artist.name}</h2>
                <p className="truncate text-sm text-muted-foreground">{artist.disambiguation || artist.genres.slice(0, 3).join(' · ') || 'Artist'}</p>
              </div>
              <GuestHeart library={actions.library} type="artist" item={artist} />
            </div>
            {artist.topTracks.length > 0 && (
              <Section title="Top songs">
                <CollectionControls actions={actions} tracks={artist.topTracks} context={context} />
                <Songs tracks={artist.topTracks} actions={actions} context={context} />
              </Section>
            )}
            {artist.sections.map(section => (
              <Section key={section.key} title={artistSectionTitle(section.key)} action={section.total > section.items.length && (
                <Button variant="link" onClick={() => actions.open({ kind: 'releases', id, section: section.key, name: artist.name })}>See all</Button>
              )}>
                <Albums albums={section.items} actions={actions} />
              </Section>
            ))}
            <Pending {...detail} />
            {!detail.pending && !artist.sections.length && !artist.topTracks.length && <p className="my-6 text-center text-sm text-muted-foreground">No music available.</p>}
            {Boolean(artist.composedOrProduced?.length) && <Section title="Composed or produced by"><Songs tracks={artist.composedOrProduced!} actions={actions} context={context} /></Section>}
            {artist.similar.length > 0 && <Section title="Similar artists">{artist.similar.map(similar => <Result key={similar.id} item={{ type: 'artist', artist: similar }} context={context} actions={actions} />)}</Section>}
          </>
        )
      }}
    </QueryState>
  )
}

function Releases({ page, actions }: { page: Extract<Destination, { kind: 'releases' }>; actions: MusicActions }) {
  const query = useArtistReleases(page.id, page.section)
  return (
    <>
      <h2 className="mb-4 px-2 text-xl font-semibold">{page.name} · {artistSectionTitle(page.section)}</h2>
      <QueryState query={query} loading={loading} errorTitle="Couldn’t load these releases">
        {data => (
          <>
            <Albums albums={data.pages.flatMap(page => page.items)} actions={actions} />
            {query.isFetchNextPageError
              ? <LoadError title="More releases didn’t load" onRetry={() => void query.fetchNextPage()} />
              : query.hasNextPage && <Button className="mx-auto my-4 flex" pending={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>Show more</Button>}
          </>
        )}
      </QueryState>
    </>
  )
}

type CatalogProps = { actions: MusicActions; page: Destination | null; tab: 'now' | 'queue' | 'library' | 'search'; back: () => void }

// Playback clock, volume and queue updates can be frequent. Catalog rows subscribe
// directly to their own playback state, so a long search needn't redraw on each tap.
export const Catalog = memo(function Catalog({ actions, page, tab, back }: CatalogProps) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const search = tab === 'search' && !page
  const library = tab === 'library' && !page
  return (
    <div className="flex h-full flex-col">
      <div hidden={!search} className="min-h-0 flex-1"><MusicSearch actions={actions} shown={search} /></div>
      {actions.library && (
        <div hidden={!library} className="min-h-0 flex-1">
          <Library actions={actions} library={actions.library} shown={library} />
        </div>
      )}
      {page && (
        <>
          <Button variant="ghost" size="sm" className="mb-2 ml-2 self-start" onClick={back}><ChevronLeft />Back</Button>
          <section ref={setScroller} key={page.kind === 'liked' ? page.kind : page.kind + page.id} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-6">
            <ScrollContainerContext value={scroller}>
              {page.kind === 'artist' ? <Artist id={page.id} actions={actions} />
                : page.kind === 'album' ? <Album id={page.id} actions={actions} />
                  : page.kind === 'releases' ? <Releases page={page} actions={actions} />
                    : actions.library && <LibraryDetail page={page} actions={actions} library={actions.library} back={back} />}
            </ScrollContainerContext>
          </section>
        </>
      )}
    </div>
  )
})
