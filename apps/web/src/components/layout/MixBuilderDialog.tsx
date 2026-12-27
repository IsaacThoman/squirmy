import '@/zod-config'
import {
  activeMixVibes, defaultCustomMixConfig, defaultMixSchedule, defaultMixSource, discoveryBalanceOf, isSeedSimpleSources, MIX_CADENCE_OPTIONS, MIX_ERA_DECADES,
  MIX_ORDER_OPTIONS, MIX_SOURCE_INFO, MIX_SOURCE_KINDS, MIX_TEMPLATES, MIX_VIBE_OPTIONS, requestFromSeeds, requestFromTemplate, selectedEraDecades,
  sourcePercentages, sourcesForDiscoveryBalance, toggleEraDecade, toggleMixVibe, WEEKDAY_SHORT,
  type MixDiscoveryBalance, type MixTemplate, type MixVibeId,
} from '@squirmy/client-core'
import { CUSTOM_MIX_MAX_SOURCES, CUSTOM_MIX_NAME_MAX_LENGTH } from '@squirmy/contracts/runtime'
import { CreateCustomMixRequest, type Artwork, type CustomMixConfig, type MixDetail, type MixFilters, type MixSchedule, type MixSource, type TrackSummary, type UpdateCustomMixRequest } from '@squirmy/contracts'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ChevronDown, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { errorMessage, errorsFromApi } from '@/api/errors'
import { useApi } from '@/api/services'
import { MixCover } from '@/components/music/CollectionArt'
import { Cover } from '@/components/music/Cover'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/feedback'
import { Field, FormError, Input } from '@/components/ui/input'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { Row } from '@/components/ui/section'
import { Select, type SelectOption } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { formatDuration, formatTotalDuration, plural } from '@/lib/format'
import { browserTimeZone, SOURCE_ICONS, sourceProblem, spanOfDays } from '@/lib/mix-recipe'
import { useDebounced } from '@/lib/use-debounced'
import { cn } from '@/lib/utils'
import { BlendBar, RangeSlider } from './mix-builder-fields'
import { MixStartCanvas } from './MixStartCanvas'
import { seedLabel, type SeedPick } from './mix-seeds'
import { GenreField, MixSourceRow, SeedField } from './MixSourceRow'

/** What the builder opens on: a new mix (from the start, or from `initial`), or a custom mix to change. */
export type MixBuilderTarget = { kind: 'create'; initial?: CreateCustomMixRequest } | { kind: 'edit'; mix: MixDetail }

type MixBuilderDialogProps = {
  /** Open while set. */
  target: MixBuilderTarget | null
  onOpenChange: (open: boolean) => void
  /** Offers a minimum star rating among the filters (the user shows star ratings). */
  showRatings?: boolean
  /** Close the dialog once they resolve; a rejection shows in the form. */
  onCreate: (request: CreateCustomMixRequest) => Promise<unknown>
  onUpdate: (id: string, request: UpdateCustomMixRequest) => Promise<unknown>
}

/** A new mix, started from picked artists, a blueprint or nothing and then changed, or a custom mix's settings. */
export function MixBuilderDialog({ target, onOpenChange, ...props }: MixBuilderDialogProps) {
  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      {target && <MixBuilderForm target={target} onDone={() => onOpenChange(false)} {...props} />}
    </Dialog>
  )
}

type Keyed = { key: string; source: MixSource }

type Draft = {
  name: string
  sources: Keyed[]
  settings: Omit<CustomMixConfig, 'sources'>
  schedule: MixSchedule
}

let nextKey = 0
const keyed = (source: MixSource): Keyed => ({ key: `source-${nextKey++}`, source })

function toDraft(request: Pick<CreateCustomMixRequest, 'name' | 'config' | 'schedule'>): Draft {
  const { sources, ...settings } = request.config
  return { name: request.name, sources: sources.map(keyed), settings, schedule: request.schedule }
}

const toConfig = (draft: Draft): CustomMixConfig => ({ ...draft.settings, sources: draft.sources.map(item => item.source) })
const sourcesOf = (draft: Draft) => draft.sources.map(item => item.source)

type Problems = Partial<Record<'name' | 'years' | 'length' | 'genres' | 'days', string>> & { sources?: Record<string, string> }

const YEAR_MIN = 1900
const YEAR_MAX = 2100

