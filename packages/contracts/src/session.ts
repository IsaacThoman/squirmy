import { z } from 'zod'
import { ClientDevice } from './auth.js'
import { Id } from './common.js'
import { NormalizationMode, PlaybackSource, PlaybackTiming, StreamProfile, TranscodeReason } from './playback.js'
import type { EntityChanges } from './realtime.js'
import {
  COMMAND_TRACK_LIMIT, DEVICE_GRACE_MS, HEARTBEAT_INTERVAL_MS, HEARTBEAT_TIMEOUT_MS,
  QUEUE_LIMIT, SLEEP_FADE_MS, SLEEP_TIMER_MAX_MS, UNDO_KEEP_MS, UNDO_LIMIT,
  VISUALIZER_ENVELOPE_HEADER_BYTES, VISUALIZER_ENVELOPE_HOP_MS, VISUALIZER_ENVELOPE_MAGIC,
  VISUALIZER_ENVELOPE_STRIDE, VISUALIZER_ENVELOPE_VERSION, VISUALIZER_FRAME_BYTES, queryKeys,
} from './runtime.js'
export {
  COMMAND_TRACK_LIMIT, DEVICE_GRACE_MS, HEARTBEAT_INTERVAL_MS, HEARTBEAT_TIMEOUT_MS,
  QUEUE_LIMIT, SLEEP_FADE_MS, SLEEP_TIMER_MAX_MS, UNDO_KEEP_MS, UNDO_LIMIT,
  VISUALIZER_ENVELOPE_HEADER_BYTES, VISUALIZER_ENVELOPE_HOP_MS, VISUALIZER_ENVELOPE_MAGIC,
  VISUALIZER_ENVELOPE_STRIDE, VISUALIZER_ENVELOPE_VERSION, VISUALIZER_FRAME_BYTES, queryKeys,
}

/**
 * Playback session protocol.
 *
 * Each user has one shared session, held by the server. Every connected client is a
 * controller of it; at most one of them, the active device, outputs audio. Clients send
 * commands, the server applies them with the shared reducer in @squirmy/client-core,
 * bumps `version`, and broadcasts. Clients run the same reducer optimistically.
 *
 * A device may detach from the shared session and play on its own; see "Detaching"
 * further down. Everything else in this file applies to either kind of session.
 *
 * Position is never streamed. While `playing && !stalled`, the position at server time
 * `t` is `positionMs + (t - anchorAt) * rate`, capped at the current entry's duration when that
 * is known (non-zero). Use `positionAt` from client-core rather than computing it.
 *
 * Entry ids are derived from the id of the command that created the entry
 * (`<commandId>.<n>`), so the server and a client running the same command on the same
 * state allocate the same ids, and a client's optimistic ids survive rebasing.
 */

export const RepeatMode = z.enum(['off', 'all', 'one'])
export type RepeatMode = z.infer<typeof RepeatMode>

/**
 * `preparing`: an on-demand track whose file is still being fetched. While the current
 * entry is preparing the session is stalled at position 0.
 * `failed`: it could not be fetched. A failed entry never becomes current; playback skips it.
 */
export const QueueEntryState = z.enum(['ready', 'preparing', 'failed'])
export type QueueEntryState = z.infer<typeof QueueEntryState>

/**
 * Why a track could not be fetched, which decides what a listener is told (`playback.failed`).
 * `unavailable`: the provider does not have it (no free offer, a delivery that was not the
 * track, a recent miss) or this user may not fetch it; playback skips it with a light
 * notice and goes on. `outage`: the provider is failing or could not be reached; the
 * session pauses with the reason. `error`: anything else; skipped, and several in a row
 * pause the session.
 */
export const EntryFailure = z.enum(['unavailable', 'outage', 'error'])
export type EntryFailure = z.infer<typeof EntryFailure>

export const QueueEntry = z.object({
  /**
   * Assigned by the reducer as `<commandId>.<n>`. Unique among `current`, `manual`, `queue`,
   * `autoplayQueue` and `history`. A repeated track gets a fresh id each time it plays.
   */
  id: z.string(),
  trackId: Id,
  albumId: Id.nullable(),
  durationMs: z.number().int().nonnegative(),
  state: QueueEntryState,
  /**
   * In a listening session ("Listen together"), the participant who added the entry. The server
   * sets it on the entries it makes while a jam is on; clients never send it. Absent
   * otherwise.
   */
  addedBy: Id.optional(),
  /**
   * The user blocked this track or an artist of it. The entry stays visible in the queue and
   * autoplay grayed out, refuses to play, and is skipped automatically when playback reaches it.
   */
  blocked: z.boolean().optional(),
  /**
   * One of the server's suggestions (`setAutoplayQueue` or `appendAutoplayQueue`). It keeps
   * the mark as it plays and goes into the history, so a player says it plays from Autoplay
   * rather than from the context.
   */
  autoplay: z.literal(true).optional(),
  /**
   * A context entry placed in `playedInCycle` without being heard: before `startIndex` or
   * `continueFrom`, jumped past in `queue`, or moved behind by `shuffleOff`. Only ever
   * present in `playedInCycle`, so `setShuffle` can distinguish bypassed entries from heard
   * ones independently of `history`.
   */
  skipped: z.literal(true).optional(),
})
export type QueueEntry = z.infer<typeof QueueEntry>

/**
 * What a client sends when it adds tracks; the reducer turns each into a QueueEntry.
 * `state` defaults to `ready`; send `preparing` for `on_demand` tracks.
 */
export const QueueSeed = z.object({
  trackId: Id,
  albumId: Id.nullable().optional(),
  durationMs: z.number().int().nonnegative(),
  state: z.enum(['ready', 'preparing']).optional(),
  /** Set by the server only (see `QueueEntry.addedBy`); the server drops it from what clients send. */
  addedBy: Id.optional(),
  /** Set by the server when the user blocked this track or an artist of it. */
  blocked: z.boolean().optional(),
})
export type QueueSeed = z.infer<typeof QueueSeed>

/**
 * Where playback was started from. A `playTracks` whose context is an `album`, `playlist`,
 * `artist` or `mix` (with its id) or `liked` is a play of that place: the server records it
 * for the Library's "Recently played" (`LibraryItem.playedAt`, the collections) and Home's
 * Jump back in (every kind). So a page sends its own context for Play, Shuffle and its song
 * rows, and a song started anywhere else (Search, a song row on Home, the history) names that
 * place instead, not the song's album. A `mix` is a mix made for the user, with its id.
 */
export const PlaybackContext = z.object({
  type: z.enum(['album', 'playlist', 'artist', 'liked', 'search', 'mix', 'history', 'other']),
  id: z.string().nullable(),
  title: z.string().nullable(),
})
export type PlaybackContext = z.infer<typeof PlaybackContext>

/**
 * Sleep timer.
 *
 * A sleep timer belongs to the session, not to a device: set from any controller, it stops
 * whatever device plays the session, and it stays through a transfer. The server enforces it,
 * so it works while the device that set it sleeps or is gone.
 *
 * - `time`: playback pauses at `endsAt` (server epoch milliseconds). The server pauses the
 *   session then (`endSleepTimer`) and clears the timer, whether or not it was playing.
 *   `durationMs` is the length that was chosen, for display.
 * - `track`: playback stops when the current entry ends naturally (`trackEnded`): the session
 *   moves on to what would play next and pauses on it. Skipping keeps the timer: it stops at
 *   the end of whatever song is playing.
 * - `queue`: the same at the end of the last entry of the queue, before a repeat-all cycle
 *   or the autoplay queue would start.
 *
 * The device that plays fades its own output (never the session's volume) over the last
 * `SLEEP_FADE_MS` before the stop, where it can tell when that is.
 */
