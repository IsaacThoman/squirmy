import { MIX_SOURCE_INFO } from '@squirmy/client-core'
import type { MixSeedsSource, MixSource } from '@squirmy/contracts'
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { albumQuery, artistQuery, useGenres } from '@/api/queries'
import { useApi } from '@/api/services'
import { Cover } from '@/components/music/Cover'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Select, type SelectOption } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { dayOptions } from '@/lib/mix-recipe'
import { useDebounced } from '@/lib/use-debounced'
import { ChipField, type ChipOption } from './mix-builder-fields'
import { seedDetail, seedLabel, useSeedSearch, type SeedKind } from './mix-seeds'

type SourceRowProps = {
  source: MixSource
  /** Its share of the mix; null while it is the only source, which then has no share to set. */
  percent: number | null
  /** Only with more than one source: a mix keeps one at least. */
  onRemove?: () => void
  onChange: (source: MixSource) => void
  /** Names of the artists, albums and songs picked as seeds this session, by id. */
  labels: Record<string, string>
  onLabel: (id: string, label: string) => void
  error?: string
}

/** One source of a mix: what it is, its own few choices, and how much of the mix it makes. */
export function MixSourceRow({ source, percent, onRemove, onChange, labels, onLabel, error }: SourceRowProps) {
  const { label } = MIX_SOURCE_INFO[source.kind]
  return (
    <li aria-label={label} className="flex flex-col gap-2.5 py-3">
      <div className="flex min-h-8 items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
        {percent !== null && (
          <span className="flex w-32 shrink-0 items-center gap-2 sm:w-40">
            <Slider label={`${label} share`} min={1} max={100} value={source.weight} valueText={`${percent}% of the mix`} onValueChange={weight => onChange({ ...source, weight })} />
            <span aria-hidden className="w-9 shrink-0 text-right text-xs tabular text-muted-foreground">{percent}%</span>
          </span>
        )}
        {onRemove && <IconButton label={`Remove ${label}`} size="sm" className="-mr-1.5" onClick={onRemove}><X /></IconButton>}
      </div>
      <SourceOptions source={source} onChange={onChange} labels={labels} onLabel={onLabel} />
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </li>
  )
}

/** Words between a source's choices, so they read as a sentence. */
function Words({ children }: { children: ReactNode }) {
  return <span className="text-sm text-muted-foreground">{children}</span>
}

const line = 'flex flex-wrap items-center gap-x-2 gap-y-2'

const familiarityOptions: SelectOption<'new' | 'balanced' | 'familiar'>[] = [
  { value: 'new', label: 'Artists new to you' }, { value: 'balanced', label: 'New and familiar artists' }, { value: 'familiar', label: 'Artists you play' },
]
const scopeOptions: SelectOption<'library' | 'server'>[] = [{ value: 'library', label: 'Your library' }, { value: 'server', label: 'Everything on this server' }]
const focusOptions: SelectOption<'all' | 'favorites' | 'deepCuts' | 'unheard'>[] = [
  { value: 'all', label: 'All songs' }, { value: 'favorites', label: 'Favorites' }, { value: 'deepCuts', label: 'Deep cuts' }, { value: 'unheard', label: 'Songs you haven’t played' },
]
const singlesOptions: SelectOption<'yes' | 'no'>[] = [{ value: 'yes', label: 'Albums and singles' }, { value: 'no', label: 'Albums only' }]
const chartOptions: SelectOption<'global' | 'genre'>[] = [{ value: 'global', label: 'Global charts' }, { value: 'genre', label: 'A genre’s charts' }]
const historyOptions: SelectOption<'rediscover' | 'mostPlayed' | 'recentFavorites'>[] = [
  { value: 'rediscover', label: 'Old favorites' }, { value: 'mostPlayed', label: 'Most played' }, { value: 'recentFavorites', label: 'Recent favorites' },
]
const seedModeOptions: SelectOption<'balanced' | 'strict' | 'sonic'>[] = [
  { value: 'balanced', label: 'Songs like these' }, { value: 'sonic', label: 'Songs that sound like these' }, { value: 'strict', label: 'These only' },
]