/** What stops the mix from being saved, by where it shows. */
function problemsOf(draft: Draft): Problems {
  const problems: Problems = {}
  if (!draft.name.trim()) problems.name = 'Give your mix a name.'
  const { filters } = draft.settings
  const sources: Record<string, string> = {}
  for (const { key, source } of draft.sources) {
    const problem = sourceProblem(source, filters.includeGenres)
    if (problem) sources[key] = problem
  }
  if (Object.keys(sources).length) problems.sources = sources
  const outOfRange = (year: number | null | undefined) => year != null && (year < YEAR_MIN || year > YEAR_MAX)
  if (outOfRange(filters.yearFrom) || outOfRange(filters.yearTo)) problems.years = `Years from ${YEAR_MIN} to ${YEAR_MAX}.`
  else if (filters.yearFrom != null && filters.yearTo != null && filters.yearFrom > filters.yearTo) problems.years = 'The first year comes before the last.'
  if (filters.durationMinSec != null && filters.durationMaxSec != null && filters.durationMinSec > filters.durationMaxSec) problems.length = 'The shortest length is under the longest.'
  const excluded = new Set(filters.excludeGenres.map(genre => genre.toLowerCase()))
  if (filters.includeGenres.some(genre => excluded.has(genre.toLowerCase()))) problems.genres = 'A genre can’t be both included and left out.'
  if (draft.schedule.cadence === 'weekly' && !draft.schedule.daysOfWeek.length) problems.days = 'Pick at least one day.'
  return problems
}

/** A problem only More options can fix: it opens to show it. */
const hiddenProblem = (problems: Problems) => Boolean(problems.years || problems.length || problems.genres)

/** "Build mix with 2 artists" while only artists are picked; "Build mix" once albums or songs are too. */
const buildLabel = (picks: SeedPick[]) => (picks.every(pick => pick.kind === 'artists') ? `Build mix with ${plural(picks.length, 'artist')}` : 'Build mix')

