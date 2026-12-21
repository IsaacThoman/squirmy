import { Volume2, WifiOff } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/feedback'
import { isDesktopRuntime } from '@/lib/desktop'
import { useOffline } from '@/offline/context'
import { useAudioUnlock } from '@/player/engine/engine-context'
import { useRealtime } from '@/realtime/realtime-context'

/**
 * Small floating notices above the player (`--player-height`): a lost connection, audio held back
 * by the browser. Nothing else floats over the page, so nothing covers them.
 * The status regions stay mounted while empty: screen readers announce what appears in a live
 * region they already know, and often miss one that arrives with its text. They sit above
 * dialogs, so "Enable audio" can be pressed from Now Playing, where play is pressed most.
 */
export function ShellNotices() {
  const { down } = useRealtime()
  const offline = useOffline()
  const audio = useAudioUnlock()
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--player-height,0px)+1rem)] z-[60] flex flex-col items-center gap-2 px-4">
      <div role="status" className="contents">
        {down && !offline && (
          <Notice icon={<WifiOff />}>
            <span>Reconnecting to the server…</span>
            <Spinner className="size-4" label={null} />
          </Notice>
        )}
      </div>
      <div role="status" className="contents">
        {audio.blocked && (
          <Notice icon={<Volume2 />}>
            <span>{isDesktopRuntime() ? 'Audio is blocked on this computer' : 'Your browser is holding back audio'}</span>
            <Button size="sm" variant="primary" className="-my-0.5 -mr-1.5 h-7" onClick={audio.unlock}>Enable audio</Button>
          </Notice>
        )}
      </div>
    </div>
  )
}

function Notice({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="pointer-events-auto flex min-h-9 animate-enter items-center gap-2.5 rounded-lg border bg-popover py-1.5 pl-3 pr-3 text-sm text-popover-foreground shadow-lg [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
      {icon}{children}
    </div>
  )
}
