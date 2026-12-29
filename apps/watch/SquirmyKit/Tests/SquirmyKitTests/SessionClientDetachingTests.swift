import Foundation
import Testing
@testable import SquirmyKit

// Ported from the signal path, detaching, sleep timer and crossfade suites of
// `packages/client-core/src/session/client.test.ts`; the fakes are in `SessionClientFakes.swift`.
// `detach` and `attach` are async here: where the TypeScript keeps their promise and lets the
// server answer, these start them in a task (`start`).

private func track(_ n: Int) -> String { "00000000-0000-4000-8000-" + String(format: "%012d", n) }
private func seeds(_ ns: [Int]) -> [QueueSeed] { ns.map { QueueSeed(trackId: track($0), albumId: nil, durationMs: 200_000) } }
private func seeds(_ ns: Int...) -> [QueueSeed] { seeds(ns) }
private func trackOf(_ entry: QueueEntry?) -> Int? { entry.map { Int($0.trackId.suffix(12))! } }
private func tracks(_ entries: [QueueEntry]) -> [Int] { entries.map { trackOf($0)! } }

private func close(_ a: Double?, _ b: Double, _ tolerance: Double = 1e-9) -> Bool {
  guard let a else { return false }
  return abs(a - b) < tolerance
}

/// `toBeCloseTo(b, 1)`.
private func roughly(_ a: Double?, _ b: Double) -> Bool { close(a, b, 0.05) }

@MainActor
private final class Box<Value> {
  var value: Value
  init(_ value: Value) { self.value = value }
}

/// Starts a detach or attach and lets it send its request.
@MainActor
private func start(_ move: @escaping @MainActor () async -> SessionMoveResult) async -> Task<SessionMoveResult, Never> {
  let task = Task { @MainActor in await move() }
  await flushTasks()
  return task
}

/// A save as it comes back from storage.
private func stored(_ saved: SavedSession) throws -> SavedSession {
  try JSONDecoder().decode(SavedSession.self, from: JSONEncoder().encode(saved))
}

@MainActor
@Suite("SessionClient signal path")
struct SessionClientSignalTests {
  private func playingHere(_ server: FakeServer = FakeServer(), canBoost: Bool = false, limiter: Bool = false) async -> ClientContext {
    let c = setup(server: server, canBoost: canBoost, limiter: limiter)
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2), seed: 1))
    await c.settle()
    return c
  }

  @Test("shows what this device plays once it is loaded, and tells the server")
  func showsAndTells() async throws {
    let c = await playingHere()
    let session = c.snapshot.session
    let signal = try #require(c.snapshot.signal)
    #expect(signal.entryId == session.current!.id)
    #expect(signal.deviceId == phoneId)
    #expect(signal.source.codec == "flac")
    #expect(signal.source.lossless)
    #expect(signal.source.sampleRate == 44100)
    #expect(signal.source.bitDepth == 16)
    #expect(signal.delivery.profile == .original)
    #expect(!signal.delivery.transcoded)
    #expect(signal.delivery.reason == nil)
    #expect(!signal.delivery.local)
    #expect(signal.normalization.mode == .off)
    #expect(signal.normalization.applied == nil)
    #expect(signal.normalization.gainDb == nil)
    #expect(c.server.signals.count == 1)
    #expect(c.server.signals.first?.entryId == session.current!.id)
  }

  @Test("reports again when the next entry plays and when normalization changes, and not otherwise")
  func reportsAgain() async {
    let c = await playingHere()
    c.client.dispatch(.setVolume(deviceId: phoneId, value: 0.5))
    await c.settle()
    #expect(c.server.signals.count == 1)
    c.client.setNormalization(.track)
    await c.settle()
    #expect(c.server.signals.last?.normalization == .init(mode: .track, applied: "track", gainDb: -6, targetLufs: -18))
    c.engine.finish()
    await c.settle()
    #expect(c.server.signals.last?.entryId == c.snapshot.session.current!.id)
    #expect(c.server.signals.count == 3)
  }

  @Test("moves the gain and the report with the target, and says what the limiter does")
  func target() async {
    let c = await playingHere(canBoost: true, limiter: true)
    c.client.setNormalization(.track)
    c.client.setNormalizationTarget(-14)
    await c.settle()
    // -6 dB toward -18 LUFS is -2 dB toward -14; the song's peak is unknown.
    #expect(close(c.engine.loaded?.gain, pow(10, -2.0 / 20)))
    // The watch's report has no `limitDb` (client-core reports null here).
    #expect(c.server.signals.last?.normalization == .init(mode: .track, applied: "track", gainDb: -2, targetLufs: -14))
    let reports = c.server.signals.count
    c.client.setNormalizationTarget(-14)
    await c.settle()
    #expect(c.server.signals.count == reports)
  }

  @Test("reports again after a reconnect")
  func afterReconnect() async {
    let c = await playingHere()
    c.transport.disconnect()
    c.transport.connect()
    await c.settle()
    #expect(c.server.signals.count == 2)
  }

  @Test("shows a remote device the active device's report, from the hello and as it changes")
  func remoteSeesReport() async {
    let phone = await playingHere()
    let web = setup(canPlay: false, server: phone.server, id: webId)
    await web.settle()
    #expect(web.snapshot.signal?.deviceId == phoneId)
    #expect(web.snapshot.signal?.entryId == phone.snapshot.session.current!.id)
    phone.engine.finish()
    await phone.settle()
    await web.settle()
    #expect(web.snapshot.signal?.entryId == web.snapshot.session.current!.id)
  }

  @Test("shows none while the report is about another entry or device")
  func noneForOtherEntry() async {
    let phone = await playingHere()
    let web = setup(canPlay: false, server: phone.server, id: webId)
    await web.settle()
    phone.transport.disconnect()
    phone.server.apply(.next, webId)
    await web.settle()
    #expect(web.snapshot.signal == nil)
  }

  @Test("says when a stream is a local copy")
  func localCopy() async {
    let c = setup()
    let clock = c.clock
    c.resolver.implementation = { entry in
      var described = descriptor(entry, now: clock.now())
      described.url = "file:///downloads/1.flac"
      return described
    }
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1), seed: 1))
    await c.settle()
    #expect(c.snapshot.signal?.delivery.local == true)
  }
}