function MixBuilderForm({ target, showRatings = false, onCreate, onUpdate, onDone }: Omit<MixBuilderDialogProps, 'target' | 'onOpenChange'> & { target: MixBuilderTarget; onDone: () => void }) {
  const editing = target.kind === 'edit' ? target.mix : null
  const timezone = useMemo(() => browserTimeZone(), [])
  // A new mix with nothing to start from begins at the start: seeds to pick, or a blueprint.
  const fromStart = target.kind === 'create' && !target.initial
  const [step, setStep] = useState<'start' | 'editor'>(fromStart ? 'start' : 'editor')
  const [draft, setDraft] = useState<Draft>(() => {
    if (editing) {
      return toDraft({
        name: editing.name,
        config: editing.config ?? defaultCustomMixConfig(),
        schedule: editing.schedule ?? defaultMixSchedule(timezone),
      })
    }
    if (target.kind === 'create' && target.initial) return toDraft(target.initial)
    return toDraft(requestFromTemplate(MIX_TEMPLATES[MIX_TEMPLATES.length - 1], timezone))
  })
  // Seeds alone, or with one library or discover source, show as their picks and a balance; anything richer as the full blend.
  const [blendView, setBlendView] = useState(() => !isSeedSimpleSources(sourcesOf(draft)))
  const [picks, setPicks] = useState<SeedPick[]>([])
  const [more, setMore] = useState(false)
  const [labels, setLabels] = useState<Record<string, string>>({})
  // Problems are marked once Save was pressed, then follow each change.
  const [tried, setTried] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<{ name?: string; form?: string }>({})
  const nameRef = useRef<HTMLInputElement>(null)
  const previewSeedRef = useRef<string | undefined>(undefined)
  const moreId = useId()

  const problems = useMemo(() => problemsOf(draft), [draft])
  const shown: Problems = tried ? problems : {}
  const config = useMemo(() => toConfig(draft), [draft])
  const sources = useMemo(() => sourcesOf(draft), [draft])
  const percents = useMemo(() => sourcePercentages(sources), [sources])
  const ready = !problems.sources && !hiddenProblem(problems)
  const seedView = !blendView && isSeedSimpleSources(sources)

  const settings = (patch: Partial<Draft['settings']>) => setDraft(current => ({ ...current, settings: { ...current.settings, ...patch } }))
  const filters = (patch: Partial<MixFilters>) => setDraft(current => ({ ...current, settings: { ...current.settings, filters: { ...current.settings.filters, ...patch } } }))
  const schedule = (patch: Partial<MixSchedule>) => setDraft(current => ({ ...current, schedule: { ...current.schedule, ...patch } }))
  const changeSource = (key: string, source: MixSource | null) => setDraft(current => ({
    ...current,
    sources: current.sources.flatMap(item => (item.key === key ? (source ? [{ key, source }] : []) : [item])),
  }))
  const onLabel = (id: string, label: string) => setLabels(current => ({ ...current, [id]: label }))
  // A source keeps its key while it stays the same kind, so its problem stays beside it.
  const replaceSources = (next: MixSource[]) => setDraft(current => ({
    ...current,
    sources: next.map((source, index) => {
      const before = current.sources[index]
      return before && before.source.kind === source.kind ? { key: before.key, source } : keyed(source)
    }),
  }))
  const setShares = (shares: number[]) => setDraft(current => ({
    ...current,
    sources: current.sources.map((item, index) => ({ ...item, source: { ...item.source, weight: Math.max(1, shares[index] ?? item.source.weight) } })),
  }))
  const toggleVibe = (vibe: MixVibeId) => setDraft(current => {
    const patch = toggleMixVibe(current.settings, vibe)
    return {
      ...current,
      settings: {
        ...current.settings,
        ...(patch.excludeFromTaste === undefined ? {} : { excludeFromTaste: patch.excludeFromTaste }),
        filters: { ...current.settings.filters, ...patch.filters },
      },
    }
  })

  const open = (next: Draft) => {
    setDraft(next)
    setBlendView(!isSeedSimpleSources(sourcesOf(next)))
    setTried(false)
    setMore(false)
    setFailure({})
    setStep('editor')
  }
  const pickTemplate = (template: MixTemplate) => open(toDraft(requestFromTemplate(template, timezone)))
  const buildFromPicks = () => {
    const ids = (kind: SeedPick['kind']) => picks.filter(pick => pick.kind === kind).map(pick => pick.id)
    setLabels(current => ({ ...current, ...Object.fromEntries(picks.map(pick => [pick.id, seedLabel(pick)])) }))
    open(toDraft(requestFromSeeds({ artists: ids('artists'), albums: ids('albums'), tracks: ids('tracks') }, picks.map(pick => pick.label), timezone)))
  }
  const togglePick = (pick: SeedPick) => setPicks(current => (current.some(other => other.kind === pick.kind && other.id === pick.id)
    ? current.filter(other => !(other.kind === pick.kind && other.id === pick.id))
    : [...current, pick]))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setTried(true)
    setFailure({})
    if (problems.name) {
      nameRef.current?.focus()
      return
    }
    if (hiddenProblem(problems)) setMore(true)
    if (problems.sources || hiddenProblem(problems) || problems.days) return
    const seed = previewSeedRef.current
    const parsed = CreateCustomMixRequest.safeParse({ name: draft.name, description: null, config, schedule: draft.schedule, ...(seed ? { seed } : {}) })
    if (!parsed.success) {
      setFailure({ form: parsed.error.issues[0]?.message ?? 'Check the mix’s settings and try again.' })
      return
    }
    setPending(true)
    try {
      // An edit leaves the description as it is: this form doesn't show it.
      if (editing) await onUpdate(editing.id, { name: parsed.data.name, config: parsed.data.config, schedule: parsed.data.schedule, ...(parsed.data.seed ? { seed: parsed.data.seed } : {}) })
      else await onCreate(parsed.data)
      onDone()
    } catch (error) {
      const errors = errorsFromApi(error)
      setFailure({ name: errors.name, form: errors.name ? undefined : errors.form ?? errors.config ?? errors.schedule ?? errorMessage(error) })
      setPending(false)
    }
  }

  if (step === 'start') {
    return (
      <DialogContent title="New mix" className="sm:max-w-2xl">
        <MixStartCanvas picks={picks} onToggle={togglePick} onTemplate={pickTemplate} />
        {picks.length > 0 && (
          // Stays in sight below the canvas as it scrolls.
          <DialogFooter className="sticky -bottom-6 -mx-6 -mb-6 border-t bg-background px-6 py-4">
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button variant="primary" onClick={buildFromPicks}>{buildLabel(picks)}</Button>
          </DialogFooter>
        )}
      </DialogContent>
    )
  }

  const nameError = shown.name ?? failure.name
  const seeds = seedView ? draft.sources[0] : undefined
  return (
    <DialogContent title={editing ? 'Edit mix' : 'New mix'} className="sm:max-w-2xl">
      <form onSubmit={event => void submit(event)} noValidate className="@container flex flex-col gap-6">
        <StudioHero
          name={draft.name}
          config={ready ? config : null}
          fallbackArt={editing?.tracks ?? []}
          onPreviewSeed={seed => { previewSeedRef.current = seed }}
          field={(
            <Field label="Name" htmlFor="mix-name" error={nameError}>
              <Input ref={nameRef} id="mix-name" value={draft.name} onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} placeholder="Weekend mornings"
                maxLength={CUSTOM_MIX_NAME_MAX_LENGTH} aria-invalid={Boolean(nameError)} aria-describedby={nameError ? 'mix-name-message' : undefined} autoFocus={!editing} />
            </Field>
          )}
        />

        {seeds && seeds.source.kind === 'seeds' ? (
          <section aria-labelledby="mix-sources" className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <h3 id="mix-sources" className="text-sm font-medium">Songs like</h3>
              <Button variant="link" size="sm" onClick={() => setBlendView(true)}>Edit blend</Button>
            </div>
            <SeedField source={seeds.source} labels={labels} onLabel={onLabel} onChange={next => changeSource(seeds.key, next)} invalid={Boolean(shown.sources?.[seeds.key])} />
            {shown.sources?.[seeds.key] && <p role="alert" className="text-xs text-destructive">{shown.sources[seeds.key]}</p>}
            <DiscoveryBalance value={discoveryBalanceOf(sources) ?? 'balanced'} onChange={balance => replaceSources(sourcesForDiscoveryBalance(sources, balance))} />
          </section>
        ) : (
          <section aria-labelledby="mix-sources" className="flex flex-col gap-3">
            <h3 id="mix-sources" className="text-sm font-medium">Songs from</h3>
            <BlendBar parts={draft.sources.map(({ key, source }, index) => ({ key, label: MIX_SOURCE_INFO[source.kind].label, percent: percents[index] ?? 0 }))} onChange={setShares} />
            <ul aria-label="Sources" className="divide-y rounded-lg border px-3">
              {draft.sources.map(({ key, source }, index) => (
                <MixSourceRow
                  key={key}
                  source={source}
                  percent={draft.sources.length > 1 ? percents[index] ?? 0 : null}
                  labels={labels}
                  onLabel={onLabel}
                  onChange={next => changeSource(key, next)}
                  onRemove={draft.sources.length > 1 ? () => changeSource(key, null) : undefined}
                  error={shown.sources?.[key]}
                />
              ))}
            </ul>
            <AddSource count={draft.sources.length} onAdd={kind => setDraft(current => ({ ...current, sources: [...current.sources, keyed(defaultMixSource(kind))] }))} />
          </section>
        )}

        <VibeChips settings={draft.settings} onToggle={toggleVibe} />

        <div className="flex flex-col gap-4">
          <Row htmlFor="mix-count" label="Songs">
            <Select id="mix-count" label="Songs" value={String(draft.settings.trackCount)} options={countOptions(draft.settings.trackCount)} onValueChange={value => settings({ trackCount: Number(value) })} className="w-36" />
          </Row>
          <ScheduleRows schedule={draft.schedule} onChange={schedule} error={shown.days} />
        </div>

        <div className="flex flex-col gap-4">
          <button
            type="button"
            aria-expanded={more}
            aria-controls={moreId}
            onClick={() => setMore(open => !open)}
            className="-mx-2 flex w-fit items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
          >
            More options
            <ChevronDown aria-hidden className={cn('size-4 transition-transform', more && 'rotate-180')} />
          </button>
          {more && (
            <div id={moreId} className="flex flex-col gap-6">
              <FilterRows filters={draft.settings.filters} onChange={filters} showRatings={showRatings} problems={shown} />
              <OrderRows settings={draft.settings} onChange={settings} />
              <OtherRows settings={draft.settings} schedule={draft.schedule} timezone={timezone} onSettings={settings} onSchedule={schedule} />
            </div>
          )}
        </div>

        <FormError message={failure.form} />
        <DialogFooter className="sm:items-center">
          {fromStart && <Button variant="ghost" className="sm:-ml-2 sm:mr-auto" onClick={() => setStep('start')}>Back</Button>}
          <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
          <Button type="submit" variant="primary" pending={pending}>{editing ? 'Save' : 'Create'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}

