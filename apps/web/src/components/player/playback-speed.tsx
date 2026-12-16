import { Gauge } from 'lucide-react'
import type { MenuEntry } from '@/components/ui/menu'
import type { Player } from '@/player/player-context'

export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const

/** Submenu entry for Now Playing's overflow menu so playback speed stays out of the main transport row. */
export function playbackSpeedMenuEntries({ state, controls }: {
  state: Pick<Player['state'], 'canSetRate' | 'rate'>
  controls: Pick<Player['controls'], 'setRate'>
}): MenuEntry[] {
  if (!state.canSetRate) return []
  const rate = state.rate ?? 1
  return [{
    kind: 'submenu',
    label: rate === 1 ? 'Playback speed' : `Playback speed, ${rate}×`,
    icon: <Gauge />,
    items: PLAYBACK_SPEEDS.map(value => ({
      label: `${value}×`,
      checked: value === rate,
      onSelect: () => controls.setRate?.(value),
    })),
  }]
}
