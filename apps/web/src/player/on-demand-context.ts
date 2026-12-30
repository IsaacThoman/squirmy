import { createContext, useContext, useSyncExternalStore } from 'react'
import type { Viewer } from '@/lib/catalog'
import type { FetchStatus, FetchStatusStore } from './fetch-status'

/**
 * Who is looking, for the rule of what plays: a file on the server plays for everyone, music
 * the server can fetch plays for a requester (an admin, or a member who may fetch). Null
 * signed out, when nothing that would need fetching looks playable.
 */
export type OnDemand = {
  viewer: Viewer | null
  /** What the server is fetching for the viewer. Absent where nothing is fetched (a jam guest). */
  fetches?: FetchStatusStore
}

export const OnDemandContext = createContext<OnDemand>({ viewer: null })

export function useViewer(): Viewer | null {
  return useContext(OnDemandContext).viewer
}

const noSubscription = () => () => {}

/** How far the server is with fetching the track, or null when it is not, as far as this tab was told. */
export function useFetchStatus(trackId: string | undefined): FetchStatus | null {
  const { fetches } = useContext(OnDemandContext)
  return useSyncExternalStore(fetches?.subscribe ?? noSubscription, () => fetches?.get(trackId) ?? null)
}
