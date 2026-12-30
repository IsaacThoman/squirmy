import Foundation
import Testing
@testable import SquirmyKit

// Ported from `packages/client-core/src/session/client.test.ts` (speed, sync, queue diffs, away,
// outage, failureOf); the fakes are in `SessionClientFakes.swift`. Where the TypeScript checks
// that the snapshot or a field of it keeps its identity (`toBe`), these check equality, and that
// no change was published where it matters. `dispatch` returns nil for a command the contract
// refuses, where client-core throws.

private func track(_ n: Int) -> String { "00000000-0000-4000-8000-" + String(format: "%012d", n) }
private func seeds(_ ns: Int...) -> [QueueSeed] { ns.map { QueueSeed(trackId: track($0), albumId: nil, durationMs: 200_000) } }
private func trackOf(_ entry: QueueEntry?) -> Int? { entry.map { Int($0.trackId.suffix(12))! } }
private func tracks(_ entries: [QueueEntry]) -> [Int] { entries.map { trackOf($0)! } }

@MainActor
private final class Box<Value> {
  var value: Value
  init(_ value: Value) { self.value = value }
}

@MainActor
@Suite("SessionClient playback speed")
struct SessionClientSpeedTests {
  @Test("applies a speed change optimistically to the engine and preserves the playhead")
  func speedChange() async {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1), seed: 1), phoneId)
    await c.settle()
    await c.advance(4000)
    c.client.dispatch(.setRate(0.5))
    #expect(c.snapshot.session.positionMs == 4000)
    #expect(c.snapshot.session.rate == 0.5)
    #expect(c.engine.status.positionMs == 4000)
    await c.settle()
    await c.advance(2000)
    #expect(c.engine.status.positionMs == 5000)
    #expect(c.server.session.rate == 0.5)
  }
}

@MainActor
@Suite("SessionClient sync")
struct SessionClientSyncTests {
  @Test("starts playback at a real epoch timestamp with a Watch-sized shuffle seed")
  func playbackCommandWidth() throws {
    let c = setup(canPlay: false)
    c.clock.elapseWhileSuspended(1_800_000_000_000 - c.clock.now())
    let seed = randomSeed()
    #expect(seed >= 0 && seed <= Int(Int32.max))
    let id = try #require(c.client.dispatch(.playTracks(tracks: seeds(1, 2), shuffle: true, seed: seed)))
    #expect(id.hasPrefix(String(Int64(c.clock.now()), radix: 36) + "-"))
    #expect(c.snapshot.session.playing)
  }

  @Test("says hello, adopts the server snapshot and estimates the clock offset")
  func hello() async {
    let c = setup()
    c.server.apply(.setRepeat(.all))
    #expect(c.snapshot.connection == .connecting)
    await c.settle()
    #expect(c.snapshot.connection == .online)
    #expect(c.snapshot.session.repeat == .all)
    #expect(!c.snapshot.isActiveDevice)
    #expect(c.client.serverNow() - c.clock.now() == serverOffset)
    #expect(c.snapshot.devices.map(\.id) == [phoneId])
  }

