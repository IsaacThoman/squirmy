import { QueryClientProvider } from '@tanstack/react-query'
import { Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useParams } from 'react-router'
import { ServicesContext } from '@/api/services'
import { Page } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import { EmptyState, Spinner } from '@/components/ui/feedback'
import { LoadError } from '@/components/ui/query-state'
import { exitReason, join, type Exit } from '@/jam/api'
import { guestViewer, JamRemote } from '@/jam/remote'
import { RemoteView } from '@/jam/RemoteView'
import { ArtUrlContext, serverArtUrl } from '@/lib/artwork'
import { usePageTitle } from '@/lib/document-title'
import { OnDemandContext } from '@/player/on-demand-context'
import { PositionContext } from '@/player/player-context'

const exits: Record<Exit, { title: string; description: string; retryable?: boolean }> = {
  ended: { title: 'This listening session has ended', description: 'Ask the host for a new link.' },
  expired: { title: 'Your access has expired', description: 'Try joining again, or ask the host for a new link.', retryable: true },
  full: { title: 'This listening session is full', description: 'Wait for someone to leave and try again.', retryable: true },
  removed: { title: 'The host removed you from this session', description: 'Your remote has disconnected.' },
  left: { title: 'You left the session', description: 'The music keeps playing for everyone else.' },
}

type Connection = { remote: JamRemote } | { error: unknown } | { exit: Exit } | null

function Guest({ token }: { token: string }) {
  const [attempt, setAttempt] = useState(0)
  const [connection, setConnection] = useState<Connection>(null)
  const retry = () => { setConnection(null); setAttempt(value => value + 1) }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const end = (exit: Exit) => { if (!signal.aborted) setConnection({ exit }) }
    // Skip the discarded mount under Strict Mode. A second join would add two guests.
    queueMicrotask(async () => {
      if (signal.aborted) return
      if (!/^[\w-]{32}$/.test(token)) return end('ended')
      try {
        const joined = await join(token, signal)
        if (!signal.aborted) setConnection({ remote: new JamRemote(token, joined, end) })
      } catch (error) {
        if (signal.aborted) return
        const reason = exitReason(error)
        if (reason) end(reason)
        else setConnection({ error })
      }
    })
    return () => controller.abort()
  }, [attempt, token])

  if (!connection || !('remote' in connection)) {
    return (
      <Page className="grid min-h-dvh place-items-center">
        {!connection
          ? <Spinner label="Joining the session" />
          : 'exit' in connection
            ? (
              <EmptyState
                icon={<Users />}
                title={exits[connection.exit].title}
                description={exits[connection.exit].description}
                action={exits[connection.exit].retryable && <Button variant="secondary" onClick={retry}>Try again</Button>}
                headingLevel={1}
              />
            )
            : <LoadError variant="page" title="Couldn’t load this listening session" error={connection.error} onRetry={retry} />}
      </Page>
    )
  }

  const { remote } = connection
  return (
    <ServicesContext value={remote.api.services}>
      <QueryClientProvider client={remote.queries}>
        <OnDemandContext value={{ viewer: guestViewer }}>
          <ArtUrlContext value={serverArtUrl}>
            <PositionContext value={remote.clock}>
              <RemoteView remote={remote} />
            </PositionContext>
          </ArtUrlContext>
        </OnDemandContext>
      </QueryClientProvider>
    </ServicesContext>
  )
}

/** A public invite always opens a silent remote, even in a signed-in browser. */
export function JoinJamPage() {
  const { id = '' } = useParams()
  usePageTitle('Listen together')
  return <Guest key={id} token={id} />
}
