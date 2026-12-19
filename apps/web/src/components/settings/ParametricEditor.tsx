import { MAX_PARAMETRIC_FILTERS } from '@squirmy/contracts/runtime'
import type { ParametricFilter, ParametricFilterType } from '@squirmy/contracts'
import { FileUp, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Select, type SelectOption } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { EQ_Q } from '@/player/engine/equalizer'
import type { ParametricCurve } from './equalizer-curve'
import { EqualizerGraph } from './EqualizerGraph'
import { CopyEqualizer } from './EqualizerText'

const filterTypes: SelectOption<ParametricFilterType>[] = [
  { value: 'peaking', label: 'Peak' },
  { value: 'lowshelf', label: 'Low shelf' },
  { value: 'highshelf', label: 'High shelf' },
]

export function ParametricEditor({ curve, pending, onChange, onImport }: {
  curve: ParametricCurve; pending: boolean; onChange: (curve: ParametricCurve) => void; onImport: () => void
}) {
  const { filters, source } = curve
  const [focused, setFocused] = useState<number>()
  const [hovered, setHovered] = useState<number>()
  const change = (filters: ParametricFilter[]) => onChange({ ...curve, filters })
  return (
    <div className="@container space-y-3">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
        <span className="mr-auto w-full text-sm font-medium @[21rem]:w-auto">Parametric EQ</span>
        <Button size="sm" variant="ghost" disabled={pending} onClick={onImport}><FileUp aria-hidden />Import .txt</Button>
        <CopyEqualizer curve={curve} />
      </div>
      {source && <p className="wrap-anywhere text-xs text-muted-foreground">{source}</p>}
      <EqualizerGraph filters={filters} highlight={hovered ?? focused} />
      <div className="divide-y @[27rem]:space-y-2 @[27rem]:divide-none">
        {filters.map((filter, index) => {
          const update = (patch: Partial<ParametricFilter>) => change(filters.map((f, i) => index === i ? { ...f, ...patch } : f))
          const label = `Filter ${index + 1}`
          return (
            <div key={index} role="group" aria-label={label}
              onMouseEnter={() => setHovered(index)} onMouseLeave={() => setHovered(undefined)}
              onFocus={() => setFocused(index)} onBlur={() => setFocused(undefined)}
              className="grid grid-cols-[auto_1fr_auto] items-center gap-2 py-3 first:pt-0 last:pb-0 @[27rem]:grid-cols-[auto_7rem_1fr_auto] @[27rem]:items-end @[27rem]:py-0">
              <div className="flex h-8 items-center pointer-coarse:h-11">
                <Switch checked={filter.enabled !== false} aria-label={`Enable filter ${index + 1}`} disabled={pending} onCheckedChange={enabled => update({ enabled })} />
              </div>
              <Select label={`${label} type`} size="sm" className="w-full gap-1 px-2" options={filterTypes}
                value={filter.type} disabled={pending} onValueChange={type => update({ type })} />
              <div className="col-span-full row-start-2 grid min-w-0 grid-cols-3 gap-2 @[27rem]:col-auto @[27rem]:row-auto">
                <FilterValue label={`${label} frequency (Hz)`} unit="Hz" min={10} max={24000} step={1} value={filter.frequencyHz}
                  first={index === 0} disabled={pending} change={frequencyHz => update({ frequencyHz })} />
                <FilterValue label={`${label} gain (dB)`} unit="dB" min={-24} max={24} step={0.1} value={filter.gainDb}
                  first={index === 0} disabled={pending} change={gainDb => update({ gainDb })} />
                <FilterValue label={`${label} Q`} unit="Q" min={0.1} max={20} step={0.01} value={filter.q}
                  first={index === 0} disabled={pending} change={q => update({ q })} />
              </div>
              <IconButton label={`Delete filter ${index + 1}`} size="sm" className="pointer-coarse:h-11" disabled={pending}
                onClick={() => change(filters.filter((_, i) => i !== index))}><Trash2 /></IconButton>
            </div>
          )
        })}
      </div>
      <div className="flex items-center justify-between">
        <Button variant="outline" size="sm" disabled={pending || filters.length >= MAX_PARAMETRIC_FILTERS}
          onClick={() => change([...filters, { type: 'peaking', frequencyHz: 1000, gainDb: 0, q: EQ_Q }])}>
          <Plus aria-hidden />Add filter
        </Button>
        <span className="text-xs tabular text-muted-foreground">{filters.length} / {MAX_PARAMETRIC_FILTERS}</span>
      </div>
    </div>
  )
}

/** Allow partial numbers while typing, but only play and save values in range. */
function FilterValue({ label, unit, min, max, step, value, first, disabled, change }: {
  label: string; unit: string; min: number; max: number; step: number; value: number
  first: boolean; disabled: boolean; change: (value: number) => void
}) {
  const [editing, setEditing] = useState<string>()
  return (
    <label className="min-w-0">
      <span aria-hidden className={`mb-1 block text-center text-xs text-muted-foreground ${first ? '' : '@[27rem]:hidden'}`}>{unit}</span>
      <Input type="number" aria-label={label} min={min} max={max} step={step} disabled={disabled} value={editing ?? value}
        className="h-8 px-1 text-center tabular [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        onBlur={event => {
          const next = event.target.valueAsNumber
          if (next < min || next > max) change(Math.min(max, Math.max(min, next)))
          setEditing(undefined)
        }}
        onChange={event => {
          const next = event.target.valueAsNumber
          setEditing(event.target.value)
          if (next >= min && next <= max) change(next)
        }} />
    </label>
  )
}