@MainActor
@Suite("SessionClient detaching")
struct SessionClientDetachingTests {
  private func playingHere(_ count: Int = 3, server: FakeServer = FakeServer()) async -> ClientContext {
    let c = setup(server: server)
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(Array(1...count)), seed: 1))
    await c.settle()
    return c
  }

  /// Another device of the same user, connected to the same server.
  private func another(_ server: FakeServer, id: String = webId) async -> ClientContext {
    let c = setup(server: server, id: id)
    await c.settle()
    return c
  }

  /// Lets every given client and the server finish talking.
  private func quiet(_ contexts: ClientContext...) async {
    for _ in 0..<3 {
      for c in contexts { await c.settle() }
    }
  }

  private func detached(_ context: ClientContext, _ others: ClientContext..., sourceLocation: SourceLocation = #_sourceLocation) async {
    let done = await start { await context.client.detach() }
    for _ in 0..<3 {
      for c in [context] + others { await c.settle() }
    }
    #expect(await done.value == .ok, sourceLocation: sourceLocation)
  }

  @Test("offers detaching to a device that can play, once the server has answered a hello")
  func offers() async {
    let player = setup()
    #expect(!player.snapshot.detached)
    #expect(!player.snapshot.canDetach)
    #expect(await player.client.detach() == .failed("offline"))
    await player.settle()
    #expect(!player.snapshot.detached)
    #expect(player.snapshot.canDetach)
    #expect(player.server.hellos.count == 1)
    #expect(player.server.hellos.first?.device == ClientDevice(id: phoneId, name: "Phone", kind: .ios))
    #expect(player.server.hellos.first?.canPlay == true)
    #expect(player.server.hellos.first?.detached == false)
    #expect(await player.client.attach() == .ok)

    let remote = setup(canPlay: false)
    await remote.settle()
    #expect(!remote.snapshot.canDetach)
    #expect(await remote.client.detach() == .failed("unsupported"))
  }

  @Test("goes on playing in its own session when the playing device detaches, and leaves the shared one paused")
  func playingDeviceDetaches() async {
    let phone = await playingHere()
    let (server, client, engine) = (phone.server, phone.client, phone.engine)
    let web = await another(server)
    await phone.advance(30_000)
    let entryId = client.snapshot.session.current!.id
    let loads = phone.loads.count

    await detached(phone, web)
    #expect(client.snapshot.detached)
    #expect(client.snapshot.isActiveDevice)
    #expect(client.snapshot.session.playing)
    #expect(client.snapshot.session.activeDeviceId == phoneId)
    #expect(client.snapshot.session.current?.id == entryId)
    #expect(engine.status.state == .playing)
    #expect(engine.status.entryId == entryId)
    #expect(engine.status.positionMs == 30_000)
    #expect(phone.loads.count == loads)
    #expect(phone.calls("stop").isEmpty)
    #expect(phone.calls("seek").isEmpty)
    // The shared session stopped where it was, and the other device lists this one as playing on its own.
    #expect(!web.snapshot.detached)
    #expect(!web.snapshot.isActiveDevice)
    #expect(!web.snapshot.session.playing)
    #expect(web.snapshot.session.activeDeviceId == nil)
    #expect(web.snapshot.session.positionMs == 30_000)
    #expect(web.snapshot.session.current?.id == entryId)
    let listed = web.snapshot.devices.first { $0.id == phoneId }
    #expect(listed?.canPlay == false)
    #expect(listed?.detached?.playing == true)
    #expect(listed?.detached?.trackId == track(1))

    // From here the two sessions go their own ways.
    client.dispatch(.next)
    web.client.dispatch(.playTracks(tracks: seeds(7, 8), seed: 1))
    await quiet(phone, web)
    #expect(trackOf(server.own[phoneId]?.session.current) == 2)
    #expect(trackOf(client.snapshot.session.current) == 2)
    #expect(client.snapshot.isActiveDevice)
    #expect(trackOf(server.session.current) == 7)
    #expect(web.snapshot.isActiveDevice)
    #expect(web.snapshot.session.activeDeviceId == webId)
    #expect(web.engine.status.state == .playing)
    #expect(engine.status.state == .playing)
  }

  @Test("starts a remote’s own session paused where the shared one was, and plays there when asked")
  func remoteDetaches() async {
    let server = FakeServer()
    let web = await another(server)
    web.client.dispatch(.playTracks(tracks: seeds(1, 2, 3), seed: 1))
    await web.settle()
    let phone = setup(server: server)
    await phone.settle()
    await phone.advance(15_000)

    await detached(phone, web)
    #expect(phone.snapshot.detached)
    #expect(!phone.snapshot.isActiveDevice)
    #expect(!phone.snapshot.session.playing)
    #expect(phone.snapshot.session.positionMs == 15_000)
    #expect(phone.snapshot.session.activeDeviceId == nil)
    #expect(trackOf(phone.snapshot.session.current) == 1)
    #expect(tracks(phone.snapshot.queue.queue) == [2, 3])
    #expect(phone.loads.isEmpty)
    #expect(web.snapshot.session.playing)
    #expect(web.snapshot.session.activeDeviceId == webId)

    phone.client.dispatch(.play())
    await quiet(phone, web)
    #expect(phone.snapshot.isActiveDevice)
    #expect(phone.loads.first?.startMs == 15_000)
    #expect(phone.loads.first?.autoplay == true)
    #expect(web.snapshot.session.playing)
    #expect(web.snapshot.session.activeDeviceId == webId)
    #expect(web.engine.status.state == .playing)
  }

  @Test("does not try a transfer out of its own session or into another device’s")
  func noTransferAcross() async {
    let phone = await playingHere()
    let web = await another(phone.server)
    await detached(phone, web)
    let sent = phone.server.commands.count
    phone.client.dispatch(.transfer(deviceId: webId))
    web.client.dispatch(.transfer(deviceId: phoneId))
    await quiet(phone, web)
    #expect(phone.server.commands.count == sent)
    #expect(phone.engine.status.state == .playing)
    #expect(phone.calls("stop").isEmpty)
    #expect(phone.snapshot.isActiveDevice)
  }

  @Test("rejoins the shared session as a remote and stops what it played on its own")
  func rejoins() async {
    let phone = await playingHere()
    let (server, client, engine) = (phone.server, phone.client, phone.engine)
    let web = await another(server)
    await detached(phone, web)
    web.client.dispatch(.playTracks(tracks: seeds(7, 8), seed: 1))
    await quiet(phone, web)

    let done = await start { await client.attach() }
    await quiet(phone, web)
    #expect(await done.value == .ok)
    #expect(server.own[phoneId] == nil)
    #expect(!client.snapshot.detached)
    #expect(!client.snapshot.isActiveDevice)
    #expect(client.snapshot.session.activeDeviceId == webId)
    #expect(client.snapshot.session.playing)
    #expect(trackOf(client.snapshot.session.current) == 7)
    #expect(engine.status.state == .idle)
    #expect(web.snapshot.devices.first { $0.id == phoneId }?.canPlay == true)
    #expect(web.engine.status.state == .playing)

    // An ordinary remote again: its commands reach the shared session.
    client.dispatch(.pause)
    await quiet(phone, web)
    #expect(!server.session.playing)
  }

  @Test("brings its own session back with it and carries on as the active device")
  func bringsItsOwn() async {
    let phone = await playingHere()
    let (server, client) = (phone.server, phone.client)
    let web = await another(server)
    await detached(phone, web)
    web.client.dispatch(.playTracks(tracks: seeds(7, 8), seed: 1))
    client.dispatch(.next)
    client.dispatch(.setVolume(deviceId: phoneId, value: 0.4))
    await quiet(phone, web)
    await phone.advance(20_000)
    let entryId = client.snapshot.session.current!.id
    let loads = phone.loads.count

    let done = await start { await client.attach(bringQueue: true) }
    await quiet(phone, web)
    #expect(await done.value == .ok)
    #expect(server.own[phoneId] == nil)
    #expect(!client.snapshot.detached)
    #expect(client.snapshot.isActiveDevice)
    #expect(client.snapshot.session.playing)
    #expect(client.snapshot.session.activeDeviceId == phoneId)
    #expect(client.snapshot.session.current?.id == entryId)
    #expect(phone.loads.count == loads)
    #expect(phone.calls("stop").isEmpty)
    #expect(client.positionMs() == 20_000)
    // The other devices now follow what this one brought, and whatever they played stopped.
    #expect(!web.snapshot.isActiveDevice)
    #expect(web.snapshot.session.activeDeviceId == phoneId)
    #expect(web.snapshot.session.playing)
    #expect(web.snapshot.session.current?.id == entryId)
    #expect(tracks(web.snapshot.queue.queue) == [3])
    #expect(web.snapshot.session.volumes == [phoneId: 0.4])
    #expect(positionAt(server.session, server.now()) == 20_000)
    #expect(web.engine.status.state == .idle)
  }

  @Test("stays detached when there is nothing to bring")
  func nothingToBring() async {
    let phone = setup()
    await phone.settle()
    await detached(phone)
    let done = await start { await phone.client.attach(bringQueue: true) }
    await phone.settle()
    #expect(await done.value == .failed("nothing_to_bring"))
    #expect(phone.snapshot.detached)
  }

  @Test("refuses to detach or attach offline, and while one is under way")
  func refusesOfflineAndBusy() async {
    let phone = await playingHere()
    let (server, client, transport) = (phone.server, phone.client, phone.transport)
    transport.disconnect()
    #expect(await client.detach() == .failed("offline"))
    transport.connect()
    await phone.settle()
    #expect(!client.snapshot.detached)
    #expect(server.own.isEmpty)

    let first = await start { await client.detach() }
    #expect(await client.detach() == .failed("busy"))
    #expect(await client.attach() == .failed("busy"))
    await phone.settle()
    #expect(await first.value == .ok)
  }

  @Test("reports what the server refused and a request it never answered")
  func refusedAndUnanswered() async {
    let phone = await playingHere()
    phone.server.rejecting = true
    let refused = await start { await phone.client.detach() }
    await phone.settle()
    #expect(await refused.value == .failed("rejected"))

    phone.server.rejecting = false
    phone.server.lostMoves = true
    let unanswered = await start { await phone.client.detach() }
    await phone.settle()
    await phone.advance(10_000)
    await phone.settle()
    #expect(await unanswered.value == .failed("timeout"))
    #expect(!phone.snapshot.detached)
    #expect(phone.snapshot.isActiveDevice)
    #expect(phone.engine.status.state == .playing)
  }

  @Test("asks again where it is when a move went unanswered, and takes the answer")
  func asksAgainWhereItIs() async {
    let phone = await playingHere()
    phone.server.silentMoves = true
    let hellos = phone.server.hellos.count
    let late = await start { await phone.client.detach() }
    await phone.settle()
    await phone.advance(10_000)
    await phone.settle()
    #expect(phone.server.hellos.count == hellos + 1)
    #expect(await late.value == .ok)
    #expect(phone.snapshot.detached)
    #expect(phone.snapshot.isActiveDevice)
    #expect(phone.snapshot.connection == .online)
    #expect(phone.engine.status.state == .playing)
  }

  @Test("forgets commands made before the request and sends those made after it to the new session")
  func commandsAroundTheRequest() async {
    let phone = await playingHere()
    let (server, client) = (phone.server, phone.client)
    client.dispatch(.setRepeat(.all))
    let done = await start { await client.detach() }
    client.dispatch(.setShuffle(true, seed: 3))
    #expect(client.snapshot.session.repeat == .all)
    #expect(client.snapshot.session.shuffle)
    await phone.settle()
    #expect(await done.value == .ok)
    // Repeat reached the shared session before it was copied; shuffle only this device's own.
    #expect(server.session.repeat == .all)
    #expect(!server.session.shuffle)
    #expect(server.own[phoneId]?.session.repeat == .all)
    #expect(server.own[phoneId]?.session.shuffle == true)
    #expect(client.snapshot.session.repeat == .all)
    #expect(client.snapshot.session.shuffle)
    #expect(client.save().pending.isEmpty)
  }

  @Test("a detach follows throttled commands and holds later commands until its reply")
  func throttledCommandsAroundDetach() async {
    let phone = setup()
    await phone.settle()
    for n in 1...8 { phone.client.dispatch(.setVolume(deviceId: phoneId, value: Double(n) / 10)) }
    phone.client.dispatch(.setRepeat(.all))
    let done = await start { await phone.client.detach() }
    phone.client.dispatch(.setRepeat(.one))
    phone.transport.flushToServer()
    #expect(phone.server.commands.count == 8)
    #expect(phone.server.own[phoneId] == nil)

    await phone.advance(500)
    phone.transport.flushToServer()
    #expect(phone.server.session.repeat == .all)
    #expect(phone.server.own[phoneId]?.session.repeat == .all)
    #expect(phone.server.commands.count == 9)

    await phone.settle()
    #expect(await done.value == .ok)
    #expect(phone.server.session.repeat == .all)
    #expect(phone.server.own[phoneId]?.session.repeat == .one)
    #expect(phone.client.save().pending.isEmpty)
  }

  @Test("a refused attach releases held commands to the detached session")
  func refusedAttachReleasesCommands() async {
    let phone = setup()
    await phone.settle()
    await detached(phone)
    phone.server.rejecting = true
    let done = await start { await phone.client.attach() }
    phone.client.dispatch(.setRepeat(.one))
    phone.transport.flushToServer()
    #expect(phone.server.commands.isEmpty)
    phone.server.rejecting = false
    await phone.settle()
    #expect(await done.value == .failed("rejected"))
    #expect(phone.server.own[phoneId]?.session.repeat == .one)
    #expect(phone.server.session.repeat == .off)
  }

  @Test("a fresh hello while commands are throttled keeps the queued move in order")
  func queuedMoveSurvivesRename() async {
    let phone = setup()
    await phone.settle()
    for n in 1...8 { phone.client.dispatch(.setVolume(deviceId: phoneId, value: Double(n) / 10)) }
    phone.client.dispatch(.setRepeat(.all))
    let done = await start { await phone.client.detach() }
    phone.client.rename("Watch")
    phone.client.dispatch(.setRepeat(.one))
    await phone.settle()
    await phone.advance(500)
    await phone.settle()
    #expect(await done.value == .ok)
    #expect(phone.server.session.repeat == .all)
    #expect(phone.server.own[phoneId]?.session.repeat == .one)
  }

  @Test("learns from the next hello that a detach whose answer was lost did happen")
  func lostAnswer() async {
    let phone = await playingHere()
    let (server, client, transport, engine) = (phone.server, phone.client, phone.transport, phone.engine)
    let result = Box<SessionMoveResult?>(nil)
    Task { @MainActor in result.value = await client.detach() }
    await flushTasks()
    transport.flushToServer()
    transport.disconnect()
    client.dispatch(.setRepeat(.one))
    await phone.advance(0)
    #expect(result.value == nil)
    #expect(server.own[phoneId] != nil)

    transport.connect()
    await phone.settle()
    #expect(result.value == .ok)
    #expect(client.snapshot.detached)
    #expect(client.snapshot.isActiveDevice)
    #expect(client.snapshot.session.repeat == .one)
    #expect(server.own[phoneId]?.session.repeat == .one)
    #expect(server.session.repeat == .off)
    #expect(engine.status.state == .playing)
    await phone.advance(10_000)
    #expect(client.snapshot.detached)
  }

  @Test("reports a detach that never reached the server")
  func neverReached() async {
    let phone = await playingHere()
    let done = await start { await phone.client.detach() }
    phone.transport.disconnect()
    phone.transport.connect()
    await phone.settle()
    #expect(await done.value == .failed("disconnected"))
    #expect(!phone.snapshot.detached)
    #expect(phone.snapshot.isActiveDevice)
    #expect(phone.server.own.isEmpty)
  }

  @Test("saves that it was detached, shows it on relaunch and resumes its own session with what it did offline")
  func savesDetached() async throws {
    let first = await playingHere()
    await detached(first)
    first.transport.disconnect()
    first.client.dispatch(.next)
    let saved = try stored(first.client.save())
    #expect(saved.detached)
    first.client.dispose()

    let c = setup(connect: false, restore: saved, server: first.server)
    #expect(c.snapshot.detached)
    #expect(c.snapshot.connection == .offline)
    #expect(!c.snapshot.session.playing)
    #expect(trackOf(c.snapshot.session.current) == 2)
    c.transport.connect()
    await c.settle()
    #expect(c.server.hellos.last?.detached == true)
    #expect(c.snapshot.detached)
    #expect(c.snapshot.connection == .online)
    #expect(trackOf(c.server.own[phoneId]?.session.current) == 2)
    #expect(trackOf(c.server.session.current) == 1)
    #expect(c.log.ended.isEmpty)
  }

  @Test("lands in the shared session with the reason when its own is gone, and sends nothing made for the other")
  func ownSessionGone() async {
    let first = await playingHere()
    await detached(first)
    first.transport.disconnect()
    first.client.dispatch(.next)
    first.client.dispatch(.setRepeat(.one))
    let saved = first.client.save()
    first.client.dispose()
    first.server.own.removeAll()
    first.server.ended = .expired
    let shared = first.server.session

    let c = setup(connect: false, restore: saved, server: first.server)
    c.transport.connect()
    await c.settle()
    #expect(c.log.ended == [.expired])
    #expect(!c.snapshot.detached)
    #expect(!c.snapshot.isActiveDevice)
    #expect(c.snapshot.canDetach)
    #expect(c.server.session == shared)
    #expect(c.client.save().pending.isEmpty)
    #expect(c.engine.status.state == .idle)
  }

  @Test("follows the server when it holds an own session this client did not know of")
  func unknownOwnSession() async {
    let server = FakeServer()
    let first = await playingHere(3, server: server)
    await detached(first)
    first.transport.disconnect()
    first.client.dispose()

    // The same device with nothing saved: a reinstall, or a sign-out and back in.
    let c = setup(connect: false, server: server)
    c.client.dispatch(.setRepeat(.one))
    c.transport.connect()
    await c.settle()
    #expect(server.hellos.last?.detached == false)
    #expect(c.snapshot.detached)
    #expect(trackOf(c.snapshot.session.current) == 1)
    // What it did while it took itself to be in the shared session went nowhere.
    #expect(server.own[phoneId]?.session.repeat == .off)
    #expect(server.session.repeat == .off)
    #expect(c.log.ended.isEmpty)
  }

  @Test("follows its device when another socket of it detaches and attaches")
  func followsTwin() async {
    let phone = await playingHere()
    let twin = await another(phone.server, id: phoneId)
    await detached(phone, twin)
    #expect(twin.snapshot.detached)
    #expect(twin.snapshot.session.activeDeviceId == phoneId)
    twin.client.dispatch(.setRepeat(.all))
    await quiet(phone, twin)
    #expect(phone.snapshot.session.repeat == .all)
    #expect(phone.server.session.repeat == .off)

    let done = await start { await twin.client.attach() }
    await quiet(phone, twin)
    #expect(await done.value == .ok)
    #expect(!phone.snapshot.detached)
    #expect(phone.snapshot.session.repeat == .off)
    #expect(phone.engine.status.state == .idle)
  }

  @Test("takes its own session back after playing on through a long disconnect")
  func longDisconnect() async {
    let phone = await playingHere()
    let (server, client, transport, engine) = (phone.server, phone.client, phone.transport, phone.engine)
    await detached(phone)
    transport.disconnect()
    await phone.advance(25_000)
    server.apply(.deviceLost(deviceId: phoneId), held: server.own[phoneId]!)
    await phone.advance(10_000)
    transport.connect()
    await phone.settle()
    let own = server.own[phoneId]!.session
    #expect(own.activeDeviceId == phoneId)
    #expect(own.playing)
    #expect(positionAt(own, server.now()) == 35_000)
    #expect(server.session.activeDeviceId == nil)
    #expect(!server.session.playing)
    #expect(client.snapshot.detached)
    #expect(client.snapshot.isActiveDevice)
    #expect(engine.status.state == .playing)
    #expect(engine.status.positionMs == 35_000)
  }
}