function SourceOptions({ source, onChange, labels, onLabel }: Pick<SourceRowProps, 'source' | 'onChange' | 'labels' | 'onLabel'>) {
  switch (source.kind) {
    case 'discover':
      return (
        <div className={line}>
          <Select size="sm" label="Which artists" value={source.familiarity} options={familiarityOptions} onValueChange={familiarity => onChange({ ...source, familiarity })} />
        </div>
      )
    case 'library':
      return (
        <div className={line}>
          <Select size="sm" label="From" value={source.scope} options={scopeOptions} onValueChange={scope => onChange({ ...source, scope })} />
          <Select size="sm" label="Which songs" value={source.focus} options={focusOptions} onValueChange={focus => onChange({ ...source, focus })} />
        </div>
      )
    case 'releases':
      return (
        <div className={line}>
          <Select size="sm" label="Albums or singles" value={source.includeSingles ? 'yes' : 'no'} options={singlesOptions} onValueChange={value => onChange({ ...source, includeSingles: value === 'yes' })} />
          <Words>from the last</Words>
          <Select size="sm" label="Released in the last" value={String(source.windowDays)} options={dayOptions([30, 45, 60, 90, 180], source.windowDays)}
            onValueChange={value => onChange({ ...source, windowDays: Number(value) })} />
        </div>
      )
    case 'trending':
      return (
        <div className={line}>
          <Select size="sm" label="Charts" value={source.scope} options={chartOptions} onValueChange={scope => onChange({ ...source, scope })} />
          {source.scope === 'genre' && (
            <Input aria-label="Chart genre" value={source.genre ?? ''} placeholder="Genre" maxLength={80} className="h-8 w-40" onChange={event => onChange({ ...source, genre: event.target.value || null })} />
          )}
        </div>
      )
    case 'history':
      return (
        <div className={line}>
          <Select size="sm" label="Which plays" value={source.mode} options={historyOptions} onValueChange={mode => onChange({ ...source, mode })} />
          <Words>from the last</Words>
          <Select size="sm" label="Looking back" value={String(source.lookbackDays)} options={dayOptions([30, 90, 180, 365, 730, 1095], source.lookbackDays)}
            onValueChange={value => onChange({ ...source, lookbackDays: Number(value) })} />
          {source.mode === 'rediscover' && (
            <>
              <Select size="sm" label="Not played in" value={String(source.notPlayedInDays ?? 0)}
                options={[{ value: '0', label: 'Played lately or not' }, ...dayOptions([14, 30, 60, 90, 180], source.notPlayedInDays ?? 60).map(option => ({ ...option, label: `Not played in ${option.label}` }))]}
                onValueChange={value => onChange({ ...source, notPlayedInDays: Number(value) || null })} />
            </>
          )}
        </div>
      )
    case 'seeds':
      return <SeedControls source={source} onChange={onChange} labels={labels} onLabel={onLabel} />
    case 'recentlyAdded':
      return (
        <div className={line}>
          <Words>Added in the last</Words>
          <Select size="sm" label="Added in the last" value={String(source.windowDays)} options={dayOptions([7, 14, 30, 60, 90, 180, 365], source.windowDays)}
            onValueChange={value => onChange({ ...source, windowDays: Number(value) })} />
        </div>
      )
  }
}

const seedNouns: Record<SeedKind, { label: string; type: 'artist' | 'album' | 'track'; placeholder: string }> = {
  artists: { label: 'Artists', type: 'artist', placeholder: 'Find an artist' },
  albums: { label: 'Albums', type: 'album', placeholder: 'Find an album' },
  tracks: { label: 'Songs', type: 'track', placeholder: 'Find a song' },
}
const SEED_LIMIT = 10

/** A small label over one of a source's fields. */
function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span aria-hidden className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

