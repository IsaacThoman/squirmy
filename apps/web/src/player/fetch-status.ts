import type { ServerEvent } from '@squirmy/contracts'

/** How far a song the server is fetching has come: nothing sent yet, or its file is on the way in. */
export type FetchStatus = 'waiting' | 'getting'

const statuses: Record<string, FetchStatus> = { resolving: 'waiting', queued: 'waiting', downloading: 'getting', importing: 'getting' }

/** The fetches the server told this user about (`acquisition.updated`), by track. */
export class FetchStatusStore {
  private readonly tracks = new Map<string, FetchStatus>()
  private readonly listeners = new Set<() => void>()

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly get = (trackId: string | undefined): FetchStatus | null => (trackId && this.tracks.get(trackId)) || null

  /** Follows one job; a status that is no longer under way forgets it. */
  update({ trackId, status }: Extract<ServerEvent, { type: 'acquisition.updated' }>) {
    const next = statuses[status]
    if (!trackId || this.tracks.get(trackId) === next) return
    if (next) this.tracks.set(trackId, next)
    else this.tracks.delete(trackId)
    for (const listener of this.listeners) listener()
  }
}
