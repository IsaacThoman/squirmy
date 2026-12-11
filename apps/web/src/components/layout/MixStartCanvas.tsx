import { MIX_TEMPLATES, templateCaption, type MixTemplate } from '@squirmy/client-core'
import type { ArtistSummary, Artwork, HomeResponse } from '@squirmy/contracts'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Check, Plus, Search, X } from 'lucide-react'
import { useId, useMemo, useState, type ReactNode } from 'react'
import { homeQuery, itemsOf, libraryListQuery } from '@/api/queries'
import { useApi } from '@/api/services'
import { MadeCover } from '@/components/music/CollectionArt'
import { Cover } from '@/components/music/Cover'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { useDebounced } from '@/lib/use-debounced'
import { cn } from '@/lib/utils'
import { seedDetail, useSeedSearch, type SeedPick } from './mix-seeds'

/** How many of the user's artists the start offers as bubbles. */
const SPARK_COUNT = 10

/** The artists and covers Home already holds, in its order, each once. */
function homeMusic(home: HomeResponse | undefined) {
  const artists = new Map<string, ArtistSummary>()
  const covers = new Map<string, Artwork>()
  const cover = (artwork: Artwork | null | undefined) => { if (artwork && !covers.has(artwork.id)) covers.set(artwork.id, artwork) }
  for (const section of home?.sections ?? []) {
    if (section.kind === 'artists') for (const artist of section.artists) artists.set(artist.id, artist)
    else if (section.kind === 'albums') for (const album of section.albums) cover(album.artwork)
    else if (section.kind === 'tracks') for (const track of section.tracks) cover(track.album?.artwork)
    else if (section.kind === 'items') {
      for (const item of section.items) {
        if (item.kind === 'artist') artists.set(item.artist.id, item.artist)
        else if (item.kind === 'album') cover(item.album.artwork)
      }
    }
  }
  return { artists: [...artists.values()], covers: [...covers.values()] }
}

/** The user's artists, from Home, or from the library's list of artists while Home has none. */
function useSparkArtists() {
  const api = useApi()
  const home = useQuery({ ...homeQuery(api), staleTime: 5 * 60_000 })
  const music = useMemo(() => homeMusic(home.data), [home.data])
  const fallback = home.isFetched && !music.artists.length
  const library = useInfiniteQuery({ ...libraryListQuery(api, 'artists', { sort: 'played' }), enabled: fallback, staleTime: 5 * 60_000 })
  const artists = music.artists.length ? music.artists : fallback ? itemsOf(library.data) : []
  return { artists: artists.slice(0, SPARK_COUNT), covers: music.covers }
}

/** Up to three covers for a blueprint, a different few for each so the gallery doesn't repeat. */
function blueprintCovers(covers: Artwork[], index: number): Artwork[] {
  if (!covers.length) return []
  const count = Math.min(3, covers.length)
  return Array.from({ length: count }, (_, offset) => covers[(index * 3 + offset) % covers.length])
}

const blueprints = MIX_TEMPLATES.filter(template => template.id !== 'blank')
const scratch = MIX_TEMPLATES.find(template => template.id === 'blank')!

type StartCanvasProps = {
  picks: SeedPick[]
  onToggle: (pick: SeedPick) => void
  onTemplate: (template: MixTemplate) => void
}

/**
 * Where a new mix starts: artists, albums or songs to build it from (found by name, or the
 * user's own artists a tap away), or a blueprint to change from there, or nothing at all.
 */
export function MixStartCanvas({ picks, onToggle, onTemplate }: StartCanvasProps) {
  const spark = useSparkArtists()
  const picked = new Set(picks.map(pick => `${pick.kind}:${pick.id}`))
  const isPicked = (pick: Pick<SeedPick, 'kind' | 'id'>) => picked.has(`${pick.kind}:${pick.id}`)
  const seeds = (
    <div className="flex flex-col gap-3">
      <SeedSearch isPicked={isPicked} onToggle={onToggle} />
      {picks.length > 0 && <PickedSeeds picks={picks} onRemove={onToggle} />}
    </div>
  )
  const gallery = <Blueprints covers={spark.covers} onTemplate={onTemplate} />
  return (
    <div className="@container flex flex-col gap-6">
      {spark.artists.length > 0 ? (
        <>
          {seeds}
          <SparkArtists artists={spark.artists} isPicked={isPicked} onToggle={onToggle} />
          {gallery}
        </>
      ) : (
        <>
          {gallery}
          {seeds}
        </>
      )}
    </div>
  )
}

function Heading({ id, children }: { id: string; children: ReactNode }) {
  return <h3 id={id} className="text-sm font-medium">{children}</h3>
}

