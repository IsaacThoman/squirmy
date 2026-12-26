import { MILKDROP_PRESETS, milkdropPreset, type MilkdropCycleSource } from '@squirmy/client-core'
import { Check, Heart, Shuffle, SkipBack, SkipForward } from 'lucide-react'
import { useState } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { SearchField } from '@/components/ui/search-field'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger, pillClass } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { cycleIntervals, type VisualizerDisplay } from './use-visualizer-preference'

const intervals = cycleIntervals.map(seconds => ({
  value: String(seconds), label: seconds === 120 ? '2 min' : `${seconds} s`,
}))
const touchSize = 'max-md:size-11 pointer-coarse:size-11'

const cycleSources: readonly { id: MilkdropCycleSource; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'liked', label: 'Liked' },
]

export function MilkdropPresetPicker({ display }: { display: VisualizerDisplay }) {
  const active = milkdropPreset(display.presetId)
  const activeLiked = display.isLiked(active.id)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<'liked' | 'all'>(() => (display.likedPresets.length > 0 ? 'liked' : 'all'))
  const search = query.trim().toLowerCase()
  const matches = (preset: { name: string; author: string }) => `${preset.name} ${preset.author}`.toLowerCase().includes(search)
  const all = MILKDROP_PRESETS.filter(matches)
  const liked = display.likedPresets.filter(matches)
  const likedTotal = display.likedPresets.length
  return (
    <>
      <div className="flex items-center gap-1 px-1">
        <div className="min-w-0 flex-1 pl-1">
          <p className="truncate text-sm font-semibold" title={active.name}>{active.name}</p>
          <p className="truncate text-xs text-muted-foreground">{active.author}</p>
        </div>
        <IconButton
          label={activeLiked ? 'Unlike current preset' : 'Like current preset'}
          pressed={activeLiked}
          className={cn(touchSize, activeLiked && 'text-primary hover:text-primary')}
          onClick={() => display.toggleLiked(active.id)}
        >
          <Heart fill={activeLiked ? 'currentColor' : 'none'} />
        </IconButton>
        <IconButton label="Previous preset" aria-keyshortcuts="[ ," className={touchSize} onClick={display.prevPreset}><SkipBack /></IconButton>
        <IconButton label="Next preset" aria-keyshortcuts="] ." className={touchSize} onClick={display.nextPreset}><SkipForward /></IconButton>
        <IconButton label="Random preset" aria-keyshortcuts="R" className={touchSize} onClick={display.randomPreset}><Shuffle /></IconButton>
      </div>
      <div className="flex flex-col gap-1 px-2 text-sm">
        <div className="flex min-h-10 items-center justify-between gap-2">
          <label className="flex min-h-10 items-center gap-3">
            <Switch checked={display.autoCycle} disabled={display.reducedMotion} onCheckedChange={display.toggleAutoCycle} />
            Auto-cycle
          </label>
          {display.reducedMotion
            ? <span className="text-right text-xs text-muted-foreground">Paused for reduced motion</span>
            : <Select label="Cycle interval" size="sm" options={intervals} value={String(display.cycleSeconds)}
                onValueChange={value => display.setCycleSeconds(Number(value))} />}
        </div>
        <div className="flex min-h-10 items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Cycle</span>
            <div role="group" aria-label="Cycle presets" className="flex gap-0.5 rounded-lg bg-white/5 p-0.5">
              {cycleSources.map(({ id, label }) => {
                const disabled = id === 'liked' && likedTotal === 0 && display.cycleSource !== 'liked'
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={display.cycleSource === id}
                    title={disabled ? 'Like at least one preset to cycle liked presets' : undefined}
                    className={cn(
                      pillClass,
                      'h-7 px-2.5 text-xs aria-pressed:bg-white/15 aria-pressed:font-semibold aria-pressed:text-foreground disabled:pointer-events-none disabled:opacity-40',
                    )}
                    onClick={() => display.setCycleSource(id)}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>
          <label className="flex min-h-10 items-center gap-2.5">
            <Switch checked={display.randomize} onCheckedChange={display.toggleRandomize} />
            Randomize
          </label>
        </div>
      </div>
      <SearchField placeholder="Search presets or authors" value={query} onValueChange={value => {
        setQuery(value)
        // A new search always starts with the whole collection.
        if (!search && value.trim()) setTab('all')
      }} />
      <Tabs value={tab} onValueChange={value => setTab(value === 'liked' ? 'liked' : 'all')}>
        <TabsList aria-label="Presets">
          <TabsTrigger value="liked">Liked <span className="text-xs text-muted-foreground">{liked.length}</span></TabsTrigger>
          <TabsTrigger value="all">All <span className="text-xs text-muted-foreground">{all.length}</span></TabsTrigger>
        </TabsList>
        {(['liked', 'all'] as const).map(group => {
          const presets = group === 'liked' ? liked : all
          return (
            <TabsContent key={group} value={group} className="mt-1 max-h-[min(21rem,43dvh)] overflow-y-auto outline-none">
              {presets.map(preset => {
                const isActive = preset.id === active.id
                const isLiked = display.isLiked(preset.id)
                return (
                  <div
                    key={preset.id}
                    className={cn('flex items-center gap-1 rounded-md pr-1 hover:bg-accent/60', isActive && 'bg-accent')}
                  >
                    <button
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => display.selectPreset(preset.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{preset.name}</span>
                        <span className="block text-xs text-muted-foreground">{preset.author}</span>
                      </span>
                      {isActive && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
                    </button>
                    <IconButton
                      label={isLiked ? `Unlike ${preset.name}` : `Like ${preset.name}`}
                      pressed={isLiked}
                      onClick={() => display.toggleLiked(preset.id)}
                      className={cn('shrink-0', touchSize, isLiked ? 'text-primary hover:text-primary' : 'text-muted-foreground hover:text-foreground')}
                    >
                      <Heart fill={isLiked ? 'currentColor' : 'none'} className="size-4" />
                    </IconButton>
                  </div>
                )
              })}
              {!presets.length && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {group === 'liked' && !search
                    ? 'No liked presets yet. Heart presets to build your rotation.'
                    : 'No matching presets'}
                </p>
              )}
            </TabsContent>
          )
        })}
      </Tabs>
    </>
  )
}