export const SleepTimer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('time'), endsAt: z.number(), durationMs: z.number().int().positive() }),
  z.object({ kind: z.literal('track') }),
  z.object({ kind: z.literal('queue') }),
])
export type SleepTimer = z.infer<typeof SleepTimer>

/** Opaque server-assigned revision rotated on every actual sleep timer change. */
const SleepTimerRevision = z.string().min(1).max(64)

/** Opaque server-assigned revision rotated on deliberate playback and scope changes. */
const PlaybackRevision = z.string().min(1).max(64)

/** A chosen duration, or the end of the song or of the queue. */
export const SleepTimerRequest = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('time'),
    durationMs: z.number().int().positive().max(SLEEP_TIMER_MAX_MS),
    /** Original deadline in server epoch milliseconds when replaying a timer started offline.
     * Can only shorten the countdown. The chosen duration stays intact for display. */
    endsAt: z.number().nonnegative().optional(),
  }),
  z.object({ kind: z.literal('track') }),
  z.object({ kind: z.literal('queue') }),
])
export type SleepTimerRequest = z.infer<typeof SleepTimerRequest>

/**
 * Listen together opens one shared session to silent remotes. The host's own clients
 * manage the link over session:jam. A guest is never a user, playback device or socket
 * in this session. See JamSnapshot for the subset visible over the guest API.
 */
export const JamMember = z.object({
  /** On the host, the host's account id or a guest's temporary participant id. */
  userId: Id,
  name: z.string(),
  joinedAt: z.number(),
})
export type JamMember = z.infer<typeof JamMember>

export const JamInfo = z.object({
  /** Changes on link rotation. This id alone does not grant access. */
  id: Id,
  hostUserId: Id,
  /** Host first, then guests in the order they joined. */
  members: z.array(JamMember),
  startedAt: z.number(),
  /** Off in a new room, until the host turns it on. Servers without guest Library support omit this. */
  allowLibraryEdits: z.boolean().optional(),
})
export type JamInfo = z.infer<typeof JamInfo>

/** The small, frequently changing half of the session. */
export const SessionState = z.object({
  current: QueueEntry.nullable(),
  /** Desired state. The active device makes it so. */
  playing: z.boolean(),
  positionMs: z.number().nonnegative(),
  /** Server epoch milliseconds at which `positionMs` was true. */
  anchorAt: z.number(),
  /** Track milliseconds per wall-clock millisecond. Sessions stored before it was kept read as 1×. */
  rate: z.number().min(0.5).max(2).default(1),
  /** The active device is buffering, or the current entry is preparing. Time does not advance. */
  stalled: z.boolean(),
  activeDeviceId: z.string().nullable(),
  shuffle: z.boolean(),
  repeat: RepeatMode,
  autoplay: z.boolean(),
  context: PlaybackContext.nullable(),
  /**
   * The current entry was added by hand: it came from `manual`. When it ends it goes to
   * `history` only, never behind in `playedInCycle`, so neither `previous` nor repeat all
   * comes back to it, and `previous` puts it back at the front of `manual`.
   */
  fromManual: z.boolean(),
  /** Per-device volume, 0..1, keyed by device id. */
  volumes: z.record(z.string(), z.number().min(0).max(1)),
  /** Absent while no sleep timer is set. See "Sleep timer". */
  sleepTimer: SleepTimer.optional(),
  /**
   * Opaque server-assigned revision rotated on every actual `sleepTimer` change (set,
   * replacement, clear, automatic consumption or scope transition). Absent before any timer change.
   */
  sleepTimerRevision: SleepTimerRevision.optional(),
  /** The host command that armed the current timer. Absent for guest edits and copied timers. */
  sleepTimerCommandId: z.string().min(1).max(64).optional(),
  /** What cleared the current timer, so reconnecting clients can distinguish
   * their own clear or a natural expiry from another listener's edit. */
  sleepTimerClearedBy: z.union([
    z.object({ commandId: z.string().min(1).max(64) }),
    z.object({ expiredRevision: SleepTimerRevision }),
  ]).optional(),
  /**
   * Opaque server-assigned revision rotated on deliberate playback changes and scope
   * transitions, preserved across internal clock freeze/restart, engine reports, natural
   * timer expiry, automatic grace `deviceLost`, readiness/catalog metadata, volume and
   * queue-only edits. Absent before any playback change or timed sleep timer.
   */
  playbackRevision: PlaybackRevision.optional(),
  /**
   * The playback revision that last established this playhead, when different from
   * playbackRevision. Speed changes and a legacy session's first timed countdown
   * preserve it. Null denotes a playhead predating revisions.
   */
  playheadRevision: PlaybackRevision.nullable().optional(),
  /** A transfer to the issuing device that established this playback revision. */
  lastTransferCommandId: z.string().min(1).max(64).optional(),
  /** The owner controller command that established this playback revision. Absent for guest, server-origin, or scope-transition edits. */
  lastPlaybackCommandId: z.string().min(1).max(64).optional(),
  /**
   * When an owner `setRate` established this `playbackRevision`, the immediately preceding
   * playback revision (and its owner command id, when present) it was applied directly on
   * top of. Retained across edits that preserve `playbackRevision` and cleared on any other
   * playback rotation or scope transition.
   */
  rateBasePlayback: z.object({
    revision: PlaybackRevision,
    commandId: z.string().min(1).max(64).optional(),
  }).optional(),
  /** Present while the session hosts a jam. See "Listen together". */
  jam: JamInfo.optional(),
})
export type SessionState = z.infer<typeof SessionState>

/** The large, rarely changing half. Sent only when `queueVersion` changes. */
export const SessionQueue = z.object({
  /**
   * Next in queue: the songs the user added by hand (`enqueue`: Play next, Add to queue),
   * in play order. They play before the rest of `queue`, keep their order when the session
   * is shuffled, and are never repeated. `playTracks` and `continueFrom` keep them.
   */
  manual: z.array(QueueEntry),
  /**
   * Next from the context: the rest of what `playTracks` (or `continueFrom`) started, in
   * play order, after `manual`.
   */
  queue: z.array(QueueEntry),
  /** Most recent last. Bounded. */
  history: z.array(QueueEntry),
  /** Server-suggested tracks played after the queue runs out when `autoplay` is on. */
  autoplayQueue: z.array(QueueEntry),
  /**
   * While shuffled, entry ids in their original collection order, kept so shuffle can be
   * undone: every entry of `queue`, and the current entry and those behind it when they
   * came from the same collection. `manual` entries are never in it. Ids of entries no longer in the session may linger.
   * Empty while not shuffled.
   */
  playOrder: z.array(z.string()),
  /**
   * What lies behind the current entry in the current repeat-all cycle, oldest first:
   * entries of the context played, and those the session started after or skipped past.
   * `manual` entries never come here. `previous` steps back through it, and repeat all plays
   * it again. Bounded.
   */
  playedInCycle: z.array(QueueEntry),
})
export type SessionQueue = z.infer<typeof SessionQueue>

