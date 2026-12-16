import { WifiOff } from 'lucide-react'
import { Link, useMatch } from 'react-router'
import { useOffline, useOfflineDownloads } from './context'

export function OfflineIndicator() {
  const offline = useOffline()
  const downloads = useOfflineDownloads()
  const viewingDownloads = useMatch('/downloads')
  return (
    <div className={offline ? 'flex min-h-9 flex-wrap items-center gap-x-3 border-t px-4 text-xs text-muted-foreground' : 'sr-only'}>
      <span role="status" className="flex items-center gap-1.5">
        {offline && <><WifiOff className="size-4" aria-hidden /> You’re offline</>}
      </span>
      {offline && downloads && !viewingDownloads && <Link to="/downloads" className="touch-target relative inline-flex min-h-8 items-center text-primary underline underline-offset-4">Open Downloads</Link>}
    </div>
  )
}
