import { Navigate } from 'react-router'
import { useWants } from '@/api/queries'
import { useWantlistEnabled } from '@/auth/session'
import { WantlistView } from '@/components/views/WantlistView'
import { Loaded } from './loaded'

export function WantlistPage() {
  const enabled = useWantlistEnabled()
  const wants = useWants(enabled, { retryOnMount: false })
  if (!enabled) return <Navigate to="/" replace />
  return (
    <Loaded query={wants} skeleton={<WantlistView albums={undefined} tracks={undefined} />}>
      {page => (
        <WantlistView
          albums={page.items.flatMap(item => (item.type === 'album' ? [item.album] : []))}
          tracks={page.items.flatMap(item => (item.type === 'track' ? [item.track] : []))}
        />
      )}
    </Loaded>
  )
}