/** The look of a selected and an unselected segment of a choice, as Settings → Appearance's. */
const segment = (selected: boolean) => cn(
  'flex flex-1 items-center justify-center rounded-md px-3 py-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11',
  selected ? 'bg-primary font-medium text-primary-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-background' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
)

const balanceOptions: { value: MixDiscoveryBalance; label: string }[] = [
  { value: 'library', label: 'My library' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'discover', label: 'All new' },
]

/** How far a mix of seeds reaches past the user's own music. */
function DiscoveryBalance({ value, onChange }: { value: MixDiscoveryBalance; onChange: (balance: MixDiscoveryBalance) => void }) {
  const label = useId()
  return (
    <Row label={<span id={label}>Discovery balance</span>}>
      <div role="group" aria-labelledby={label} className="flex w-full rounded-lg border p-0.5 @md:w-auto">
        {balanceOptions.map(option => (
          <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)} className={segment(value === option.value)}>
            {option.label}
          </button>
        ))}
      </div>
    </Row>
  )
}

/** A chip that is on or off, as the schedule's days are. */
const chip = (on: boolean) => cn(
  'inline-flex h-8 items-center rounded-full border px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11',
  on ? 'border-primary bg-primary font-medium text-primary-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-background' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
)

/** One-tap shortcuts to the filters most mixes want; each reads its state back from the filters. */
function VibeChips({ settings, onToggle }: { settings: Draft['settings']; onToggle: (vibe: MixVibeId) => void }) {
  const label = useId()
  const active = activeMixVibes(settings)
  return (
    <div className="flex flex-col gap-2">
      <h3 id={label} className="text-sm font-medium">Vibe</h3>
      <div role="group" aria-labelledby={label} className="flex flex-wrap gap-2">
        {MIX_VIBE_OPTIONS.map(vibe => (
          <button key={vibe.id} type="button" aria-pressed={active[vibe.id]} onClick={() => onToggle(vibe.id)} className={chip(active[vibe.id])}>{vibe.label}</button>
        ))}
      </div>
    </div>
  )
}