  @Test("applies commands optimistically and converges with the server")
  func optimistic() async {
    let c = setup(canPlay: false)
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2, 3), seed: 1))
    #expect(trackOf(c.snapshot.session.current) == 1)
    #expect(c.server.session.current == nil)
    c.transport.flush()
    #expect(c.server.session.current!.id == c.snapshot.session.current!.id)
    #expect(c.server.session.state == c.snapshot.session)
    #expect(c.server.session.queue == c.snapshot.queue)
  }

  @Test("rebases pending commands on top of other devices' changes")
  func rebases() async {
    let c = setup(canPlay: false)
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3), seed: 1), webId)
    await c.settle()
    c.client.dispatch(.enqueue(tracks: seeds(9), placement: .last))
    c.server.apply(.setRepeat(.one), webId)
    c.transport.deliverOne()
    #expect(c.snapshot.session.repeat == .one)
    #expect(tracks(c.snapshot.queue.manual) == [9])
    #expect(tracks(c.snapshot.queue.queue) == [2, 3])
    c.transport.flush()
    #expect(c.snapshot.queue.manual.map(\.id) == c.server.session.manual.map(\.id))
  }

  @Test("keeps an acked command applied until the state that includes it arrives, without applying it twice")
  func ackedUntilState() async {
    let c = setup(canPlay: false)
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3, 4), seed: 1), webId)
    await c.settle()
    c.client.dispatch(.next)
    #expect(trackOf(c.snapshot.session.current) == 2)
    c.transport.flushToServer()
    c.transport.deliverOne() // the ack
    #expect(trackOf(c.snapshot.session.current) == 2)
    c.transport.flush() // queue and state at the acked version
    #expect(trackOf(c.snapshot.session.current) == 2)
    c.server.apply(.setAutoplay(false), webId)
    c.transport.flush()
    #expect(trackOf(c.snapshot.session.current) == 2)
  }

  @Test("drops a rejected command")
  func dropsRejected() async {
    let c = setup(canPlay: false)
    await c.settle()
    c.server.rejecting = true
    c.client.dispatch(.setRepeat(.all))
    #expect(c.snapshot.session.repeat == .all)
    c.transport.flush()
    #expect(c.snapshot.session.repeat == .off)
  }

  @Test("drops a command whose ack times out while connected")
  func dropsTimedOut() async {
    let c = setup(canPlay: false)
    await c.settle()
    c.client.dispatch(.setRepeat(.all))
    await c.advance(10_000)
    #expect(c.snapshot.session.repeat == .off)
  }

  @Test("throws on an invalid command")
  func invalidCommand() {
    let c = setup(canPlay: false)
    // The Swift client returns nil rather than throwing, and applies nothing.
    #expect(c.client.dispatch(.seek(positionMs: -1)) == nil)
    #expect(c.client.save().pending.isEmpty)
  }

  @Test("keeps commands made offline and sends them in order after reconnecting")
  func offlineCommands() async {
    let c = setup(canPlay: false)
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    c.transport.disconnect()
    #expect(c.snapshot.connection == .offline)
    c.client.dispatch(.enqueue(tracks: seeds(7), placement: .last))
    c.client.dispatch(.setRepeat(.all))
    await c.advance(30_000)
    #expect(tracks(c.snapshot.queue.manual) == [7])
    #expect(c.server.commands.isEmpty)
    c.transport.connect()
    await c.settle()
    #expect(c.server.commands.map(\.command.type) == ["enqueue", "setRepeat"])
    #expect(tracks(c.server.session.manual) == [7])
    #expect(c.snapshot.session.repeat == .all)
  }

  @Test("re-sends a command whose ack was lost, and the server applies it once")
  func resendsLostAck() async {
    let c = setup(canPlay: false)
    await c.settle()
    c.client.dispatch(.enqueue(tracks: seeds(5), placement: .last))
    c.transport.flushToServer()
    c.transport.disconnect()
    c.transport.connect()
    await c.settle()
    #expect(c.server.commands.count == 2)
    #expect(tracks(c.server.session.manual) == [5])
    #expect(tracks(c.snapshot.queue.manual) == [5])
  }

  @Test("stays stable between changes and notifies subscribers")
  func stable() async {
    let c = setup(canPlay: false)
    let calls = Box(0)
    _ = c.client.subscribe { _ in calls.value += 1 }
    await c.settle()
    let snapshot = c.snapshot
    #expect(c.snapshot == snapshot)
    calls.value = 0
    c.server.apply(.setRepeat(.one), webId)
    c.transport.flush()
    #expect(calls.value == 1)
    let next = c.snapshot
    #expect(next != snapshot)
    #expect(next.queue == snapshot.queue)
  }

  @Test("renames the device with a fresh hello and keeps its commands")
  func rename() async {
    let c = setup(canPlay: false)
    await c.settle()
    c.client.dispatch(.setRepeat(.one))
    c.client.rename("Kitchen")
    c.client.rename("Kitchen")
    await c.settle()
    #expect(c.server.hellos.map(\.device.name) == ["Phone", "Kitchen"])
    #expect(c.snapshot.connection == .online)
    #expect(c.snapshot.session.repeat == .one)
    #expect(c.server.session.repeat == .one)
    c.transport.disconnect()
    c.transport.connect()
    await c.settle()
    #expect(c.server.hellos.map(\.device.name) == ["Phone", "Kitchen", "Kitchen"])
  }

  @Test("keeps in-flight and offline edits across a genuine disconnect that settles requests first")
  func genuineDisconnectCallbackOrdering() async {
    let c = setup(canPlay: false)
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    let firstId = c.client.dispatch(.setRepeat(.all))
    // Production SocketClient.fail() settles pending requests with `.disconnected` before `onConnectionChange(false)`.
    c.transport.dropConnection()
    #expect(c.snapshot.connection == .offline)
    #expect(c.client.save().pending.map(\.commandId) == [firstId])
    let secondId = c.client.dispatch(.enqueue(tracks: seeds(7), placement: .last))
    #expect(c.client.save().pending.map(\.commandId) == [firstId, secondId])
    c.transport.connect()
    await c.settle()
    #expect(c.server.commands.map(\.commandId) == [firstId, secondId])
    #expect(c.server.session.repeat == .all)
    #expect(tracks(c.server.session.manual) == [7])
    #expect(c.client.save().pending.isEmpty)
  }

  @Test("preserves persisted offline edits across disposal even when late command replies arrive", arguments: ["rejected", "timed out"])
  func preservesPersistedOfflineEditsAcrossDisposal(result: String) async throws {
    let c = setup(canPlay: false)
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    c.server.rejecting = result == "rejected"
    let firstId = c.client.dispatch(.enqueue(tracks: seeds(8), placement: .last))
    if result == "rejected" { c.transport.flushToServer() }
    c.client.dispose()
    if result == "timed out" {
      await c.advance(11_000)
    } else {
      await c.settle()
    }
    #expect(tracks(c.server.session.manual).isEmpty)

    let saved = try JSONDecoder().decode(SavedSession.self, from: JSONEncoder().encode(c.client.save()))
    #expect(saved.pending.map(\.commandId) == [firstId])

    c.server.rejecting = false
    let restored = setup(canPlay: false, connect: false, restore: saved, server: c.server)
    restored.client.dispatch(.setRepeat(.all))
    restored.transport.connect()
    await restored.settle()
    #expect(tracks(c.server.session.manual) == [8])
    #expect(c.server.session.repeat == .all)
    #expect(restored.client.save().pending.isEmpty)
  }
}

