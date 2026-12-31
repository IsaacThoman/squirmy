import { WifiOff } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { PageError } from '@/components/layout/ErrorBoundary'
import { Page } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/feedback'
import { usePageTitle } from '@/lib/document-title'
import { isChunkLoadError } from '@/lib/lazy'
import { useRealtime } from '@/realtime/realtime-context'
import { useOffline, useOfflineDownloads } from './context'

/** Stands for a page that has nothing to show without the server. */
export function OfflinePage() {
  const offline = useOffline()
  const downloads = useOfflineDownloads()
  usePageTitle('Page did not load')
  return (
    <Page>
      <EmptyState
        className="py-20"
        icon={<WifiOff />}
        title="This page needs a connection"
        headingLevel={1}
        description="It will open when the connection is back."
        // The bar above the player links there while the browser is offline.
        action={!offline && downloads && !downloads.error && <Button asChild variant="primary"><Link to="/downloads">Open Downloads</Link></Button>}
      />
    </Page>
  )
}

/** A page that failed. One that could not be downloaded is tried again when the connection returns. */
export function PageFailure({ error, retry }: { error: unknown; retry: () => void }) {
  const offline = useOffline()
  const { connected, down } = useRealtime()
  const missing = isChunkLoadError(error)
  const before = useRef({ offline, connected })
  useEffect(() => {
    const returned = !offline && (before.current.offline || (connected && !before.current.connected))
    before.current = { offline, connected }
    if (missing && returned) retry()
  }, [missing, offline, connected, retry])
  return missing && (offline || down) ? <OfflinePage /> : <PageError error={error} onRetry={retry} />
}