/**
 * What the mix finds now, asked again once editing pauses: its made cover from the songs found,
 * beside its name, how many songs they are and how long, and the songs themselves on request.
 * `config` is null while something stops the mix from being made.
 */
function StudioHero({ name, config, fallbackArt, onPreviewSeed, field }: {
  name: string
  config: CustomMixConfig | null
  fallbackArt: TrackSummary[]
  onPreviewSeed: (seed: string | undefined) => void
  field: ReactNode
}) {
  const api = useApi()
  const listId = useId()
  const [showing, setShowing] = useState(false)
  const settled = useDebounced(config, 500, config)
  const preview = useQuery({
    queryKey: ['mix-preview', settled],
    queryFn: ({ signal }) => api.radio.previewMix(settled!, { signal }),
    enabled: settled !== null,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  })
  const waiting = config !== null && (settled !== config || preview.isFetching)
  useEffect(() => {
    onPreviewSeed(config !== null && !waiting ? preview.data?.seed : undefined)
  }, [config, onPreviewSeed, preview.data?.seed, waiting])
  const data = config ? preview.data : undefined
  const tracks = preview.data?.tracks ?? fallbackArt
  const artworks = tracks.flatMap(track => (track.album?.artwork ? [track.album.artwork] : [] as Artwork[]))
  let text: ReactNode = null
  if (config && preview.isError && !preview.isFetching) {
    text = <>Couldn’t count the songs. <Button variant="link" size="sm" className="text-xs" onClick={() => void preview.refetch()}>Try again</Button></>
  } else if (data) {
    text = data.trackCount ? `Finds ${plural(data.trackCount, 'song')}, ${formatTotalDuration(data.durationMs)}` : 'Finds no songs yet'
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-4 @md:flex-row @md:items-start">
        <MixCover name={name.trim() || 'New mix'} artworks={artworks} custom className={cn('size-32 self-center transition-opacity @md:size-36 @md:self-start', waiting && 'opacity-80')} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {field}
          <p role="status" aria-live="polite" className={cn('text-xs tabular text-muted-foreground transition-opacity', waiting && 'opacity-60')}>{text}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Button variant="link" size="sm" aria-expanded={showing} aria-controls={listId} onClick={() => setShowing(on => !on)}>
              Preview tracks
              <ChevronDown aria-hidden className={cn('transition-transform', showing && 'rotate-180')} />
            </Button>
            {showing && (
              <Button variant="link" size="sm" disabled={!config || preview.isFetching} onClick={() => void preview.refetch()}>
                <RefreshCw aria-hidden className={cn(preview.isFetching && 'animate-spin motion-reduce:animate-none')} />
                Refresh sample
              </Button>
            )}
          </div>
        </div>
      </div>
      {showing && <PreviewTracks id={listId} tracks={data?.tracks} waiting={waiting} />}
    </div>
  )
}

/** The songs the preview found, a sample of what the mix will hold. */
function PreviewTracks({ id, tracks, waiting }: { id: string; tracks: TrackSummary[] | undefined; waiting: boolean }) {
  if (!tracks?.length) {
    return (
      <div id={id} className="flex items-center gap-2 rounded-lg border px-3 py-3 text-sm text-muted-foreground">
        {waiting ? <><Spinner label={null} className="size-4" />Finding songs…</> : 'No songs to show yet.'}
      </div>
    )
  }
  return (
    <ol id={id} aria-label="Preview" className={cn('max-h-72 divide-y overflow-y-auto rounded-lg border px-3 transition-opacity', waiting && 'opacity-60')}>
      {tracks.map(track => (
        <li key={track.id} className="flex items-center gap-3 py-2">
          <Cover artwork={track.album?.artwork ?? null} size={96} className="size-9" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{track.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{track.artistCredit}</span>
          </span>
          <span className="shrink-0 text-xs tabular text-muted-foreground">{formatDuration(track.durationMs)}</span>
        </li>
      ))}
    </ol>
  )
}

function AddSource({ count, onAdd }: { count: number; onAdd: (kind: MixSource['kind']) => void }) {
  const full = count >= CUSTOM_MIX_MAX_SOURCES
  const entries: MenuEntry[] = MIX_SOURCE_KINDS.map(kind => {
    const Icon = SOURCE_ICONS[kind]
    return { label: MIX_SOURCE_INFO[kind].label, detail: [MIX_SOURCE_INFO[kind].description], icon: <Icon />, onSelect: () => onAdd(kind) }
  })
  return (
    <div className="flex flex-wrap items-center gap-3">
      <DropdownMenu align="start" contentClassName="w-72" entries={entries} trigger={<Button variant="outline" size="sm" disabled={full}><Plus />Add source</Button>} />
      {full && <span className="text-xs text-muted-foreground">Up to {CUSTOM_MIX_MAX_SOURCES} sources.</span>}
    </div>
  )
}

const countOptions = (current: number): SelectOption<string>[] =>
  [...new Set([10, 20, 25, 30, 40, 50, 75, 100, 150, 200, current])].sort((a, b) => a - b).map(count => ({ value: String(count), label: plural(count, 'song') }))

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
const hourLabel = (hour: number) => (hour === 0 ? '12:00 AM' : hour < 12 ? `${hour}:00 AM` : hour === 12 ? '12:00 PM' : `${hour - 12}:00 PM`)
const hourOptions: SelectOption<string>[] = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: hourLabel(hour) }))
const ordinal = (day: number) => `${day}${day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'}`
const monthDayOptions: SelectOption<string>[] = Array.from({ length: 28 }, (_, index) => ({ value: String(index + 1), label: ordinal(index + 1) }))
const cadenceOptions: SelectOption<MixSchedule['cadence']>[] = MIX_CADENCE_OPTIONS.map(option => (option.value === 'manual' ? { ...option, label: 'Manually' } : option))

