import {
  defaultCustomMixConfig, defaultMixSchedule, defaultMixSource, formatMixSchedule, MIX_CADENCE_OPTIONS, MIX_ORDER_OPTIONS, MIX_SOURCE_INFO, MIX_SOURCE_KINDS, MIX_TEMPLATES,
  requestFromTemplate, sourcePercentages, WEEKDAY_SHORT, type MixTemplate, type MixTemplateId,
} from '@squirmy/client-core'
import {
  CreateCustomMixRequest, CUSTOM_MIX_DESCRIPTION_MAX_LENGTH, CUSTOM_MIX_MAX_SOURCES, CUSTOM_MIX_MAX_TRACKS, CUSTOM_MIX_MIN_TRACKS, CUSTOM_MIX_NAME_MAX_LENGTH,
  type CustomMixConfig, type MixDetail, type MixFilters, type MixSchedule, type MixSource, type UpdateCustomMixRequest,
} from '@squirmy/contracts'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowLeft, Blend, CircleAlert, Compass, History, Moon, Plus, Radar, SlidersHorizontal, Sparkles, TrendingUp, type LucideIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { errorMessage, errorsFromApi } from '@/api/errors'
import { useApi } from '@/api/services'
import { Cover } from '@/components/music/Cover'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogFrame, DialogTitle } from '@/components/ui/dialog'
import { Badge, Skeleton } from '@/components/ui/feedback'
import { FormError, Input, Label } from '@/components/ui/input'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { Select, type SelectOption } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatTotalDuration, plural } from '@/lib/format'
import { useDebounced } from '@/lib/use-debounced'
import { cn } from '@/lib/utils'
import { activeFilterCount, browserTimeZone, SOURCE_ICONS, sourceColor, sourceProblem } from '@/lib/mix-recipe'
import { Control, RangeSlider, Segmented, Stepper, SwitchRow } from './mix-builder-fields'
import { GenreField, MixSourceCard } from './MixSourceCard'

/** What the builder opens on: a new mix (from the templates, or from `initial`), or a custom mix to change. */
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

/** The mix builder: a template to start from, then the recipe, its filters, order and schedule, with a live preview. */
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
  description: string
  sources: Keyed[]
  settings: Omit<CustomMixConfig, 'sources'>
  schedule: MixSchedule
}

let nextKey = 0
const keyed = (source: MixSource): Keyed => ({ key: `source-${nextKey++}`, source })

function toDraft(request: Pick<CreateCustomMixRequest, 'name' | 'description' | 'config' | 'schedule'>): Draft {
  const { sources, ...settings } = request.config
  return { name: request.name, description: request.description ?? '', sources: sources.map(keyed), settings, schedule: request.schedule }
}

const toConfig = (draft: Draft): CustomMixConfig => ({ ...draft.settings, sources: draft.sources.map(item => item.source) })

type Tab = 'recipe' | 'filters' | 'order' | 'schedule'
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

const tabOf = (problems: Problems): Tab | null =>
  problems.sources ? 'recipe' : problems.years || problems.length || problems.genres ? 'filters' : problems.days ? 'schedule' : null

const templateArt: Record<MixTemplateId, { icon: LucideIcon; colors: string }> = {
  'discover-weekly': { icon: Compass, colors: 'from-[#6D5BD0] to-[#2E2763]' },
  'release-radar': { icon: Radar, colors: 'from-[#2F8F9D] to-[#1B3F52]' },
  'trending-mix': { icon: TrendingUp, colors: 'from-[#D9675B] to-[#6B2433]' },
  'library-blend': { icon: Blend, colors: 'from-[#49665F] to-[#212F3B]' },
  rediscover: { icon: History, colors: 'from-[#C98A2E] to-[#5A3A12]' },
  'late-night': { icon: Moon, colors: 'from-[#3D3A56] to-[#121124]' },
  'fresh-on-server': { icon: Sparkles, colors: 'from-[#3FAE84] to-[#1C4D3D]' },
  blank: { icon: SlidersHorizontal, colors: 'from-[#6B7280] to-[#374151]' },
}