/**
 * Which session a snapshot is of: the user's shared one, or the own session of a detached
 * device, which only that device sees and controls.
 */
export const SessionScope = z.discriminatedUnion('type', [
  z.object({ type: z.literal('shared') }),
  z.object({ type: z.literal('device'), deviceId: z.string() }),
])
export type SessionScope = z.infer<typeof SessionScope>

export const SessionSnapshot = z.object({
  version: z.number().int(),
  queueVersion: z.number().int(),
  state: SessionState,
  queue: SessionQueue,
  /** Each session counts its own `version` and `queueVersion`. */
  scope: SessionScope,
})
export type SessionSnapshot = z.infer<typeof SessionSnapshot>

/**
 * Queue diffs.
 *
 * Most queue changes come as `session:queueOps` rather than `session:queue`: a few
 * operations on the queue the client holds, rather than the whole queue again (a track end
 * on a 10,000-entry queue is a few hundred bytes instead of megabytes). The full queue still
 * comes as `session:queue`, a checkpoint, when the operations would be large (a new
 * `playTracks`, a reshuffle), and in every hello and move answer.
 *
 * Operations name the lists of `SessionQueue` and apply in order, each to the list as the
 * operations before it left it. Lists they do not name are unchanged. An entry inserted or
 * patched is either a whole entry or `{ ref: id }`: the entry with that id the client
 * already holds (in any list of the base queue, or inlined by an earlier operation of the
 * same message, which wins). `playOrder` holds ids, so its insertions are strings.
 *
 * - `splice`: at `at`, remove `remove` items and insert `insert`.
 * - `removeIds`: remove every item whose id is in `ids`.
 * - `permute`: reorder `from.length` items starting at `at`: the item now at `at + i` is the
 *   one that was at `at + from[i]`.
 * - `patch`: replace the entry at `at` (same id, another state or track).
 *
 * A client applies them to the queue of version `baseQueueVersion`. When it does not hold
 * that version, the `scope` is not the session it holds, a ref is unknown, an operation
 * does not fit the list, or the lengths afterwards differ from `lengths`, it asks for the
 * whole queue with `session:sync` and keeps applying `session:state` meanwhile.
 */
export const QueueListName = z.enum(['manual', 'queue', 'history', 'autoplayQueue', 'playOrder', 'playedInCycle'])
export type QueueListName = z.infer<typeof QueueListName>

/** The queue lists an entry can be moved within or between (`moveInQueue`). */
export const QueueMoveList = z.enum(['manual', 'queue', 'autoplayQueue'])
export type QueueMoveList = z.infer<typeof QueueMoveList>

/**
 * An entry the client already holds, by id. `skipped` is present only when the entry
 * gains (`true`) or loses (`false`) its `skipped` mark in this slot, keeping large
 * forward skips, rewinds and shuffle toggles incremental instead of inlining entries.
 */
export const QueueEntryRef = z.object({ ref: z.string(), skipped: z.boolean().optional() })
export type QueueEntryRef = z.infer<typeof QueueEntryRef>

/** An item a queue operation inserts: an entry or a ref for the entry lists, an id for `playOrder`. */
export const QueueOpItem = z.union([QueueEntry, QueueEntryRef, z.string()])
export type QueueOpItem = z.infer<typeof QueueOpItem>

const index = z.number().int().nonnegative()

export const QueueOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('splice'), list: QueueListName, at: index, remove: index, insert: z.array(QueueOpItem) }),
  z.object({ op: z.literal('removeIds'), list: QueueListName, ids: z.array(z.string()) }),
  z.object({ op: z.literal('permute'), list: QueueListName, at: index, from: z.array(index) }),
  z.object({ op: z.literal('patch'), list: QueueListName, at: index, entry: z.union([QueueEntry, QueueEntryRef]) }),
])
export type QueueOp = z.infer<typeof QueueOp>

/** The lengths of the six lists, for checking a diff. */
export const QueueLengths = z.object({
  manual: index,
  queue: index,
  history: index,
  autoplayQueue: index,
  playOrder: index,
  playedInCycle: index,
})
export type QueueLengths = z.infer<typeof QueueLengths>

/** `session:queueOps`: the queue of `queueVersion`, as operations on that of `baseQueueVersion`. See "Queue diffs". */
export const SessionQueueOps = z.object({
  version: z.number().int(),
  queueVersion: z.number().int(),
  baseQueueVersion: z.number().int(),
  scope: SessionScope,
  lengths: QueueLengths,
  ops: z.array(QueueOp),
})
export type SessionQueueOps = z.infer<typeof SessionQueueOps>

/**
 * Answer to `session:sync`: the session as it is now, with the whole queue. Errors:
 * `hello_required`, `rate_limited`, `internal_error`.
 */
export const SessionSyncAck = z.union([
  z.object({ ok: z.literal(true), snapshot: SessionSnapshot }),
  z.object({ ok: z.literal(false), error: z.string() }),
])
export type SessionSyncAck = z.infer<typeof SessionSyncAck>

const seeds = z.array(QueueSeed).min(1).max(COMMAND_TRACK_LIMIT)

// Only playback and queue edits are shared with the guest transport. Device control,
// engine reports and private history are deliberately outside this list.
const remoteCommands = [
  z.object({ type: z.literal('pause') }),
  z.object({ type: z.literal('next') }),
  z.object({ type: z.literal('previous'), restart: z.boolean().optional() }),
  z.object({ type: z.literal('seek'), positionMs: z.number().nonnegative() }),
  z.object({ type: z.literal('setRate'), rate: z.number().min(0.5).max(2) }),
  z.object({ type: z.literal('setShuffle'), value: z.boolean(), seed: z.number().int() }),
  z.object({ type: z.literal('setRepeat'), value: RepeatMode }),
  z.object({ type: z.literal('setAutoplay'), value: z.boolean() }),
  z.object({ type: z.literal('enqueue'), tracks: seeds, placement: z.enum(['next', 'last']) }),
  z.object({ type: z.literal('removeFromQueue'), entryId: z.string() }),
  z.object({
    type: z.literal('moveInQueue'),
    entryId: z.string(),
    toIndex: z.number().int().min(0),
    toList: QueueMoveList.optional(),
  }),
  z.object({ type: z.literal('clearQueue') }),
  /** Undoes the queue edit sent as `commandId`. See "Undo". */
  z.object({ type: z.literal('undo'), commandId: z.string().min(1).max(64) }),
  /**
   * Sets the session's sleep timer, replacing any, or turns it off with `null`. A `time` timer
   * ends `durationMs` after the command takes effect or at an earlier `endsAt` if supplied.
   */
  z.object({ type: z.literal('setSleepTimer'), timer: SleepTimerRequest.nullable() }),
] as const
const playTracks = z.object({
  type: z.literal('playTracks'),
  tracks: seeds,
  startIndex: z.number().int().min(0).optional(),
  shuffle: z.boolean().optional(),
  seed: z.number().int(),
  context: PlaybackContext.nullable().optional(),
  startedFrom: z.enum(['song', 'collection']).optional(),
  // Make the sending device the output in the same operation as starting the new queue.
  playHere: z.literal(true).optional(),
})
const continueFrom = z.object({
  type: z.literal('continueFrom'),
  tracks: seeds,
  index: z.number().int().min(0),
  seed: z.number().int(),
  context: PlaybackContext,
})

