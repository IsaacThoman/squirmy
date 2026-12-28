import type { SearchFilter } from '@squirmy/client-core'
import type { SearchFacets } from '@squirmy/contracts'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { pillClass } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { filterLabels } from './search-row'

export function Filters({ value, onChange, guest, filters = Object.keys(filterLabels) as SearchFilter[] }: { guest?: boolean; filters?: readonly SearchFilter[]; value: SearchFilter; onChange: (filter: SearchFilter) => void }) {
  return (
    <div role="group" aria-label="Show" className="scrollbar-none -mx-1 -my-1 flex gap-1.5 overflow-x-auto px-1 py-1">
      {filters.filter(filter => !guest || (filter !== 'playlist' && filter !== 'mix')).map(filter => (
        <button
          key={filter}
          type="button"
          aria-pressed={filter === value}
          data-state={filter === value ? 'active' : undefined}
          onClick={() => onChange(filter)}
          className={cn(pillClass, 'rounded-full border px-3.5 data-[state=active]:border-transparent')}
        >
          {filterLabels[filter]}
        </button>
      ))}
    </div>
  )
}

const currentDecade = Math.floor(new Date().getFullYear() / 10) * 10
const decades = Array.from({ length: (currentDecade - 1900) / 10 + 1 }, (_, i) => currentDecade - i * 10)

export function FacetControls({ value, onChange, guest }: { guest?: boolean; value: SearchFacets; onChange: (facets: SearchFacets) => void }) {
  const shownDecades = value.decade && !decades.includes(value.decade) ? [value.decade, ...decades] : decades
  return (
    <div role="group" aria-label="Filter music" className="flex flex-wrap items-center gap-2">
      <Select label="Audio quality" size="sm" value={value.quality ?? 'any'}
        options={[{ value: 'any', label: 'Any quality' }, { value: 'lossless', label: 'Lossless' }, { value: 'hi-res', label: 'Hi-res' }]}
        onValueChange={quality => onChange({ ...value, quality: quality === 'any' ? undefined : quality })} />
      <Select label="Release decade" size="sm" value={value.decade?.toString() ?? 'any'}
        options={[{ value: 'any', label: 'Any decade' }, ...shownDecades.map(decade => ({ value: String(decade), label: `${decade}s` }))]}
        onValueChange={decade => onChange({ ...value, decade: decade === 'any' ? undefined : Number(decade) })} />
      {!guest && <button type="button" className={cn(pillClass, 'rounded-full border px-3.5 data-[state=active]:border-transparent')}
        aria-pressed={Boolean(value.liked)} data-state={value.liked ? 'active' : undefined}
        onClick={() => onChange({ ...value, liked: !value.liked })}>Liked only</button>}
      {Boolean(value.quality || value.decade || (!guest && value.liked)) && (
        <Button variant="ghost" size="sm" onClick={() => onChange({})}>Clear filters</Button>
      )}
    </div>
  )
}
