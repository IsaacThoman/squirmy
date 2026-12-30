import type { QueueEntry } from '@squirmy/contracts'
import { useEffect, useState } from 'react'
import { useFetchStatus } from './on-demand-context'

/** A wait shorter than this (a normal track start or brief buffer) shows no spinner, so nothing flickers. */
export const LOADING_SPINNER_DELAY_MS = 6000

/** How long the current track may load before its subtitle says so. Most fetches take 4 to 9 seconds. */
export const STILL_LOADING_MS = 8000

type WaitRecord = { start: number; token: number; watchers: number }

// When each entry was first seen waiting, so a view opened later (Now Playing, Queue, PopOutPlayer)
// counts from then too. Reference-counted across active callers so records are dropped as soon as
// waiting ends or the entry changes.
const waits = new Map<string, WaitRecord>()
let nextToken = 0

function useWaitingFor(entry: Pick<QueueEntry, 'id'> | null | undefined, waiting: boolean, delayMs: number): boolean {
  const id = waiting && entry ? entry.id : null
  // Keyed by the wait's token, so a song that waits again later counts afresh.
  const [reached, setReached] = useState<{ id: string; token: number } | null>(() => {
    if (!id) return null
    const existing = waits.get(id)
    return existing && Date.now() - existing.start >= delayMs ? { id, token: existing.token } : null
  })
  useEffect(() => {
    if (!id) return
    let record = waits.get(id)
    if (!record) {
      record = { start: Date.now(), token: ++nextToken, watchers: 0 }
      waits.set(id, record)
    }
    record.watchers += 1
    const { start, token } = record
    const timer = setTimeout(
      () => setReached(prev => (prev?.id === id && prev.token === token ? prev : { id, token })),
      Math.max(0, start + delayMs - Date.now()),
    )
    return () => {
      clearTimeout(timer)
      record.watchers -= 1
      if (record.watchers === 0 && waits.get(id) === record) waits.delete(id)
    }
  }, [id, delayMs])
  const current = id ? waits.get(id) : undefined
  return id !== null && current !== undefined && reached?.id === id && reached.token === current.token
}

/**
 * True once `entry` has been waiting for its music (`PlayerState.waiting`: fetched, loading,
 * buffering, or offline) for `LOADING_SPINNER_DELAY_MS`, so playback controls and track rows
 * only show a spinner on waits that actually linger.
 */
export function useLoadingSpinner(entry: Pick<QueueEntry, 'id'> | null | undefined, waiting: boolean): boolean {
  return useWaitingFor(entry, waiting, LOADING_SPINNER_DELAY_MS)
}

/**
 * True once `entry` has been waiting for its music (`PlayerState.waiting`: fetched, loading,
 * buffering, or offline) for `STILL_LOADING_MS`: the player then says "Still loading…" in
 * place of the artist. Nothing else changes.
 */
export function useStillLoading(entry: Pick<QueueEntry, 'id'> | null | undefined, waiting: boolean): boolean {
  return useWaitingFor(entry, waiting, STILL_LOADING_MS)
}

/**
 * What the player says in place of the artist once `useStillLoading`: how far the fetch is when
 * the server is fetching the song and said so, else "Still loading…". Null before then.
 */
export function useLateLabel(entry: Pick<QueueEntry, 'id' | 'trackId' | 'state'> | null | undefined, waiting: boolean): string | null {
  const late = useStillLoading(entry, waiting)
  const fetch = useFetchStatus(entry?.state === 'preparing' ? entry.trackId : undefined)
  if (!late) return null
  return fetch === 'waiting' ? 'Waiting for the source…' : fetch === 'getting' ? 'Getting the song…' : 'Still loading…'
}
