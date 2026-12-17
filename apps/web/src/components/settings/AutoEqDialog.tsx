import { parametricResponseDb, responseFrequencies } from '@squirmy/client-core'
import type { AutoEqEntry, AutoEqForm } from '@squirmy/client-core/autoeq'
import type { ParametricEqualizerProfileInput } from '@squirmy/contracts'
import { Check, Headphones } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import { useSearchRows } from '@/components/music/use-search-rows'
import { Button } from '@/components/ui/button'
import { DialogContent, DialogForm } from '@/components/ui/dialog'
import { Badge, Spinner } from '@/components/ui/feedback'
import { Field, FormError, Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { plural } from '@/lib/format'
import { BYPASS_EQUALIZER_CURVE, setEqualizerPreview } from '@/player/audio-settings'
import { formatGain } from './equalizer-curve'
import { EqualizerGraph } from './EqualizerGraph'

type Catalog = typeof import('@squirmy/client-core/autoeq')
type Form = AutoEqForm | 'all'
const forms: { value: Form; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'over-ear', label: 'Over-ear' },
  { value: 'in-ear', label: 'In-ear' },
  { value: 'earbud', label: 'Earbud' },
]

export function AutoEqDialog({ outputDeviceLabel, onSave, pending, error, resetError }: {
  outputDeviceLabel?: string; onSave: (profile: ParametricEqualizerProfileInput) => void
  pending: boolean; error?: string; resetError: () => void
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [form, setForm] = useState<Form>('all')
  const [selected, setSelected] = useState<AutoEqEntry>()
  const [name, setName] = useState('')
  const [bypassed, setBypassed] = useState(false)
  const nameId = useId()
  const { fieldId, rows, onFieldKeyDown, onRowsKeyDown } = useSearchRows(first => {
    first.focus()
    first.click()
  })

  useEffect(() => {
    let live = true
    async function load() {
      try {
        const data = await import('@squirmy/client-core/autoeq')
        if (live) setCatalog(data)
      } catch {
        if (live) setFailed(true)
      }
    }
    void load()
    return () => {
      live = false
      setEqualizerPreview(null)
    }
  }, [])

  const matches = useMemo(() => query.trim() ? [] : catalog?.suggestAutoEqForOutput(outputDeviceLabel).matches
    .filter(entry => form === 'all' || entry.form === form) ?? [], [catalog, outputDeviceLabel, query, form])
  const results = useMemo(() => catalog?.searchAutoEq(query, { form, limit: 50 })
    .filter(entry => !matches.some(match => match.id === entry.id)) ?? [], [catalog, query, form, matches])

  const audition = (entry: AutoEqEntry, bypass: boolean) => {
    setBypassed(bypass)
    setEqualizerPreview(bypass ? BYPASS_EQUALIZER_CURVE : { mode: 'parametric', filters: entry.filters, preampDb: entry.preampDb })
  }

  // Arrow keys move among presets. Tab goes straight from the selected preset to A/B.
  const entries = [...matches, ...results]
  const tabStop = entries.find(entry => entry.id === selected?.id) ?? entries[0]
  const row = (entry: AutoEqEntry) => (
    <button type="button" key={entry.id} data-search-row tabIndex={entry === tabStop ? 0 : -1} aria-pressed={entry.id === selected?.id} disabled={pending}
      className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-primary/10"
      onClick={() => {
        if (entry.id !== selected?.id) {
          setSelected(entry)
          setName(entry.name.slice(0, 60))
          resetError()
        }
        audition(entry, false)
      }}>
      <span className="min-w-0 flex-1">
        <span className="block wrap-anywhere text-sm font-medium">{entry.name}</span>
        <span className="block wrap-anywhere text-xs text-muted-foreground">{catalog?.autoEqSourceLabel(entry)}</span>
      </span>
      <Sparkline filters={entry.filters} active={entry.id === selected?.id} />
      {entry.id === selected?.id && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
    </button>
  )

  return (
    <DialogContent title="AutoEq headphones" className="@container p-4 sm:max-w-4xl sm:p-6"
      description="Choose a preset to hear it on this output. Close without saving to restore your EQ.">
      <div className="flex flex-wrap items-center gap-2">
        <Input id={fieldId} onKeyDown={onFieldKeyDown} aria-label="Search headphones" type="search" autoFocus placeholder="Search headphones"
          value={query} onChange={event => setQuery(event.target.value)} className="flex-1 basis-56" />
        {catalog && <span className="text-xs tabular text-muted-foreground">{catalog.autoEqCount().toLocaleString()} presets</span>}
      </div>
      <div role="group" aria-label="Headphone type" className="flex flex-wrap gap-1">
        {forms.map(option => <Button key={option.value} size="sm" variant={form === option.value ? 'secondary' : 'ghost'}
          className="rounded-full px-2.5" aria-pressed={form === option.value} onClick={() => setForm(option.value)}>{option.label}</Button>)}
      </div>
      {failed ? <FormError message="Couldn’t load AutoEq. Close and reopen this dialog to try again." />
        : !catalog ? <Spinner label="Loading headphone presets" className="mx-auto my-12" /> : (
        <div className="grid min-w-0 gap-4 @[40rem]:min-h-[26rem] @[40rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div key={`${form}:${query}`} ref={rows} onKeyDown={onRowsKeyDown} role="group" aria-label="Headphone presets"
            className={`min-w-0 overflow-y-auto overscroll-contain rounded-xl border p-1 @[40rem]:h-0 @[40rem]:min-h-full ${selected ? 'h-40' : 'h-72'}`}>
            {matches.length > 0 && <>
              <h3 className="wrap-anywhere px-3 py-2 text-xs font-semibold text-primary">Matches your {outputDeviceLabel}</h3>
              {matches.map(row)}
              <h3 className="mt-1 border-t px-3 py-2 text-xs font-semibold text-muted-foreground">More presets</h3>
            </>}
            {results.map(row)}
            {!results.length && !matches.length && <p role="status" className="p-3 text-sm text-muted-foreground">No matching headphones. Try a different model or type.</p>}
          </div>
          {selected ? <div className="min-w-0 space-y-3 rounded-xl border bg-card p-3 @[40rem]:p-4">
            <div className="space-y-1">
              <h3 className="wrap-anywhere font-semibold">{selected.name}</h3>
              <Badge tone="outline" className="max-w-full wrap-anywhere whitespace-normal">{catalog.autoEqSourceLabel(selected)}</Badge>
            </div>
            <EqualizerGraph filters={selected.filters} />
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="tabular text-muted-foreground">{plural(selected.filters.length, 'filter')} · Preamp {formatGain(selected.preampDb)} dB</span>
              <label className="flex items-center gap-2 font-medium">
                {bypassed ? 'Bypassed (Original)' : 'Hearing AutoEq'}
                <Switch aria-label="Hear AutoEq" checked={!bypassed} onCheckedChange={enabled => audition(selected, !enabled)} />
              </label>
            </div>
            <DialogForm submitLabel="Save profile" errors={{ form: error }} disabled={!name.trim()} pending={pending}
              onSubmit={() => onSave(catalog.autoEqToProfileInput(selected, name))}>
              <Field htmlFor={nameId} label="Profile name">
                <Input id={nameId} value={name} maxLength={60} disabled={pending}
                  onChange={event => { setName(event.target.value); if (error) resetError() }} />
              </Field>
            </DialogForm>
          </div> : <div className="hidden flex-col items-center justify-center gap-3 rounded-xl border bg-card p-6 text-center text-sm text-muted-foreground @[40rem]:flex">
            <Headphones aria-hidden className="size-9" strokeWidth={1.5} />
            Select headphones to preview their response curve.
          </div>}
        </div>
      )}
    </DialogContent>
  )
}

const sparkFrequencies = responseFrequencies(24)

function Sparkline({ filters, active }: { filters: AutoEqEntry['filters']; active: boolean }) {
  const response = useMemo(() => parametricResponseDb(filters, sparkFrequencies), [filters])
  const limit = Math.max(12, ...response.map(Math.abs))
  const path = response.map((db, i) => `${i ? 'L' : 'M'}${(i / (response.length - 1)) * 40} ${10 - (db / limit) * 8}`).join(' ')
  return (
    <svg aria-hidden viewBox="0 0 40 20" className={`h-5 w-10 shrink-0 ${active ? 'text-primary' : 'text-muted-foreground/70'}`}>
      <path d="M0 10H40" stroke="currentColor" strokeDasharray="2 2" opacity={0.35} />
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
