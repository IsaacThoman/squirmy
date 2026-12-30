import { CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/feedback'
import { cn } from '@/lib/utils'
import type { PlayerStatus } from '@/player/status'

/**
 * The player's status line, under the song: a song skipped, playback stopped and why, a
 * radio starting, a queue or playlist edit with its Undo. A polite live region that stays mounted while
 * empty, so screen readers announce what appears in it; it takes no room while there is
 * nothing to say. What a menu has read out already shows beside the region, not in it.
 */
export function PlayerStatusLine({ status, className }: { status: PlayerStatus | null | undefined; className?: string }) {
  const text = status && (status.detail ? `${status.message}. ${status.detail}` : status.message)
  const line = status && (
    <p title={text ?? undefined} data-tone={status.tone} className={cn('flex min-w-0 items-center gap-1.5 text-xs text-foreground', className)}>
      {status.tone === 'busy' && <Spinner label={null} className="size-3 shrink-0 text-current" />}
      {status.tone === 'error' && <CircleAlert aria-hidden className="size-3 shrink-0 text-destructive" />}
      <span className="truncate">{text}</span>
      {status.action && (
        <Button variant="link" size="sm" onClick={status.action.run} className="text-xs font-medium">
          {status.action.label}
        </Button>
      )}
    </p>
  )
  return (
    <>
      <div role="status" className="contents">{!status?.announced && line}</div>
      {status?.announced && line}
    </>
  )
}