/**
 * Commands any of the user's clients may send. Semantics, as implemented by
 * `reduceSession` in client-core:
 *
 * The queue plays in this order: `manual` (Next in queue), then `queue` (Next from the
 * context), then a new repeat-all cycle of the context, then the autoplay queue. Shuffle and
 * repeat all apply to the context only.
 *
 * - `play`: resume; from 0 when paused at the end. With no current entry, starts what plays
 *   next (as `next`).
 * - `next`: start the next playable entry: `manual`, then `queue`, then a new repeat-all
 *   cycle (of `playedInCycle` and the current entry unless it is `fromManual`), then the
 *   autoplay queue (when `autoplay`). With none, pause at the end of the current one.
 * - `previous`: restart the current entry when 3 s or more in (or with nothing behind it
 *   in `playedInCycle`); otherwise step back to the last playable entry there, putting the
 *   current entry back at the front of `manual` when it is `fromManual`, else of `queue`.
 *   It never goes back past the `playTracks` that started the cycle, into what played
 *   before. With `restart: false` it never restarts: it steps back however far in, and does
 *   nothing with nothing to step back to (a swipe on the mini-player, which shows the song
 *   it goes back to).
 * - `setShuffle`: on shuffles the context's entries still to come with `seed`: those of
 *   `queue`, and those behind the current one that were skipped rather than played (marked
 *   `skipped` in `playedInCycle`). `manual` keeps its order. The context order is kept in
 *   `playOrder`. Off restores that order around the current entry: entries that come before
 *   it go behind it, unplayed, and the rest stay in `queue`.
 * - `playTracks`: replace the context with `tracks` and start playing; `manual` is kept, so
 *   what the user queued plays right after the started track. `startIndex` indexes
 *   `tracks`; when omitted, the first track, or with shuffle the first of the shuffled
 *   order. Without shuffle the tracks before the start go behind it in `playedInCycle`,
 *   so `previous` and repeat all reach them; with shuffle every other track is queued.
 *   The autoplay queue is emptied, so the server suggests tracks for the new ones.
 *   `startedFrom` says what the listener pressed: `song`, a song of the list by name (its row),
 *   so if that song cannot be had playback stays on it, paused, and says why; `collection`,
 *   the list as a whole (a header's Play or Shuffle, a card's Play, a radio), so playback moves
 *   on to the next song that plays, as streaming apps skip a grayed-out first song. Left out, it
 *   is `collection`.
 * - `continueFrom`: make `tracks` the context without touching playback, for the song that
 *   plays now seen in another list ("Continue from here"). `tracks[index]` must be the
 *   current entry's track; the current entry, its position and play state stay. The tracks
 *   after it become `queue` and those before it go behind it in `playedInCycle`; while
 *   shuffled, every other track is queued, shuffled with `seed`, as `playTracks` does.
 *   `manual` is kept and the autoplay queue emptied.
 * - `enqueue`: adds to `manual`: `next` at its front (Play next), `last` at its end (Add to
 *   queue), so either plays before the rest of the context. Changes nothing when `manual`
 *   and `queue` would grow past `QUEUE_LIMIT`.
 * - `playQueueEntry`: play an entry of `manual`, `queue`, `autoplayQueue` or `playedInCycle`
 *   now. One of `manual` leaves it and the rest stay. Past one of `queue`, the entries before
 *   it go behind the current one in `playedInCycle`, unplayed, and `manual` stays. Past a
 *   suggestion, `queue` goes behind the same way and the suggestions before it are dropped.
 *   For one of `playedInCycle`, playback rewinds to it as stepping `previous` back to it
 *   does: it becomes current, the playable entries after it in `playedInCycle` and the
 *   current entry (to `manual` when `fromManual`, else `queue`) return to the front of their
 *   lists, and those entries leave `history`.
 * - `removeFromQueue`: remove an entry of `manual`, `queue`, `autoplayQueue`, `history` or
 *   `playedInCycle`.
 * - `moveInQueue`: move an entry within or between `manual`, `queue` and `autoplayQueue`.
 *   When `toList` is omitted or matches the entry's current list, it reorders within that
 *   list (`toIndex` clamped to `list.length - 1`); otherwise it moves the entry into
 *   `toList` at `min(toIndex, dest.length)`. Moving from `autoplayQueue` into `manual` or
 *   `queue` is refused when `manual` and `queue` already hold `QUEUE_LIMIT` entries, and
 *   moving into `autoplayQueue` when it already holds `QUEUE_LIMIT` entries. With shuffle
 *   on, moving within or into `queue` makes `queue`'s new order the order shuffle-off
 *   restores, while moving out of `queue` removes the entry's id from `playOrder`.
 * - `clearQueue`: empty `manual`.
 * - `undo`: see "Undo" below. The reducer leaves the session as it is, and the server's
 *   answer brings the change.
 */
export const SessionCommand = z.discriminatedUnion('type', [
  // Resume on the sending device if playHere is set and another device isn't already playing.
  z.object({ type: z.literal('play'), playHere: z.literal(true).optional() }),
  playTracks,
  continueFrom,
  z.object({ type: z.literal('playQueueEntry'), entryId: z.string(), playHere: z.literal(true).optional() }),
  ...remoteCommands,
  z.object({ type: z.literal('clearHistory') }),
  /**
   * Makes `deviceId` the active device. Playback continues there from the current position.
   * Refused (`device_unavailable`) for a device that is not connected, cannot play, or is
   * not in this session: a detached device from the shared session, and any device but
   * itself from a detached device's own session.
   */
  z.object({ type: z.literal('transfer'), deviceId: z.string(), play: z.boolean().optional() }),
  z.object({ type: z.literal('setVolume'), deviceId: z.string(), value: z.number().min(0).max(1) }),
  /**
   * Active device only: the current entry finished naturally and the device has advanced.
   * Ignored unless `entryId` is the current entry, so replays are harmless. With repeat
   * one, the track restarts under a fresh entry id.
   */
  z.object({ type: z.literal('trackEnded'), entryId: z.string() }),
])
export type SessionCommand = z.infer<typeof SessionCommand>

/** Only fixed list names and public catalog references can be echoed to the room.
 * A distinct seed lets Continue from Here distinguish two temporary mixes. */
export const JamListContext = z.union([
  z.strictObject({ type: z.literal('other'), id: z.null(), title: z.literal('Songs') }),
  z.strictObject({
    type: z.literal('other'), title: z.literal('Similar Songs'),
    id: z.templateLiteral([z.enum(['track', 'album', 'artist']), ':', Id]),
  }),
])

/** A guest can change what plays, never choose an output or send an engine report. */
const guestContext = z.object({
  type: z.enum(['album', 'artist', 'search', 'playlist', 'liked', 'mix']),
  id: Id.nullable(),
  title: z.string().max(512).nullable(),
}).or(JamListContext)
export const JamCommand = z.discriminatedUnion('type', [
  ...remoteCommands,
  z.strictObject({ type: z.literal('play') }),
  playTracks.omit({ playHere: true }).extend({ context: guestContext.nullish() }).strict(),
  continueFrom.extend({ context: guestContext }).strict(),
  z.strictObject({ type: z.literal('playQueueEntry'), entryId: z.string() }),
  z.strictObject({ type: z.literal('setVolume'), value: z.number().min(0).max(1) }),
]).refine(command => command.type !== 'setSleepTimer' || command.timer?.kind !== 'time' || command.timer.endsAt === undefined,
  'Only a session client can replay a timer deadline')
