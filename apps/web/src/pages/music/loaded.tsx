import type { UseQueryResult } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { isNotFound } from '@/api/queries'
import { QueryState } from '@/components/ui/query-state'
import { OfflinePage } from '@/offline/OfflinePage'
import { ErrorPage, NotFoundPage } from '@/pages/home'

/** How many songs after the one played go into the queue with it. */
export const SONGS_AFTER = 300

/** A page's main query: its skeleton while loading, "Nothing here" for a 404, a retry for other failures, and the offline page while it waits for a connection. */
export function Loaded<T>({ query, skeleton, children }: { query: UseQueryResult<T>; skeleton: ReactNode; children: (data: T) => ReactNode }) {
  if (query.data === undefined && query.fetchStatus === 'paused') return <OfflinePage />
  return (
    <QueryState
      query={query}
      loading={skeleton}
      errorTitle="This page did not load"
      variant="page"
      renderError={error => (isNotFound(error) ? <NotFoundPage /> : <ErrorPage error={error} retrying={query.isFetching} onRetry={() => void query.refetch()} />)}
    >
      {children}
    </QueryState>
  )
}
