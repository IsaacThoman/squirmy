import { audioTierLabel } from '@squirmy/client-core'
import { normalizeAudioFormats } from '@squirmy/contracts/runtime'
import type { AudioFormatRule, AudioTier } from '@squirmy/contracts'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { Switch } from '@/components/ui/switch'

const tierDescriptions: Record<AudioTier, string> = {
  hi_res_lossless: '24-bit or above 48 kHz lossless',
  lossless: '16-bit lossless',
  lossy: 'AAC, MP3 or Opus',
  dolby_atmos: 'Spatial audio on supported devices',
}

/**
 * Prioritized audio format list for Settings → Playback: reorder the four quality tiers and
 * choose which ones the server fetches on demand when missing.
 */
export function AudioFormatSettings({
  formats,
  onChange,
}: {
  formats: readonly AudioFormatRule[] | undefined
  onChange: (next: AudioFormatRule[]) => void
}) {
  const rules = normalizeAudioFormats(formats)

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= rules.length) return
    const next = [...rules]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item!)
    onChange(next)
  }

  const toggleAcquire = (tier: AudioTier, acquireOnDemand: boolean) => {
    onChange(rules.map(rule => (rule.tier === tier ? { ...rule, acquireOnDemand } : rule)))
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div>
        <div id="audio-format-heading" className="text-sm font-medium leading-tight">Audio format</div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Plays the highest-ranked format your device supports, acquiring enabled formats on demand when missing and falling back down the list.
        </p>
      </div>
      <ol aria-labelledby="audio-format-heading" className="divide-y rounded-lg border bg-card/40">
        {rules.map((rule, index) => {
          const label = audioTierLabel(rule.tier)
          const switchId = `audio-format-acquire-${rule.tier}`
          return (
            <li key={rule.tier} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5 @sm:flex-nowrap">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium tabular-nums text-muted-foreground">
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium leading-tight">{label}</div>
                  <div className="text-xs text-muted-foreground">{tierDescriptions[rule.tier]}</div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <label htmlFor={switchId} className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
                  <span>Acquire on demand</span>
                  <Switch
                    id={switchId}
                    aria-label={`Acquire ${label} on demand`}
                    checked={rule.acquireOnDemand}
                    onCheckedChange={checked => toggleAcquire(rule.tier, checked)}
                  />
                </label>
                <div className="flex items-center gap-0.5 border-l pl-1.5">
                  <IconButton
                    size="sm" className="pointer-coarse:size-11"
                    label={`Move ${label} up`}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ChevronUp />
                  </IconButton>
                  <IconButton
                    size="sm" className="pointer-coarse:size-11"
                    label={`Move ${label} down`}
                    disabled={index === rules.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ChevronDown />
                  </IconButton>
                </div>
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