@MainActor
@Suite("SessionClient sleep timer")
struct SessionClientSleepTimerTests {
  private func playingHere(_ count: Int = 3, fading: Bool = false) async -> ClientContext {
    let c = setup(fading: fading)
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(Array(1...count)), seed: 1))
    await c.settle()
    return c
  }

  @Test("offers the timer once the server has answered a hello")
  func offers() async {
    let c = setup()
    #expect(!c.snapshot.canSetSleepTimer)
    await c.settle()
    #expect(c.snapshot.canSetSleepTimer)
  }

  @Test("fades this device out over the last seconds, and comes back to full volume with the server’s pause")
  func fades() async {
    let c = await playingHere()
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.settle()
    await c.advance(45_000)
    #expect(c.engine.loaded?.gain == 1)
    await c.advance(10_000)
    #expect(roughly(c.engine.loaded?.gain, 0.5))
    await c.advance(5000)
    #expect(c.engine.loaded?.gain == 0)
    // The session's volume is the listener's: only the output fades.
    #expect(c.snapshot.session.volumes[phoneId] == nil)
    c.server.apply(.endSleepTimer)
    c.transport.flush()
    #expect(c.engine.status.state == .paused)
    #expect(c.engine.loaded?.gain == 1)
    #expect(c.snapshot.session.sleepTimer == nil)
    await c.settle()
  }

  @Test("at the end of the song, fades with the engine, preloads nothing and loads the next song paused")
  func endOfSong() async {
    let c = await playingHere()
    c.client.dispatch(.setSleepTimer(.track))
    await c.settle()
    #expect(c.engine.preloaded == nil)
    await c.advance(195_000)
    #expect(roughly(c.engine.loaded?.gain, 0.5))
    c.engine.finish()
    await c.settle()
    #expect(!c.snapshot.session.playing)
    #expect(c.snapshot.session.positionMs == 0)
    #expect(trackOf(c.snapshot.session.current) == 2)
    #expect(c.loads.last?.autoplay == false)
    #expect(c.loads.last?.gain == 1)
    c.transport.flush()
    #expect(!c.server.session.playing)
    #expect(c.server.session.sleepTimer == nil)
  }

  @Test("hands an engine that fades everything the fade on its own, leaving it out of the gains")
  func fadingEngine() async {
    let c = await playingHere(fading: true)
    #expect(c.engine.fades == [1])
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.settle()
    await c.advance(55_000)
    #expect(roughly(c.engine.fades.last, 0.5))
    await c.advance(5000)
    #expect(c.engine.fades.last == 0)
    // The gains never had it: in a crossfade both entries keep theirs, under the engine's fade.
    #expect(c.calls("setGain").isEmpty)
    #expect(c.engine.loaded?.gain == 1)
    c.server.apply(.endSleepTimer)
    c.transport.flush()
    #expect(c.engine.status.state == .paused)
    #expect(c.engine.fades.last == 1)
  }

  @Test("keeps fading through a skip, loading the next song at its own gain")
  func fadesThroughSkip() async {
    let c = await playingHere(fading: true)
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.settle()
    await c.advance(57_500)
    c.client.dispatch(.next)
    await c.settle()
    #expect(trackOf(c.snapshot.session.current) == 2)
    #expect(c.loads.last?.gain == 1)
    #expect(roughly(c.engine.fades.last, 0.25))
  }

  @Test("an expired timer cannot mute or pause the next offline play", arguments: [true, false])
  func resumesAfterOfflineExpiry(setWhileOnline: Bool) async {
    let c = await playingHere()
    if !setWhileOnline { c.transport.disconnect() }
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.settle()
    if setWhileOnline { c.transport.disconnect() }
    await c.advance(62_500)
    #expect(!c.snapshot.session.playing)
    #expect(c.snapshot.session.sleepTimer == nil)
    #expect(c.client.save().state.sleepTimer == nil)
    c.client.dispatch(.play())
    await c.advance(1000)
    #expect(c.engine.status.state == .playing)
    #expect(c.engine.loaded?.gain == 1)

    // A timer set elsewhere while the Watch was away must survive its reconnect.
    c.server.apply(.setSleepTimer(.track), webId)
    c.transport.connect()
    await c.settle()
    #expect(c.server.session.sleepTimer == .track)
    #expect(c.snapshot.session.sleepTimer == .track)
  }

  @Test("a timer that ran out during an offline pause is consumed before play or reconnect", arguments: [true, false])
  func expiresWhilePaused(playFirst: Bool) async {
    let c = await playingHere()
    c.client.dispatch(.pause)
    await c.settle()
    c.transport.disconnect()
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.advance(65_000)
    if playFirst {
      c.client.dispatch(.play())
      await c.advance(1000)
      #expect(c.engine.status.state == .playing)
      #expect(c.engine.loaded?.gain == 1)
    }
    c.transport.connect()
    await c.settle()
    #expect(c.server.session.sleepTimer == nil)
    #expect(c.snapshot.session.playing == playFirst)
  }

  @Test("expiring a later timer preserves a previous offline song or queue stop", arguments: [true, false])
  func preservesEarlierSleepStop(queue: Bool) async {
    let c = await playingHere(queue ? 1 : 2)
    if queue { c.client.dispatch(.setRepeat(.one)) }
    await c.settle()
    c.transport.disconnect()
    c.client.dispatch(.setSleepTimer(queue ? .queue : .track))
    await c.settle()
    c.engine.finish()
    await c.settle()
    let stopped = c.snapshot.session.current?.id
    #expect(!c.snapshot.session.playing)
    #expect(trackOf(c.snapshot.session.current) == (queue ? 1 : 2))
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.advance(65_000)
    c.transport.connect()
    await c.settle()
    #expect(c.server.session.current?.id == stopped)
    #expect(!c.server.session.playing)
    #expect(!c.snapshot.session.playing)
    #expect(c.engine.status.state != .playing)
    #expect(c.server.session.sleepTimer == nil)
  }

  @Test("reconnecting during the offline grace period cannot resume a faded-out song", arguments: [true, false])
  func reconnectsDuringSleepGrace(lost: Bool) async {
    let c = await playingHere()
    c.transport.disconnect()
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.advance(61_000)
    #expect(c.engine.loaded?.gain == 0)
    if lost { c.server.apply(.deviceLost(deviceId: phoneId)) }
    c.transport.connect()
    await c.settle()
    await c.advance(2500)
    #expect(!c.snapshot.session.playing)
    #expect(!c.server.session.playing)
    #expect(c.server.session.activeDeviceId == (lost ? nil : phoneId))
    #expect(c.engine.status.state != .playing)
    #expect(c.snapshot.session.sleepTimer == nil)
  }

  @Test("an elapsed Watch timer cannot interrupt a different output or clear its replacement", arguments: [true, false])
  func reconnectsToAnotherOutputDuringSleepGrace(takeoverAfterHello: Bool) async {
    let c = await playingHere()
    c.transport.disconnect()
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.advance(61_000)
    if takeoverAfterHello {
      c.transport.connect()
      c.transport.flushToServer()
    }
    c.server.apply(.transfer(deviceId: webId), webId)
    c.server.apply(.setSleepTimer(.track), webId)
    if !takeoverAfterHello { c.transport.connect() }
    await c.settle()
    await c.advance(2500)
    #expect(c.server.session.activeDeviceId == webId)
    #expect(c.server.session.playing)
    #expect(c.engine.status.state != .playing)
    #expect(c.server.session.sleepTimer == .track)
    #expect(c.snapshot.session.sleepTimer == .track)
  }

  @Test("pauses itself past the end while offline, where the server’s pause cannot reach it")
  func pausesOffline() async {
    let c = await playingHere()
    c.client.dispatch(.setSleepTimer(.time(durationMs: 60_000)))
    await c.settle()
    c.transport.disconnect()
    await c.advance(61_000)
    #expect(c.engine.status.state == .playing)
    #expect(c.engine.loaded?.gain == 0)
    await c.advance(1500)
    #expect(!c.snapshot.session.playing)
    #expect(c.engine.status.state == .paused)
  }
}