export type JamCommand = z.infer<typeof JamCommand>

/**
 * Undo.
 *
 * The server keeps, per session and in memory only, the last `UNDO_LIMIT` queue edits, each
 * for `UNDO_KEEP_MS`: `removeFromQueue`, `enqueue`, `moveInQueue` and `clearQueue`. `undo`
 * names one by the `commandId` it was sent with, from any device of the session:
 *
 * - `removeFromQueue`: the entry goes back into each list it left after the entry that was
 *   before it (by id; at the front when that one has gone), and into `playOrder` the same way
 *   while shuffled.
 * - `enqueue`: the entries it added that are still in `manual` are removed.
 * - `moveInQueue`: the entry moves back into its original list after the entry that was
 *   before it there (by id; at the front when that one has gone), restoring its place in
 *   `playOrder` when it moved out of `queue` while shuffled.
 * - `clearQueue`: the entries go back in front of what was added to `manual` since.
 *
 * Undo works by ids, so later edits from any device do not break it. An undo is applied as
 * an ordinary change (versions move on, the queue goes out as usual) and removes its edit
 * from the stack. `playTracks`, `continueFrom`, Subsonic's `savePlayQueue` and attaching with
 * `bringQueue` empty the stack. Errors: `nothing_to_undo` (the edit is not kept, or nothing of it is
 * left to undo), `queue_full`.
 */
/** Commands only the server issues. They go through the same reducer. */
export const ServerSessionCommand = z.discriminatedUnion('type', [
  /**
   * Updates every entry of the track. `ready` un-stalls a preparing current entry;
   * `failed` on a preparing current entry advances to the next playable one, and leaves a
   * ready current entry as it is.
   */
  z.object({ type: z.literal('setEntryState'), trackId: Id, state: QueueEntryState }),
  /**
   * Marks entries of the named tracks blocked or unblocked when the user blocks or unblocks
   * a song or an artist. Blocking the current entry skips straight to the next playable entry.
   */
  z.object({ type: z.literal('setBlockedTracks'), trackIds: z.array(Id), blocked: z.boolean() }),
  /**
   * The catalog rows of tracks changed: every entry holding `trackId` takes the track id
   * `id` (where the row was merged into another; the same id otherwise) and `durationMs`.
   * `albums` does the same for entries' album ids. Entry ids and states stay, so a device
   * playing the current entry goes on as it is.
   */
  z.object({
    type: z.literal('updateTracks'),
    tracks: z.array(z.object({ trackId: Id, id: Id, durationMs: z.number().int().nonnegative() })),
    albums: z.array(z.object({ albumId: Id, id: Id })).optional(),
  }),
  z.object({ type: z.literal('setAutoplayQueue'), tracks: z.array(QueueSeed) }),
  /** Appends server-suggested tracks to `autoplayQueue`, preserving existing entries and their ids. */
  z.object({ type: z.literal('appendAutoplayQueue'), tracks: z.array(QueueSeed) }),
  /**
   * A `time` sleep timer ran out: pause where playback is and clear the timer. Ignored unless
   * such a timer is set and has ended by `now`.
   */
  z.object({ type: z.literal('endSleepTimer') }),
  /** The active device disconnected and did not return within the grace period. */
  z.object({ type: z.literal('deviceLost'), deviceId: z.string() }),
  /**
   * Engine report from the active device, already validated. Apply it with
   * `now = report.at` (clamped to the server clock) so the anchor matches the engine.
   */
  z.object({
    type: z.literal('syncPosition'),
    entryId: z.string(),
    positionMs: z.number().nonnegative(),
    stalled: z.boolean(),
  }),
])
export type ServerSessionCommand = z.infer<typeof ServerSessionCommand>

/** Ground truth from the active engine, or a receiver preparing silently. */
export const EngineReport = z.object({
  entryId: z.string(),
  status: z.enum(['playing', 'paused', 'buffering', 'error']),
  positionMs: z.number().nonnegative(),
  /** Sender's estimate of server time when the position was read. */
  at: z.number(),
  /** Only present on reports from a receiver preparing this handoff. */
  handoffId: z.string().optional(),
})
export type EngineReport = z.infer<typeof EngineReport>

/**
 * Signal path: what the active device is playing, as it plays it, so every client's Now
 * Playing can tell the file from what reaches the speakers.
 *
 * The active device sends `session:signal` each time it starts an entry, when what it says changes (its normalization setting, album or track
 * gain), and after every hello or move. The server keeps the latest per session, in memory
 * only, and sends it to the sockets in that session; a hello's answer carries it. It describes
 * `entryId` on `deviceId` and nothing else: clients show it only while that entry is current
 * and that device active, so it never has to be cleared.
 */
export const SignalReport = z.object({
  entryId: z.string(),
  trackId: Id,
  /** The exact file being played, so remote visualizers can fetch its matching envelope. */
  fileId: Id.optional(),
  /** The playing copy's beat grid and sections. Other versions of this song may have different edits. */
  timing: PlaybackTiming.optional(),
  /** The file. */
  source: PlaybackSource,
  /** What reaches the device. */
  delivery: z.object({
    profile: StreamProfile,
    transcoded: z.boolean(),
    codec: z.string(),
    lossless: z.boolean(),
    bitrate: z.number().int().nullable(),
    sampleRate: z.number().int().nullable(),
    bitDepth: z.number().int().nullable(),
    channels: z.number().int().nullable().optional(),
    /** Why it is a transcode; null when it is not. */
    reason: TranscodeReason.nullable(),
    /** Played from a copy on the device (a download, or the streaming cache) rather than streamed. */
    local: z.boolean(),
  }),
  /**
   * Loudness normalization: the device's setting, which gain it applies (null when none:
   * off, or no loudness data) and the change in dB it makes, toward `targetLufs` (-18, the
   * reference of `Normalization`, from a device that does not say). A device without a
   * limiter holds the gain back so the song's peak cannot clip; one with a limiter applies it
   * all and says in `limitDb` how far the limiter turns the song's loudest peak down (0 when
   * none reaches its ceiling, null when the peak is unknown). No `limitDb`: no limiter.
   */
  normalization: z.object({
    mode: NormalizationMode,
    applied: z.enum(['track', 'album']).nullable(),
    gainDb: z.number().nullable(),
    targetLufs: z.number().optional(),
    limitDb: z.number().nullable().optional(),
  }),
})
export type SignalReport = z.infer<typeof SignalReport>

/** A `SignalReport` as the server passes it on: `deviceId` is the device that sent it. */
export const SignalPath = SignalReport.extend({ deviceId: z.string() })
export type SignalPath = z.infer<typeof SignalPath>

/**
 * Presence.
 *
 * A device is listed (in `devices`, hello answers and `GET /me/devices`) only while it is
 * live: at least one of its sockets is open and answering the server's heartbeat. The
 * heartbeat is socket.io's own ping: the server pings every `HEARTBEAT_INTERVAL_MS` and
 * closes a socket that has not answered within `HEARTBEAT_TIMEOUT_MS`, so a device that
 * went silent (asleep, suspended, off the network) leaves the list within the sum of the
 * two. Clients answer it from the socket's message handler, not from a timer, so a hidden
 * browser tab keeps answering; a page the browser freezes, or an app the OS suspends,
 * does not, and is not listed. A socket that closes cleanly (a tab closed, an app sent to
 * the background with nothing playing) leaves the list at once.
 *
 * The shared session's `activeDeviceId` can name a device the list leaves out: it went
 * away, and the server gives it `DEVICE_GRACE_MS` to come back with the session's clock
 * stopped (`stalled`). Clients show that as reconnecting to it, never as a device to pick.
 * Starting playback on another connected device takes over immediately rather than leaving
 * playback on the device that went away. When it does not return, the server applies
 * `deviceLost`; when it does, it is listed again.
 */

