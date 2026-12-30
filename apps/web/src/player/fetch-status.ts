import type { ServerEvent } from '@squirmy/contracts'

/** What a song's row says of the server fetching it. */
export type FetchStatus = 'waiting' | 'getting' | 'ready' | 'failed'

const statuses: Record<string, FetchStatus> = {
  resolving: 'waiting',
  queued: 'waiting',
  downloading: 'getting',
  importing: 'getting',
  completed: 'ready',
  failed: 'failed',
  rejected: 'failed',
}

/** How long a row says "Ready" before it looks like any other song on the server. */
export const READY_MS = 5000

/**
 * How the fetches this page has heard of are going (`acquisition.updated`), by track, so that a
 * row renders again only for its own song. A failure stays until the song is asked for again.
 */
export class FetchStatusStore {
  private readonly tracks = new Map<string, FetchStatus>()
  private readonly listeners = new Set<() => void>()

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly get = (trackId: string): FetchStatus | null => this.tracks.get(trackId) ?? null

  update({ trackId, status }: Extract<ServerEvent, { type: 'acquisition.updated' }>): void {
    const next = statuses[status]
    if (!trackId || !next || this.tracks.get(trackId) === next) return
    this.set(trackId, next)
    if (next === 'ready') setTimeout(() => { if (this.tracks.get(trackId) === 'ready') this.set(trackId, null) }, READY_MS)
  }

  private set(trackId: string, status: FetchStatus | null): void {
    if (status) this.tracks.set(trackId, status)
    else this.tracks.delete(trackId)
    for (const listener of [...this.listeners]) listener()
  }
}
