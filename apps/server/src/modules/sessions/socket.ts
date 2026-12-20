import { SessionHello, VISUALIZER_FRAME_BYTES, VISUALIZER_FRAME_MAGIC } from '@squirmy/contracts'
import { tokenBucket } from '../../lib/token-bucket.js'
import type { Realtime } from '../../realtime/index.js'
import { applyReport, applySignal, attach, cancelHandoff, detach, emitDevices, greet, handoff, leave, noteSeen, runCommand, remotes, setRealtimeServer, sync } from './service.js'
import { loadedOwn, loadedRecord, recordOf } from './store.js'
import {
  type JamVisualizerNamespace, relayVisualizerFrame, setVisualizerServers,
  subscribedSession, subscribeSocket, syncVisualizerDemand, unsubscribeSocket,
} from './visualizer.js'

/**
 * Per-socket budgets. A user's events run one at a time, so one socket flooding them
 * would hold up every device of the user. A person tapping fast stays well inside the
 * command budget; clients report every 10 seconds and on engine changes, and say hello
 * once per connection, and say what they play once or twice a track. Handoffs, detaches and
 * attaches share one budget because people rarely move devices. A sync
 * sends a whole session, like a hello, and is only asked for when queue operations did
 * not apply, which should be rare. Hosts manage their shared links as rarely as they move devices.
 * Live visualizer telemetry runs synchronously outside the serial queue at ~25–30 Hz.
 */
const budgets = {
  command: { capacity: 40, perSecond: 20 },
  report: { capacity: 20, perSecond: 5 },
  signal: { capacity: 10, perSecond: 1 },
  hello: { capacity: 5, perSecond: 0.2 },
  move: { capacity: 10, perSecond: 0.5 },
  jam: { capacity: 10, perSecond: 0.5 },
  sync: { capacity: 5, perSecond: 0.2 },
  visualizerFrame: { capacity: 60, perSecond: 40 },
}

function toFrameBytes(raw: unknown): Uint8Array | null {
  let bytes: Uint8Array
  if (raw instanceof Uint8Array) bytes = raw
  else if (raw instanceof ArrayBuffer) bytes = new Uint8Array(raw)
  else if (ArrayBuffer.isView(raw)) bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  else return null
  if (bytes.byteLength !== VISUALIZER_FRAME_BYTES || bytes[0] !== VISUALIZER_FRAME_MAGIC) return null
  return bytes
}

/** Registers the `session:*` socket events and the isolated `/jam-visualizer` guest namespace. */
export function registerSessionSockets(realtime: Realtime): void {
  const jamIo = realtime.io.of('/jam-visualizer') as unknown as JamVisualizerNamespace
  setRealtimeServer(realtime.io)
  setVisualizerServers(realtime.io, jamIo)

  jamIo.use((socket, next) => {
    // Strictly require a valid Listen Together guest token; never accept cookies or account tokens.
    const jamToken = (socket.handshake.auth as { jamToken?: unknown } | undefined)?.jamToken
    if (typeof jamToken !== 'string') return next(new Error('unauthorized'))
    try {
      const guest = remotes.guestFor(jamToken)
      socket.data = { roomKey: guest.room.key, guestId: guest.id, sessionKey: guest.record.key }
      next()
    } catch {
      next(new Error('unauthorized'))
    }
  })

  jamIo.on('connection', (socket) => {
    const jamToken = (socket.handshake.auth as { jamToken?: unknown } | undefined)?.jamToken
    try {
      remotes.guestFor(jamToken)
    } catch {
      socket.disconnect(true)
      return
    }
    const { sessionKey } = socket.data
    socket.on('time:sync', (clientTime, ack) => {
      if (typeof ack === 'function') ack({ clientTime, serverTime: Date.now() })
    })
    socket.on('visualizer:subscribe', () => {
      const record = recordOf(sessionKey)
      if (!record || !record.session.jam) return
      subscribeSocket(record.key, socket.id, true)
      syncVisualizerDemand(record)
    })
    socket.on('visualizer:unsubscribe', () => {
      unsubscribeSocket(sessionKey, socket.id, true)
      const record = recordOf(sessionKey)
      if (record) syncVisualizerDemand(record)
    })
    socket.on('disconnect', () => {
      unsubscribeSocket(sessionKey, socket.id, true)
      const record = recordOf(sessionKey)
      if (record) syncVisualizerDemand(record)
    })
  })

  realtime.onInvalidate((targets, keys) => {
    if (!keys.some(([key]) => key === 'library' || key === 'likes' || key === 'playlists')) return
    if (targets.includes('all')) remotes.libraryChanged()
    else for (const target of targets) if (typeof target === 'object') remotes.libraryChanged(target.user)
  })
  realtime.onConnection((socket) => {
    const { userId } = socket.data
    let deviceId: string | null = null
    const commands = tokenBucket(budgets.command)
    const reports = tokenBucket(budgets.report)
    const signals = tokenBucket(budgets.signal)
    const hellos = tokenBucket(budgets.hello)
    const moves = tokenBucket(budgets.move)
    const cancels = tokenBucket(budgets.move)
    const jams = tokenBucket(budgets.jam)
    const syncs = tokenBucket(budgets.sync)
    const visualizerFrames = tokenBucket(budgets.visualizerFrame)

    socket.on('session:hello', (raw, ack) => {
      const hello = SessionHello.safeParse(raw)
      // An unanswered hello times out on the client, which retries.
      if (!hello.success || typeof ack !== 'function' || !hellos.take()) return
      if (deviceId && deviceId !== hello.data.device.id) leave(userId, socket.id, deviceId)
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
    socket.on('visualizer:subscribe', () => {
      if (!deviceId) return
      const record = loadedOwn(userId, deviceId) ?? loadedRecord(userId)
      if (!record) return
      subscribeSocket(record.key, socket.id, false)
      syncVisualizerDemand(record)
    })
    socket.on('visualizer:unsubscribe', () => {
      const key = subscribedSession(socket.id, false) ?? (deviceId ? (loadedOwn(userId, deviceId) ?? loadedRecord(userId))?.key : undefined)
      if (!key) return
      unsubscribeSocket(key, socket.id, false)
      const record = recordOf(key)
      if (record) syncVisualizerDemand(record)
    })
    // Synchronous hot path: never enters `serial()` or touches Postgres.
    socket.on('visualizer:frame', (raw) => {
      if (!deviceId || !visualizerFrames.take()) return
      const frame = toFrameBytes(raw)
      if (!frame) return
      const record = loadedOwn(userId, deviceId) ?? loadedRecord(userId)
      if (!record || record.session.activeDeviceId !== deviceId) return
      relayVisualizerFrame(socket.id, record, frame)
    })
    // An answer to the heartbeat is the device saying it is there. Without it a tab left
    // open and untouched would be listed as "Active 6 min ago", which reads as gone.
    socket.conn.on('heartbeat', () => noteSeen(userId, deviceId))
    socket.on('disconnect', () => {
      const key = subscribedSession(socket.id, false)
      if (key) {
        unsubscribeSocket(key, socket.id, false)
        const record = recordOf(key)
        if (record) syncVisualizerDemand(record)
      }
      if (deviceId) leave(userId, socket.id, deviceId)
    })
  })
}