/// Clients whose server sends queue changes as operations (`FakeServer.sendsOps`).
@MainActor
private func opsSetup() -> ClientContext {
  let c = setup(canPlay: false)
  c.server.sendsOps = true
  return c
}

@MainActor
@Suite("SessionClient queue diffs")
struct SessionClientQueueDiffTests {
  private func sameQueue(_ c: ClientContext, sourceLocation: SourceLocation = #_sourceLocation) {
    #expect(c.snapshot.queue == c.server.session.queue, sourceLocation: sourceLocation)
  }

  @Test("asks for operations and follows the queue with them")
  func followsOps() async {
    let c = opsSetup()
    await c.settle()
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3, 4, 5, 6), seed: 1), webId)
    c.server.apply(.next, webId)
    c.server.apply(.enqueue(tracks: seeds(9), placement: .next), webId)
    c.server.apply(.moveInQueue(entryId: c.server.session.upcoming.last!.id, toIndex: 0), webId)
    c.server.apply(.setEntryState(trackId: track(4), state: .failed))
    c.client.dispatch(.removeFromQueue(entryId: c.server.session.upcoming[1].id))
    await c.settle()
    #expect(c.transport.pushed.contains("session:queueOps"))
    #expect(!c.transport.pushed.contains("session:queue"))
    sameQueue(c)
    #expect(c.server.syncs == 0)
  }

  @Test("asks for the whole session after a gap, applying states meanwhile")
  func gap() async {
    let c = opsSetup()
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3, 4), seed: 1), webId)
    await c.settle()
    let opsBefore = c.transport.pushed.filter { $0 == "session:queueOps" }.count
    c.server.loseOps = 1
    c.server.apply(.next, webId)
    c.server.apply(.enqueue(tracks: seeds(8), placement: .last), webId)
    c.transport.deliverOne() // the state of the lost operations
    c.transport.deliverOne() // operations on a version this client does not hold
    #expect(c.transport.pushed.filter { $0 == "session:queueOps" }.count == opsBefore + 1)
    #expect(trackOf(c.snapshot.session.current) == 2)
    #expect(tracks(c.snapshot.queue.queue) == [2, 3, 4])
    c.transport.deliverOne() // its state: still applied
    c.server.apply(.setRepeat(.all), webId)
    c.transport.deliverOne()
    #expect(c.snapshot.session.repeat == .all)
    await c.settle()
    #expect(c.server.syncs == 1)
    sameQueue(c)
    // In step again: the next operations apply.
    c.server.apply(.next, webId)
    await c.settle()
    sameQueue(c)
    #expect(c.server.syncs == 1)
  }

  @Test("asks again for operations of another session, or that do not apply")
  func otherSessionOrNotApplying() async {
    let c = opsSetup()
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3), seed: 1), webId)
    await c.settle()
    let lengths = c.server.session.queue.lengths
    func ops(_ scope: SessionScope, _ ops: [QueueOp]) -> SessionQueueOps {
      SessionQueueOps(
        version: c.server.version + 1, queueVersion: c.server.queueVersion + 1, baseQueueVersion: c.server.queueVersion, scope: scope, lengths: lengths, ops: ops
      )
    }
    c.transport.push("session:queueOps", ops(.device("tv"), []))
    await c.settle()
    #expect(c.server.syncs == 1)
    c.transport.push("session:queueOps", ops(.shared, [.splice(list: .queue, at: 0, remove: 0, insert: [.ref("nowhere")])]))
    await c.settle()
    #expect(c.server.syncs == 2)
    sameQueue(c)
  }

  @Test("retries a refused sync only while still running", arguments: [false, true])
  func syncRefused(disposed: Bool) async {
    let c = opsSetup()
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3), seed: 1), webId)
    await c.settle()
    c.server.refuseSyncs = 1
    c.server.loseOps = 1
    c.server.apply(.next, webId)
    c.server.apply(.next, webId)
    c.transport.flush()
    #expect(c.server.syncs == 0)
    if disposed { c.client.dispose() }
    await c.advance(3000)
    await c.settle()
    #expect(c.server.syncs == (disposed ? 0 : 1))
    if !disposed { sameQueue(c) }
  }

  @Test("does not restart sync polling when disposed before the socket stops")
  func noSyncPollingAfterDisposeThenSocketStop() async {
    let c = opsSetup()
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3), seed: 1), webId)
    await c.settle()
    c.server.loseOps = 1
    c.server.apply(.next, webId)
    c.server.apply(.next, webId)
    c.transport.deliverOne()
    c.transport.deliverOne()
    let syncsBeforeDispose = c.transport.requestedEvents.filter { $0 == "session:sync" }.count
    #expect(syncsBeforeDispose == 1)

    // Production AppModel.tearDown calls session.dispose() before socket.stop().
    c.client.dispose()
    c.transport.stop()
    await c.advance(10_000)
    #expect(c.transport.requestedEvents.filter { $0 == "session:sync" }.count == syncsBeforeDispose)
  }

  @Test("recovers cleanly from a genuine disconnect while a sync is in flight")
  func genuineDisconnectDuringInFlightSync() async {
    let c = opsSetup()
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3, 4), seed: 1), webId)
    await c.settle()
    c.server.loseOps = 1
    c.server.apply(.next, webId)
    c.server.apply(.next, webId)
    c.transport.deliverOne()
    c.transport.deliverOne()
    let syncsBeforeDrop = c.transport.requestedEvents.filter { $0 == "session:sync" }.count
    #expect(syncsBeforeDrop == 1)

    c.transport.dropConnection()
    await c.advance(10_000)
    #expect(c.transport.requestedEvents.filter { $0 == "session:sync" }.count == syncsBeforeDrop)

    c.transport.connect()
    await c.settle()
    sameQueue(c)
    c.server.apply(.next, webId)
    await c.settle()
    sameQueue(c)
    #expect(c.server.syncs == 0)
  }

  @Test("names each command it sends, and says when the server can undo")
  func undo() async {
    let c = opsSetup()
    #expect(!c.snapshot.canUndo)
    await c.settle()
    #expect(c.snapshot.canUndo)
    let first = c.client.dispatch(.clearQueue)
    let second = c.client.dispatch(.undo(commandId: first!))
    #expect(first != nil)
    #expect(second != first)
  }
}

