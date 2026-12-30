import { homeSectionTitled } from '@squirmy/client-core'
import type { AlbumSummary, HomeItem, HomeSection, MixSummary, PlaylistSummary } from '@squirmy/contracts'
import { ChevronDown, ChevronUp, FolderPlus, Search } from 'lucide-react'
import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router'
import { BrowseHeader, Page } from '@/components/layout/Page'
import { AlbumCard, ArtistCard, LikedCard, MixCard, PlaylistCard, type CardMenu } from '@/components/music/Cards'
import { Rail, RailItem } from '@/components/music/Rail'
import { SectionHeader } from '@/components/music/SectionHeader'
import { TrackList } from '@/components/music/TrackList'
import { appendMenuEntries, type AnchoredMenuState } from '@/components/music/TrackRowMenu'
import { RailSkeleton } from '@/components/music/Skeletons'
import { Button } from '@/components/ui/button'
import { ProgressBar } from '@/components/ui/feedback'
import { AnchoredMenu, type MenuEntry } from '@/components/ui/menu'
import { plural } from '@/lib/format'
import { usePlayerControls } from '@/player/player-context'
import { useMixMenu } from '@/player/use-mix-menu'
import { useTrackActions } from '@/player/use-track-actions'

export type ScanProgress = { processed: number; total: number }

type HomeViewProps = {
  /** Undefined while loading. */
  sections: HomeSection[] | undefined
  /** Nothing played, added or liked yet: no section has anything in it. */
  empty: boolean
  /** Admins are pointed at the library settings; members are told to ask one. */
  canAddMusic: boolean
  /** The server fetches music for this user, so a search is where to start. */
  canFindMusic?: boolean
  /** Files probed so far while a scan runs. */
  scan: ScanProgress | null
  onPlayAlbum: (album: AlbumSummary) => void
  onPlayPlaylist: (playlist: PlaylistSummary) => void
  onPlayMix: (mix: MixSummary) => void
  onPlayLiked: () => void
}

type ItemHandlers = Pick<HomeViewProps, 'onPlayAlbum' | 'onPlayPlaylist' | 'onPlayMix' | 'onPlayLiked'>

/** Four rows on a phone, two at a desk, as many more as the user asks to see. */
const RECENT_LIMIT = 8

/**
 * Home sections, in the order the server sends them, each drawn by its kind alone. A kind this
 * app does not know (from a newer server) is left out.
 */
export function HomeView({ sections, empty, canAddMusic, canFindMusic = false, scan, ...handlers }: HomeViewProps) {
  const { onPlayAlbum, onPlayPlaylist } = handlers
  // Back should return to the same grid, even when the opened card was past the first eight.
  const [params, setParams] = useSearchParams()
  const expanded = params.get('recents') === 'all'
  const toggleRecents = () => {
    const next = new URLSearchParams(params)
    if (expanded) next.delete('recents')
    else next.set('recents', 'all')
    setParams(next, { replace: true })
  }
  const recent = sections?.find(section => section.kind === 'items' && !homeSectionTitled(section))
  return (
    <>
      <BrowseHeader title="Listen now" tabTitle="Home">
        {recent?.kind === 'items' && recent.items.length > RECENT_LIMIT && (
          <Button variant="ghost" size="sm" aria-expanded={expanded} aria-controls="recent-items" className="-mr-2 text-xs text-muted-foreground" onClick={toggleRecents}>
            {expanded ? <>Show fewer<ChevronUp /></> : <>All recents<ChevronDown /></>}
          </Button>
        )}
      </BrowseHeader>
      <Page className="@container/home flex flex-col gap-7 pt-3 md:gap-8 md:pt-5 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:tracking-tight">
        {!sections && (
          <div role="status" aria-label="Loading" className="flex flex-col gap-8">
            <RailSkeleton />
            <RailSkeleton />
          </div>
        )}
        {sections && empty && <EmptyLibrary canAddMusic={canAddMusic} canFindMusic={canFindMusic} scan={scan} />}
        {sections?.map(section => {
          switch (section.kind) {
            case 'albums':
              if (!section.albums.length) return null
              return (
                // What was added is the server's music, all of it on its page; played albums have no page of their own.
                <Rail key={section.id} title={section.title} href={section.id === 'recently-added' ? '/collection' : undefined}>
                  {section.albums.map(album => <RailItem key={album.id}><AlbumCard album={album} onPlay={() => onPlayAlbum(album)} /></RailItem>)}
                </Rail>
              )
            case 'artists':
              // Your top artists and Similar to (an artist) are the whole list; no page holds more.
              return (
                <Rail key={section.id} title={section.title}>
                  {section.artists.map(artist => <RailItem key={artist.id}><ArtistCard artist={artist} /></RailItem>)}
                </Rail>
              )
            case 'items':
              if (!section.items.length) return null
              if (!homeSectionTitled(section)) {
                return (
                  <section key={section.id} id="recent-items" aria-label={section.title}>
                    <h2 className="sr-only">{section.title}</h2>
                    <div className="grid grid-cols-2 gap-2 @min-[48rem]/home:grid-cols-4 @min-[48rem]/home:gap-3">
                      {section.items.slice(0, expanded ? undefined : RECENT_LIMIT).map(item => <ItemCard key={itemKey(item)} item={item} compact {...handlers} />)}
                    </div>
                  </section>
                )
              }
              return (
                <Rail key={section.id} title={section.title} href={section.id === 'made-for-you' || section.id === 'your-mixes' ? '/library?filter=mixes' : undefined}>
                  {section.items.map(item => <RailItem key={itemKey(item)}><ItemCard item={item} {...handlers} /></RailItem>)}
                </Rail>
              )
            case 'playlists':
              return (
                <Rail key={section.id} title={section.title} href="/library?filter=playlists">
                  {section.playlists.map(playlist => <RailItem key={playlist.id}><PlaylistCard playlist={playlist} onPlay={() => onPlayPlaylist(playlist)} /></RailItem>)}
                </Rail>
              )
            case 'tracks':
              return <TrackSection key={section.id} section={section} />
            default:
              return null
          }
        })}
      </Page>
    </>
  )
}