/** How often the mix picks new songs, and when. */
function ScheduleRows({ schedule, onChange, error }: { schedule: MixSchedule; onChange: (patch: Partial<MixSchedule>) => void; error?: string }) {
  const daysLabel = useId()
  const toggleDay = (day: number) => onChange({
    daysOfWeek: schedule.daysOfWeek.includes(day) ? schedule.daysOfWeek.filter(other => other !== day) : [...schedule.daysOfWeek, day].sort((a, b) => a - b),
  })
  return (
    <>
      <Row htmlFor="mix-refresh" label="Refresh">
        <Select id="mix-refresh" label="Refresh" value={schedule.cadence} options={cadenceOptions} onValueChange={cadence => onChange({ cadence })} className="w-44" />
        {schedule.cadence === 'monthly' && (
          <Select label="Day of the month" prefix="on the" value={String(schedule.dayOfMonth)} options={monthDayOptions} onValueChange={value => onChange({ dayOfMonth: Number(value) })} />
        )}
        {schedule.cadence !== 'manual' && (
          <Select label="Time" prefix="at" value={String(schedule.hour)} options={hourOptions} onValueChange={value => onChange({ hour: Number(value) })} />
        )}
      </Row>
      {schedule.cadence === 'weekly' && (
        <Row label={<span id={daysLabel}>On</span>} description={error && <span role="alert" className="text-destructive">{error}</span>}>
          {/* As Settings → Appearance's choices, but any number of days can be on. */}
          <div role="group" aria-labelledby={daysLabel} className="flex rounded-lg border p-0.5">
            {WEEKDAY_SHORT.map((day, index) => {
              const on = schedule.daysOfWeek.includes(index)
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  aria-label={WEEKDAY_NAMES[index]}
                  onClick={() => toggleDay(index)}
                  className={cn(
                    'min-w-10 rounded-md px-2 py-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11',
                    on ? 'bg-primary font-medium text-primary-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-background' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                  )}
                >
                  {day}
                </button>
              )
            })}
          </div>
        </Row>
      )}
    </>
  )
}

/** A titled group of rows under More options. */
function Group({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  )
}

/** A row's switch, named by the row. */
function SwitchSetting({ id, label, description, checked, onCheckedChange }: { id: string; label: string; description?: string; checked: boolean; onCheckedChange: (checked: boolean) => void }) {
  return (
    <Row htmlFor={id} label={label} description={description}>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </Row>
  )
}

const digits = (text: string, length: number) => text.replace(/\D/g, '').slice(0, length)
const notPlayedOptions: SelectOption<string>[] = [{ value: '0', label: 'Any time' }, ...[7, 14, 30, 60, 90, 180, 365].map(days => ({ value: String(days), label: spanOfDays(days) }))]
const ratingOptions: SelectOption<string>[] = [{ value: '0', label: 'Any' }, ...[1, 2, 3, 4, 5].map(stars => ({ value: String(stars), label: stars === 5 ? '5 stars' : `${stars}+ stars` }))]
const BPM_LOW = 40
const BPM_HIGH = 220