@MainActor
@Suite("SessionClient away")
struct SessionClientAwayTests {
  /// The server's list as it is now, to every socket, as the real one sends it when a device comes or goes.
  private func relist(_ server: FakeServer) {
    for transport in server.transports { transport.push("devices", server.devices()) }
  }

  /// A phone that only controls, and a web player playing the shared session.
  private func remoteAndPlayer() async -> (phone: ClientContext, web: ClientContext, server: FakeServer) {
    let phone = setup(canPlay: false)
    await phone.settle()
    let web = setup(server: phone.server, id: webId)
    await web.settle()
    relist(phone.server)
    web.client.dispatch(.playTracks(tracks: seeds(1, 2), seed: 1))
    await web.settle()
    await phone.settle()
    return (phone, web, phone.server)
  }

  @Test("names the active device while the live list leaves it out, and forgets it once the session lets go")
  func namesAway() async {
    let (phone, web, server) = await remoteAndPlayer()
    #expect(phone.snapshot.away == nil)
    #expect(phone.snapshot.session.activeDeviceId == webId)

    web.transport.disconnect()
    relist(server)
    await phone.settle()
    #expect(phone.snapshot.devices.map(\.id) == [phoneId])
    #expect(phone.snapshot.away?.id == webId)
    #expect(phone.snapshot.away?.device?.id == webId)
    #expect(phone.snapshot.away?.device?.name == webId)
    // Kept while nothing about it changes, so screens reading it do not re-render.
    let away = phone.snapshot.away
    let calls = Box(0)
    _ = phone.client.subscribe { _ in calls.value += 1 }
    relist(server)
    await phone.settle()
    #expect(phone.snapshot.away == away)
    #expect(calls.value == 0)

    // The grace period ran out.
    server.apply(.deviceLost(deviceId: webId))
    await phone.settle()
    #expect(phone.snapshot.away == nil)
    #expect(phone.snapshot.session.activeDeviceId == nil)
    #expect(!phone.snapshot.session.playing)
  }