function MixBuilderForm({ target, showRatings = false, onCreate, onUpdate, onDone }: Omit<MixBuilderDialogProps, 'target' | 'onOpenChange'> & { target: MixBuilderTarget; onDone: () => void }) {
  const editing = target.kind === 'edit' ? target.mix : null
  const timezone = useMemo(() => browserTimeZone(), [])
  // A new mix with nothing to start from begins at the templates.
  const [step, setStep] = useState<'templates' | 'editor'>(target.kind === 'create' && !target.initial ? 'templates' : 'editor')
  const [draft, setDraft] = useState<Draft>(() => {
    if (editing) {
      return toDraft({
        name: editing.name,
        description: editing.description,
        config: editing.config ?? defaultCustomMixConfig(),
        schedule: editing.schedule ?? defaultMixSchedule(timezone),
      })
    }
    if (target.kind === 'create' && target.initial) return toDraft(target.initial)
    return toDraft(requestFromTemplate(MIX_TEMPLATES[MIX_TEMPLATES.length - 1], timezone))
  })
  const [tab, setTab] = useState<Tab>('recipe')
  const [labels, setLabels] = useState<Record<string, string>>({})
  // Problems are marked once Save was pressed, then follow each change.
  const [tried, setTried] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<{ name?: string; form?: string }>({})
  const nameRef = useRef<HTMLInputElement>(null)

  const problems = useMemo(() => problemsOf(draft), [draft])
  const shown: Problems = tried ? problems : {}
  const config = useMemo(() => toConfig(draft), [draft])
  const percents = useMemo(() => sourcePercentages(draft.sources.map(item => item.source)), [draft.sources])
  const recipeReady = !problems.sources && !problems.years && !problems.length && !problems.genres

  const settings = (patch: Partial<Draft['settings']>) => setDraft(current => ({ ...current, settings: { ...current.settings, ...patch } }))
  const filters = (patch: Partial<MixFilters>) => setDraft(current => ({ ...current, settings: { ...current.settings, filters: { ...current.settings.filters, ...patch } } }))
  const schedule = (patch: Partial<MixSchedule>) => setDraft(current => ({ ...current, schedule: { ...current.schedule, ...patch } }))
  const changeSource = (key: string, source: MixSource | null) => setDraft(current => ({
    ...current,
    sources: current.sources.flatMap(item => (item.key === key ? (source ? [{ key, source }] : []) : [item])),
  }))

  const pickTemplate = (template: MixTemplate) => {
    setDraft(toDraft(requestFromTemplate(template, timezone)))
    setTried(false)
    setTab('recipe')
    setStep('editor')
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setTried(true)
    setFailure({})
    if (problems.name) {
      nameRef.current?.focus()
      return
    }
    const where = tabOf(problems)
    if (where) {
      setTab(where)
      return
    }
    const parsed = CreateCustomMixRequest.safeParse({ name: draft.name, description: draft.description.trim() || null, config, schedule: draft.schedule })
    if (!parsed.success) {
      setFailure({ form: parsed.error.issues[0]?.message ?? 'Check the recipe and try again.' })
      return
    }
    setPending(true)
    try {
      if (editing) await onUpdate(editing.id, parsed.data)
      else await onCreate(parsed.data)
      onDone()
    } catch (error) {
      const errors = errorsFromApi(error)
      setFailure({ name: errors.name, form: errors.name ? undefined : errors.form ?? errors.config ?? errors.schedule ?? errorMessage(error) })
      setPending(false)
    }
  }

  const title = editing ? 'Edit mix' : 'New mix'
  if (step === 'templates') {
    return (
      <DialogFrame className="flex flex-col overflow-hidden sm:max-w-4xl">
        <header className="flex flex-col gap-2 p-6 pb-4 pr-12">
          <DialogTitle className="text-lg font-semibold leading-none">{title}</DialogTitle>
          <DialogPrimitive.Description className="text-sm text-muted-foreground">Start from a recipe, then make it yours. Every mix refreshes with new picks on its own schedule.</DialogPrimitive.Description>
        </header>
        <div className="min-h-0 overflow-y-auto px-6 pb-6">
          <TemplateGallery onPick={pickTemplate} />
        </div>
      </DialogFrame>
    )
  }

  const filterCount = activeFilterCount(draft.settings.filters)
  const tabError = (name: Tab) => tried && tabOf(problems) !== null && (
    (name === 'recipe' && Boolean(problems.sources)) || (name === 'filters' && Boolean(problems.years || problems.length || problems.genres)) || (name === 'schedule' && Boolean(problems.days))
  )
  const tabLabel = (name: Tab, label: string, extra?: ReactNode) => (
    <TabsTrigger value={name} className="gap-1.5">
      {label}
      {extra}
      {tabError(name) && <><span aria-hidden className="size-1.5 rounded-full bg-destructive" /><span className="sr-only">, needs attention</span></>}
    </TabsTrigger>
  )

  return (
    <DialogFrame className="flex h-[calc(100dvh-var(--dialog-inset-y)*2)] flex-col overflow-hidden sm:max-w-6xl lg:h-[min(54rem,calc(100dvh-var(--dialog-inset-y)*2))]">
      <form onSubmit={event => void submit(event)} noValidate className="flex min-h-0 flex-1 flex-col">
        <header className="flex items-start gap-3 border-b p-6 pb-4 pr-12">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <DialogTitle className="text-lg font-semibold leading-none">{title}</DialogTitle>
            <DialogPrimitive.Description className="text-sm text-muted-foreground">Blend sources, shape the feel and choose when it refreshes.</DialogPrimitive.Description>
          </div>
          {!editing && (
            <Button size="sm" variant="ghost" onClick={() => setStep('templates')}><ArrowLeft />Templates</Button>
          )}
        </header>

        {/* On a phone everything scrolls as one; from a laptop's width the preview keeps its own column. */}
        <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:overflow-hidden">
          <div className="flex min-w-0 flex-col gap-5 p-6 lg:overflow-y-auto">
            <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div className="flex flex-col gap-2">
                <Label htmlFor="mix-name">Name</Label>
                <Input ref={nameRef} id="mix-name" value={draft.name} onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} placeholder="Weekend wind-down"
                  maxLength={CUSTOM_MIX_NAME_MAX_LENGTH} aria-invalid={Boolean(shown.name || failure.name)} aria-describedby={shown.name || failure.name ? 'mix-name-message' : undefined} autoFocus={!editing} />
                {(shown.name || failure.name) && <p id="mix-name-message" className="text-xs text-destructive">{shown.name ?? failure.name}</p>}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="mix-description">Description <span className="font-normal text-muted-foreground">· optional</span></Label>
                <Input id="mix-description" value={draft.description} onChange={event => setDraft(current => ({ ...current, description: event.target.value }))} placeholder="What it’s for" maxLength={CUSTOM_MIX_DESCRIPTION_MAX_LENGTH} />
              </div>
            </div>

            <Tabs value={tab} onValueChange={value => setTab(value as Tab)} className="flex flex-col gap-4">
              <TabsList aria-label="Mix settings" className="-mx-1 border-b px-1 pb-2">
                {tabLabel('recipe', 'Recipe', <Badge tone="outline" className="px-1 py-0 tabular">{draft.sources.length}</Badge>)}
                {tabLabel('filters', 'Filters', filterCount > 0 && <Badge tone="accent" className="px-1 py-0 tabular">{filterCount}<span className="sr-only"> on</span></Badge>)}
                {tabLabel('order', 'Order & variety')}
                {tabLabel('schedule', 'Schedule')}
              </TabsList>

              <TabsContent value="recipe" className="flex flex-col gap-4 outline-none">
                <SourceBar sources={draft.sources.map(item => item.source)} percents={percents} />
                <ul aria-label="Sources" className="flex flex-col gap-3">
                  {draft.sources.map(({ key, source }, index) => (
                    <MixSourceCard
                      key={key}
                      source={source}
                      index={index}
                      percent={percents[index] ?? 0}
                      labels={labels}
                      onLabel={(id, label) => setLabels(current => ({ ...current, [id]: label }))}
                      onChange={next => changeSource(key, next)}
                      onRemove={draft.sources.length > 1 ? () => changeSource(key, null) : undefined}
                      error={shown.sources?.[key]}
                    />
                  ))}
                </ul>
                <AddSource count={draft.sources.length} onAdd={kind => setDraft(current => ({ ...current, sources: [...current.sources, keyed(defaultMixSource(kind))] }))} />
              </TabsContent>

              <TabsContent value="filters" className="outline-none">
                <FiltersEditor filters={draft.settings.filters} onChange={filters} showRatings={showRatings} problems={shown} />
              </TabsContent>

              <TabsContent value="order" className="outline-none">
                <OrderEditor settings={draft.settings} onChange={settings} />
              </TabsContent>

              <TabsContent value="schedule" className="outline-none">
                <ScheduleEditor schedule={draft.schedule} timezone={timezone} onChange={schedule} error={shown.days} />
              </TabsContent>
            </Tabs>
          </div>

          <PreviewPanel config={recipeReady ? config : null} trackCount={draft.settings.trackCount} />
        </div>

        <footer className="flex flex-col gap-3 border-t p-4 sm:px-6">
          <FormError message={failure.form} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
            <p className="text-xs text-muted-foreground sm:mr-auto">{formatMixSchedule(draft.schedule)}{draft.settings.excludeFromTaste && ' · Doesn’t affect recommendations'}</p>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button type="submit" variant="primary" pending={pending}>{editing ? 'Save' : 'Create mix'}</Button>
          </div>
        </footer>
      </form>
    </DialogFrame>
  )
}

