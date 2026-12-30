import type {
  PlaybackContext,
  QueueEntry,
  QueueOp,
  QueueSeed,
  SessionCommand,
  SessionQueueOps,
  SleepTimerRequest,
} from '@squirmy/contracts'
import { COMMAND_TRACK_LIMIT, SLEEP_TIMER_MAX_MS } from '@squirmy/contracts/runtime'

const UUID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i
const REPEAT_MODES = new Set(['off', 'all', 'one'])
const MOVE_LISTS = new Set(['manual', 'queue', 'autoplayQueue'])
const QUEUE_LISTS = new Set(['manual', 'queue', 'history', 'autoplayQueue', 'playOrder', 'playedInCycle'])
const ENTRY_STATES = new Set(['ready', 'preparing', 'failed'])
const CONTEXT_TYPES = new Set(['album', 'playlist', 'artist', 'liked', 'search', 'mix', 'history', 'other'])

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isNonNegInt = (v: unknown): v is number => isInt(v) && v >= 0
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function isQueueSeed(v: unknown): v is QueueSeed {
  return isObj(v)
    && isUuid(v.trackId)
    && (v.albumId === undefined || v.albumId === null || isUuid(v.albumId))
    && isNonNegInt(v.durationMs)
    && (v.state === undefined || v.state === 'ready' || v.state === 'preparing')
    && (v.addedBy === undefined || isUuid(v.addedBy))
    && (v.blocked === undefined || typeof v.blocked === 'boolean')
}

function isSeeds(v: unknown): v is QueueSeed[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > COMMAND_TRACK_LIMIT) return false
  for (let i = 0; i < v.length; i += 1) {
    if (!isQueueSeed(v[i])) return false
  }
  return true
}

function isPlaybackContext(v: unknown): v is PlaybackContext {
  return isObj(v)
    && typeof v.type === 'string' && CONTEXT_TYPES.has(v.type)
    && (v.id === null || typeof v.id === 'string')
    && (v.title === null || typeof v.title === 'string')
}

function isSleepTimerRequest(v: unknown): v is SleepTimerRequest {
  if (!isObj(v)) return false
  if (v.kind === 'track' || v.kind === 'queue') return true
  return v.kind === 'time' && isInt(v.durationMs) && v.durationMs > 0 && v.durationMs <= SLEEP_TIMER_MAX_MS
    && (v.endsAt === undefined || (isFiniteNum(v.endsAt) && v.endsAt >= 0))
}

function isQueueEntry(v: unknown): v is QueueEntry {
  return isObj(v)
    && typeof v.id === 'string'
    && isUuid(v.trackId)
    && (v.albumId === null || isUuid(v.albumId))
    && isNonNegInt(v.durationMs)
    && typeof v.state === 'string' && ENTRY_STATES.has(v.state)
    && (v.addedBy === undefined || isUuid(v.addedBy))
    && (v.blocked === undefined || typeof v.blocked === 'boolean')
    && (v.autoplay === undefined || v.autoplay === true)
    && (v.skipped === undefined || v.skipped === true)
}

function isQueueEntryRef(v: unknown): v is { ref: string; skipped?: boolean } {
  return isObj(v)
    && typeof v.ref === 'string'
    && (v.skipped === undefined || typeof v.skipped === 'boolean')
}

/**
 * Validates a `SessionCommand` without pulling in Zod schemas.
 * Returns the command when valid, or null otherwise.
 */
