import { ApiError } from '@squirmy/client-core'
import { API_PREFIX, queryKeys } from '@squirmy/contracts/runtime'
import type { PlaybackTiming, TrackSonic } from '@squirmy/contracts'
import type { VisualizerBeatInput } from '@squirmy/visualizers'
import { useQuery } from '@tanstack/react-query'
import { useContext } from 'react'
import { ServicesContext } from '@/api/services'

const SONIC_STALE_MS = 60 * 60 * 1000

/**
 * Fetches sonic analysis metadata (`bpm`, `key`, `camelot`, `energy`, `danceability`, beat offsets)
 * for a track via `GET /tracks/:id/sonic` (or `/api/v1/jam/tracks/:id/sonic` inside Listen Together's
 * guest `ServicesContext`). Returns `null` gracefully on 404/501 or when offline/unavailable.
 */
export function useTrackSonic(
  trackId: string | null | undefined,
  options: { enabled?: boolean; offline?: boolean } = {},
): TrackSonic | null {
  const services = useContext(ServicesContext)
  const { enabled = true, offline = false } = options
  const canAsk = Boolean(trackId && enabled && !offline && services?.api.catalog.sonic)
  const query = useQuery<TrackSonic | null>({
    queryKey: [...queryKeys.track(trackId ?? ''), 'sonic'],
    enabled: canAsk,
    retry: false,
    staleTime: SONIC_STALE_MS,
    gcTime: SONIC_STALE_MS,
    queryFn: async () => {
      try {
        return await services!.api.catalog.sonic(trackId!)
      } catch (error: unknown) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 501)) return null
        return null
      }
    },
  })
  return query.data ?? null
}

/**
 * Guest-friendly direct fetch against `GET /api/v1/jam/tracks/:id/sonic` with no cookies and
 * isolated `X-Jam-Token` auth, returning `null` gracefully when sonic data is unavailable.
 */
export async function fetchJamTrackSonic(
  trackId: string,
  guestToken: string,
  signal?: AbortSignal,
): Promise<TrackSonic | null> {
  try {
    const response = await fetch(`${API_PREFIX}/jam/tracks/${encodeURIComponent(trackId)}/sonic`, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'X-Squirmy-Request': '1', 'X-Jam-Token': guestToken },
      signal,
    })
    if (!response.ok) return null
    const data = (await response.json()) as TrackSonic | null
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

/** Combines `TrackSonic` metadata with active `PlaybackTiming` into beat-grid shader input. */
export function beatInputFromSonic(
  sonic: TrackSonic | null | undefined,
  timing?: PlaybackTiming | null,
): VisualizerBeatInput | null {
  if (!sonic && !timing) return null
  const fileTiming = timing ?? sonic?.files.find(file => file.beatOffsetMs != null || file.bpm != null) ?? sonic?.files[0] ?? null
  return {
    bpm: sonic?.bpm ?? fileTiming?.bpm ?? null,
    beatOffsetMs: fileTiming?.beatOffsetMs ?? null,
    introEndMs: fileTiming?.introEndMs ?? null,
    outroStartMs: fileTiming?.outroStartMs ?? null,
    energy: sonic?.energy ?? null,
    danceability: sonic?.danceability ?? null,
    camelot: sonic?.camelot ?? null,
    key: sonic?.key ?? null,
  }
}
