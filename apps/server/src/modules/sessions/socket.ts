import { SessionHello, type EntityChange } from '@squirmy/contracts'
import { tokenBucket } from '../../lib/token-bucket.js'
import type { Realtime } from '../../realtime/index.js'
import type { RealtimeTarget } from '../../realtime/types.js'
import { registerVisualizer, visualizerMembership } from './visualizer.js'
import { applyReport, applySignal, attach, cancelHandoff, detach, emitDevices, greet, handoff, leave, noteSeen, runCommand, remotes, setRealtimeServer, sync } from './service.js'

/**
 * Per-socket budgets. A user's events run one at a time, so one socket flooding them
 * would hold up every device of the user. A person tapping fast stays well inside the
 * command budget; clients report every 10 seconds and on engine changes, and say hello
 * once per connection, and say what they play once or twice a track. Handoffs, detaches and
 * attaches share one budget because people rarely move devices. A sync
 * sends a whole session, like a hello, and is only asked for when queue operations did
 * not apply, which should be rare. Hosts manage their shared links as rarely as they move devices.
 */
const budgets = {
  command: { capacity: 40, perSecond: 20 },
  report: { capacity: 20, perSecond: 5 },
  signal: { capacity: 10, perSecond: 1 },
  hello: { capacity: 5, perSecond: 0.2 },
  move: { capacity: 10, perSecond: 0.5 },
  jam: { capacity: 10, perSecond: 0.5 },
  sync: { capacity: 5, perSecond: 0.2 },
}

const remoteInvalidationRoots = new Set(['library', 'likes', 'playlists', 'mixes', 'album', 'track', 'settings', 'blocked-artists'])

function notifyRemotes(targets: readonly RealtimeTarget[]): void {
  if (targets.includes('all')) remotes.libraryChanged()
  else for (const target of targets) if (typeof target === 'object') remotes.libraryChanged(target.user)
}

function affectsRemotes(change: EntityChange): boolean {
  if (change.kind === 'availability') return true
  if (change.kind === 'patch') return change.fields.blocked !== undefined
  return change.kind === 'updated' || change.kind === 'deleted'
}

/** Registers the `session:*` socket events. Each socket speaks for one device, named in its hello. */
export function registerSessionSockets(realtime: Realtime): void {
  setRealtimeServer(realtime.io)
  realtime.onInvalidate((targets, keys) => {
    if (!keys.some(([key]) => typeof key === 'string' && remoteInvalidationRoots.has(key))) return
    notifyRemotes(targets)
  })
  realtime.onChanges((targets, changes) => {
    if (!changes.some(affectsRemotes)) return
    notifyRemotes(targets)
  })
  realtime.onConnection((socket) => {
    const { userId } = socket.data
    let deviceId: string | null = null
    registerVisualizer(socket, () => deviceId)
    const commands = tokenBucket(budgets.command)
    const reports = tokenBucket(budgets.report)
    const signals = tokenBucket(budgets.signal)
    const hellos = tokenBucket(budgets.hello)
    const moves = tokenBucket(budgets.move)
    const cancels = tokenBucket(budgets.move)
    const jams = tokenBucket(budgets.jam)
    const syncs = tokenBucket(budgets.sync)

    socket.on('session:hello', (raw, ack) => {
      const hello = SessionHello.safeParse(raw)
      // An unanswered hello times out on the client, which retries.
      if (!hello.success || typeof ack !== 'function' || !hellos.take()) return
      if (deviceId && deviceId !== hello.data.device.id) {
        visualizerMembership(socket, false)
        leave(userId, socket.id, deviceId)
      }
      deviceId = hello.data.device.id
      void greet(userId, socket.id, hello.data, (reply) => {
        ack(reply)
        emitDevices(userId, socket.id)
      })
    })
    socket.on('session:command', (raw, ack) => {
      if (typeof ack !== 'function') return
      if (!commands.take()) return ack({ ok: false, error: 'rate_limited' })
      noteSeen(userId, deviceId)
      void runCommand(userId, deviceId, raw, ack)
    })
    socket.on('session:handoff', (raw, ack) => {
      if (typeof ack !== 'function') return
      if (!moves.take()) return ack({ ok: false, error: 'rate_limited' })
      noteSeen(userId, deviceId)
      void handoff(userId, deviceId, socket.id, raw, ack)
    })
    socket.on('session:handoffCancel', (raw) => {
      if (cancels.take()) void cancelHandoff(userId, deviceId, socket.id, raw)
    })
    // A dropped report costs nothing: the next one carries the same information.
    socket.on('session:report', (raw) => {
      if (!reports.take()) return
      noteSeen(userId, deviceId)
      void applyReport(userId, deviceId, socket.id, raw)
    })
    // Sent when what the device plays changes, at most a few times a track: past the budget, dropped.
    socket.on('session:signal', (raw) => {
      if (!signals.take()) return
      noteSeen(userId, deviceId)
      void applySignal(userId, deviceId, raw)
    })
    // Answered rather than dropped, unlike a hello: the client would otherwise wait out its timeout.
    socket.on('session:detach', (raw, ack) => {
      if (typeof ack !== 'function') return
      if (!moves.take()) return ack({ ok: false, error: 'rate_limited' })
      noteSeen(userId, deviceId)
      void detach(userId, deviceId, socket.id, raw, ack)
    })
    socket.on('session:attach', (raw, ack) => {
      if (typeof ack !== 'function') return
      if (!moves.take()) return ack({ ok: false, error: 'rate_limited' })
      noteSeen(userId, deviceId)
      void attach(userId, deviceId, socket.id, raw, ack)
    })
    socket.on('session:jam', (raw, ack) => {
      if (typeof ack !== 'function') return
      if (!jams.take()) return ack({ ok: false, error: 'rate_limited' })
      noteSeen(userId, deviceId)
      void remotes.manage(userId, deviceId, raw).then(ack, () => ack({ ok: false, error: 'internal_error' }))
    })
    // Refused rather than dropped: the client tries again a few seconds later.
    socket.on('session:sync', (_raw, ack) => {
      if (typeof ack !== 'function') return
      if (!syncs.take()) return ack({ ok: false, error: 'rate_limited' })
      noteSeen(userId, deviceId)
      void sync(userId, deviceId, ack)
    })
    // An answer to the heartbeat is the device saying it is there. Without it a tab left
    // open and untouched would be listed as "Active 6 min ago", which reads as gone.
    socket.conn.on('heartbeat', () => noteSeen(userId, deviceId))
    socket.on('disconnect', () => {
      if (deviceId) leave(userId, socket.id, deviceId)
    })
  })
}
