import { queryKeys } from '@squirmy/contracts/runtime'
import { useQueryClient } from '@tanstack/react-query'
import { useMemo, useState, type ReactNode } from 'react'
import { useCurrentUser } from '@/auth/session'
import { useServerEvent } from '@/realtime/realtime-context'
import { FetchStatusStore } from './fetch-status'
import { OnDemandContext, type OnDemand } from './on-demand-context'

const ended = (status: string) => status === 'completed' || status === 'failed' || status === 'rejected'

/**
 * Music the server fetches for the signed-in user. A fetch that ends refreshes its track's
 * own query, which gains the album and cover a song fetched on demand had no file for. Rows
 * elsewhere turn gray or playable from the server's availability `changes`, which every
 * client gets, and the row of a current entry that failed reads unavailable at once
 * (`NowPlaying.failed`). How a fetch is going shows on its song's rows (`useFetchStatus`) and
 * nowhere else: the session's failures are told by the player, for the songs being played.
 */
export function OnDemandProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const user = useCurrentUser()
  const [fetches] = useState(() => new FetchStatusStore())

  useServerEvent('acquisition.updated', event => {
    fetches.update(event)
    if (event.trackId && ended(event.status)) void queryClient.invalidateQueries({ queryKey: queryKeys.track(event.trackId) })
  })

  const value = useMemo<OnDemand>(() => ({ viewer: user, fetches }), [user, fetches])
  return <OnDemandContext value={value}>{children}</OnDemandContext>
}