/**
 * One of the user's live devices (see "Presence"). Every client of the user gets the same
 * list, whichever session it is in.
 */
export const DeviceInfo = z.object({
  id: z.string(),
  name: z.string(),
  kind: ClientDevice.shape.kind,
  /** The shared session can be transferred to it. False for a device that only controls, and for a detached one. */
  canPlay: z.boolean(),
  /** It is the active device of the shared session. */
  isActive: z.boolean(),
  /**
   * It is the device the list was sent to: over the socket, the one the receiving socket
   * said hello as; from `GET /me/devices`, the one the request's sign-in was made from.
   */
  isCurrent: z.boolean(),
  /**
   * When the device last said anything over its socket (its hello, a command, a report, an
   * answer to the heartbeat), epoch milliseconds. Sent again as it moves on, at most once a
   * minute per device. A listed device is live, so this is never much more than a minute old.
   */
  lastSeenAt: z.number().int(),
  /**
   * Present while the device is detached: whether its own session is playing, and what.
   * The list is sent again when either changes.
   */
  detached: z.object({ playing: z.boolean(), trackId: Id.nullable(), albumId: Id.nullable() }).optional(),
})
export type DeviceInfo = z.infer<typeof DeviceInfo>

/**
 * Detaching.
 *
 * A device that can play may leave the shared session with `session:detach` and get a
 * session of its own, held and run by the server exactly like the shared one (the same
 * reducer, on-demand fetching, autoplay, plays). Only that device is in it: its updates
 * go to that device alone, the user's other devices list it with `DeviceInfo.detached`,
 * and nothing can be transferred to or from it.
 *
 * - **Detach.** The own session starts as a copy of the shared one, entry ids included,
 *   and continues the shared session's version numbers. If the device was the shared
 *   session's active device, the copy is exact and it goes on playing without a gap, and
 *   the shared session is left as after `deviceLost`: paused, no active device. Otherwise
 *   the copy is paused where the shared session was and has no active device. Refused
 *   for a device that cannot play (`cannot_play`), and when the user already has eight
 *   detached devices that are all connected (`too_many_detached`); otherwise the own
 *   session of the one gone longest makes room.
 * - **Attach.** `session:attach` puts the device back in the shared session as a remote
 *   and discards its own session; whatever it played there stops. With `bringQueue`
 *   the shared session becomes what the device's own session was (current entry, position,
 *   queue, history, shuffle, repeat, autoplay and context; entry ids kept) and the device
 *   becomes its active device, as if it had sent `playTracks` and `transfer` to itself,
 *   so it continues without a gap and whatever another device was playing stops. Refused
 *   with `nothing_to_bring` when the own session has no current entry and no queue.
 * - **Both are idempotent**, answer with everything a hello does, and replace what the
 *   client held: adopt the snapshot (its `scope` says which session it is) and drop own
 *   commands already acknowledged. Commands sent after the request apply to the new
 *   session. Other sockets of the same device receive `session:moved` instead of the ack.
 * - **Returning.** The server remembers a detached device. A hello from a device with no
 *   other socket connected is answered with its own session when one is stored: the
 *   server's record wins over what the client believed (`detached`). A further socket of a
 *   connected device joins the session the device is in.
 * - **Forgetting.** An own session is kept while its device is connected and for seven
 *   days after it was last seen, then discarded. A device that says `detached: true`
 *   and has none is answered with the shared session and `detachedEnded`.
 *
 * A client that held a different scope than a hello's answer drops its unsent commands:
 * they were made for another session.
 */
export const SessionHello = z.object({
  device: ClientDevice,
  canPlay: z.boolean(),
  /** This socket can prepare a handoff without becoming the active output. */
  prepareHandoff: z.boolean().optional(),
  /** Whether this device can natively decode Dolby Atmos (E-AC-3). Omitted by older clients. */
  atmosCapable: z.boolean().optional(),
  /** Whether this device was in its own session when the client last heard from the server. */
  detached: z.boolean(),
  /**
   * What this device's player is playing as it says hello, if anything: `positionMs` in
   * `entryId` at `at` (estimated server time). The optional revision identifies the
   * playhead the device heard, or null if it predates revisions. Omitted by older
   * clients and while playback or session moves await confirmation. Within grace,
   * a matching playhead lets the server resume from the player's position.
   */
  playing: z.object({
    entryId: z.string(),
    positionMs: z.number().nonnegative(),
    at: z.number(),
    revision: PlaybackRevision.nullable().optional(),
  }).optional(),
})
export type SessionHello = z.infer<typeof SessionHello>

export const SessionHelloAck = z.object({
  serverTime: z.number(),
  snapshot: SessionSnapshot,
  devices: z.array(DeviceInfo),
  /** Earlier servers used the same start action for a room that streamed to other accounts. */
  supportsGuestRemotes: z.boolean().optional(),
  /** Older servers ignore the original deadline of a timed sleep request. */
  supportsSleepTimerDeadline: z.boolean().optional(),
  /** The server checks the output, entry and clock in CommandEnvelope.ifPlayback. */
  supportsIfPlayback: z.boolean().optional(),
  /** The server also checks ifPlayback.revision and identifies transfers to the sending device. */
  supportsPlaybackRevision: z.boolean().optional(),
  /** The server records SessionState.lastPlaybackCommandId for owner controller playback edits. */
  supportsLastPlaybackCommandId: z.boolean().optional(),
  /** The server tracks SessionState.sleepTimerRevision and enforces CommandEnvelope.ifSleepTimerRevision. */
  supportsSleepTimerRevision: z.boolean().optional(),
  /** The server supports atomic paused replay via CommandEnvelope.paused. */
  supportsPausedCommand: z.boolean().optional(),
  /** When this hello restarted a frozen clock, its anchor time before the output went away. */
  restartedFromAnchorAt: z.number().optional(),
  /** The position in hello.playing belongs to an earlier playhead, even if the entry is the same. */
  playheadChanged: z.boolean().optional(),
  /**
   * Set when the hello said `detached: true` and the device is in the shared session all
   * the same. `expired`: its own session was found and was past the seven days.
   * `missing`: the server holds none (cleaned up earlier, or ended from elsewhere).
   */
  detachedEnded: z.enum(['expired', 'missing']).optional(),
  /** The session's latest signal path while its entry is current and its device active. Absent otherwise. */
  signal: SignalPath.optional(),
})
export type SessionHelloAck = z.infer<typeof SessionHelloAck>

/** `session:detach` takes no options yet. */
export const SessionDetach = z.object({})
export type SessionDetach = z.infer<typeof SessionDetach>

export const SessionAttach = z.object({
  /** Make the shared session what this device's own session was, with this device active. */
  bringQueue: z.boolean().optional(),
})
export type SessionAttach = z.infer<typeof SessionAttach>

