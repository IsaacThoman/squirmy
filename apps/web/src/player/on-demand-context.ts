import type { TrackSummary } from '@squirmy/contracts'
import { createContext, useContext, useSyncExternalStore } from 'react'
import { canFetch, type Viewer } from '@/lib/catalog'
import type { FetchStatus, FetchStatusStore } from './fetch-status'

/**
 * Who is looking, for the rule of what plays: a file on the server plays for everyone, music
 * the server can fetch plays for a requester (an admin, or a member who may fetch). Null
 * signed out, when nothing that would need fetching looks playable. `fetches`: how the songs
 * being fetched are getting on.
 */
export type OnDemand = { viewer: Viewer | null; fetches?: FetchStatusStore }

export const OnDemandContext = createContext<OnDemand>({ viewer: null })

export function useViewer(): Viewer | null {
  return useContext(OnDemandContext).viewer
}

const noSubscription = () => () => {}

/**
 * What a requester's row says of where a song's file is: `absent` when playing it would fetch
 * it, or how its fetch is going. Null for a song on the server, which is the normal state and
 * says nothing. `playback` is the row's part of the session when it is the current song:
 * `waiting` before it has sound, when a song still to be fetched has been asked for whatever
 * this page has heard, and `audible` once it has, when it has evidently arrived.
 */
export function useFetchStatus(track: Pick<TrackSummary, 'id' | 'availability'>, playback?: 'waiting' | 'audible' | null): FetchStatus | 'absent' | null {
  const { viewer, fetches } = useContext(OnDemandContext)
  const status = useSyncExternalStore(fetches?.subscribe ?? noSubscription, () => fetches?.get(track.id) ?? null)
  if (!canFetch(viewer)) return null
  // Its file is in place a moment before its import ends: it is ready then, with no gap between the two words.
  if (track.availability === 'server' || playback === 'audible') return status === 'ready' || status === 'getting' ? 'ready' : null
  if (playback === 'waiting' && track.availability === 'on_demand' && status !== 'getting' && status !== 'ready') return 'waiting'
  return status ?? (track.availability === 'on_demand' ? 'absent' : null)
}
