import { formatDuration } from '@/lib/format'

export function PlaybackProgress({ position, durationMs }: { position: number; durationMs: number }) {
  const share = Math.min(1, Math.max(0, position / Math.max(durationMs, 1)))
  return (
    <div className="flex items-center gap-2 text-[11px] tabular text-muted-foreground">
      <span className="min-w-8 text-right">{formatDuration(position)}</span>
      <div aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-input">
        <div className="h-full origin-left rounded-full bg-foreground" style={{ transform: `scaleX(${share})` }} />
      </div>
      <span className="min-w-8">{durationMs ? formatDuration(durationMs) : '–'}</span>
    </div>
  )
}
