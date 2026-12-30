import { ApiError, createInitialSession, newlyReady, positionAt, randomSeed, reduceParsedSession, TrackStore } from '@squirmy/client-core'
import type { VisualizerListener, VisualizerSyncListener } from '@squirmy/client-core/socket'
import { COMMAND_TRACK_LIMIT } from '@squirmy/contracts/runtime'
import type { JamCommand, JamCommandRequest, JamJoined, JamSnapshot, QueueEntry, QueueMoveList, SleepTimerRequest, TrackSummary } from '@squirmy/contracts'
import { QueryClient } from '@tanstack/react-query'
import { ActionError, errorMessage } from '@/api/errors'
import { patchEntity } from '@/api/patch'
import { isPlayable } from '@/lib/catalog'
import { LibraryFailures, type LibraryTarget } from '@/player/library-context'
import { PositionClock } from '@/player/player-context'
import { seedOf } from '@/player/queue-items'
import { steppedVolume } from '@/player/shortcuts'
import { STATUS_ERROR_MS, STATUS_UNDO_MS, StatusLine } from '@/player/status'
import { guestVisualizer, guestVisualizerRequest, guestVisualizerSync } from './visualizer'
import { exitReason, guestApi, type Exit, type LibraryEditor } from './api'

// Availability is already limited to what the host may play, including 'on_demand'.
export const guestViewer = { role: 'member', canAcquire: true } as const
export type GuestContext = NonNullable<Extract<JamCommand, { type: 'playTracks' }>['context']>
type Snapshot = JamSnapshot & { queue: NonNullable<JamSnapshot['queue']> }
/** `needs` names the edit this one only makes sense after: refused, it takes this one with it. */
type Pending = JamCommandRequest & { now: number; version?: number; needs?: string }

function checkpoint(next: JamSnapshot, last?: Snapshot): Snapshot {
  const queue = next.queue ?? (last?.queueVersion === next.queueVersion ? last.queue : undefined)
  if (!queue) throw new Error('Missing queue')
  return { ...next, queue }
}

function sessionOf(snapshot: Snapshot) {
  return { ...createInitialSession(), ...snapshot.state, ...snapshot.queue }
}

/** Apply absolute edits while waiting for the server. Skip anything already confirmed
 * in the snapshot via `appliedCommandId` so a snapshot arriving before its HTTP reply
 * never replays an older edit on top of newer state. */
function preview(snapshot: Snapshot, pending: Pending[]) {
  const applied = snapshot.appliedCommandId
    ? pending.findLastIndex(edit => edit.commandId === snapshot.appliedCommandId)
    : -1
  const unapplied = applied >= 0 ? pending.slice(applied + 1) : pending
  let session = sessionOf(snapshot)
  let volume = snapshot.volume
  for (const { command, commandId, now } of unapplied) {
    switch (command.type) {
      case 'setVolume': volume = command.value; break
      case 'setShuffle': session.shuffle = command.value; break
      case 'play': case 'pause': case 'seek': case 'setRepeat': case 'setAutoplay': case 'setRate':
      case 'setSleepTimer': case 'moveInQueue': case 'removeFromQueue': case 'clearQueue':
        session = reduceParsedSession(session, { command, commandId, now })
    }
  }
  return { ...snapshot, session, volume }
}

/**
 * The remote has no engine, device or account. One outstanding read follows the server
 * version; a second, ordered lane sends taps. Losing the network drops unsent taps rather
 * than replaying them into someone else's music when the phone wakes up.
 */