/** The starting points: each fills the whole recipe at once, to change from there. */
function TemplateGallery({ onPick }: { onPick: (template: MixTemplate) => void }) {
  return (
    <ul aria-label="Templates" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {MIX_TEMPLATES.map(template => {
        const art = templateArt[template.id]
        const Icon = art.icon
        const blank = template.id === 'blank'
        return (
          <li key={template.id} className="flex">
            <button
              type="button"
              onClick={() => onPick(template)}
              aria-describedby={`template-${template.id}`}
              className={cn(
                'group flex w-full flex-col gap-3 rounded-xl border bg-card p-4 text-left text-card-foreground outline-none transition-colors hover:border-foreground/25 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring',
                blank && 'border-dashed bg-transparent',
              )}
            >
              <span aria-hidden className={cn('flex size-11 items-center justify-center rounded-lg bg-linear-135 text-white shadow-sm [&_svg]:size-5', art.colors)}><Icon /></span>
              <span className="flex flex-col gap-0.5">
                <span className="font-semibold leading-snug">{template.name}</span>
                <span className="text-xs font-medium text-muted-foreground">{template.tagline}</span>
              </span>
              <span id={`template-${template.id}`} className="text-xs text-muted-foreground">{template.description}</span>
              <span className="mt-auto flex flex-wrap gap-1 pt-1">
                {[...new Set(template.config.sources.map(source => source.kind))].map(kind => (
                  <Badge key={kind} tone="neutral" className="font-normal">{MIX_SOURCE_INFO[kind].label}</Badge>
                ))}
                <Badge tone="outline" className="font-normal">{template.schedule.cadence === 'manual' ? 'Manual' : formatMixSchedule(template.schedule).split(' at ')[0]}</Badge>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** Each source's share of the mix as one bar, with a key. */
function SourceBar({ sources, percents }: { sources: MixSource[]; percents: number[] }) {
  return (
    <div className="flex flex-col gap-2">
      <div aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
        {sources.map((_source, index) => (
          <span key={index} className="h-full transition-[flex-grow] duration-200 first:rounded-l-full last:rounded-r-full" style={{ flexGrow: Math.max(percents[index] ?? 0, 1), backgroundColor: sourceColor(index) }} />
        ))}
      </div>
      <ul aria-label="Share of each source" className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {sources.map((source, index) => (
          <li key={index} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: sourceColor(index) }} />
            <span className="text-muted-foreground">{MIX_SOURCE_INFO[source.kind].label}</span>
            <span className="font-medium tabular">{percents[index] ?? 0}%</span>
          </li>
        ))}
      </ul>
    </div>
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
      <span className="text-xs text-muted-foreground">{full ? `A mix blends up to ${CUSTOM_MIX_MAX_SOURCES} sources.` : 'Shares are relative: drag a slider to lean the mix toward a source.'}</span>
    </div>
  )
}

/** A titled group of filters. */
function FilterGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

const digits = (text: string, length: number) => text.replace(/\D/g, '').slice(0, length)
const notPlayedOptions: SelectOption<string>[] = [
  { value: '0', label: 'Any time' }, { value: '7', label: '7 days' }, { value: '14', label: '14 days' }, { value: '30', label: '30 days' },
  { value: '60', label: '2 months' }, { value: '90', label: '3 months' }, { value: '180', label: '6 months' }, { value: '365', label: '1 year' },
]
const ratingOptions: SelectOption<string>[] = [{ value: '0', label: 'Any' }, ...[1, 2, 3, 4, 5].map(stars => ({ value: String(stars), label: stars === 5 ? '5 stars' : `${stars}+ stars` }))]
const BPM_LOW = 40
const BPM_HIGH = 220
const percent = (value: number) => `${value}%`

function FiltersEditor({ filters, onChange, showRatings, problems }: { filters: MixFilters; onChange: (patch: Partial<MixFilters>) => void; showRatings: boolean; problems: Problems }) {
  const notPlayed = String(filters.notPlayedInDays ?? 0)
  const minutes = (seconds: number | null | undefined) => (seconds == null ? '' : String(Math.round(seconds / 60)))
  const toSeconds = (text: string) => {
    const value = Number(digits(text, 3))
    return value > 0 ? Math.min(value * 60, 7200) : null
  }
  const energy: [number, number] = [Math.round((filters.energyMin ?? 0) * 100), Math.round((filters.energyMax ?? 1) * 100)]
  const dance: [number, number] = [Math.round((filters.danceabilityMin ?? 0) * 100), Math.round((filters.danceabilityMax ?? 1) * 100)]
  const bpm: [number, number] = [filters.bpmMin ?? BPM_LOW, filters.bpmMax ?? BPM_HIGH]
  const unit = (low: number, high: number, edge: [number, number]) => [low <= edge[0] ? null : low / 100, high >= edge[1] ? null : high / 100] as const
  return (
    <div className="flex flex-col gap-7">
      <FilterGroup title="Genres" hint="Songs must match an included genre, and none left out.">
        <div className="grid gap-3 sm:grid-cols-2">
          <Control label="Include" error={problems.genres}>
            {() => <GenreField label="Include genres" values={filters.includeGenres} onChange={includeGenres => onChange({ includeGenres })} invalid={Boolean(problems.genres)} />}
          </Control>
          <Control label="Leave out">
            {() => <GenreField label="Leave out genres" values={filters.excludeGenres} onChange={excludeGenres => onChange({ excludeGenres })} invalid={Boolean(problems.genres)} />}
          </Control>
        </div>
      </FilterGroup>

      <FilterGroup title="Era" hint="By the album’s release year.">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <Input aria-label="From year" inputMode="numeric" placeholder="Any" className="w-24" value={filters.yearFrom ?? ''} aria-invalid={Boolean(problems.years)}
              onChange={event => onChange({ yearFrom: Number(digits(event.target.value, 4)) || null })} />
            <span className="text-sm text-muted-foreground">to</span>
            <Input aria-label="To year" inputMode="numeric" placeholder="Now" className="w-24" value={filters.yearTo ?? ''} aria-invalid={Boolean(problems.years)}
              onChange={event => onChange({ yearTo: Number(digits(event.target.value, 4)) || null })} />
          </div>
          {problems.years && <p role="alert" className="text-xs text-destructive">{problems.years}</p>}
        </div>
      </FilterGroup>

      <FilterGroup title="Listening">
        <div className="grid gap-2 sm:grid-cols-2">
          <SwitchRow label="Liked songs only" checked={filters.likedOnly} onCheckedChange={likedOnly => onChange({ likedOnly })} />
          <SwitchRow label="Unplayed songs only" checked={filters.unplayedOnly} onCheckedChange={unplayedOnly => onChange({ unplayedOnly })} />
          <SwitchRow label="Leave out songs you skip" hint="Songs you’ve skipped lately stay out." checked={filters.excludeSkipped} onCheckedChange={excludeSkipped => onChange({ excludeSkipped })} />
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-3">
          <Control label="Not played in the last">
            {() => <Select size="sm" label="Not played in the last" value={notPlayedOptions.some(option => option.value === notPlayed) ? notPlayed : '0'} options={notPlayedOptions} onValueChange={value => onChange({ notPlayedInDays: Number(value) || null })} />}
          </Control>
          {showRatings && (
            <Control label="Your rating">
              {() => <Select size="sm" label="Minimum rating" value={String(filters.minRating ?? 0)} options={ratingOptions} onValueChange={value => onChange({ minRating: Number(value) || null })} />}
            </Control>
          )}
        </div>
      </FilterGroup>

      <FilterGroup title="Availability & quality">
        <Control label="Songs">
          {id => (
            <Segmented labelledBy={id} value={filters.availability} onValueChange={availability => onChange({ availability })}
              options={[{ value: 'playable', label: 'Playable (incl. on-demand)' }, { value: 'owned', label: 'On this server only' }]} />
          )}
        </Control>
        <SwitchRow label="Lossless only" hint="FLAC, ALAC and other lossless files." checked={filters.losslessOnly} onCheckedChange={losslessOnly => onChange({ losslessOnly })} className="sm:max-w-sm" />
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Length</span>
          <div className="flex items-center gap-2">
            <Input aria-label="Shortest length in minutes" inputMode="numeric" placeholder="Any" className="w-20" value={minutes(filters.durationMinSec)} aria-invalid={Boolean(problems.length)}
              onChange={event => onChange({ durationMinSec: toSeconds(event.target.value) })} />
            <span className="text-sm text-muted-foreground">to</span>
            <Input aria-label="Longest length in minutes" inputMode="numeric" placeholder="Any" className="w-20" value={minutes(filters.durationMaxSec)} aria-invalid={Boolean(problems.length)}
              onChange={event => onChange({ durationMaxSec: toSeconds(event.target.value) })} />
            <span className="text-sm text-muted-foreground">minutes</span>
          </div>
          {problems.length && <p role="alert" className="text-xs text-destructive">{problems.length}</p>}
        </div>
      </FilterGroup>

      <FilterGroup title="Sonic feel" hint="From each song’s sound analysis. Songs not analyzed yet are left out once a range is narrowed.">
        <RangeRow label="Tempo" readout={bpm[0] <= BPM_LOW && bpm[1] >= BPM_HIGH ? 'Any' : `${bpm[0] <= BPM_LOW ? 'Any' : bpm[0]}–${bpm[1] >= BPM_HIGH ? 'any' : bpm[1]} BPM`}>
          <RangeSlider label="tempo" min={BPM_LOW} max={BPM_HIGH} step={5} value={bpm} format={value => `${value} BPM`}
            onValueChange={([low, high]) => onChange({ bpmMin: low <= BPM_LOW ? null : low, bpmMax: high >= BPM_HIGH ? null : high })} />
        </RangeRow>
        <RangeRow label="Energy" readout={energy[0] === 0 && energy[1] === 100 ? 'Any' : `${energy[0]}–${energy[1]}%`}>
          <RangeSlider label="energy" min={0} max={100} step={5} value={energy} format={percent}
            onValueChange={([low, high]) => {
              const [energyMin, energyMax] = unit(low, high, [0, 100])
              onChange({ energyMin, energyMax })
            }} />
        </RangeRow>
        <RangeRow label="Danceability" readout={dance[0] === 0 && dance[1] === 100 ? 'Any' : `${dance[0]}–${dance[1]}%`}>
          <RangeSlider label="danceability" min={0} max={100} step={5} value={dance} format={percent}
            onValueChange={([low, high]) => {
              const [danceabilityMin, danceabilityMax] = unit(low, high, [0, 100])
              onChange({ danceabilityMin, danceabilityMax })
            }} />
        </RangeRow>
      </FilterGroup>
    </div>
  )
}

function RangeRow({ label, readout, children }: { label: string; readout: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)_6.5rem] items-center gap-3">
      <span className="text-sm">{label}</span>
      {children}
      <span className="text-right text-sm tabular text-muted-foreground">{readout}</span>
    </div>
  )
}

function OrderEditor({ settings, onChange }: { settings: Draft['settings']; onChange: (patch: Partial<Draft['settings']>) => void }) {
  const order = MIX_ORDER_OPTIONS.find(option => option.value === settings.order)
  return (
    <div className="flex flex-col gap-6">
      <Control label="Order" hint={order?.hint}>
        {() => <Select label="Order" value={settings.order} options={MIX_ORDER_OPTIONS} onValueChange={value => onChange({ order: value })} className="w-60" />}
      </Control>
      <Control label="Songs each refresh">
        {() => (
          <div className="flex items-center gap-3 sm:max-w-md">
            <Slider label="Songs each refresh" min={CUSTOM_MIX_MIN_TRACKS} max={CUSTOM_MIX_MAX_TRACKS} step={5} value={settings.trackCount} valueText={plural(settings.trackCount, 'song')} onValueChange={trackCount => onChange({ trackCount })} />
            <span className="w-16 shrink-0 text-right text-sm font-medium tabular">{plural(settings.trackCount, 'song')}</span>
          </div>
        )}
      </Control>
      <div className="flex flex-wrap gap-x-8 gap-y-4">
        <Control label="Most songs per artist">
          {() => <Stepper label="Most songs per artist" value={settings.maxPerArtist} min={1} max={10} onValueChange={maxPerArtist => onChange({ maxPerArtist })} />}
        </Control>
        <Control label="Most songs per album">
          {() => <Stepper label="Most songs per album" value={settings.maxPerAlbum} min={1} max={10} onValueChange={maxPerAlbum => onChange({ maxPerAlbum })} />}
        </Control>
        <Control label="Avoid repeats from the last" hint="Songs picked in that many refreshes stay out.">
          {() => <Stepper label="Avoid repeats from the last" value={settings.cooldownRuns} min={0} max={12} format={runs => (runs ? plural(runs, 'refresh', 'refreshes') : 'Off')} onValueChange={cooldownRuns => onChange({ cooldownRuns })} />}
        </Control>
      </div>
      <SwitchRow
        label="Don’t affect recommendations"
        hint="Plays from this mix stay out of your taste and Home’s mixes. Great for focus, sleep or workout mixes."
        checked={settings.excludeFromTaste}
        onCheckedChange={excludeFromTaste => onChange({ excludeFromTaste })}
        className="sm:max-w-xl"
      />
    </div>
  )
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
const hourLabel = (hour: number) => (hour === 0 ? '12:00 AM' : hour < 12 ? `${hour}:00 AM` : hour === 12 ? '12:00 PM' : `${hour - 12}:00 PM`)
const hourOptions: SelectOption<string>[] = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: hourLabel(hour) }))
const ordinal = (day: number) => `${day}${day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'}`
const monthDayOptions: SelectOption<string>[] = Array.from({ length: 28 }, (_, index) => ({ value: String(index + 1), label: ordinal(index + 1) }))