export function parseSessionCommand(value: unknown): SessionCommand | null {
  if (!isObj(value) || typeof value.type !== 'string') return null
  switch (value.type) {
    case 'play':
      return value.playHere === undefined || value.playHere === true ? (value as SessionCommand) : null
    case 'pause':
    case 'next':
    case 'clearQueue':
    case 'clearHistory':
      return value as SessionCommand
    case 'previous':
      return value.restart === undefined || typeof value.restart === 'boolean' ? (value as SessionCommand) : null
    case 'seek':
      return isFiniteNum(value.positionMs) && value.positionMs >= 0 ? (value as SessionCommand) : null
    case 'setRate':
      return isFiniteNum(value.rate) && value.rate >= 0.5 && value.rate <= 2 ? (value as SessionCommand) : null
    case 'setShuffle':
      return typeof value.value === 'boolean' && isInt(value.seed) ? (value as SessionCommand) : null
    case 'setRepeat':
      return typeof value.value === 'string' && REPEAT_MODES.has(value.value) ? (value as SessionCommand) : null
    case 'setAutoplay':
      return typeof value.value === 'boolean' ? (value as SessionCommand) : null
    case 'playTracks':
      return isSeeds(value.tracks)
        && (value.startIndex === undefined || isNonNegInt(value.startIndex))
        && (value.shuffle === undefined || typeof value.shuffle === 'boolean')
        && isInt(value.seed)
        && (value.context === undefined || value.context === null || isPlaybackContext(value.context))
        && (value.startedFrom === undefined || value.startedFrom === 'song' || value.startedFrom === 'collection')
        && (value.playHere === undefined || value.playHere === true)
        ? (value as SessionCommand)
        : null
    case 'continueFrom':
      return isSeeds(value.tracks)
        && isNonNegInt(value.index)
        && isInt(value.seed)
        && isPlaybackContext(value.context)
        ? (value as SessionCommand)
        : null
    case 'enqueue':
      return isSeeds(value.tracks) && (value.placement === 'next' || value.placement === 'last')
        ? (value as SessionCommand)
        : null
    case 'playQueueEntry':
      return typeof value.entryId === 'string' && (value.playHere === undefined || value.playHere === true)
        ? (value as SessionCommand)
        : null
    case 'removeFromQueue':
    case 'trackEnded':
      return typeof value.entryId === 'string' ? (value as SessionCommand) : null
    case 'moveInQueue':
      return typeof value.entryId === 'string'
        && isNonNegInt(value.toIndex)
        && (value.toList === undefined || (typeof value.toList === 'string' && MOVE_LISTS.has(value.toList)))
        ? (value as SessionCommand)
        : null
    case 'undo':
      return typeof value.commandId === 'string' && value.commandId.length >= 1 && value.commandId.length <= 64
        ? (value as SessionCommand)
        : null
    case 'setSleepTimer':
      return value.timer === null || isSleepTimerRequest(value.timer) ? (value as SessionCommand) : null
    case 'transfer':
      return typeof value.deviceId === 'string' && (value.play === undefined || typeof value.play === 'boolean')
        ? (value as SessionCommand)
        : null
    case 'setVolume':
      return typeof value.deviceId === 'string' && isFiniteNum(value.value) && value.value >= 0 && value.value <= 1
        ? (value as SessionCommand)
        : null
    default:
      return null
  }
}

function isQueueOp(v: unknown): v is QueueOp {
  if (!isObj(v) || typeof v.list !== 'string' || !QUEUE_LISTS.has(v.list)) return false
  switch (v.op) {
    case 'splice':
      return isNonNegInt(v.at)
        && isNonNegInt(v.remove)
        && Array.isArray(v.insert)
        && v.insert.every(item => typeof item === 'string' || isQueueEntryRef(item) || isQueueEntry(item))
    case 'removeIds':
      return Array.isArray(v.ids) && v.ids.every(id => typeof id === 'string')
    case 'permute':
      return isNonNegInt(v.at) && Array.isArray(v.from) && v.from.every(isNonNegInt)
    case 'patch':
      return isNonNegInt(v.at) && (isQueueEntryRef(v.entry) || isQueueEntry(v.entry))
    default:
      return false
  }
}

/** Validates a `session:queueOps` message without pulling in Zod schemas. */
export function isValidSessionQueueOps(value: unknown): value is SessionQueueOps {
  if (!isObj(value)) return false
  if (!isInt(value.version) || !isInt(value.queueVersion) || !isInt(value.baseQueueVersion)) return false
  const { scope, lengths, ops } = value
  if (!isObj(scope)) return false
  if (scope.type !== 'shared' && !(scope.type === 'device' && typeof scope.deviceId === 'string')) return false
  if (!isObj(lengths)
    || !isNonNegInt(lengths.manual)
    || !isNonNegInt(lengths.queue)
    || !isNonNegInt(lengths.history)
    || !isNonNegInt(lengths.autoplayQueue)
    || !isNonNegInt(lengths.playOrder)
    || !isNonNegInt(lengths.playedInCycle)) return false
  return Array.isArray(ops) && ops.every(isQueueOp)
}