function SeedControls({ source, onChange, labels, onLabel }: { source: MixSeedsSource } & Pick<SourceRowProps, 'onChange' | 'labels' | 'onLabel'>) {
  return (
    <div className="flex flex-col gap-3">
      <div className={line}>
        <Select size="sm" label="How close" value={source.mode} options={seedModeOptions} onValueChange={mode => onChange({ ...source, mode })} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {(['artists', 'albums', 'tracks'] as const).map(kind => (
          <SeedPicker key={kind} kind={kind} ids={source[kind]} labels={labels} onLabel={onLabel} onChange={ids => onChange({ ...source, [kind]: ids })} />
        ))}
        <Labelled label="Genres">
          <GenreField label="Seed genres" values={source.genres} max={SEED_LIMIT} onChange={genres => onChange({ ...source, genres })} />
        </Labelled>
      </div>
    </div>
  )
}

/** The names of seeds picked before this session (a saved mix holds ids alone), looked up once each. */
function useSeedLabels(kind: SeedKind, ids: string[], labels: Record<string, string>) {
  const api = useApi()
  const missing = ids.filter(id => !labels[id])
  const results = useQueries({
    queries: missing.map(id => kind === 'artists'
      ? { ...artistQuery(api, id), select: (artist: { name: string }) => artist.name, staleTime: 5 * 60_000 }
      : kind === 'albums'
        ? { ...albumQuery(api, id), select: (album: { title: string }) => album.title, staleTime: 5 * 60_000 }
        : { queryKey: ['track', id, 'name'], queryFn: async () => { const track = await api.catalog.track(id); return `${track.title} · ${track.artistCredit}` }, staleTime: 5 * 60_000 }),
  })
  const found = new Map(missing.map((id, index) => [id, results[index]?.data as string | undefined]))
  return ids.map((id): ChipOption => ({ id, label: labels[id] ?? found.get(id) ?? (results[missing.indexOf(id)]?.isError ? 'Unavailable' : 'Loading…') }))
}

function SeedPicker({ kind, ids, labels, onLabel, onChange }: { kind: SeedKind; ids: string[]; labels: Record<string, string>; onLabel: (id: string, label: string) => void; onChange: (ids: string[]) => void }) {
  const api = useApi()
  const noun = seedNouns[kind]
  const [query, setQuery] = useState('')
  const q = useDebounced(query.trim(), 250, '')
  const chips = useSeedLabels(kind, ids, labels)
  const search = useQuery({
    queryKey: ['mix-seeds', kind, q],
    queryFn: ({ signal }) => api.search.find({ q, limit: 8, scope: 'server', type: noun.type }, { signal }),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  })
  const options = useMemo((): ChipOption[] => {
    if (!q || !search.data) return []
    const lists = [search.data.library, search.data.catalog].filter(list => list !== null)
    const seen = new Set(ids)
    const options: ChipOption[] = []
    for (const list of lists) {
      const items: ChipOption[] = kind === 'artists'
        ? list.artists.map(artist => ({ id: artist.id, label: artist.name, art: <Cover artwork={artist.image} size={96} round className="size-8" /> }))
        : kind === 'albums'
          ? list.albums.map(album => ({ id: album.id, label: album.title, detail: album.artistCredit, art: <Cover artwork={album.artwork} size={96} className="size-8" /> }))
          : list.tracks.map(track => ({ id: track.id, label: track.title, detail: track.artistCredit, art: <Cover artwork={track.album?.artwork ?? null} size={96} className="size-8" /> }))
      for (const item of items) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        options.push(item)
      }
    }
    return options.slice(0, 8)
  }, [q, search.data, ids, kind])
  return (
    <Labelled label={noun.label}>
      <ChipField
          label={`Seed ${noun.label.toLowerCase()}`}
          placeholder={noun.placeholder}
          chips={chips}
          options={options}
          query={query}
          onQueryChange={setQuery}
          loading={search.isFetching || q !== query.trim()}
          max={SEED_LIMIT}
          empty={`No ${noun.label.toLowerCase()} match`}
          onAdd={option => {
            onLabel(option.id, kind === 'tracks' && option.detail ? `${option.label} · ${option.detail}` : option.label)
            onChange([...ids, option.id])
          }}
          onRemove={id => onChange(ids.filter(other => other !== id))}
      />
    </Labelled>
  )
}

