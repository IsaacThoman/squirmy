import { MILKDROP_PRESETS, milkdropPreset } from '@squirmy/client-core'
import { Check, Shuffle, SkipBack, SkipForward } from 'lucide-react'
import { useState } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { SearchField } from '@/components/ui/search-field'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cycleIntervals, type VisualizerDisplay } from './use-visualizer-preference'

const intervals = cycleIntervals.map(seconds => ({
  value: String(seconds), label: seconds === 120 ? '2 min' : `${seconds} s`,
}))
const touchSize = 'max-md:size-11 pointer-coarse:size-11'

export function MilkdropPresetPicker({ display }: { display: VisualizerDisplay }) {
  const active = milkdropPreset(display.presetId)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState('featured')
  const search = query.trim().toLowerCase()
  const all = MILKDROP_PRESETS.filter(preset => `${preset.name} ${preset.author}`.toLowerCase().includes(search))
  const featured = all.filter(preset => preset.featured)
  return (
    <>
      <div className="flex items-center gap-1 px-1">
        <div className="min-w-0 flex-1 pl-1">
          <p className="truncate text-sm font-semibold" title={active.name}>{active.name}</p>
          <p className="truncate text-xs text-muted-foreground">{active.author}</p>
        </div>
        <IconButton label="Previous preset" aria-keyshortcuts="[ ," className={touchSize} onClick={display.prevPreset}><SkipBack /></IconButton>
        <IconButton label="Next preset" aria-keyshortcuts="] ." className={touchSize} onClick={display.nextPreset}><SkipForward /></IconButton>
        <IconButton label="Random preset" aria-keyshortcuts="R" className={touchSize} onClick={display.randomPreset}><Shuffle /></IconButton>
      </div>
      <div className="flex min-h-11 items-center justify-between gap-2 px-2 text-sm">
        <label className="flex min-h-11 items-center gap-3">
          <Switch checked={display.autoCycle} disabled={display.reducedMotion} onCheckedChange={display.toggleAutoCycle} />
          Auto-cycle
        </label>
        {display.reducedMotion
          ? <span className="text-right text-xs text-muted-foreground">Paused for reduced motion</span>
          : <Select label="Cycle interval" size="sm" options={intervals} value={String(display.cycleSeconds)}
              onValueChange={value => display.setCycleSeconds(Number(value))} />}
      </div>
      <SearchField placeholder="Search presets or authors" value={query} onValueChange={value => {
        setQuery(value)
        // A new search always starts with the whole collection.
        if (!search && value.trim()) setTab('all')
      }} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Presets">
          <TabsTrigger value="featured">Featured <span className="text-xs text-muted-foreground">{featured.length}</span></TabsTrigger>
          <TabsTrigger value="all">All <span className="text-xs text-muted-foreground">{all.length}</span></TabsTrigger>
        </TabsList>
        {(['featured', 'all'] as const).map(group => {
          const presets = group === 'featured' ? featured : all
          return (
            <TabsContent key={group} value={group} className="mt-1 max-h-[min(21rem,43dvh)] overflow-y-auto outline-none">
              {presets.map(preset => (
                <button
                  type="button" key={preset.id} aria-pressed={preset.id === active.id}
                  onClick={() => display.selectPreset(preset.id)}
                  className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-accent"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{preset.name}</span>
                    <span className="block text-xs text-muted-foreground">{preset.author}</span>
                  </span>
                  {preset.id === active.id && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
                </button>
              ))}
              {!presets.length && <p className="py-6 text-center text-sm text-muted-foreground">No matching presets</p>}
            </TabsContent>
          )
        })}
      </Tabs>
    </>
  )
}
