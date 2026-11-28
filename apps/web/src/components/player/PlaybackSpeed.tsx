import { DropdownMenu } from '@/components/ui/menu'
import type { Player } from '@/player/player-context'
import { PLAYBACK_SPEEDS } from './playback-speed'

/**
 * The player bar's indicator while playback speed differs from 1×. At normal 1× speed nothing is
 * shown; clicking the pill lets you adjust or reset the speed.
 */
export function PlaybackSpeedChip({ player: { state, controls } }: { player: Player }) {
  const rate = state.rate ?? 1
  if (!state.canSetRate || rate === 1) return null

  const label = `Playback speed, ${rate}×`
  return (
    <DropdownMenu
      side="top"
      entries={[
        { kind: 'label', label: 'Playback speed' },
        ...PLAYBACK_SPEEDS.map(value => ({
          label: `${value}×`,
          checked: value === rate,
          onSelect: () => controls.setRate?.(value),
        })),
      ]}
      trigger={(
        <button
          type="button"
          aria-label={label}
          title={label}
          className="inline-flex h-8 shrink-0 items-center rounded-full bg-accent px-2.5 text-xs font-medium tabular-nums text-primary outline-none hover:bg-accent/80 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
        >
          {rate}×
        </button>
      )}
    />
  )
}