/** Genres as chips, suggesting the server's genres as they are typed; a genre it has not seen can be added as typed. */
export function GenreField({ label, values, onChange, max = 20, invalid }: { label: string; values: string[]; onChange: (values: string[]) => void; max?: number; invalid?: boolean }) {
  const genres = useGenres().data?.items
  const [query, setQuery] = useState('')
  const typed = query.trim().toLowerCase()
  const chosen = new Set(values.map(value => value.toLowerCase()))
  const options = !typed ? [] : (genres ?? [])
    .filter(genre => !chosen.has(genre.name.toLowerCase()) && genre.name.toLowerCase().includes(typed))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(typed)) - Number(!b.name.toLowerCase().startsWith(typed)))
    .slice(0, 8)
    .map((genre): ChipOption => ({ id: genre.name, label: genre.name }))
  return (
    <ChipField
      label={label}
      placeholder="Add a genre"
      chips={values.map(value => ({ id: value, label: value }))}
      options={options}
      query={query}
      onQueryChange={setQuery}
      max={max}
      invalid={invalid}
      free={text => (text.length <= 80 && !chosen.has(text.toLowerCase()) ? { id: text, label: text } : null)}
      onAdd={option => onChange([...values, option.id])}
      onRemove={id => onChange(values.filter(value => value !== id))}
    />
  )
}

/**
 * A seeds source's picks as one row of chips, with one field to find more of any kind: the
 * builder's seed view. Its genres show as chips too, but are added in the full blend.
 */
export function SeedField({ source, onChange, labels, onLabel, invalid }: { source: MixSeedsSource; invalid?: boolean } & Pick<SourceRowProps, 'onChange' | 'labels' | 'onLabel'>) {
  const [query, setQuery] = useState('')
  const q = useDebounced(query.trim(), 250, '')
  const search = useSeedSearch(q)
  const artists = useSeedLabels('artists', source.artists, labels)
  const albums = useSeedLabels('albums', source.albums, labels)
  const tracks = useSeedLabels('tracks', source.tracks, labels)
  const chips: ChipOption[] = [
    ...artists.map(chip => ({ ...chip, id: `artists:${chip.id}` })),
    ...albums.map(chip => ({ ...chip, id: `albums:${chip.id}` })),
    ...tracks.map(chip => ({ ...chip, id: `tracks:${chip.id}` })),
    ...source.genres.map(genre => ({ id: `genres:${genre}`, label: genre })),
  ]
  const options = !q ? [] : (search.data ?? [])
    .filter(pick => !source[pick.kind].includes(pick.id) && source[pick.kind].length < SEED_LIMIT)
    .map((pick): ChipOption => ({
      id: `${pick.kind}:${pick.id}`, label: pick.label, detail: seedDetail(pick),
      art: <Cover artwork={pick.artwork} size={96} round={pick.kind === 'artists'} className="size-8" />,
    }))
  const split = (id: string) => {
    const at = id.indexOf(':')
    return [id.slice(0, at) as SeedKind | 'genres', id.slice(at + 1)] as const
  }
  return (
    <ChipField
      label="Seeds"
      placeholder="Add an artist, album or song"
      chips={chips}
      options={options}
      query={query}
      onQueryChange={setQuery}
      loading={search.isFetching || q !== query.trim()}
      invalid={invalid}
      empty="Nothing matches"
      onAdd={option => {
        const [kind, id] = split(option.id)
        if (kind === 'genres') return
        const pick = search.data?.find(item => item.kind === kind && item.id === id)
        onLabel(id, pick ? seedLabel(pick) : option.label)
        onChange({ ...source, [kind]: [...source[kind], id] })
      }}
      onRemove={chipId => {
        const [kind, id] = split(chipId)
        onChange({ ...source, [kind]: source[kind].filter(other => other !== id) })
      }}
    />
  )
}
