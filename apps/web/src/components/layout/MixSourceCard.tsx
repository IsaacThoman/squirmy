import { MIX_SOURCE_INFO } from '@squirmy/client-core'
import type { MixSeedsSource, MixSource } from '@squirmy/contracts'
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { albumQuery, artistQuery, useGenres } from '@/api/queries'
import { useApi } from '@/api/services'
import { Cover } from '@/components/music/Cover'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Select, type SelectOption } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { useDebounced } from '@/lib/use-debounced'
import { SOURCE_ICONS, sourceColor } from '@/lib/mix-recipe'
import { cn } from '@/lib/utils'
import { ChipField, Control, Segmented, type ChipOption } from './mix-builder-fields'

const days = (count: number) => (count % 365 === 0 ? (count === 365 ? '1 year' : `${count / 365} years`) : count % 30 === 0 && count >= 60 ? `${count / 30} months` : `${count} days`)
const dayOptions = <T extends number>(values: readonly T[], current: number): SelectOption<string>[] =>
  [...new Set([...values, current])].sort((a, b) => a - b).map(value => ({ value: String(value), label: days(value) }))

type SourceCardProps = {
  source: MixSource
  index: number
  percent: number
  /** Only with more than one source: a recipe keeps one at least. */
  onRemove?: () => void
  onChange: (source: MixSource) => void
  /** Names of the artists, albums and songs picked as seeds this session, by id. */
  labels: Record<string, string>
  onLabel: (id: string, label: string) => void
  error?: string
}

/** One ingredient of a mix: what it draws from, its share of the mix, and its own settings. */
export function MixSourceCard({ source, index, percent, onRemove, onChange, labels, onLabel, error }: SourceCardProps) {
  const info = MIX_SOURCE_INFO[source.kind]
  const Icon = SOURCE_ICONS[source.kind]
  const color = sourceColor(index)
  return (
    <li
      aria-label={info.label}
      className={cn('relative flex flex-col gap-3 overflow-hidden rounded-lg border bg-card p-3 pl-4 text-card-foreground', error && 'border-destructive/60')}
    >
      <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ backgroundColor: color }} />
      <div className="flex items-start gap-3">
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground [&_svg]:size-4"><Icon /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{info.label}</p>
          <p className="text-xs text-muted-foreground">{info.description}</p>
        </div>
        <span className="pt-0.5 text-sm font-semibold tabular" aria-hidden>{percent}%</span>
        {onRemove && <IconButton label={`Remove ${info.label}`} size="sm" className="-mr-1 -mt-0.5" onClick={onRemove}><X /></IconButton>}
      </div>
      <div className="flex items-center gap-3">
        <span className="w-12 shrink-0 text-xs text-muted-foreground">Share</span>
        <Slider label={`${info.label} share`} min={1} max={100} value={source.weight} valueText={`${percent}% of the mix`} onValueChange={weight => onChange({ ...source, weight })} />
      </div>
      <SourceControls source={source} onChange={onChange} labels={labels} onLabel={onLabel} />
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </li>
  )
}