function itemKey(item: HomeItem): string {
  switch (item.kind) {
    case 'album': return `album:${item.album.id}`
    case 'artist': return `artist:${item.artist.id}`
    case 'playlist': return `playlist:${item.playlist.id}`
    case 'liked': return 'liked'
    case 'mix': return `mix:${item.mix.id}`
  }
}

/** One card of a rail of several kinds (Jump back in, Made for you): each kind's own card. */
function ItemCard({ item, compact, onPlayAlbum, onPlayPlaylist, onPlayMix, onPlayLiked }: { item: HomeItem; compact?: boolean } & ItemHandlers) {
  switch (item.kind) {
    case 'album': return <AlbumCard compact={compact} album={item.album} onPlay={() => onPlayAlbum(item.album)} />
    case 'artist': return <ArtistCard compact={compact} artist={item.artist} />
    case 'playlist': return <PlaylistCard compact={compact} playlist={item.playlist} onPlay={() => onPlayPlaylist(item.playlist)} />
    case 'liked': return <LikedCard compact={compact} onPlay={onPlayLiked} />
    case 'mix': return <HomeMixCard compact={compact} mix={item.mix} onPlay={() => onPlayMix(item.mix)} />
    default: return null
  }
}

function HomeMixAnchoredMenu({ mix, append, menuProps }: { mix: MixSummary; append: MenuEntry[]; menuProps: AnchoredMenuState }) {
  const menu = useMixMenu(mix)
  const entries = 'entries' in menu ? menu.entries : []
  return <AnchoredMenu {...menuProps} entries={appendMenuEntries(entries, append)} />
}

function HomeMixCard({ mix, onPlay, compact }: { compact?: boolean; mix: MixSummary; onPlay: () => void }) {
  const menu: CardMenu = {
    render: (menuProps, append) => <HomeMixAnchoredMenu mix={mix} append={append} menuProps={menuProps} />,
  }
  return <MixCard compact={compact} mix={mix} onPlay={onPlay} menu={menu} />
}

/** Songs a Home song row shows before See all, as on the phone. */
const HOME_SONG_LIMIT = 5

/** Where a Home song row's See all leads: the page of all its songs, `/home/:section`. */
const homeSongsHref = (sectionId: string) => `/home/${encodeURIComponent(sectionId)}`

/**
 * A song row (Rediscover, Most played): its first few songs, with the rest a See all away. A row
 * plays the whole list from that song, under the row's name, as its page does.
 */
function TrackSection({ section }: { section: Extract<HomeSection, { kind: 'tracks' }> }) {
  const { id, title, tracks, mix } = section
  const controls = usePlayerControls()
  const context = useMemo(() => (mix ? { type: 'mix' as const, id: mix.id, title: mix.name } : { type: 'other' as const, id, title }), [id, mix, title])
  const shown = useMemo(() => tracks.slice(0, HOME_SONG_LIMIT), [tracks])
  const actions = useTrackActions(shown, context, {
    onPlay: index => controls.playTracks(tracks, index, context),
    onContinue: index => controls.continueFrom(tracks, index, context),
  })
  return (
    <section aria-label={title}>
      <SectionHeader title={title} href={tracks.length > HOME_SONG_LIMIT || Boolean(mix) ? homeSongsHref(id) : undefined} />
      <div className="-mx-2"><TrackList label={title} tracks={shown} variant="compact" header={false} {...actions} /></div>
    </section>
  )
}

/**
 * Nothing to show yet: what is happening, and where music comes from. Where the server fetches
 * music for the user, that is a search away; otherwise it comes from a music folder.
 */
function EmptyLibrary({ canAddMusic, canFindMusic, scan }: { canAddMusic: boolean; canFindMusic: boolean; scan: ScanProgress | null }) {
  const scanning = scan && scan.total > 0
  return (
    <section aria-label="Your library" className="flex flex-col items-center rounded-xl border bg-card px-6 py-12 text-center md:py-16">
      <FolderPlus aria-hidden className="mb-3 size-8 text-muted-foreground" strokeWidth={1.5} />
      <h2 className="text-balance text-lg font-semibold">
        {scanning ? 'Your music is on its way' : canFindMusic ? 'Start listening' : 'Nothing in your library yet'}
      </h2>
      <p className="mt-1 max-w-md text-pretty text-sm text-muted-foreground">
        {scanning
          ? `Scanning: ${plural(scan.processed, 'file')} of ${scan.total.toLocaleString()} read. Albums appear here as soon as they are ready.`
          : canFindMusic
            ? 'Search for any artist, album or song and play it. What you play and add to your library shows up here.'
            : canAddMusic
              ? 'Point Squirmy at the folder that holds your music. Albums show up here as they are scanned, and play while they are identified.'
              : 'An admin of this server adds the music folders. Albums show up here as soon as one is scanned.'}
      </p>
      {!scanning && (canFindMusic || canAddMusic) && (
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {canFindMusic && <Button asChild variant="primary"><Link to="/search"><Search />Find music</Link></Button>}
          {canAddMusic && <Button asChild variant={canFindMusic ? 'outline' : 'primary'}><Link to="/admin/library"><FolderPlus />Add a music folder</Link></Button>}
        </div>
      )}
      {scanning && <ProgressBar value={Math.min(1, scan.processed / scan.total)} label="Scanning your music" className="mt-5 w-full max-w-xs" />}
    </section>
  )
}
