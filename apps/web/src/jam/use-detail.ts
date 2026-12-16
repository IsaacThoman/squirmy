import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useFollowPending } from '@/api/follow-pending'
import { TRACK_LIST_FOLLOW_MS } from '@/api/queries'

/** Guest pages have no account invalidations. Follow the server's held reads for a
 * bounded time, then let the guest ask again while keeping any partial results. */
export function useDetail<T>(
  key: readonly unknown[], ask: (wait: number, signal: AbortSignal) => Promise<T>, isPending: (data: T) => boolean,
  { enabled = true, forMs = TRACK_LIST_FOLLOW_MS } = {},
) {
  const queryKey = ['guest', ...key]
  const [round, setRound] = useState(0)
  const [late, setLate] = useState(false)
  const query = useQuery({ queryKey, queryFn: ({ signal }) => ask(0, signal), enabled })
  const pending = query.data !== undefined && isPending(query.data)
  useEffect(() => {
    if (!pending) return
    const timeout = setTimeout(() => setLate(true), forMs)
    return () => clearTimeout(timeout)
  }, [pending, round, forMs])
  useFollowPending({ queryKey, enabled: enabled && !late, pending, round, forMs, ask, isPending })
  const retry = () => {
    setLate(false)
    setRound(value => value + 1)
    void query.refetch()
  }
  return { query, pending, late: pending && late, retry }
}