function FilterRows({ filters, onChange, showRatings, problems }: { filters: MixFilters; onChange: (patch: Partial<MixFilters>) => void; showRatings: boolean; problems: Problems }) {
  const notPlayed = String(filters.notPlayedInDays ?? 0)
  const minutes = (seconds: number | null | undefined) => (seconds == null ? '' : String(Math.round(seconds / 60)))
  const toSeconds = (text: string) => {
    const value = Number(digits(text, 3))
    return value > 0 ? Math.min(value * 60, 7200) : null
  }
  const error = (message?: string) => message && <span role="alert" className="text-destructive">{message}</span>
  const energy: [number, number] = [Math.round((filters.energyMin ?? 0) * 100), Math.round((filters.energyMax ?? 1) * 100)]
  const dance: [number, number] = [Math.round((filters.danceabilityMin ?? 0) * 100), Math.round((filters.danceabilityMax ?? 1) * 100)]
  const bpm: [number, number] = [filters.bpmMin ?? BPM_LOW, filters.bpmMax ?? BPM_HIGH]
  const unit = (low: number, high: number) => [low <= 0 ? null : low / 100, high >= 100 ? null : high / 100] as const
  const percentRange = ([low, high]: [number, number]) => (low === 0 && high === 100 ? 'Any' : `${low}–${high}%`)
  return (
    <>
      <Group title="Filters">
        <Row label="Genres" description={error(problems.genres)}>
          <div className="w-full @md:w-72"><GenreField label="Include genres" values={filters.includeGenres} onChange={includeGenres => onChange({ includeGenres })} invalid={Boolean(problems.genres)} /></div>
        </Row>
        <Row label="Leave out genres">
          <div className="w-full @md:w-72"><GenreField label="Leave out genres" values={filters.excludeGenres} onChange={excludeGenres => onChange({ excludeGenres })} invalid={Boolean(problems.genres)} /></div>
        </Row>
        <EraRow filters={filters} onChange={onChange} />
        <Row label="Released" description={error(problems.years)}>
          <Input aria-label="From year" inputMode="numeric" placeholder="Any" className="w-20" value={filters.yearFrom ?? ''} aria-invalid={Boolean(problems.years)}
            onChange={event => onChange({ yearFrom: Number(digits(event.target.value, 4)) || null })} />
          <span className="text-sm text-muted-foreground">to</span>
          <Input aria-label="To year" inputMode="numeric" placeholder="Now" className="w-20" value={filters.yearTo ?? ''} aria-invalid={Boolean(problems.years)}
            onChange={event => onChange({ yearTo: Number(digits(event.target.value, 4)) || null })} />
        </Row>
        <Row label="Length" description={error(problems.length)}>
          <Input aria-label="Shortest length in minutes" inputMode="numeric" placeholder="Any" className="w-16" value={minutes(filters.durationMinSec)} aria-invalid={Boolean(problems.length)}
            onChange={event => onChange({ durationMinSec: toSeconds(event.target.value) })} />
          <span className="text-sm text-muted-foreground">to</span>
          <Input aria-label="Longest length in minutes" inputMode="numeric" placeholder="Any" className="w-16" value={minutes(filters.durationMaxSec)} aria-invalid={Boolean(problems.length)}
            onChange={event => onChange({ durationMaxSec: toSeconds(event.target.value) })} />
          <span className="text-sm text-muted-foreground">min</span>
        </Row>
        <Row htmlFor="mix-not-played" label="Not played in the last">
          <Select id="mix-not-played" label="Not played in the last" value={notPlayedOptions.some(option => option.value === notPlayed) ? notPlayed : '0'} options={notPlayedOptions}
            onValueChange={value => onChange({ notPlayedInDays: Number(value) || null })} className="w-36" />
        </Row>
        {showRatings && (
          <Row htmlFor="mix-rating" label="Rating">
            <Select id="mix-rating" label="Minimum rating" value={String(filters.minRating ?? 0)} options={ratingOptions} onValueChange={value => onChange({ minRating: Number(value) || null })} className="w-36" />
          </Row>
        )}
        <SwitchSetting id="mix-liked" label="Liked songs only" checked={filters.likedOnly} onCheckedChange={likedOnly => onChange({ likedOnly })} />
        <SwitchSetting id="mix-unplayed" label="Songs you haven’t played only" checked={filters.unplayedOnly} onCheckedChange={unplayedOnly => onChange({ unplayedOnly })} />
        <SwitchSetting id="mix-skipped" label="Leave out songs you skip" checked={filters.excludeSkipped} onCheckedChange={excludeSkipped => onChange({ excludeSkipped })} />
        <SwitchSetting id="mix-owned" label="Only music on this server" description="Leaves out songs that play on demand."
          checked={filters.availability === 'owned'} onCheckedChange={owned => onChange({ availability: owned ? 'owned' : 'playable' })} />
        <SwitchSetting id="mix-lossless" label="Lossless only" checked={filters.losslessOnly} onCheckedChange={losslessOnly => onChange({ losslessOnly })} />
      </Group>

      <Group title="Sound" description="Songs not analyzed yet are left out once a range is narrowed.">
        <RangeRow label="Tempo" readout={bpm[0] <= BPM_LOW && bpm[1] >= BPM_HIGH ? 'Any' : `${bpm[0] <= BPM_LOW ? 'Any' : bpm[0]}–${bpm[1] >= BPM_HIGH ? 'any' : bpm[1]} BPM`}>
          <RangeSlider label="tempo" min={BPM_LOW} max={BPM_HIGH} step={5} value={bpm} format={value => `${value} BPM`}
            onValueChange={([low, high]) => onChange({ bpmMin: low <= BPM_LOW ? null : low, bpmMax: high >= BPM_HIGH ? null : high })} />
        </RangeRow>
        <RangeRow label="Energy" readout={percentRange(energy)}>
          <RangeSlider label="energy" min={0} max={100} step={5} value={energy} format={value => `${value}%`}
            onValueChange={([low, high]) => {
              const [energyMin, energyMax] = unit(low, high)
              onChange({ energyMin, energyMax })
            }} />
        </RangeRow>
        <RangeRow label="Danceability" readout={percentRange(dance)}>
          <RangeSlider label="danceability" min={0} max={100} step={5} value={dance} format={value => `${value}%`}
            onValueChange={([low, high]) => {
              const [danceabilityMin, danceabilityMax] = unit(low, high)
              onChange({ danceabilityMin, danceabilityMax })
            }} />
        </RangeRow>
      </Group>
    </>
  )
}