function ScheduleEditor({ schedule, timezone, onChange, error }: { schedule: MixSchedule; timezone: string; onChange: (patch: Partial<MixSchedule>) => void; error?: string }) {
  const manual = schedule.cadence === 'manual'
  const toggleDay = (day: number) => onChange({
    daysOfWeek: schedule.daysOfWeek.includes(day) ? schedule.daysOfWeek.filter(other => other !== day) : [...schedule.daysOfWeek, day].sort((a, b) => a - b),
  })
  return (
    <div className="flex flex-col gap-5">
      <Control label="Refresh">
        {id => <Segmented labelledBy={id} value={schedule.cadence} options={MIX_CADENCE_OPTIONS} onValueChange={cadence => onChange({ cadence })} />}
      </Control>
      {manual
        ? <p className="text-sm text-muted-foreground">It keeps its songs until you refresh it from its page.</p>
        : (
            <>
              {schedule.cadence === 'weekly' && (
                <Control label="On" error={error}>
                  {id => (
                    <div role="group" aria-labelledby={id} className="flex flex-wrap gap-1.5">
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
                              'h-9 min-w-12 rounded-full border px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11',
                              on ? 'border-primary bg-primary text-primary-foreground' : 'border-input text-muted-foreground hover:bg-accent hover:text-foreground',
                            )}
                          >
                            {day}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </Control>
              )}
              <div className="flex flex-wrap gap-x-5 gap-y-3">
                {schedule.cadence === 'monthly' && (
                  <Control label="Day of the month">
                    {() => <Select size="sm" label="Day of the month" value={String(schedule.dayOfMonth)} options={monthDayOptions} onValueChange={value => onChange({ dayOfMonth: Number(value) })} />}
                  </Control>
                )}
                <Control label="At">
                  {() => <Select size="sm" label="Time" value={String(schedule.hour)} options={hourOptions} onValueChange={value => onChange({ hour: Number(value) })} />}
                </Control>
              </div>
              <p className="text-xs text-muted-foreground">
                Times are in {schedule.timezone}.
                {schedule.timezone !== timezone && (
                  <> <Button variant="link" size="sm" className="h-auto text-xs" onClick={() => onChange({ timezone })}>Use {timezone}</Button></>
                )}
              </p>
              <SwitchRow label="Pause schedule" hint="Keep the recipe and its songs, without refreshing for now." checked={schedule.paused} onCheckedChange={paused => onChange({ paused })} className="sm:max-w-md" />
            </>
          )}
      <p className="flex items-center gap-1.5 text-sm"><span className="text-muted-foreground">Schedule:</span><span className="font-medium">{formatMixSchedule(schedule)}</span></p>
    </div>
  )
}

