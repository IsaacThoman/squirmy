import type { AlbumSummary, ArtistSummary } from '@squirmy/contracts'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useId, useState } from 'react'
import { Link } from 'react-router'
import { AlbumCard, ArtistCard } from '@/components/music/Cards'
import { Rail, RailItem } from '@/components/music/Rail'
import { SectionHeader } from '@/components/music/SectionHeader'
import { Button } from '@/components/ui/button'
import { useMediaQuery } from '@/lib/use-media-query'
import { useAlbumWants } from '@/player/use-track-actions'

export type BrowseLink = { name: string; href: string }

export type SearchBrowseProps = {
  /** Recent albums by the user's own artists that they do not have, newest first. */
  releases: AlbumSummary[]
  /** Each list of links is in order of interest: a shortened one keeps the first, by name. */
  genres: BrowseLink[]
  moods: BrowseLink[]
  decades: BrowseLink[]
  /** Artists like the ones the user plays, none in their library. */
  artists: ArtistSummary[]
  /** Everything but the artists, which wait for outside services, has answered. */
  settled: boolean
  onPlayAlbum: (album: AlbumSummary) => void
}

/** Names a list shows before "Show all", and on a phone. */
const LINK_LIMIT = 30
const PHONE_LINK_LIMIT = 12

/**
 * Ways into music without searching for it. Artists come last: they may arrive late, and
 * then nothing above them moves.
 */
export function SearchBrowse({ releases, genres, moods, decades, artists, onPlayAlbum }: SearchBrowseProps) {
  const wants = useAlbumWants()
  return (
    <>
      {releases.length > 0 && (
        <Rail title="New releases">
          {releases.map(album => <RailItem key={album.id}><AlbumCard album={album} subtitle="artist-date" onPlay={() => onPlayAlbum(album)} {...wants(album)} /></RailItem>)}
        </Rail>
      )}
      <Links title="Genres" links={genres} />
      <Links title="Moods" links={moods} href="/library?filter=mixes" />
      <Links title="Decades" links={decades} />
      {artists.length > 0 && (
        <Rail title="Artists not in your library">
          {artists.map(artist => <RailItem key={artist.id}><ArtistCard artist={artist} /></RailItem>)}
        </Rail>
      )}
    </>
  )
}

function Links({ title, links, href }: { title: string; links: BrowseLink[]; href?: string }) {
  const [all, setAll] = useState(false)
  const id = useId()
  const limit = useMediaQuery('(width < 640px)') ? PHONE_LINK_LIMIT : LINK_LIMIT
  const shown = (all ? [...links] : links.slice(0, limit)).sort((a, b) => a.name.localeCompare(b.name, 'en'))
  if (!links.length) return null
  return (
    <section aria-labelledby={id}>
      <SectionHeader
        id={id}
        title={title}
        href={href}
        // A list with a page of its own opens that instead.
        action={!href && links.length > limit && (
          <Button variant="ghost" size="sm" aria-expanded={all} className="text-xs text-muted-foreground" onClick={() => setAll(value => !value)}>
            {all ? <>Show fewer<ChevronUp /></> : <>Show all<ChevronDown /></>}
          </Button>
        )}
      />
      <ul aria-labelledby={id} className="-mx-2.5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
        {shown.map(link => (
          <li key={link.href} className="min-w-0">
            <Link to={link.href} dir="auto" className="flex h-9 items-center rounded-md px-2.5 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11">
              <span className="truncate">{link.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