  @Test("stops calling the device away when it comes back")
  func comesBack() async {
    let (phone, web, server) = await remoteAndPlayer()
    web.transport.disconnect()
    relist(server)
    await phone.settle()
    #expect(phone.snapshot.away?.id == webId)

    web.transport.connect()
    await web.settle()
    relist(server)
    await phone.settle()
    #expect(phone.snapshot.away == nil)
    #expect(phone.snapshot.session.activeDeviceId == webId)
  }

  @Test("has no name for a device it never saw listed, and says nothing while offline")
  func neverListed() async {
    let (phone, web, server) = await remoteAndPlayer()
    web.transport.disconnect()
    let late = setup(canPlay: false, server: server, id: "tablet-0001")
    await late.settle()
    #expect(late.snapshot.away == AwayDevice(id: webId, device: nil))

    phone.transport.disconnect()
    #expect(phone.snapshot.connection == .offline)
    #expect(phone.snapshot.away == nil)
  }

  @Test("never calls this device away")
  func neverThisDevice() async {
    let c = setup()
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1), seed: 1))
    await c.settle()
    for transport in c.server.transports { transport.push("devices", [DeviceInfo]()) }
    await c.settle()
    #expect(c.snapshot.isActiveDevice)
    #expect(c.snapshot.away == nil)
  }
}