/**
 * Answer to `session:detach` and `session:attach`: on success, the session the device is
 * in now. Errors: `hello_required`, `cannot_play`, `too_many_detached`,
 * `nothing_to_bring`, `invalid_request`, `rate_limited`, `internal_error`.
 */
export const SessionMoveAck = z.union([
  SessionHelloAck.extend({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: z.string() }),
])
export type SessionMoveAck = z.infer<typeof SessionMoveAck>

/** Management requests from a signed-in host. Rotating the link keeps existing guests. */
export const JamRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start') }),
  z.object({ action: z.literal('end') }),
  z.object({ action: z.literal('rotate') }),
  z.object({ action: z.literal('setLibraryEdits'), allowed: z.boolean() }),
  z.object({ action: z.literal('remove'), userId: Id }),
])
export type JamRequest = z.infer<typeof JamRequest>

export const JamAck = z.union([
  z.object({ ok: z.literal(true), jam: JamInfo.nullable() }),
  z.object({ ok: z.literal(false), error: z.string() }),
])
export type JamAck = z.infer<typeof JamAck>

/** Host only, `GET /me/jam/link`. The QR encodes exactly the URL offered to copy. */
export const JamLink = z.object({ url: z.url(), qrCodeDataUrl: z.string() })
export type JamLink = z.infer<typeof JamLink>

const PAUSED_REPLAY_COMMANDS = new Set<SessionCommand['type']>([
  'next', 'previous', 'playTracks', 'playQueueEntry', 'seek', 'trackEnded',
])

/**
 * `commandId` is unique per user. Clients re-send unacknowledged commands after a
 * reconnect, so the server remembers recent command ids per session and acks a duplicate
 * with the current version without applying it again. It passes `commandId` to the
 * reducer, which derives new entry ids from it.
 */
export const CommandEnvelope = z.object({
  commandId: z.string().min(1).max(64),
  command: SessionCommand,
  /** Refused if the sender or entry is no longer active, e.g. after an engine failure. */
  ifActiveEntryId: z.string().optional(),
  /** Replay offline playback only while it still belongs to the expected output and
   * entry. Position corrections can also require the same recording, paused clock, or playback revision. */
  ifPlayback: z.object({
    activeDeviceId: z.string().nullable(),
    entryId: z.string().nullable(),
    trackId: z.string().optional(),
    playing: z.boolean().optional(),
    anchorAt: z.number().optional(),
    positionMs: z.number().nonnegative().optional(),
    /** Apply only while the session's `playbackRevision` matches (`null` requires no revision). */
    revision: PlaybackRevision.nullable().optional(),
  }).optional(),
  /**
   * Apply only while the session's `sleepTimerRevision` matches (`null` requires no revision).
   * Checked inside the user's serial turn after deduplication and `ifPlayback`.
   */
  ifSleepTimerRevision: SleepTimerRevision.nullable().optional(),
  /**
   * Apply the command atomically paused without claiming a released output or broadcasting an
   * intermediate playing state. Allowed only for `next`, `previous`, `playTracks`, `playQueueEntry`,
   * `seek` and `trackEnded` from a `canPlay` device while the output belongs to it or is released,
   * and requires a revision-guarded `ifPlayback` (`playing`, `revision`, and `trackId` when `entryId`
   * is non-null; `entryId` must match `command.entryId` for `trackEnded`).
   */
  paused: z.literal(true).optional(),
}).refine(({ command, ifPlayback, ifSleepTimerRevision }) => {
  if (command.type !== 'setSleepTimer' || command.timer?.kind !== 'time' || command.timer.endsAt === undefined) return true
  // A deadline can expire in transit and immediately pause playback. Require
  // the same timer, playback decision and recording even if the clock still matches.
  return ifSleepTimerRevision !== undefined && ifPlayback?.playing !== undefined
    && ifPlayback.revision !== undefined && (ifPlayback.entryId === null || ifPlayback.trackId !== undefined)
    && ifPlayback.anchorAt !== undefined && ifPlayback.positionMs !== undefined
}, 'Replaying a sleep deadline requires timer and playback revisions, the clock and the current recording')
  .refine(({ command, ifPlayback, paused }) => {
    if (!paused) return true
    if (!PAUSED_REPLAY_COMMANDS.has(command.type)) return false
    if (!ifPlayback || ifPlayback.playing === undefined || ifPlayback.revision === undefined) return false
    if (ifPlayback.entryId !== null && ifPlayback.trackId === undefined) return false
    if (command.type === 'trackEnded' && ifPlayback.entryId !== command.entryId) return false
    return true
  }, 'Paused replay requires a supported playback command and a revision-guarded ifPlayback')
export type CommandEnvelope = z.infer<typeof CommandEnvelope>

/**
 * `version` is the session version that includes the command (the current version for a
 * no-op or a duplicate). For `session:command`, the server acks before it broadcasts the resulting update, so a
 * client that receives `session:state` at version v has already received the ack of
 * every command of its own that v includes.
 */
export const CommandAck = z.union([
  z.object({ ok: z.literal(true), version: z.number().int() }),
  z.object({ ok: z.literal(false), error: z.string() }),
])
export type CommandAck = z.infer<typeof CommandAck>

/**
 * Confirmed playback transfer. A controller can request another connected device in
 * the same session. With a current entry, the server asks one receiver socket to load
 * it silently and waits for a report tagged with the handoff id. The active device,
 * position clock and ordinary transport stay live during preparation.
 *
 * The receiver starts muted if playing, or loads paused if paused. On a matching ready
 * report, the server transfers at the source clock's current position and broadcasts
 * the session before acknowledging. The receiver follows that state and restores its gain.
 * A cancel, refusal, timeout, disconnect or superseding playback change ends preparation
 * without moving the output. Reports from a finished handoff are ignored.
 *
 * When the current entry moves on during preparation (the song ends on the source, or
 * someone skips) and the new one is ready, the handoff follows it: after the state, the
 * receiver gets another `session:handoffPrepare` with the same id for the new entry, and
 * only a report about that entry completes the handoff. A new current entry that is not
 * ready yet ends the handoff with `track_not_ready`.
 *
 * `deadlineAt` is in estimated server epoch milliseconds. The server waits at most 12
 * seconds for the receiver to get one entry ready; each song change starts a new window,
 * never past the requester's `deadlineAt`. A receiver without preparation support returns
 * `receiver_unsupported`.
 * An expired request gets `timeout`; an unready current track gets `track_not_ready`.
 * A competing handoff gets `handoff_busy`, or `already_selected` for the active device
 * when no handoff is pending. The requester can cancel with `session:handoffCancel`,
 * using its request id. A failed preparation gets `receiver_failed`,
 * `receiver_disconnected`, `receiver_timeout`, `cancelled`, `track_not_ready` or
 * `output_changed`.
 * With no current entry, the transfer is immediate. Ordinary `transfer` commands also
 * select immediately.
 */
export const SessionHandoff = z.object({
  deviceId: ClientDevice.shape.id,
  deadlineAt: z.number(),
  id: z.string().min(1).max(64).optional(),
})
export type SessionHandoff = z.infer<typeof SessionHandoff>

export const SessionHandoffCancel = z.object({ id: z.string().min(1).max(64) })
export type SessionHandoffCancel = z.infer<typeof SessionHandoffCancel>

/**
 * Targeted request to load the current entry silently at the source's moving position.
 * Sent again with the same `id` when the handoff follows a song change: the receiver drops
 * what it prepared and loads the new entry.
 */
