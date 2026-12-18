import { CircleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/feedback'
import { cn } from '@/lib/utils'
import type { PlayerStatus } from '@/player/status'

/**
 * The player's status line, under the song: a song skipped, playback stopped and why, a
 * radio starting, a queue edit with its Undo. A polite live region that stays mounted while
 * empty, so screen readers announce what appears in it; it takes no room while there is
 * nothing to say.
 */
export function PlayerStatusLine({ status, nowPlaying, className }: { status: PlayerStatus | null | undefined; nowPlaying?: string; className?: string }) {
  // Share the existing live region. A playback error or Undo always takes priority.
  const [announced, setAnnounced] = useState<string>()
  useEffect(() => {
    if (!nowPlaying) return
    const timeout = window.setTimeout(() => setAnnounced(nowPlaying), 500)
    return () => window.clearTimeout(timeout)
  }, [nowPlaying])
  const text = status && (status.detail ? `${status.message}. ${status.detail}` : status.message)
  return (
    <div role="status" className="contents">
      {!status && nowPlaying && announced === nowPlaying && <span className="sr-only">Now playing {announced}</span>}
      {status && (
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
      )}
    </div>
  )
}
