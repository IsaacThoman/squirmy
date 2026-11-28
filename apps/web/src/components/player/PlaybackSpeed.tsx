import { Gauge } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu } from '@/components/ui/menu'
import type { Player } from '@/player/player-context'

const rates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

export function PlaybackSpeed({ player: { state, controls }, compact = false }: { player: Player; compact?: boolean }) {
  const rate = state.rate ?? 1
  if (!state.canSetRate || (compact && rate === 1)) return null

  const label = `Playback speed, ${rate}×`
  return (
    <DropdownMenu
      side="top"
      entries={[
        { kind: 'label', label: 'Playback speed' },
        ...rates.map(value => ({
          label: `${value}×`,
          checked: value === rate,
          onSelect: () => controls.setRate?.(value),
        })),
      ]}
      trigger={rate === 1
        ? <IconButton label={label} className="max-md:size-11 pointer-coarse:size-11"><Gauge /></IconButton>
        : <button type="button" aria-label={label} title={label}
            className="inline-flex h-8 shrink-0 items-center rounded-full bg-accent px-2.5 text-xs font-medium tabular-nums text-primary outline-none hover:bg-accent/80 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11">
            {rate}×
          </button>}
    />
  )
}