export type SessionHandoffPrepare = {
  id: string
  entry: QueueEntry
  positionMs: number
  anchorAt: number
  rate: number
  playing: boolean
  stalled: boolean
  deadlineAt: number
}

/** Pushed to clients so open screens refresh without polling. */
export const ServerEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('scan.progress'),
    rootId: Id,
    phase: z.enum(['discovering', 'probing', 'matching', 'idle']),
    processed: z.number().int(),
    total: z.number().int(),
  }),
  z.object({
    type: z.literal('acquisition.updated'),
    jobId: Id,
    trackId: Id.nullable(),
    status: z.string(),
  }),
  z.object({ type: z.literal('import.updated'), importId: Id, status: z.string() }),
  /**
   * Sent to the sockets in a session, just before the state, when playback stopped on a
   * failed current entry instead of skipping on, so clients show one notice rather than one
   * per track. A detached device's own session tells that device alone. `trackId` is the
   * current entry's track when playback stopped. `kind`:
   * - `outage`: the provider is failing or unreachable; `reason` is a sentence to show.
   * - `failures`: several tracks in a row failed for no reason the server knows.
   * - `exhausted`: the track was not available and nothing after it in the queue is.
   * - `unavailable`: several tracks in a row were not available with nothing delivered in
   *   between, so the server stopped skipping: the provider may be wrong about them.
   */
  /**
   * Sent to the sockets in a session that holds the track, just before the state that marks
   * its entries failed: why it could not be fetched. Clients word the notice for a skipped
   * song with it.
   */
  z.object({ type: z.literal('playback.failed'), trackId: Id, failure: EntryFailure }),
  z.object({
    type: z.literal('playback.unavailable'),
    trackId: Id.nullable(),
    reason: z.string().nullable(),
    kind: z.enum(['outage', 'failures', 'exhausted', 'unavailable']),
  }),
])
export type ServerEvent = z.infer<typeof ServerEvent>

/**
 * Visualizers.
 *
 * Modern visualizers fetch the track's pre-computed 50 Hz binary feature timeline (`SVIS` v1,
 * `GET /tracks/:id/visualizer` or `GET /jam/visualizer/envelope`) and lock to the active
 * device's heard audio position via lightweight `visualizer:sync` beacons, eliminating
 * network transit latency and jitter.
 *
 * Legacy / fallback live frames (`visualizer:frame`) hold 32 log-spaced levels (20 Hz–16 kHz),
 * then bass, mid, high, onset, left/right RMS, stereo width and centroid, each 0–1 quantized to
 * a byte, followed by an 8-byte big-endian float64 (requested generation on upload, server
 * reception epoch milliseconds on broadcast). Zero time clears a receiver's buffer on source
 * changes. Frames and sync beacons are disposable, never stored.
 */
export type VisualizerFrame = Uint8Array | ArrayBuffer
export type VisualizerDemand = { generation: number; entryId: string; mode?: 'sync' | 'frames' } | null
export type VisualizerSubscribe = boolean | { enabled: boolean; timeline?: boolean }

export const VisualizerCrossfade = z.object({
  fileId: Id,
  positionMs: z.number().nonnegative(),
  /** 0..1 weight of the outgoing track during a crossfade. */
  mix: z.number().min(0).max(1),
})
export type VisualizerCrossfade = z.infer<typeof VisualizerCrossfade>

/** Precision heard-position beacon sent by the active device while remote visualizers watch. */
export const VisualizerSync = z.object({
  entryId: z.string(),
  fileId: Id.optional(),
  /** Track position currently reaching the speakers, in milliseconds. */
  positionMs: z.number().nonnegative(),
  /** Server epoch milliseconds when `positionMs` was heard. */
  at: z.number(),
  /** Playback rate (0 when paused or stalled). */
  rate: z.number().min(0).max(2),
  /** Optional outgoing track during a crossfade, so viewers can blend envelopes seamlessly. */
  crossfade: VisualizerCrossfade.optional(),
})
export type VisualizerSync = z.infer<typeof VisualizerSync>

/** socket.io event maps. Use these to type both ends. */
export interface ClientToServerEvents {
  'visualizer:subscribe': (request: VisualizerSubscribe) => void
  'visualizer:source': (available: boolean) => void
  'visualizer:frame': (frame: VisualizerFrame) => void
  'visualizer:sync': (sync: VisualizerSync) => void
  'session:hello': (hello: SessionHello, ack: (reply: SessionHelloAck) => void) => void
  'time:sync': (clientTime: number, ack: (reply: { clientTime: number; serverTime: number }) => void) => void
  'session:command': (envelope: CommandEnvelope, ack: (reply: CommandAck) => void) => void
  /** The server answers after preparation, following any committed state update. */
  'session:handoff': (request: SessionHandoff, ack: (reply: CommandAck) => void) => void
  'session:handoffCancel': (request: SessionHandoffCancel) => void
  'session:report': (report: EngineReport) => void
  /** Only from the active device. See "Signal path". */
  'session:signal': (report: SignalReport) => void
  /** See "Detaching". */
  'session:detach': (request: SessionDetach, ack: (reply: SessionMoveAck) => void) => void
  'session:attach': (request: SessionAttach, ack: (reply: SessionMoveAck) => void) => void
  /** The session now, with the whole queue. See "Queue diffs". */
  'session:sync': (request: Record<string, never>, ack: (reply: SessionSyncAck) => void) => void
  /** See "Listen together". */
  'session:jam': (request: JamRequest, ack: (reply: JamAck) => void) => void
}

/**
 * Every session change emits `session:state`. When the queue half also changed,
 * `session:queue` (or `session:queueOps`) with the same
 * `version` is emitted first; clients hold it until the matching `session:state` arrives.
 * All go only to the sockets in that session: a detached device's to that device, the
 * shared session's to everyone else.
 */
export interface ServerToClientEvents {
  /** Only the active device, while playing and another screen is watching. */
  'visualizer:demand': (request: VisualizerDemand) => void
  'visualizer:frame': (frame: VisualizerFrame) => void
  'visualizer:sync': (sync: VisualizerSync | null) => void
  'session:handoffPrepare': (request: SessionHandoffPrepare) => void
  /** Sent to the receiver after the state on success, or to discard its silent player on failure. */
  'session:handoffEnd': (request: { id: string }) => void
  'session:state': (update: { version: number; state: SessionState }) => void
  'session:queue': (update: { version: number; queueVersion: number; queue: SessionQueue }) => void
  /** Instead of most `session:queue`s. See "Queue diffs". */
  'session:queueOps': (update: SessionQueueOps) => void
  /**
   * This socket's device changed session without this socket asking: another socket of
   * the device detached or attached it. Handle it like the answer to a hello.
   */
  'session:moved': (update: SessionHelloAck) => void
  /** The session's active device said what it plays (see "Signal path"). To the sockets in that session. */
  'session:signal': (signal: SignalPath) => void
  devices: (devices: DeviceInfo[]) => void
  /**
   * TanStack Query keys to invalidate: lists whose members or order changed. Changes to
   * entities they show come as `changes` instead. See `queryKeys`.
   */
  invalidate: (update: { keys: readonly (readonly unknown[])[]; seq?: string }) => void
  /** What changed about entities, for patching cached answers in place. See `EntityChange`. */
  changes: (update: EntityChanges) => void
  event: (event: ServerEvent) => void
}