/** Decades as chips, one tap each: the year range below follows, from the first picked to the last. */
function EraRow({ filters, onChange }: { filters: MixFilters; onChange: (patch: Partial<MixFilters>) => void }) {
  const label = useId()
  const picked = new Set(selectedEraDecades(filters))
  return (
    <Row label={<span id={label}>Era</span>}>
      <div role="group" aria-labelledby={label} className="flex flex-wrap gap-1.5">
        {MIX_ERA_DECADES.map(decade => (
          <button key={decade.id} type="button" aria-pressed={picked.has(decade.id)} aria-label={`${decade.from}s`} onClick={() => onChange(toggleEraDecade(filters, decade.id))} className={chip(picked.has(decade.id))}>
            {decade.label}
          </button>
        ))}
      </div>
    </Row>
  )
}

function RangeRow({ label, readout, children }: { label: string; readout: string; children: ReactNode }) {
  return (
    <Row label={label}>
      <div className="flex w-full items-center gap-3 @md:w-72">
        {children}
        <span className="w-20 shrink-0 text-right text-sm tabular text-muted-foreground">{readout}</span>
      </div>
    </Row>
  )
}

const capOptions: SelectOption<string>[] = Array.from({ length: 10 }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))
const repeatOptions: SelectOption<string>[] = [
  { value: '0', label: 'Off' },
  ...Array.from({ length: 12 }, (_, index) => ({ value: String(index + 1), label: plural(index + 1, 'refresh', 'refreshes') })),
]

function OrderRows({ settings, onChange }: { settings: Draft['settings']; onChange: (patch: Partial<Draft['settings']>) => void }) {
  return (
    <Group title="Order and repeats">
      <Row htmlFor="mix-order" label="Order">
        <Select id="mix-order" label="Order" value={settings.order} options={MIX_ORDER_OPTIONS} onValueChange={order => onChange({ order })} className="w-44" />
      </Row>
      <Row htmlFor="mix-per-artist" label="Most songs per artist">
        <Select id="mix-per-artist" label="Most songs per artist" value={String(settings.maxPerArtist)} options={capOptions} onValueChange={value => onChange({ maxPerArtist: Number(value) })} className="w-20" />
      </Row>
      <Row htmlFor="mix-per-album" label="Most songs per album">
        <Select id="mix-per-album" label="Most songs per album" value={String(settings.maxPerAlbum)} options={capOptions} onValueChange={value => onChange({ maxPerAlbum: Number(value) })} className="w-20" />
      </Row>
      <Row htmlFor="mix-repeats" label="Avoid repeats from the last">
        <Select id="mix-repeats" label="Avoid repeats from the last" value={String(settings.cooldownRuns)} options={repeatOptions} onValueChange={value => onChange({ cooldownRuns: Number(value) })} className="w-40" />
      </Row>
    </Group>
  )
}

/** What is left: whether its plays count toward recommendations, and its schedule's time zone and pause. */
function OtherRows({ settings, schedule, timezone, onSettings, onSchedule }: {
  settings: Draft['settings']
  schedule: MixSchedule
  timezone: string
  onSettings: (patch: Partial<Draft['settings']>) => void
  onSchedule: (patch: Partial<MixSchedule>) => void
}) {
  return (
    <Group title="Other">
      <SwitchSetting id="mix-taste" label="Don’t affect recommendations" description="What you play from this mix stays out of your taste and Home’s mixes."
        checked={settings.excludeFromTaste} onCheckedChange={excludeFromTaste => onSettings({ excludeFromTaste })} />
      {schedule.cadence !== 'manual' && (
        <>
          <Row label="Time zone">
            <span className="text-sm">{schedule.timezone}</span>
            {schedule.timezone !== timezone && <Button variant="link" size="sm" onClick={() => onSchedule({ timezone })}>Use {timezone}</Button>}
          </Row>
          <SwitchSetting id="mix-paused" label="Pause refreshes" checked={schedule.paused} onCheckedChange={paused => onSchedule({ paused })} />
        </>
      )}
    </Group>
  )
}