@MainActor
@Suite("SessionClient outage")
struct SessionClientOutageTests {
  private let reason = "The server can’t fetch music on demand right now."

  private struct Seen: Equatable {
    var playing: Bool
    var outage: SessionOutage?
  }

  private func paused() async -> (c: ClientContext, seen: Box<[Seen]>) {
    let c = setup(canPlay: false)
    await c.settle()
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3), seed: 1))
    await c.settle()
    let seen = Box<[Seen]>([])
    _ = c.client.subscribe { snapshot in seen.value.append(Seen(playing: snapshot.session.playing, outage: snapshot.outage)) }
    c.server.pauseOnFailure(reason)
    await c.settle()
    return (c, seen)
  }

  @Test("shows the pause and its reason in the same snapshot")
  func sameSnapshot() async {
    let (c, seen) = await paused()
    let outage = SessionOutage(trackId: track(1), kind: "outage", reason: reason)
    // Told before the pause arrived, the outage waited for it.
    #expect(seen.value == [Seen(playing: false, outage: outage)])
    #expect(c.snapshot.outage == outage)
  }

  @Test("forgets the outage once the session plays again, here or elsewhere")
  func forgets() async {
    let (here, _) = await paused()
    here.client.dispatch(.play())
    #expect(here.snapshot.outage == nil)
    await here.settle()
    #expect(here.snapshot.outage == nil)

    let (elsewhere, _) = await paused()
    elsewhere.server.apply(.next)
    await elsewhere.settle()
    #expect(elsewhere.snapshot.outage == nil)
    // Paused on the failed entry again, without being told why, is not the outage again.
    elsewhere.server.apply(.previous())
    elsewhere.server.apply(.pause)
    elsewhere.server.apply(.setEntryState(trackId: track(1), state: .failed))
    await elsewhere.settle()
    #expect(elsewhere.snapshot.outage == nil)
  }

  @Test("keeps a missing reason as null and ignores other events")
  func missingReason() async {
    let c = setup(canPlay: false)
    await c.settle()
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1))
    await c.settle()
    let before = c.snapshot
    let calls = Box(0)
    _ = c.client.subscribe { _ in calls.value += 1 }
    c.transport.push("event", JSONValue.object(["type": .string("import.updated"), "importId": .string(track(50)), "status": .string("done")]))
    await c.settle()
    #expect(c.snapshot == before)
    #expect(calls.value == 0)
    c.server.pauseOnFailure(nil)
    await c.settle()
    #expect(c.snapshot.outage == SessionOutage(trackId: track(1), kind: "failures", reason: nil))
  }

  @Test("takes the kind the server gives")
  func kind() async {
    let c = setup(canPlay: false)
    await c.settle()
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1))
    await c.settle()
    c.server.pauseOnFailure(nil, kind: "exhausted")
    await c.settle()
    #expect(c.snapshot.outage == SessionOutage(trackId: track(1), kind: "exhausted", reason: nil))
  }
}

@MainActor
@Suite("SessionClient failureOf")
struct SessionClientFailureOfTests {
  private func failed(_ n: Int, _ failure: String) -> JSONValue {
    .object(["type": .string("playback.failed"), "trackId": .string(track(n)), "failure": .string(failure)])
  }

  @Test("remembers why tracks failed, as the server said, keeping the most recent")
  func remembers() async {
    let c = setup(canPlay: false)
    await c.settle()
    #expect(c.client.failureOf(track(1)) == nil)
    c.transport.push("event", failed(1, "unavailable"))
    c.transport.push("event", failed(2, "error"))
    await c.settle()
    #expect(c.client.failureOf(track(1)) == .unavailable)
    #expect(c.client.failureOf(track(2)) == .error)
    // Told again, the newer reason wins and counts as recent.
    c.transport.push("event", failed(1, "outage"))
    for n in 3..<202 { c.transport.push("event", failed(n, "unavailable")) }
    await c.settle()
    #expect(c.client.failureOf(track(1)) == .outage)
    #expect(c.client.failureOf(track(2)) == nil)
    #expect(c.client.failureOf(track(201)) == .unavailable)
  }
}


