import type { AudioFormat } from '@squirmy/client-core'
import { cn } from '@/lib/utils'

const pill = 'inline-flex items-center rounded-[5px] bg-format-pill px-1.5 py-px text-[11px] font-semibold leading-4 tracking-wide whitespace-nowrap text-format-pill-foreground'

/**
 * The format in a small pill, as Apple Music badges what it plays but in words alone: "FLAC",
 * "AAC 256kbps" (client-core's `streamFormat` and `albumFormat`). A translucent fill of the text
 * color (`--color-format-pill`, from client-core's artwork palette over a cover's backdrop), so
 * there it is white on white in dark appearance and black on black in light. With `onOpen` it is a button, which Now Playing's opens Track info with.
 */
export function FormatPill({ format, onOpen, className }: { format: AudioFormat | null; onOpen?: () => void; className?: string }) {
  if (!format) return null
  if (!onOpen) return <span role="img" aria-label={format.accessibilityLabel} className={cn(pill, className)}>{format.label}</span>
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={`${format.accessibilityLabel}, track info`}
      onClick={onOpen}
      className={cn(pill, 'touch-target relative outline-none transition-colors hover:bg-foreground/20 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', className)}
    >
      {format.label}
    </button>
  )
}