@MainActor
@Suite("SessionClient crossfade")
struct SessionClientCrossfadeTests {
  private let album = track(700)
  private var albumContext: PlaybackContext { PlaybackContext(type: .album, id: album, title: "An album") }

  private func fromAlbum(_ ns: Int...) -> [QueueSeed] {
    ns.map { QueueSeed(trackId: track($0), albumId: album, durationMs: 200_000) }
  }

  private func preloaded(_ command: SessionCommand, then: [SessionCommand] = []) async -> EnginePreload? {
    let c = setup()
    await c.settle()
    c.client.dispatch(command)
    for next in then { c.client.dispatch(next) }
    await c.settle()
    return c.engine.preloaded
  }

  @Test("marks the next song of the album it plays in order, which is never crossfaded into")
  func marksAlbumOrder() async {
    let preload = await preloaded(.playTracks(tracks: fromAlbum(1, 2, 3), seed: 1, context: albumContext))
    #expect(preload?.continuesAlbum == true)
  }

  @Test("crossfades anything else: another context, shuffle, a song slotted in with Play next")
  func crossfadesTheRest() async {
    let playlist = await preloaded(.playTracks(tracks: fromAlbum(1, 2, 3), seed: 1, context: PlaybackContext(type: .playlist, id: "p", title: "P")))
    #expect(playlist?.continuesAlbum == false)
    let shuffled = await preloaded(.playTracks(tracks: fromAlbum(1, 2, 3), shuffle: true, seed: 1, context: albumContext))
    #expect(shuffled?.continuesAlbum == false)
    let slotted = await preloaded(
      .playTracks(tracks: fromAlbum(1, 2, 3), seed: 1, context: albumContext), then: [.enqueue(tracks: fromAlbum(3), placement: .next)]
    )
    #expect(slotted?.continuesAlbum == false)
  }
}