/** How many sample songs the preview lists. */
const PREVIEW_ROWS = 12

/**
 * What the recipe finds now, asked again once editing pauses: how many songs and how long, and
 * the first of them. `config` is null while the recipe has a problem.
 */
function PreviewPanel({ config, trackCount }: { config: CustomMixConfig | null; trackCount: number }) {
  const api = useApi()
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
  const data = config ? preview.data : undefined
  let status: ReactNode
  if (!config) status = 'Finish the recipe to see a preview'
  else if (preview.isError && !preview.isFetching) status = 'Couldn’t preview this mix'
  else if (!data) status = 'Finding songs…'
  else if (!data.trackCount) status = 'No songs match yet'
  else status = `${plural(data.trackCount, 'song')}, ${formatTotalDuration(data.durationMs)}`

  return (
    <aside aria-labelledby="mix-preview-title" className="flex min-w-0 flex-col gap-3 border-t bg-muted/30 p-6 lg:overflow-y-auto lg:border-l lg:border-t-0">
      <div>
        <h3 id="mix-preview-title" className="text-sm font-semibold">Preview</h3>
        <p role="status" aria-live="polite" className={cn('text-sm tabular text-muted-foreground transition-opacity', waiting && data && 'opacity-60')}>{status}</p>
      </div>
      {config && preview.isError && !preview.isFetching && (
        <div className="flex flex-col items-start gap-2 rounded-lg border bg-card p-3 text-sm">
          <p className="flex items-center gap-2 text-destructive"><CircleAlert aria-hidden className="size-4" />{errorMessage(preview.error)}</p>
          <Button size="sm" variant="outline" onClick={() => void preview.refetch()}>Try again</Button>
        </div>
      )}
      {config && !data && !preview.isError && (
        <div aria-hidden className="flex flex-col gap-2.5">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="flex items-center gap-2.5"><Skeleton className="size-9 shrink-0" /><div className="flex-1 space-y-1.5"><Skeleton className="h-3 w-3/4" /><Skeleton className="h-2.5 w-1/2" /></div></div>
          ))}
        </div>
      )}
      {data && data.trackCount === 0 && (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Nothing fits this recipe right now. Try loosening the filters or adding a source.</p>
      )}
      {data && data.trackCount > 0 && (
        <>
          {data.trackCount < trackCount && (
            <p className="text-xs text-muted-foreground">Fewer than the {trackCount} songs asked for: loosen the filters or add a source for more.</p>
          )}
          <ol aria-label="Sample songs" className={cn('flex flex-col gap-1 transition-opacity', waiting && 'opacity-60')}>
            {data.tracks.slice(0, PREVIEW_ROWS).map(track => (
              <li key={track.id} className="flex items-center gap-2.5 rounded-md py-1">
                <Cover artwork={track.album?.artwork ?? null} size={96} className="size-9 shrink-0 rounded-sm" />
                <span className="min-w-0 flex-1">
                  <span dir="auto" className="block truncate text-sm">{track.title}</span>
                  <span dir="auto" className="block truncate text-xs text-muted-foreground">{track.artistCredit}</span>
                </span>
              </li>
            ))}
          </ol>
          {data.trackCount > PREVIEW_ROWS && <p className="text-xs text-muted-foreground">and {plural(data.trackCount - PREVIEW_ROWS, 'more song')}</p>}
          <p className="text-xs text-muted-foreground">A sample: each refresh picks songs afresh.</p>
        </>
      )}
    </aside>
  )
}