@MainActor
@Suite("session revisions and scheduling")
struct SessionPerformanceTests {
  @Test func publishesFineGrainedChangesAndPacesAnOfflineBacklogInOrder() async {
    let c = setup(canPlay: false)
    await c.settle()
    #expect(c.client.connectionStatus == .online)
    let devices = c.client.devicesRevision
    c.transport.disconnect()
    let command = SessionCommand.playTracks(tracks: seeds(1, 2, 3), seed: 4)
    c.client.dispatch(command)
    let revision = c.client.queueRevision
    #expect(c.client.currentTrackId == track(1))
    #expect(c.client.currentEntryId == c.snapshot.session.current?.id)
    #expect(c.client.isPlaying)
    for i in 0..<50 { c.client.dispatch(.seek(positionMs: Double(i * 100))) }
    #expect(c.client.hasPendingCommands)
    #expect(c.client.queueRevision == revision)
    #expect(c.client.devicesRevision == devices)
    let restored = setup(canPlay: false, connect: false, restore: c.client.save())
    #expect(restored.client.session == c.client.session)
    #expect(restored.client.hasPendingCommands)
    let ids = c.client.save().pending.map(\.commandId)
    c.transport.connect()
    await c.settle()
    #expect(c.server.commands.count == 8)
    #expect(c.client.hasPendingCommands)
    await c.advance(1000)
    await c.settle()
    #expect(c.server.commands.count == 24)
    await c.advance(3000)
    await c.settle()
    #expect(c.server.commands.map(\.commandId) == ids)
    #expect(!c.client.hasPendingCommands)
    #expect(c.client.session == c.server.session)
  }

  @Test func retainsAnUnacknowledgedCommandWhenDisconnectIsReportedBeforeStatusChanges() async {
    let c = setup(canPlay: false)
    await c.settle()
    c.transport.disconnectNextCommand = true
    let id = c.client.dispatch(.setRepeat(.all))
    #expect(c.client.connectionStatus == .offline)
    #expect(c.client.hasPendingCommands && c.client.session.repeat == .all)
    c.transport.connect()
    await c.settle()
    #expect(c.server.commands.first?.commandId == id)
    #expect(!c.client.hasPendingCommands)
  }

  @Test func runsOnlyTheTimersNeededForThisOutputAndTheFadeWindow() async {
    let c = setup()
    await c.settle()
    #expect(c.clock.repeatingIntervals.isEmpty)
    let before = c.client.outputRevision
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), phoneId)
    await c.settle()
    #expect(c.clock.repeatingIntervals == [10_000])
    #expect(c.client.outputRevision > before)
    let output = c.client.outputRevision
    c.client.dispatch(.seek(positionMs: 10_000))
    await c.settle()
    #expect(c.client.outputRevision == output)
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.settle()
    await c.advance(47_999)
    #expect(c.clock.repeatingIntervals == [10_000])
    await c.advance(1)
    #expect(c.clock.repeatingIntervals == [200, 10_000])
    c.client.dispatch(.setSleepTimer(.time(durationMs: 300_000)))
    await c.settle()
    #expect(c.clock.repeatingIntervals == [10_000])
    c.server.apply(.transfer(deviceId: webId), phoneId)
    await c.settle()
    #expect(c.clock.repeatingIntervals.isEmpty)
  }

  @Test func descriptorInvalidationRefreshesOnlyTheMatchingPreload() async {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1, 2, 3), seed: 1), phoneId)
    await c.settle()
    let next = c.resolver.asked(track(2))
    c.client.invalidateDescriptors(forTrackIds: [track(3)])
    for i in 0..<20 { c.server.apply(.seek(positionMs: Double(i))) }
    await c.settle()
    #expect(c.resolver.asked(track(2)) == next)
    c.client.invalidateDescriptors(forTrackIds: [track(2)])
    await c.settle()
    #expect(c.resolver.asked(track(2)) == next + 1)
    c.client.invalidateAllDescriptors()
    await c.settle()
    #expect(c.resolver.asked(track(2)) == next + 2)
  }
}