export class JamRemote {
  readonly api: ReturnType<typeof guestApi>
  readonly participantId: string
  readonly subscribeVisualizer: (listener: VisualizerListener) => () => void
  readonly subscribeVisualizerSync: (listener: VisualizerSyncListener) => () => void
  readonly visualizerEnvelopeRequest: () => { url: string; init: RequestInit }
  readonly tracks: TrackStore
  readonly queries = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } })
  readonly libraryFailures = new LibraryFailures()
  readonly status = new StatusLine()
  readonly clock: PositionClock
  private readonly onExit: (reason: Exit) => void
  private readonly listeners = new Set<() => void>()
  private poll?: AbortController
  private retry?: ReturnType<typeof setTimeout>
  private active = false
  private leaving = false
  private failures = 0
  private outgoing = new AbortController()
  private tail = Promise.resolve()
  private pending: Pending[] = []
  private saving = new Map<string, { liked: boolean; result: Promise<void> }>()
  private refreshed?: Set<string>
  private serial = 0
  private last: Snapshot
  private offset: number
  private view: ReturnType<typeof preview> & { connected: boolean }

  constructor(token: string, joined: JamJoined, onExit: (reason: Exit) => void) {
    this.api = guestApi(token, joined.guestToken)
    this.subscribeVisualizer = listener => guestVisualizer(joined.guestToken, listener)
    this.subscribeVisualizerSync = listener => guestVisualizerSync(joined.guestToken, listener)
    this.visualizerEnvelopeRequest = () => guestVisualizerRequest(joined.guestToken)
    this.participantId = joined.participantId
    this.onExit = onExit
    this.last = checkpoint(joined.snapshot)
    this.offset = this.last.serverTime - Date.now()
    this.view = { ...preview(this.last, []), connected: true }
    this.clock = new PositionClock(() => positionAt(this.view.session, this.serverNow()))
    this.tracks = new TrackStore(async body => {
      if (!this.active) throw new Error('Remote disconnected')
      try {
        const summaries = await this.api.services.api.catalog.trackSummaries(body)
        this.status.clear('tracks')
        return summaries
      } catch (error) {
        if (this.active) this.status.show({
          key: 'tracks', message: 'Song details didn’t load', tone: 'error',
          action: { label: 'Try again', run: () => { this.status.clear('tracks'); this.controls.retryQueueSummaries() } },
        })
        throw error
      }
    })
  }

  getSnapshot = () => this.view
  serverNow = () => Date.now() + this.offset
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  start = () => {
    this.active = true
    this.outgoing = new AbortController()
    this.publish(true)
    void this.read(false)
    document.addEventListener('visibilitychange', this.wake)
    window.addEventListener('pageshow', this.wake)
    window.addEventListener('online', this.wake)
    window.addEventListener('offline', this.offline)
    return () => {
      this.active = false
      document.removeEventListener('visibilitychange', this.wake)
      window.removeEventListener('pageshow', this.wake)
      window.removeEventListener('online', this.wake)
      window.removeEventListener('offline', this.offline)
      this.poll?.abort()
      this.outgoing.abort()
      clearTimeout(this.retry)
      this.clock.setRunning(false)
      this.queries.clear()
      this.api.cancelCatalog()
      this.status.dispose()
    }
  }

  private exit(reason: Exit) {
    // Keep a revoked credential so reloading the same link still reports removal,
    // while clearing expired or ended credentials to prevent reload loops.
    if (reason !== 'removed') this.api.forget()
    this.onExit(reason)
  }

  private publish(connected = this.view.connected) {
    // Commands execute in order on the host, so the latest applied id covers earlier ones too.
    const applied = this.last.appliedCommandId
      ? this.pending.findLastIndex(edit => edit.commandId === this.last.appliedCommandId)
      : -1
    if (applied >= 0) this.pending = this.pending.slice(applied + 1)
    this.pending = this.pending.filter(edit => {
      if (edit.version !== undefined && edit.version <= this.last.version) return false
      // A drag belongs to the song or output on which it began. Never seek a
      // replacement song or change a new speaker's volume using the old drag.
      if (edit.command.type === 'seek') return edit.ifEntryId === this.last.state.current?.id
      if (edit.command.type === 'setVolume') return edit.ifOutputId === this.last.outputId
      return true
    })
    this.view = { ...preview(this.last, this.pending), connected }
    const { playing, stalled } = this.view.session
    this.clock.setRunning(connected && playing && !stalled)
    if (connected) this.clock.sync()
    for (const listener of this.listeners) listener()
  }

  private offline = () => {
    if (!this.active || this.leaving) return
    this.poll?.abort()
    this.outgoing.abort()
    this.pending = []
    this.publish(false)
    clearTimeout(this.retry)
    this.retry = setTimeout(() => void this.read(true), Math.min(10_000, 500 * 2 ** this.failures++))
  }

  wake = () => {
    if (!document.hidden && this.active && !this.leaving) void this.read(true)
  }

  /** Refresh only the visible rows and Now Playing. A single save should not
   * fetch thousands of summaries for songs below the fold in a long queue. */
  refreshHeart({ trackId, albumId }: QueueEntry) {
    const key = trackId + ':' + (albumId ?? '')
    if (!this.refreshed || this.refreshed.has(key)) return
    this.refreshed.add(key)
    this.tracks.refresh(trackId, albumId)
  }

  private async read(immediate: boolean): Promise<void> {
    clearTimeout(this.retry)
    this.poll?.abort()
    const poll = this.poll = new AbortController()
    try {
      const next = await this.api.session(poll.signal, this.last, immediate)
      if (poll.signal.aborted) return
      this.failures = 0
      if (next.version >= this.last.version) {
        const before = this.last
        this.last = checkpoint(next, before)
        this.offset = next.serverTime - Date.now()
        if (next.libraryVersion !== before.libraryVersion || next.allowLibraryEdits !== before.allowLibraryEdits) {
          // A heart can change on the host or any other remote, independently of
          // playback. Keep the current pages on screen while they refresh.
          this.refreshed = new Set()
          void this.queries.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'guest' || queryKey[1] !== 'lyrics' })
        }
        if (next.state.current) this.refreshHeart(next.state.current)
        if (next.queue || before.state.current?.state !== next.state.current?.state) {
          const entries = (value: Snapshot) => {
            const session = sessionOf(value)
            return { session, queue: session }
          }
          for (const entry of newlyReady(entries(before), entries(this.last))) this.tracks.refresh(entry.trackId, entry.albumId)
        }
        if (this.outgoing.signal.aborted) this.outgoing = new AbortController()
        this.publish(true)
      }
      void this.read(false)
    } catch (error) {
      if (poll.signal.aborted) return
      const reason = exitReason(error)
      if (reason) this.exit(reason)
      else this.offline()
    }
  }

  /** Recheck live permissions for menus and dialogs opened before a host's change.
   * Never persist or retry an edit after disconnecting. */
  editLibrary = async <T>(change: (editor: LibraryEditor) => Promise<T>) => {
    const { signal } = this.outgoing
    if (!this.active || this.leaving || signal.aborted) throw new ActionError('Reconnecting. Try again in a moment.')
    if (!this.last.allowLibraryEdits) throw new ActionError('The host’s library is view only.')
    const version = this.last.libraryVersion
    try {
      const result = await change(this.api.library.edit(signal))
      // The poll can arrive before the HTTP acknowledgement. Do not fetch twice.
      if (!signal.aborted && this.last.libraryVersion === version) {
        void this.queries.invalidateQueries({ queryKey: ['guest-library'] })
      }
      return result
    } catch (error) {
      if (!signal.aborted && error instanceof ApiError) {
        // A playlist can be gone while the remote is still connected.
        const exit = error.status === 404 ? null : exitReason(error)
        if (exit) this.exit(exit)
        else if (error.code === 'library_read_only' && this.last.libraryVersion === version) {
          this.last = { ...this.last, allowLibraryEdits: false }
          this.publish()
          this.wake()
        }
      }
      throw error
    }
  }

  setSaved = (target: LibraryTarget, liked: boolean) => {
    const { id, type, title } = target
    const patch = (value: boolean) => {
      const fields = { liked: value }
      this.tracks.patch(new Map([[id, fields]]))
      for (const query of this.queries.getQueryCache().getAll()) {
        const data = query.state.data
        const next = patchEntity(data, id, fields)
        if (next !== data) this.queries.setQueryData(query.queryKey, next, { updatedAt: query.state.dataUpdatedAt })
      }
    }
    this.libraryFailures.clear(`save:${id}`)
    patch(liked)
    // A second tap can undo a save while its first request is still in flight.
    // Send the latest intent in order and let a newer snapshot win over a late reply.
    const pending = this.saving.get(id)
    if (pending) {
      pending.liked = liked
      return pending.result
    }
    const { signal } = this.outgoing
    const change = { liked, result: Promise.resolve() }
    const save = async () => {
      for (;;) {
        const value = change.liked
        const version = this.last.libraryVersion
        try {
          await this.editLibrary(editor => editor.like(type, id, value))
          if (signal.aborted || change.liked === value) {
            if (this.active && this.last.libraryVersion === version) patch(value)
            return
          }
        } catch (error) {
          if (this.active) {
            if (this.last.libraryVersion === version) patch(!value)
            const message = errorMessage(error)
            this.libraryFailures.fail(`save:${id}`, message, `${title}. ${message}`)
          }
          throw error
        }
      }
    }
    change.result = save().finally(() => this.saving.delete(id))
    this.saving.set(id, change)
    return change.result
  }

  async rename(name: string) {
    try {
      await this.api.rename(name.trim(), this.outgoing.signal)
      this.wake()
    } catch (error) {
      const reason = exitReason(error)
      if (reason) this.exit(reason)
      else throw error
    }
  }

  async leave() {
    // The held read would otherwise report the voluntary departure as a removal.
    this.leaving = true
    this.poll?.abort()
    clearTimeout(this.retry)
    try {
      await this.api.leave()
      this.exit('left')
    } catch (error) {
      const reason = exitReason(error)
      if (reason) this.exit(reason)
      else {
        this.leaving = false
        this.wake()
        throw error
      }
    }
  }

  private send(command: JamCommand, undoMessage?: string): void {
    this.submit(command, { undoMessage })
  }

  private submit(command: JamCommand, { undoMessage, needs }: { undoMessage?: string; needs?: string } = {}): string | undefined {
    const { signal } = this.outgoing
    if (signal.aborted) {
      this.status.show({ tone: 'error', message: 'Reconnecting. Try again in a moment.', key: 'connection' }, STATUS_ERROR_MS)
      return
    }
    // randomUUID requires HTTPS. A LAN remote also works on an ordinary HTTP origin.
    const commandId = crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${randomSeed()}-${++this.serial}`
    const request: JamCommandRequest = { command, commandId }
    if (command.type === 'seek') {
      if (!this.last.state.current) return
      request.ifEntryId = this.last.state.current.id
    }
    if (command.type === 'setVolume') {
      if (!this.last.outputId) return
      request.ifOutputId = this.last.outputId
    }
    const edit: Pending = { ...request, now: this.serverNow(), needs }
    this.pending.push(edit)
    this.publish()
    this.tail = this.tail.then(async () => {
      if (signal.aborted || !this.pending.includes(edit)) return
      // When a slider outruns the network only its most recent value matters.
      if ((command.type === 'setVolume' || command.type === 'seek') && this.pending.findLast(item => item.command.type === command.type) !== edit) {
        this.pending = this.pending.filter(item => item !== edit)
        return
      }
      try {
        const result = await this.api.command(request, signal)
        if (signal.aborted) return
        edit.version = result.version
        if (undoMessage) this.status.show({
          tone: 'info', message: undoMessage, key: 'undo',
          action: { label: 'Undo', run: () => { this.status.clear('undo'); this.send({ type: 'undo', commandId }) } },
        }, STATUS_UNDO_MS)
      } catch (error) {
        if (signal.aborted) return
        const reason = exitReason(error)
        if (reason) return this.exit(reason)
        this.pending = this.pending.filter(item => item !== edit && item.needs !== commandId)
        this.status.show({ key: 'command', message: errorMessage(error), tone: 'error' }, STATUS_ERROR_MS)
        if (error instanceof ApiError && error.status === 0) return this.offline()
      }
      this.publish()
    })
    return commandId
  }

  readonly controls = {
    togglePlay: () => this.send({ type: this.view.session.playing ? 'pause' : 'play' }),
    previous: () => this.send({ type: 'previous' }),
    next: () => this.send({ type: 'next' }),
    seek: (positionMs: number) => this.send({ type: 'seek', positionMs: Math.max(0, Math.round(positionMs)) }),
    setVolume: (value: number) => this.send({ type: 'setVolume', value: Math.max(0, Math.min(1, value)) }),
    stepVolume: (direction: 1 | -1): void => this.controls.setVolume(steppedVolume(this.view.volume, direction)),
    setShuffle: (value: boolean) => this.send({ type: 'setShuffle', value, seed: randomSeed() }),
    cycleRepeat: () => {
      const repeat = this.view.session.repeat
      this.send({ type: 'setRepeat', value: repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off' })
    },
    setRate: (rate: number) => this.send({ type: 'setRate', rate }),
    setAutoplay: (value: boolean) => this.send({ type: 'setAutoplay', value }),
    setSleepTimer: (timer: SleepTimerRequest | null) => this.send({ type: 'setSleepTimer', timer }),
    playEntry: (entryId: string) => {
      const { history, playedInCycle } = this.view.session
      const past = playedInCycle.some(entry => entry.id === entryId) ? undefined : history.find(entry => entry.id === entryId)
      if (!past) return this.send({ type: 'playQueueEntry', entryId })
      // A song of the history has left the queue: it goes in again and plays at once.
      const { trackId, albumId, durationMs } = past
      const added = this.submit({ type: 'enqueue', tracks: [{ trackId, albumId, durationMs }], placement: 'next' })
      this.submit({ type: 'next' }, { needs: added })
    },
    removeEntry: (entryId: string) => this.send({ type: 'removeFromQueue', entryId }, 'Removed from queue'),
    removeEntries: (entryIds: string[]) => entryIds.forEach(entryId => this.controls.removeEntry(entryId)),
    moveEntry: (entryId: string, toIndex: number, toList?: QueueMoveList) =>
      this.send({ type: 'moveInQueue', entryId, toIndex, toList }, 'Moved in queue'),
    clearQueue: () => this.send({ type: 'clearQueue' }, 'Cleared queue'),
    retryQueueSummaries: () => {
      const { current, manual, queue, autoplayQueue, history, playedInCycle } = this.view.session
      for (const item of [current, ...manual, ...queue, ...autoplayQueue, ...history, ...playedInCycle]) if (item) this.tracks.get(item.trackId, item.albumId)
    },
    play: (list: TrackSummary[], context: GuestContext, song?: TrackSummary, shuffle?: boolean) => {
      const playable = list.filter(track => isPlayable(track, guestViewer))
      const index = song ? playable.indexOf(song) : 0
      if (index < 0 || !playable.length) return
      const start = Math.min(index, Math.max(0, playable.length - COMMAND_TRACK_LIMIT))
      const tracks = playable.slice(start, start + COMMAND_TRACK_LIMIT)
      this.tracks.prime(tracks)
      this.send({
        type: 'playTracks', tracks: tracks.map(track => seedOf(track)),
        context: context.type === 'other' ? context : { ...context, title: context.title?.slice(0, 512) ?? null },
        startIndex: song ? index - start : undefined,
        startedFrom: song ? 'song' : 'collection', shuffle, seed: randomSeed(),
      })
    },
    enqueue: (list: TrackSummary[], placement: 'next' | 'last') => {
      const tracks = list.filter(track => isPlayable(track, guestViewer)).slice(0, COMMAND_TRACK_LIMIT)
      if (!tracks.length) return
      this.tracks.prime(tracks)
      this.send({ type: 'enqueue', tracks: tracks.map(track => seedOf(track)), placement }, placement === 'next' ? 'Playing next' : 'Added to queue')
    },
  }
}