function SourceControls({ source, onChange, labels, onLabel }: Pick<SourceCardProps, 'source' | 'onChange' | 'labels' | 'onLabel'>) {
  switch (source.kind) {
    case 'discover':
      return (
        <Control label="Artists">
          {id => (
            <Segmented labelledBy={id} value={source.familiarity} onValueChange={familiarity => onChange({ ...source, familiarity })}
              options={[{ value: 'new', label: 'New to you' }, { value: 'balanced', label: 'Balanced' }, { value: 'familiar', label: 'Familiar' }]} />
          )}
        </Control>
      )
    case 'library':
      return (
        <div className="flex flex-wrap gap-x-5 gap-y-3">
          <Control label="From">
            {id => (
              <Segmented labelledBy={id} value={source.scope} onValueChange={scope => onChange({ ...source, scope })}
                options={[{ value: 'library', label: 'Your library' }, { value: 'server', label: 'All on this server' }]} />
            )}
          </Control>
          <Control label="Focus">
            {id => (
              <Segmented labelledBy={id} value={source.focus} onValueChange={focus => onChange({ ...source, focus })}
                options={[{ value: 'all', label: 'All' }, { value: 'favorites', label: 'Favorites' }, { value: 'deepCuts', label: 'Deep cuts' }, { value: 'unheard', label: 'Unheard' }]} />
            )}
          </Control>
        </div>
      )
    case 'releases':
      return (
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <Control label="Released in the last">
            {id => (
              <Segmented labelledBy={id} value={String(source.windowDays)} onValueChange={value => onChange({ ...source, windowDays: Number(value) })}
                options={[...new Set([30, 45, 60, 90, 180, source.windowDays])].sort((a, b) => a - b).map(value => ({ value: String(value), label: `${value} days` }))} />
            )}
          </Control>
          <label className="flex h-9 items-center gap-2 text-sm pointer-coarse:h-11">
            <Switch checked={source.includeSingles} onCheckedChange={includeSingles => onChange({ ...source, includeSingles })} aria-label="Include singles" />
            Include singles
          </label>
        </div>
      )
    case 'trending':
      return (
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <Control label="Charts">
            {id => (
              <Segmented labelledBy={id} value={source.scope} onValueChange={scope => onChange({ ...source, scope })}
                options={[{ value: 'global', label: 'Global charts' }, { value: 'genre', label: 'By genre' }]} />
            )}
          </Control>
          {source.scope === 'genre' && (
            <Control label="Genre" className="w-56" hint="Leave empty to use the genres under Filters.">
              {id => <Input aria-labelledby={id} value={source.genre ?? ''} placeholder="Electronic" maxLength={80} onChange={event => onChange({ ...source, genre: event.target.value || null })} />}
            </Control>
          )}
        </div>
      )
    case 'history':
      return (
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <Control label="Pick">
            {id => (
              <Segmented labelledBy={id} value={source.mode} onValueChange={mode => onChange({ ...source, mode })}
                options={[{ value: 'rediscover', label: 'Rediscover' }, { value: 'mostPlayed', label: 'Most played' }, { value: 'recentFavorites', label: 'Recent favorites' }]} />
            )}
          </Control>
          <Control label="Looking back">
            {() => (
              <Select size="sm" label="Looking back" value={String(source.lookbackDays)} options={dayOptions([30, 90, 180, 365, 730, 1095], source.lookbackDays)}
                onValueChange={value => onChange({ ...source, lookbackDays: Number(value) })} />
            )}
          </Control>
          {source.mode === 'rediscover' && (
            <Control label="Not played in">
              {() => (
                <Select size="sm" label="Not played in" value={String(source.notPlayedInDays ?? 0)}
                  options={[{ value: '0', label: 'Any time' }, ...dayOptions([14, 30, 60, 90, 180], source.notPlayedInDays ?? 60).filter(option => option.value !== '0')]}
                  onValueChange={value => onChange({ ...source, notPlayedInDays: Number(value) || null })} />
              )}
            </Control>
          )}
        </div>
      )
    case 'seeds':
      return <SeedControls source={source} onChange={onChange} labels={labels} onLabel={onLabel} />
    case 'recentlyAdded':
      return (
        <Control label="Added in the last">
          {() => (
            <Select size="sm" label="Added in the last" value={String(source.windowDays)} options={dayOptions([7, 14, 30, 60, 90, 180, 365], source.windowDays)}
              onValueChange={value => onChange({ ...source, windowDays: Number(value) })} />
          )}
        </Control>
      )
  }
}

type SeedKind = 'artists' | 'albums' | 'tracks'
const seedNouns: Record<SeedKind, { label: string; type: 'artist' | 'album' | 'track'; placeholder: string }> = {
  artists: { label: 'Artists', type: 'artist', placeholder: 'Find an artist' },
  albums: { label: 'Albums', type: 'album', placeholder: 'Find an album' },
  tracks: { label: 'Songs', type: 'track', placeholder: 'Find a song' },
}
const SEED_LIMIT = 10

function SeedControls({ source, onChange, labels, onLabel }: { source: MixSeedsSource } & Pick<SourceCardProps, 'onChange' | 'labels' | 'onLabel'>) {
  return (
    <div className="flex flex-col gap-3">
      <Control label="How close">
        {id => (
          <Segmented labelledBy={id} value={source.mode} onValueChange={mode => onChange({ ...source, mode })}
            options={[{ value: 'balanced', label: 'Balanced' }, { value: 'sonic', label: 'Sound-first' }, { value: 'strict', label: 'Exact seeds' }]} />
        )}
      </Control>
      <div className="grid gap-3 sm:grid-cols-2">
        {(['artists', 'albums', 'tracks'] as const).map(kind => (
          <SeedPicker key={kind} kind={kind} ids={source[kind]} labels={labels} onLabel={onLabel} onChange={ids => onChange({ ...source, [kind]: ids })} />
        ))}
        <Control label="Genres">
          {() => <GenreField label="Seed genres" values={source.genres} max={SEED_LIMIT} onChange={genres => onChange({ ...source, genres })} />}
        </Control>
      </div>
    </div>
  )
}

/** The names of seeds picked before this session (a saved recipe holds ids alone), looked up once each. */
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
    <Control label={noun.label}>
      {() => (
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
      )}
    </Control>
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
