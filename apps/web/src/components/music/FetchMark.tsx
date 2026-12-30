import { Cloud } from 'lucide-react'
import type { FetchStatus } from '@/player/fetch-status'

const words: Record<FetchStatus, string> = { waiting: 'Waiting', getting: 'Getting', ready: 'Ready', failed: 'Failed' }

/**
 * After a song's title, when its file is not on the server (`useFetchStatus`): a small cloud on
 * one that playing would fetch, and a word while it is fetched. Music on the server has nothing.
 */
export function FetchMark({ status }: { status: FetchStatus | 'absent' | null }) {
  if (!status) return null
  if (status !== 'absent') return <span data-slot="fetch-status" className="shrink-0 text-xs text-muted-foreground">{words[status]}</span>
  return (
    <span role="img" aria-label="Not on this server yet" title="Not on this server yet" className="inline-flex shrink-0 text-muted-foreground">
      <Cloud aria-hidden className="size-3.5" />
    </span>
  )
}