/** One field to find artists, albums and songs, its matches a tap away below it. */
function SeedSearch({ isPicked, onToggle }: { isPicked: (pick: SeedPick) => boolean; onToggle: (pick: SeedPick) => void }) {
  const [query, setQuery] = useState('')
  const q = useDebounced(query.trim(), 250, '')
  const search = useSeedSearch(q)
  const typed = query.trim()
  const results = typed ? search.data ?? [] : []
  const waiting = typed.length > 0 && (q !== typed || search.isFetching)
  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          aria-label="Find artists, albums or songs"
          placeholder="Find artists, albums or songs"
          value={query}
          onChange={event => setQuery(event.target.value)}
          className="pl-8"
          autoFocus
        />
      </div>
      {typed && (
        <ul aria-label="Results" aria-busy={waiting || undefined} className="-mx-2 flex flex-col">
          {results.map(pick => {
            const on = isPicked(pick)
            return (
              <li key={`${pick.kind}:${pick.id}`}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => onToggle(pick)}
                  className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                >
                  <Cover artwork={pick.artwork} size={96} round={pick.kind === 'artists'} className="size-9" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{pick.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">{seedDetail(pick)}</span>
                  </span>
                  {on ? <Check aria-hidden className="size-4 shrink-0 text-primary" /> : <Plus aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
                </button>
              </li>
            )
          })}
          {!results.length && (
            <li className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
              {waiting ? <><Spinner label={null} className="size-4" />Searching…</> : 'Nothing matches'}
            </li>
          )}
        </ul>
      )}
    </div>
  )
}

/** What the mix will be built from, each a chip to take back out. */
function PickedSeeds({ picks, onRemove }: { picks: SeedPick[]; onRemove: (pick: SeedPick) => void }) {
  return (
    <ul aria-label="Picked" className="flex flex-wrap gap-1.5">
      {picks.map(pick => (
        <li key={`${pick.kind}:${pick.id}`} className="inline-flex h-7 max-w-full items-center gap-1 rounded-full bg-secondary pl-2.5 pr-0.5 text-sm text-secondary-foreground">
          <span className="truncate">{pick.label}</span>
          <IconButton label={`Remove ${pick.label}`} tooltip={false} size="xs" shape="round" onClick={() => onRemove(pick)}><X /></IconButton>
        </li>
      ))}
    </ul>
  )
}

/** The user's own artists as round bubbles, each a tap to pick or drop. */
function SparkArtists({ artists, isPicked, onToggle }: { artists: ArtistSummary[]; isPicked: (pick: SeedPick) => boolean; onToggle: (pick: SeedPick) => void }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <Heading id={heading}>Spark from your library</Heading>
      <ul aria-labelledby={heading} className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-1 pt-1">
        {artists.map(artist => {
          const pick: SeedPick = { kind: 'artists', id: artist.id, label: artist.name, detail: '', artwork: artist.image }
          const on = isPicked(pick)
          return (
            <li key={artist.id} className="shrink-0">
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onToggle(pick)}
                className="group flex w-18 flex-col items-center gap-1.5 rounded-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="relative">
                  <Cover
                    artwork={artist.image}
                    size={96}
                    round
                    className={cn('size-16 transition-shadow', on ? 'ring-2 ring-primary ring-offset-2 ring-offset-background' : 'group-hover:ring-2 group-hover:ring-border')}
                  />
                  {on && (
                    <span aria-hidden className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full border-2 border-background bg-primary text-primary-foreground">
                      <Check className="size-3" strokeWidth={3} />
                    </span>
                  )}
                </span>
                <span className={cn('w-full truncate text-center text-xs', on ? 'font-medium text-foreground' : 'text-muted-foreground')}>{artist.name}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** The built-in templates as covers, and a mix from nothing. */
function Blueprints({ covers, onTemplate }: { covers: Artwork[]; onTemplate: (template: MixTemplate) => void }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <Heading id={heading}>Start from a blueprint</Heading>
      <ul aria-label="Templates" className="grid grid-cols-2 gap-x-3 gap-y-4 @md:grid-cols-3">
        {blueprints.map((template, index) => (
          <li key={template.id}>
            <button
              type="button"
              onClick={() => onTemplate(template)}
              className="group flex w-full flex-col gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <MadeCover name={template.name} artworks={blueprintCovers(covers, index)} className="w-full transition-opacity group-hover:opacity-90" />
              <span className="min-w-0 px-0.5">
                <span className="block truncate text-sm font-medium">{template.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{templateCaption(template)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Button variant="outline" className="self-start" onClick={() => onTemplate(scratch)}><Plus />{scratch.name}</Button>
    </section>
  )
}
