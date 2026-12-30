import Foundation
import Testing
@testable import SquirmyKit

// Ported from the "SessionClient engine" suite of `packages/client-core/src/session/client.test.ts`;
// the fakes are in `SessionClientFakes.swift`. Not ported: "passes the cache key the app gave a
// stream on to the engine", as the watch's `resolvePlayback` gives a plain descriptor and its
// `EngineMedia` has no cache key.

private func track(_ n: Int) -> String { "00000000-0000-4000-8000-" + String(format: "%012d", n) }
private func seeds(_ ns: [Int]) -> [QueueSeed] { ns.map { QueueSeed(trackId: track($0), albumId: nil, durationMs: 200_000) } }
private func seeds(_ ns: Int...) -> [QueueSeed] { seeds(ns) }
private func trackOf(_ entry: QueueEntry?) -> Int? { entry.map { Int($0.trackId.suffix(12))! } }
private func url(_ string: String) -> URL { URL(string: string)! }
private let normalizedGain = pow(10, -6.0 / 20)

private func close(_ a: Double?, _ b: Double, _ tolerance: Double = 1e-9) -> Bool {
  guard let a else { return false }
  return abs(a - b) < tolerance
}

@MainActor
private final class Box<Value> {
  var value: Value
  init(_ value: Value) { self.value = value }
}

/// Waits for `ms` of the test clock.
@MainActor
private func sleep(_ clock: TestClock, _ ms: Double) async {
  await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
    clock.after(ms) { continuation.resume() }
  }
}

@MainActor
private func playingHere(_ count: Int = 3) async -> ClientContext {
  let c = setup()
  await c.settle()
  c.client.dispatch(.playTracks(tracks: seeds(Array(1...count)), seed: 1))
  await c.settle()
  return c
}

/// A save as it comes back from storage.
private func stored(_ saved: SavedSession) throws -> SavedSession {
  try JSONDecoder().decode(SavedSession.self, from: JSONEncoder().encode(saved))
}

@MainActor
@Suite("SessionClient engine")
struct SessionClientEngineTests {
  @Test("the receiver stays muted until confirmation and discards a cancelled preparation", arguments: [true, false])
  func preparesHandoff(confirm: Bool) async throws {
    let source = await playingHere()
    let receiver = setup(server: source.server, id: webId)
    await receiver.settle()
    let before = source.snapshot.session
    let entry = try #require(before.current)
    let start = source.engine.status.positionMs
    let request = HandoffPrepare(
      id: "handoff-1", entry: entry, positionMs: before.positionMs, anchorAt: before.anchorAt, rate: before.rate,
      playing: true, stalled: false, deadlineAt: source.server.now() + 12_000
    )
    receiver.transport.push("session:handoffPrepare", request)
    await receiver.settle()
    #expect(receiver.loads.count == 1)
    #expect(receiver.engine.loaded?.gain == 0)
    #expect(receiver.engine.status.state == .playing)
    #expect(!receiver.snapshot.isActiveDevice)
    #expect(source.server.reports.last?.handoffId == request.id)

    await source.advance(500)
    await source.settle()
    #expect(source.snapshot.isActiveDevice)
    #expect(source.engine.status.positionMs == start + 500)

    if confirm { source.server.apply(.transfer(deviceId: webId), phoneId) }
    receiver.transport.push("session:handoffEnd", ["id": request.id])
    await receiver.settle()
    await source.settle()
    #expect(receiver.snapshot.isActiveDevice == confirm)
    if confirm {
      #expect(receiver.engine.loaded?.gain == 1)
      #expect(receiver.loads.count == 1)
      #expect(source.engine.status.state == .idle)
    } else {
      #expect(receiver.engine.status.state == .idle)
      #expect(source.engine.status.state == .playing)
      #expect(source.calls("stop").isEmpty)
      #expect(source.calls("pause").isEmpty)
    }
  }

  @Test("the receiver follows the source to its next song when the server asks again with the same id")
  func followsSongChangeDuringHandoff() async throws {
    let source = await playingHere()
    let receiver = setup(server: source.server, id: webId)
    await receiver.settle()
    func ask(_ session: SessionState) throws -> HandoffPrepare {
      HandoffPrepare(
        id: "handoff-2", entry: try #require(session.current), positionMs: session.positionMs, anchorAt: session.anchorAt, rate: session.rate,
        playing: true, stalled: false, deadlineAt: source.server.now() + 12_000
      )
    }
    let first = try ask(source.snapshot.session)
    receiver.transport.push("session:handoffPrepare", first)
    await receiver.settle()
    #expect(receiver.loads.last?.entryId == first.entry.id)

    // The song ends on the source; the server sends the state, then asks for the new song.
    source.engine.finish()
    await source.settle()
    await receiver.settle()
    let next = try #require(receiver.snapshot.session.current)
    #expect(next.id != first.entry.id)
    #expect(receiver.engine.status.state == .idle)
    let second = try ask(receiver.snapshot.session)
    receiver.transport.push("session:handoffPrepare", second)
    await receiver.settle()
    #expect(receiver.loads.count == 2)
    #expect(receiver.loads.last?.entryId == next.id)
    #expect(receiver.engine.loaded?.gain == 0)
    #expect(!receiver.snapshot.isActiveDevice)
    #expect(source.server.reports.last?.handoffId == "handoff-2")
    #expect(source.server.reports.last?.entryId == next.id)
    #expect(source.snapshot.isActiveDevice)
  }

  @Test("says in its hello where its player is after a dropped connection, and nothing when it plays nothing")
  func helloSaysWhereThePlayerIs() async throws {
    let c = await playingHere()
    await c.advance(12_000)
    c.transport.disconnect()
    await c.advance(3_000)
    c.transport.connect()
    await c.settle()
    let entryId = try #require(c.snapshot.session.current?.id)
    let playing = try #require(c.server.hellos.last?.playing)
    #expect(playing.entryId == entryId)
    #expect(close(playing.positionMs, c.engine.status.positionMs, 1))
    #expect(playing.positionMs >= 15_000)

    c.client.dispatch(.pause)
    await c.settle()
    c.transport.disconnect()
    c.transport.connect()
    await c.settle()
    #expect(c.server.hellos.last?.playing == nil)
  }

  @Test("claims the session, loads the current entry and preloads the next")
  func claims() async throws {
    let c = await playingHere()
    let session = c.snapshot.session
    let queue = c.snapshot.queue
    #expect(c.snapshot.isActiveDevice)
    #expect(c.loads.count == 1)
    let load = try #require(c.loads.first)
    #expect(load.entryId == session.current!.id)
    #expect(load.url == url("https://music.test/api/v1/stream/\(track(1))"))
    #expect(load.startMs == 0)
    #expect(load.autoplay)
    #expect(load.gain == 1)
    #expect(!load.media.transcoded)
    #expect(load.media.gapless == nil)
    #expect(load.media.profile == .original)
    #expect(load.media.mime == "audio/flac")
    #expect(load.media.codec == "flac")
    #expect(load.media.durationMs == session.current!.durationMs)
    #expect(c.engine.preloaded?.entryId == queue.queue[0].id)
    #expect(c.engine.preloaded?.url == url("https://music.test/api/v1/stream/\(track(2))"))
    #expect(c.engine.preloaded?.media.codec == "flac")
  }

  @Test("tells the engine which streams are transcodes, for engines that decode them themselves")
  func transcodes() async {
    let c = setup()
    let gapless = Gapless(sampleRate: 44_100, primingFrames: 1_024, frames: 8_000_000)
    let clock = c.clock
    c.resolver.implementation = { entry in
      var described = descriptor(entry, now: clock.now())
      if entry.trackId == track(2) {
        described.transcoded = true
        described.profile = .aac256
        described.gapless = gapless
      }
      return described
    }
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2), seed: 1))
    await c.settle()
    #expect(c.loads.last?.media.transcoded == false)
    #expect(c.preloads.last??.media.transcoded == true)
    #expect(c.preloads.last??.media.gapless == gapless)
  }

  @Test("says when the preloaded entry is the next song of the album playing, which an engine never crossfades into")
  func continuesAlbum() async {
    let c = setup()
    await c.settle()
    let albumId = "00000000-0000-4000-8000-0000000000a1"
    let album = seeds(1, 2, 3).map { seed in
      var seed = seed
      seed.albumId = albumId
      return seed
    }
    let context = PlaybackContext(type: .album, id: albumId, title: "One")
    c.client.dispatch(.playTracks(tracks: album, seed: 1, context: context))
    await c.settle()
    #expect(c.preloads.last??.continuesAlbum == true)
    c.client.dispatch(.playTracks(tracks: album, shuffle: true, seed: 1, context: context))
    await c.settle()
    #expect(c.preloads.last??.continuesAlbum == false)
    c.client.dispatch(.playTracks(tracks: album, seed: 1, context: PlaybackContext(type: .playlist, id: "list-1", title: "Mix")))
    await c.settle()
    #expect(c.preloads.last??.continuesAlbum == false)
  }

  @Test("does nothing with the engine while another device is active")
  func nothingWhileAnotherPlays() async {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    #expect(c.engine.calls.isEmpty)
  }

  @Test("pausing a prepared item cancels play while audio activation still reports paused")
  func pausesDuringActivation() async {
    let c = await playingHere()
    c.client.dispatch(.pause)
    await c.settle()
    c.engine.holdActivation = true
    c.client.dispatch(.play())
    #expect(c.engine.status.state == .paused)
    let pauses = c.calls("pause").count
    c.client.dispatch(.pause)
    #expect(c.calls("pause").count == pauses + 1)
    c.engine.finishActivation()
    #expect(c.engine.status.state == .paused)
  }

  @Test("follows pause, play and remote seeks")
  func followsPlayPauseSeek() async {
    let c = await playingHere()
    await c.advance(5000)
    c.client.dispatch(.pause)
    #expect(c.engine.status.state == .paused)
    c.client.dispatch(.play())
    #expect(c.engine.status.state == .playing)
    c.transport.flush()
    c.server.apply(.seek(positionMs: 90_000), webId)
    c.transport.flush()
    #expect(c.seeks.last == 90_000)
    #expect(c.engine.status.positionMs == 90_000)
  }

  @Test("seeks the engine on a local seek, however small")
  func localSeek() async {
    let c = await playingHere()
    await c.advance(2000)
    c.client.dispatch(.seek(positionMs: 2300))
    #expect(c.seeks == [2300])
    #expect(c.engine.status.positionMs == 2300)
  }

  @Test("ignores drift below the threshold")
  func drift() async {
    let c = await playingHere()
    await c.advance(5000)
    c.server.apply(.syncPosition(entryId: c.snapshot.session.current!.id, positionMs: 5400, stalled: false), phoneId)
    c.transport.flush()
    #expect(c.seeks.isEmpty)
    c.server.apply(.syncPosition(entryId: c.snapshot.session.current!.id, positionMs: 9000, stalled: false), phoneId)
    c.transport.flush()
    #expect(c.seeks == [9000])
  }

  @Test("advances by itself at the end of a track, gaplessly and without the server")
  func advancesByItself() async {
    let c = await playingHere()
    let second = c.snapshot.queue.queue[0]
    c.transport.disconnect()
    c.engine.finish()
    #expect(c.snapshot.session.current == second)
    #expect(c.engine.status.entryId == second.id)
    #expect(c.engine.status.state == .playing)
    #expect(c.loads.count == 1)
    await c.settle()
    #expect(c.engine.preloaded?.entryId == c.snapshot.queue.queue[0].id)
    c.transport.connect()
    await c.settle()
    // The engine's position follows the replayed end, which the server anchors on arrival.
    #expect(c.server.commands.map(\.command.type) == ["playTracks", "trackEnded", "seek"])
    #expect(c.server.session.current!.id == second.id)
  }

  @Test("starts the next song where a crossfade started it, past its silence")
  func crossfadeStart() async {
    let c = await playingHere()
    let second = c.snapshot.queue.queue[0]
    await c.settle()
    c.engine.preloadStartMs = 1800
    c.engine.finish()
    #expect(c.snapshot.session.current!.id == second.id)
    // Not sought back to 0: the session follows the engine.
    #expect(c.seeks.isEmpty)
    #expect(c.engine.status.positionMs == 1800)
    #expect(c.client.positionMs() == 1800)
    c.transport.flush()
    #expect(c.server.commands.map(\.command.type) == ["playTracks", "trackEnded", "seek"])
    #expect(c.server.session.positionMs == 1800)
  }

  @Test("preloads the restarted entry under repeat one, with the id the server will allocate")
  func repeatOne() async throws {
    let c = await playingHere()
    c.client.dispatch(.setRepeat(.one))
    await c.settle()
    let preloaded = try #require(c.engine.preloaded)
    #expect(preloaded.url.absoluteString.contains(track(1)))
    c.engine.finish()
    #expect(c.snapshot.session.current!.id == preloaded.entryId)
    #expect(c.loads.count == 1)
    c.transport.flush()
    #expect(c.server.session.current!.id == preloaded.entryId)
  }

  @Test("resuming after selecting repeat one while paused preloads the repeated entry")
  func resumesRepeatOne() async throws {
    let c = await playingHere()
    c.client.dispatch(.pause)
    c.client.dispatch(.setRepeat(.one))
    await c.settle()
    #expect(c.engine.preloaded == nil)
    c.client.dispatch(.play())
    await c.settle()
    let next = try #require(c.engine.preloaded)
    #expect(next.url == c.engine.loaded?.url)
    #expect(next.entryId != c.snapshot.session.current?.id)
    c.engine.finish()
    #expect(c.engine.status.entryId == next.entryId)
    #expect(c.loads.count == 1)
  }

  @Test("stops at the end of the queue and restarts on play")
  func endOfQueue() async {
    let c = await playingHere(1)
    c.client.dispatch(.setAutoplay(false))
    await c.settle()
    c.engine.finish()
    #expect(!c.snapshot.session.playing)
    #expect(c.snapshot.session.positionMs == 200_000)
    #expect(c.engine.status.state == .ended)
    c.client.dispatch(.play())
    #expect(c.seeks.last == 0)
    #expect(c.engine.status.state == .playing)
    #expect(c.engine.status.positionMs == 0)
  }

  @Test("another end notification after a stop cannot play newly queued songs")
  func ignoresDuplicateEndWhileStopped() async {
    let c = await playingHere(1)
    c.client.dispatch(.setAutoplay(false))
    await c.settle()
    let ended = c.snapshot.session.current!.id
    c.engine.finish()
    await c.settle()
    c.client.dispatch(.enqueue(tracks: seeds(2), placement: .next))
    await c.settle()
    #expect(!c.snapshot.session.playing)
    c.engine.repeatEnd(ended)
    await c.settle()
    #expect(c.server.commands.filter { $0.command.type == "trackEnded" }.count == 1)
    #expect(!c.snapshot.session.playing)
    #expect(!c.server.session.playing)
    #expect(c.server.session.current?.id == ended)
    #expect(c.snapshot.session.current?.id == ended)
    #expect(c.engine.status.state != .playing)
  }

  @Test("finishing a replay of the last entry is a new command", arguments: [false, true])
  func finishesReplay(queueAnother: Bool) async {
    let c = await playingHere(1)
    c.client.dispatch(.setAutoplay(false))
    await c.settle()
    c.engine.finish()
    await c.settle()
    #expect(!c.server.session.playing)
    c.client.dispatch(.play())
    if queueAnother { c.client.dispatch(.enqueue(tracks: seeds(2), placement: .next)) }
    await c.settle()
    c.engine.finish()
    await c.settle()
    let ends = c.server.commands.filter { $0.command.type == "trackEnded" }
    #expect(Set(ends.map(\.commandId)).count == 2)
    #expect(c.server.session.playing == queueAnother)
    #expect(c.snapshot.session.playing == queueAnother)
    #expect(trackOf(c.server.session.current!) == (queueAnother ? 2 : 1))
    #expect(trackOf(c.snapshot.session.current!) == (queueAnother ? 2 : 1))
  }

  @Test("retries a failed entry when asked to play again or to seek, not on its own")
  func retriesFailed() async {
    let c = await playingHere()
    c.engine.fail("unreachable")
    await c.settle()
    #expect(c.loads.count == 1)
    c.client.dispatch(.pause)
    c.client.dispatch(.play())
    await c.settle()
    #expect(c.loads.count == 2)
    #expect(c.resolver.calls.count == 3)
    #expect(c.engine.status.state == .playing)
    c.engine.fail("unreachable")
    c.client.dispatch(.seek(positionMs: 30_000))
    await c.settle()
    #expect(c.loads.last?.startMs == 30_000)
    #expect(c.loads.last?.autoplay == true)
  }

  @Test("gives up on an entry the server refuses: reports it, stops the audio and tells the caller")
  func refused() async {
    let c = setup(onLoadError: true)
    let refused = APIError(status: 404, code: "not_available", message: "Not available")
    let clock = c.clock
    c.resolver.implementation = { entry in
      if entry.trackId == track(2) { throw refused }
      return descriptor(entry, now: clock.now())
    }
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2, 3), seed: 1))
    await c.settle()
    c.client.dispatch(.next)
    await c.settle()
    let current = c.snapshot.session.current!
    #expect(trackOf(current) == 2)
    #expect(c.log.loadErrors.count == 1)
    #expect(c.log.loadErrors.first?.entry == current)
    #expect(c.log.loadErrors.first?.error as? APIError == refused)
    #expect(c.log.loadErrors.first?.willRetry == false)
    // The first track must not go on playing under the second one's title.
    #expect(c.engine.status.state == .idle)
    #expect(c.server.reports.last?.entryId == current.id)
    #expect(c.server.reports.last?.status == .error)
    let asked = c.resolver.asked(track(2))
    await c.advance(30_000)
    await c.settle()
    #expect(c.resolver.asked(track(2)) == asked)
    #expect(c.log.loadErrors.count == 1)
    // Play asks again.
    c.client.dispatch(.pause)
    c.client.dispatch(.play())
    await c.settle()
    #expect(c.resolver.asked(track(2)) == asked + 1)
  }

  @Test("starts an entry that just became current at 0, though resolving it took a moment")
  func startsAtZero() async {
    let c = await playingHere()
    let clock = c.clock
    c.resolver.implementation = { entry in
      await sleep(clock, 150)
      return descriptor(entry, now: clock.now())
    }
    c.client.forgetPlayback()
    c.client.dispatch(.next)
    await c.advance(200)
    await c.settle()
    #expect(c.loads.last?.entryId == c.snapshot.session.current!.id)
    #expect(c.loads.last?.startMs == 0)
  }

  @Test("still starts a restored entry where it was")
  func restoredEntryWhereItWas() async {
    let c = await playingHere()
    c.client.dispatch(.seek(positionMs: 42_000))
    c.engine.stop()
    c.client.dispatch(.next)
    c.client.dispatch(.seek(positionMs: 42_000))
    await c.settle()
    #expect(c.loads.last?.startMs == 42_000)
  }

  @Test("does not ask again for a preload the server refused on every session change")
  func refusedPreload() async {
    let c = setup()
    let clock = c.clock
    c.resolver.implementation = { entry in
      if entry.trackId == track(2) { throw APIError(status: 403, code: "forbidden", message: "Not for you") }
      return descriptor(entry, now: clock.now())
    }
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2, 3), seed: 1))
    await c.settle()
    #expect(c.resolver.asked(track(2)) == 1)
    c.client.dispatch(.setVolume(deviceId: phoneId, value: 0.5))
    c.client.dispatch(.seek(positionMs: 10_000))
    c.client.dispatch(.pause)
    c.client.dispatch(.play())
    await c.settle()
    #expect(c.resolver.asked(track(2)) == 1)
    // Where it plays from changed: worth asking again.
    c.client.forgetPlayback()
    await c.settle()
    #expect(c.resolver.asked(track(2)) == 2)
  }

  @Test("retries an entry it cannot reach, reporting a stall meanwhile")
  func retriesUnreachable() async {
    let c = setup(onLoadError: true)
    let failures = Box(2)
    let clock = c.clock
    c.resolver.implementation = { entry in
      if entry.trackId == track(2) && failures.value > 0 {
        failures.value -= 1
        throw APIError.network("Network request failed")
      }
      return descriptor(entry, now: clock.now())
    }
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2, 3), seed: 1))
    await c.settle()
    // The preload took the first failure; the load takes the second.
    c.client.dispatch(.next)
    await c.settle()
    let current = c.snapshot.session.current!
    #expect(c.log.loadErrors.contains { $0.entry == current && $0.error is APIError && $0.willRetry })
    #expect(c.server.reports.last?.entryId == current.id)
    #expect(c.server.reports.last?.status == .buffering)
    await c.advance(3000)
    await c.settle()
    #expect(c.engine.status.entryId == current.id)
    #expect(c.engine.status.state == .playing)
    #expect(c.server.reports.last?.entryId == current.id)
    #expect(c.server.reports.last?.status == .playing)
  }

  @Test("starts a song it could not load offline from where it was asked, not from the time waited")
  func offlineLoadStartsWhereAsked() async {
    let c = setup()
    let reachable = Box(true)
    let clock = c.clock
    c.resolver.implementation = { entry in
      if !reachable.value && entry.trackId == track(3) { throw APIError.network("Network request failed") }
      return descriptor(entry, now: clock.now())
    }
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2, 3), seed: 1))
    await c.settle()
    c.transport.disconnect()
    reachable.value = false
    c.client.dispatch(.next)
    c.client.dispatch(.next)
    await c.settle()
    let current = c.snapshot.session.current!
    #expect(current.trackId == track(3))
    await c.advance(20_000)
    #expect(c.engine.status.entryId != current.id)
    reachable.value = true
    await c.advance(3000)
    await c.settle()
    #expect(c.loads.last?.entryId == current.id)
    #expect(c.loads.last?.startMs == 0)
  }

  @Test("stops the engine when another device takes over")
  func stopsOnTakeover() async {
    let c = await playingHere()
    c.server.apply(.transfer(deviceId: webId), webId)
    c.transport.flush()
    #expect(!c.snapshot.isActiveDevice)
    #expect(c.engine.status.state == .idle)
  }

  @Test("on reconnect after a takeover, drops pending playback commands but keeps queue edits")
  func reconnectAfterTakeover() async {
    let c = await playingHere()
    c.transport.disconnect()
    c.client.dispatch(.pause)
    c.client.dispatch(.enqueue(tracks: seeds(8), placement: .last))
    c.server.apply(.transfer(deviceId: webId), webId)
    c.transport.connect()
    await c.settle()
    #expect(c.server.commands.map(\.command.type) == ["playTracks", "enqueue"])
    #expect(c.server.session.playing)
    #expect(c.server.session.activeDeviceId == webId)
    #expect(!c.snapshot.isActiveDevice)
    #expect(c.snapshot.session.playing)
    #expect(c.engine.status.state == .idle)
  }

  @Test("reclaims the session at the engine position when the server gave up on it")
  func reclaims() async {
    let c = await playingHere()
    c.transport.disconnect()
    await c.advance(25_000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    await c.advance(10_000)
    #expect(c.engine.status.state == .playing)
    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(c.server.session.playing)
    #expect(positionAt(c.server.session, c.server.now()) == 35_000)
    #expect(c.snapshot.isActiveDevice)
    #expect(c.engine.status.state == .playing)
    #expect(c.engine.status.positionMs == 35_000)
    #expect(c.calls("stop").isEmpty)
  }

  @Test("reclaims the session when the server gave up on it while a song another device chose was still loading")
  func reclaimsWhileLoading() async {
    let c = await playingHere()
    c.engine.holdLoads = true
    c.server.apply(.next, webId)
    c.transport.flush()
    await c.settle()
    #expect(c.engine.status.entryId == c.snapshot.session.current!.id)
    #expect(c.engine.status.state == .loading)
    c.transport.disconnect()
    await c.advance(25_000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(c.server.session.playing)
    #expect(trackOf(c.server.session.current) == 2)
    #expect(c.snapshot.isActiveDevice)
    #expect(c.snapshot.session.playing)
    c.engine.ready()
    #expect(c.engine.status.state == .playing)
    #expect(c.calls("stop").isEmpty)
  }

  @Test("keeps the tracks it ended offline after the server gave up on it")
  func keepsTracksEndedOffline() async {
    let c = await playingHere(4)
    c.transport.disconnect()
    await c.advance(25_000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.engine.finish()
    await c.advance(0)
    c.engine.finish()
    await c.advance(0)
    c.client.dispatch(.pause)
    await c.advance(5000)
    #expect(trackOf(c.snapshot.session.current) == 3)
    c.transport.connect()
    await c.settle()
    #expect(trackOf(c.server.session.current) == 3)
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(!c.server.session.playing)
    #expect(trackOf(c.snapshot.session.current) == 3)
    #expect(!c.snapshot.session.playing)
  }

  @Test("keeps the music where it is after commands made during a short disconnect")
  func shortDisconnect() async {
    let c = await playingHere()
    c.transport.disconnect()
    c.client.dispatch(.next)
    await c.settle()
    await c.advance(30_000)
    let seeks = c.seeks.count
    c.transport.connect()
    await c.settle()
    #expect(trackOf(c.server.session.current) == 2)
    #expect(positionAt(c.server.session, c.server.now()) == 30_000)
    #expect(c.engine.status.positionMs == 30_000)
    #expect(c.seeks.count == seeks)
  }

  @Test("leaves the session alone on reconnect when it was paused here and nothing ended")
  func pausedNothingEnded() async {
    let c = await playingHere()
    c.client.dispatch(.pause)
    await c.settle()
    c.transport.disconnect()
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == nil)
    #expect(!c.snapshot.isActiveDevice)
  }

  @Test("leaves an unrelated unclaimed replacement entry paused on reconnect", arguments: [false, true])
  func leavesUnclaimedReplacementPaused(sameTrack: Bool) async {
    let c = await playingHere()
    let watchEntryId = c.snapshot.session.current!.id
    c.transport.disconnect()
    await c.advance(5000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.server.apply(.playTracks(tracks: seeds(sameTrack ? 1 : 4), seed: 2), webId)
    await c.advance(23_000)
    c.server.apply(.pause, webId)
    c.server.apply(.deviceLost(deviceId: webId))
    let replacementId = c.server.session.current!.id
    #expect(replacementId != watchEntryId)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == nil)
    #expect(!c.server.session.playing)
    #expect(c.server.session.current?.id == replacementId)
    #expect(c.server.session.positionMs == 23_000)
    #expect(!c.snapshot.isActiveDevice)
    #expect(!c.snapshot.session.playing)
    #expect(c.engine.status.state == .idle)
  }

  @Test(
    "does not replay offline Previous after 3s onto an unrelated unclaimed replacement",
    arguments: [(false, false), (false, true), (true, false), (true, true)]
  )
  func dropsStaleOfflinePreviousRestartOnReplacement(sameTrack: Bool, previousAfterWeb: Bool) async {
    let c = await playingHere()
    let watchEntryId = c.snapshot.session.current!.id
    c.transport.disconnect()
    await c.advance(5000)
    c.server.apply(.deviceLost(deviceId: phoneId))

    if !previousAfterWeb {
      c.client.dispatch(.previous())
      await c.advance(2000)
    }
    c.server.apply(.playTracks(tracks: seeds(sameTrack ? 1 : 4), seed: 2), webId)
    await c.advance(23_000)
    c.server.apply(.pause, webId)
    c.server.apply(.deviceLost(deviceId: webId))
    if previousAfterWeb {
      c.client.dispatch(.previous())
      await c.advance(2000)
    }
    let replacementId = c.server.session.current!.id
    #expect(replacementId != watchEntryId)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == nil)
    #expect(!c.server.session.playing)
    #expect(c.server.session.current?.id == replacementId)
    #expect(c.server.session.positionMs == 23_000)
    #expect(!c.snapshot.isActiveDevice)
    #expect(!c.snapshot.session.playing)
    #expect(c.engine.status.state == .idle)
  }

  @Test("does not step an unrelated unclaimed replacement back into its history on offline Previous")
  func dropsStaleOfflinePreviousStepBackOnReplacement() async {
    let c = await playingHere(3)
    c.client.dispatch(.next)
    await c.settle()
    #expect(trackOf(c.snapshot.session.current) == 2)

    c.transport.disconnect()
    await c.advance(1000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.client.dispatch(.previous())
    await c.settle()
    #expect(trackOf(c.snapshot.session.current) == 1)

    c.server.apply(.playTracks(tracks: seeds(4, 5), seed: 2), webId)
    c.server.apply(.next, webId)
    await c.advance(1000)
    c.server.apply(.pause, webId)
    c.server.apply(.deviceLost(deviceId: webId))
    let replacementId = c.server.session.current!.id
    #expect(trackOf(c.server.session.current) == 5)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == nil)
    #expect(!c.server.session.playing)
    #expect(c.server.session.current?.id == replacementId)
    #expect(c.server.session.positionMs == 1000)
    #expect(c.engine.status.state == .idle)
  }

  @Test("does not reclaim an unrelated unclaimed replacement after a natural song end offline")
  func leavesReplacementPausedAfterOfflineTrackEnd() async {
    let c = await playingHere(3)
    c.transport.disconnect()
    await c.advance(5000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.engine.finish()
    await c.advance(1000)
    #expect(trackOf(c.snapshot.session.current) == 2)

    c.server.apply(.playTracks(tracks: seeds(4), seed: 2), webId)
    await c.advance(23_000)
    c.server.apply(.pause, webId)
    c.server.apply(.deviceLost(deviceId: webId))
    let replacementId = c.server.session.current!.id

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == nil)
    #expect(!c.server.session.playing)
    #expect(c.server.session.current?.id == replacementId)
    #expect(c.server.session.positionMs == 23_000)
    #expect(c.engine.status.state == .idle)
  }

  @Test("keeps queue edits but drops old playback controls on a replacement", arguments: [SessionCommand.previous(), .seek(positionMs: 7000)])
  func keepsQueueEditsOnReplacement(command: SessionCommand) async {
    let c = await playingHere()
    c.transport.disconnect()
    await c.advance(5000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.client.dispatch(command)
    c.client.dispatch(.enqueue(tracks: seeds(9), placement: .last))

    c.server.apply(.playTracks(tracks: seeds(4), seed: 2), webId)
    await c.advance(23_000)
    c.server.apply(.pause, webId)
    c.server.apply(.deviceLost(deviceId: webId))
    let replacementId = c.server.session.current!.id

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == nil)
    #expect(!c.server.session.playing)
    #expect(c.server.session.current?.id == replacementId)
    #expect(c.server.session.positionMs == 23_000)
    #expect(c.server.session.manual.map { trackOf($0) } == [9])
  }

  @Test("preserves an explicit offline Play selection after an unclaimed replacement and stale Previous")
  func preservesExplicitOfflinePlaySelection() async {
    let c = await playingHere()
    c.transport.disconnect()
    await c.advance(5000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.server.apply(.playTracks(tracks: seeds(4), seed: 2), webId)
    await c.advance(23_000)
    c.server.apply(.pause, webId)
    c.server.apply(.deviceLost(deviceId: webId))

    c.client.dispatch(.previous())
    c.client.dispatch(.playTracks(tracks: seeds(8), seed: 3))
    await c.settle()
    await c.advance(12_000)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(c.server.session.playing)
    #expect(trackOf(c.server.session.current) == 8)
    #expect(positionAt(c.server.session, c.server.now()) == 12_000)
    #expect(c.engine.status.state == .playing)
    #expect(c.engine.status.positionMs == 12_000)
  }

  @Test("preserves legitimate offline Previous restart on the same unclaimed entry")
  func preservesLegitimateOfflinePreviousRestart() async {
    let c = await playingHere()
    c.transport.disconnect()
    await c.advance(5000)
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.client.dispatch(.previous())
    await c.advance(4000)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(c.server.session.playing)
    #expect(trackOf(c.server.session.current) == 1)
    #expect(positionAt(c.server.session, c.server.now()) == 4000)
    #expect(c.engine.status.positionMs == 4000)
  }

  @Test("preserves legitimate offline Previous history step-back on an unchanged unclaimed session")
  func preservesLegitimateOfflinePreviousHistory() async {
    let c = await playingHere(3)
    c.client.dispatch(.next)
    c.client.dispatch(.next)
    await c.settle()
    #expect(trackOf(c.snapshot.session.current) == 3)

    c.transport.disconnect()
    let lostAt = c.server.now()
    await c.advance(1000)
    c.server.apply(.deviceLost(deviceId: phoneId), now: lostAt)
    c.client.dispatch(.previous())
    c.client.dispatch(.previous())
    await c.settle()
    await c.advance(6000)
    #expect(trackOf(c.snapshot.session.current) == 1)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(c.server.session.playing)
    #expect(trackOf(c.server.session.current) == 1)
    #expect(positionAt(c.server.session, c.server.now()) == 6000)
    #expect(c.engine.status.positionMs == 6000)
  }

  @Test("keeps playing when the server skips a blocked song offline", arguments: [false, true])
  func reconnectAfterAutomaticSkip(heardNext: Bool) async {
    let c = await playingHere()
    c.transport.disconnect()
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.server.apply(.setBlockedTracks(trackIds: [track(1)], blocked: true))
    if heardNext {
      c.engine.finish()
      await c.settle()
    }
    await c.advance(10_000)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(trackOf(c.server.session.current) == 2)
    #expect(c.engine.status.state == .playing)
    #expect(c.engine.status.positionMs == (heardNext ? 10_000 : 0))
  }

  @Test("keeps playing through automatic skips to newly queued songs", arguments: ["repeat", "autoplay", "enqueue"])
  func reconnectAfterNewAutomaticEntry(source: String) async {
    let c = await playingHere(source == "repeat" ? 2 : 1)
    if source == "repeat" {
      c.client.dispatch(.setRepeat(.all))
      c.client.dispatch(.next)
      await c.settle()
    }
    let old = c.server.session.current!
    c.transport.disconnect()
    if source == "autoplay" { c.server.apply(.appendAutoplayQueue(seeds(9))) }
    if source == "enqueue" { c.server.apply(.enqueue(tracks: seeds(9), placement: .next), webId) }
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.server.apply(.setBlockedTracks(trackIds: [old.trackId], blocked: true))
    #expect(trackOf(c.server.session.current) == (source == "repeat" ? 1 : 9))

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(c.server.session.playing)
    #expect(c.engine.status.state == .playing)
  }

  @Test("keeps playing when the clock advanced after an automatic skip during grace")
  func reconnectAfterTimedAutomaticSkip() async {
    let c = await playingHere()
    c.transport.disconnect()
    c.server.apply(.setBlockedTracks(trackIds: [track(1)], blocked: true))
    await c.advance(5000)
    c.server.apply(.setRate(1.25), webId)
    c.server.apply(.deviceLost(deviceId: phoneId))
    #expect(c.server.session.positionMs == 5000)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(trackOf(c.server.session.current) == 2)
    #expect(c.engine.status.state == .playing)
  }

  @Test("does not replay an interrupted position change on a replacement", arguments: [SessionCommand.previous(), .seek(positionMs: 1000)])
  func reconnectAfterInterruptedPositionChange(command: SessionCommand) async {
    let c = await playingHere()
    await c.advance(5000)
    c.client.dispatch(command)
    c.transport.dropConnection()
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.server.apply(.playTracks(tracks: seeds(4), seed: 2), webId)
    await c.advance(23_000)
    c.server.apply(.pause, webId)
    c.server.apply(.deviceLost(deviceId: webId))

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == nil)
    #expect(!c.server.session.playing)
    #expect(c.server.session.positionMs == 23_000)
    #expect(c.engine.status.state == .idle)
  }

  @Test("keeps offline Previous when the server skips a failed preparation")
  func reconnectAfterAutomaticSkipOfPreparingSong() async {
    let c = await playingHere()
    c.server.apply(.setEntryState(trackId: track(2), state: .preparing))
    await c.settle()
    c.client.dispatch(.next)
    await c.settle()
    #expect(c.snapshot.session.current?.state == .preparing)
    c.transport.disconnect()
    c.client.dispatch(.previous())
    await c.advance(10_000)
    c.server.apply(.setEntryState(trackId: track(2), state: .failed))
    c.server.apply(.deviceLost(deviceId: phoneId))
    #expect(trackOf(c.server.session.current) == 3)

    c.transport.connect()
    await c.settle()
    #expect(trackOf(c.server.session.current) == 1)
    #expect(c.engine.status.state == .playing)
    #expect(c.engine.status.positionMs == 10_000)
  }

  @Test("leaves the next song paused when another device advanced the same queue", arguments: [0.0, 23_000.0])
  func reconnectAfterRemoteNext(position: Double) async {
    let c = await playingHere()
    c.transport.disconnect()
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.server.apply(.next, webId)
    await c.advance(position)
    c.server.apply(.pause, webId)
    c.server.apply(.deviceLost(deviceId: webId))
    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == nil)
    #expect(!c.server.session.playing)
    #expect(trackOf(c.server.session.current) == 2)
    #expect(c.server.session.positionMs == position)
    #expect(c.engine.status.state == .idle)
  }

  @Test("keeps playing after a catalog merge updates the same queue entry offline")
  func keepsPlayingAfterCatalogMerge() async {
    let c = await playingHere()
    let entry = c.snapshot.session.current!.id
    c.transport.disconnect()
    c.server.apply(.deviceLost(deviceId: phoneId))
    c.server.apply(.updateTracks(tracks: [.init(trackId: track(1), id: track(99), durationMs: 200_000)], albums: []))
    await c.advance(5000)

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.current?.id == entry)
    #expect(trackOf(c.server.session.current) == 99)
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(c.server.session.playing)
    #expect(c.engine.status.state == .playing)
  }

  @Test("a lost Next reply is not another device replacing the queue", arguments: [false, true])
  func keepsPendingNextAfterRelease(ended: Bool) async {
    let c = await playingHere(4)
    c.client.dispatch(.next)
    c.transport.flushToServer()
    c.transport.disconnect()
    c.server.apply(.deviceLost(deviceId: phoneId))
    await c.settle()
    if ended {
      c.engine.finish()
      await c.settle()
    }
    await c.advance(8000)
    let heard = c.snapshot.session.current?.id

    c.transport.connect()
    await c.settle()
    #expect(c.server.session.activeDeviceId == phoneId)
    #expect(c.server.session.playing)
    #expect(c.server.session.current?.id == heard)
    if ended { #expect(c.engine.status.positionMs == 8000) }
  }

  @Test("saves and restores the session with its unsent commands, paused where it was")
  func savesAndRestores() async throws {
    let first = await playingHere(3)
    await first.advance(40_000)
    first.transport.disconnect()
    let lostAt = first.server.now()
    first.client.dispatch(.next)
    await first.advance(20_000)
    let saved = try stored(first.client.save())
    first.client.dispose()

    let c = setup(connect: false, restore: saved, server: first.server)
    #expect(c.snapshot.isActiveDevice)
    #expect(!c.snapshot.session.playing)
    #expect(trackOf(c.snapshot.session.current) == 2)
    #expect(c.client.positionMs() == 20_000)
    await c.settle()
    #expect(c.loads.first?.startMs == 20_000)
    #expect(c.loads.first?.autoplay == false)

    // As the server does, as of when the device went away: before the save, made offline.
    c.server.apply(.deviceLost(deviceId: phoneId), now: lostAt)
    c.transport.connect()
    await c.settle()
    #expect(trackOf(c.server.session.current) == 2)
    #expect(!c.server.session.playing)
    #expect(c.server.session.positionMs == 20_000)
  }

  @Test("does not rewind a session the server paused after the save when this device went away")
  func doesNotRewind() async throws {
    let first = await playingHere(3)
    await first.advance(10_000)
    let saved = try stored(first.client.save())
    // The app goes on playing for 15 s after its last save, then is killed.
    await first.advance(15_000)
    first.transport.disconnect()
    first.client.dispose()
    first.server.apply(.deviceLost(deviceId: phoneId))
    let paused = first.server.session
    #expect(paused.positionMs == 25_000)

    let c = setup(connect: false, restore: saved, server: first.server)
    #expect(!c.snapshot.session.playing)
    #expect(c.snapshot.session.positionMs == 10_000)
    c.transport.connect()
    await c.settle()
    #expect(c.server.session == paused)
    #expect(!c.snapshot.session.playing)
    #expect(c.snapshot.session.positionMs == 25_000)
    #expect(c.snapshot.session.activeDeviceId == nil)
    #expect(c.client.save().pending.isEmpty)
  }

  @Test("drops a saved command that is no longer valid, keeping the rest")
  func dropsInvalidSavedCommand() {
    let c = setup(connect: false)
    c.client.dispatch(.enqueue(tracks: seeds(1), placement: .last))
    let saved = c.client.save()
    var broken = saved.pending[0]
    broken.commandId = "broken"
    broken.command = .enqueue(tracks: [], placement: .last)
    var restore = saved
    restore.pending = [broken] + saved.pending
    let restored = SessionClient(
      transport: FakeTransport(FakeServer()), device: ClientDevice(id: phoneId, name: "Phone", kind: .ios), restore: restore, scheduler: c.clock
    )
    #expect(restored.save().pending.map(\.commandId) == [saved.pending[0].commandId])
    #expect(trackOf(restored.snapshot.queue.manual.first) == 1)
  }

  @Test("restores a session another device plays as it was")
  func restoresAnotherDevicesSession() async {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    let saved = c.client.save()
    let restored = SessionClient(
      transport: FakeTransport(c.server), device: ClientDevice(id: phoneId, name: "Phone", kind: .ios), restore: saved, scheduler: c.clock
    )
    #expect(!restored.snapshot.isActiveDevice)
    #expect(restored.snapshot.session.playing)
    #expect(restored.snapshot.session.activeDeviceId == webId)
    #expect(restored.save().pending.isEmpty)
  }

  @Test("resolves entries again after forgetting descriptors")
  func resolvesAgain() async {
    let c = await playingHere()
    let count = c.resolver.calls.count
    c.client.forgetPlayback()
    await c.advance(0)
    #expect(c.resolver.calls.count == count + 1)
  }

  @Test("keeps the gain of what plays when descriptors are forgotten")
  func keepsGain() async {
    let c = await playingHere()
    c.client.setNormalization(.track)
    #expect(close(c.engine.loaded?.gain, normalizedGain))
    c.client.forgetPlayback()
    await c.advance(0)
    c.client.dispatch(.setRepeat(.all))
    #expect(close(c.engine.loaded?.gain, normalizedGain))
    // The preloaded entry takes over: its gain holds as well.
    c.engine.finish()
    c.client.forgetPlayback()
    c.client.dispatch(.setRepeat(.off))
    #expect(trackOf(c.snapshot.session.current) == 2)
    #expect(close(c.engine.loaded?.gain, normalizedGain))
  }

  @Test("forgets one track without aiming the preload of another again")
  func forgetsOneTrack() async {
    let c = await playingHere()
    let resolved = c.resolver.calls.count
    let preloads = c.calls("preload").count
    c.client.forgetPlayback(trackId: track(3))
    c.client.forgetPlayback(trackId: track(1))
    await c.advance(0)
    #expect(c.resolver.calls.count == resolved)
    #expect(c.calls("preload").count == preloads)

    let clock = c.clock
    c.resolver.implementation = { entry in
      var described = descriptor(entry, now: clock.now())
      described.url = "file:///cache/\(entry.trackId).flac"
      return described
    }
    c.client.forgetPlayback(trackId: track(2))
    #expect(c.engine.preloaded == nil)
    await c.advance(0)
    #expect(c.resolver.calls.count == resolved + 1)
    #expect(c.engine.preloaded?.url == url("file:///cache/\(track(2)).flac"))
    // Track 1 was forgotten too: it is resolved again when it next loads.
    c.client.dispatch(.next)
    await c.advance(0)
    c.client.dispatch(.previous())
    await c.advance(0)
    #expect(c.loads.last?.url == url("file:///cache/\(track(1)).flac"))
  }

  @Test("keeps the newer preload when an older resolve of the same entry answers late")
  func newerPreloadWins() async {
    let c = await playingHere()
    let clock = c.clock
    let late = Box<CheckedContinuation<Void, Never>?>(nil)
    c.resolver.once = [{ entry in
      await withCheckedContinuation { late.value = $0 }
      return descriptor(entry, now: clock.now())
    }]
    c.client.forgetPlayback(trackId: track(2))
    c.resolver.implementation = { entry in
      var described = descriptor(entry, now: clock.now())
      described.url = "file:///cache/\(entry.trackId).flac"
      return described
    }
    c.client.forgetPlayback(trackId: track(2))
    await c.advance(0)
    late.value?.resume()
    await c.advance(0)
    #expect(c.engine.preloaded?.url == url("file:///cache/\(track(2)).flac"))
    // Not in the TypeScript: the late answer, begun before the second forget, is not kept either.
    c.client.dispatch(.next)
    await c.advance(0)
    #expect(c.loads.last?.url == url("file:///cache/\(track(2)).flac"))
  }

  @Test("keeps a descriptor resolved while another track was forgotten")
  func keepsDescriptorWhileAnotherForgotten() async {
    let c = await playingHere()
    let clock = c.clock
    let answer = Box<CheckedContinuation<Void, Never>?>(nil)
    c.resolver.once = [{ entry in
      await withCheckedContinuation { answer.value = $0 }
      return descriptor(entry, now: clock.now())
    }]
    c.client.forgetPlayback(trackId: track(2))
    c.client.forgetPlayback(trackId: track(3))
    // The resolve starts when the client's task first runs, where client-core calls it at once.
    await flushTasks()
    answer.value?.resume()
    await c.advance(0)
    let resolved = c.resolver.calls.count
    c.client.dispatch(.next)
    await c.advance(0)
    #expect(!c.resolver.calls[resolved...].map(\.trackId).contains(track(2)))
  }

  @Test("loads at the current position when the session is transferred here")
  func loadsAtPositionOnTransfer() async {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    await c.advance(12_000)
    c.client.dispatch(.transfer(deviceId: phoneId))
    await c.settle()
    c.transport.flush()
    #expect(c.loads.first?.startMs == 12_000)
    #expect(c.loads.first?.autoplay == true)
  }

  @Test("buffers the current entry ahead of a takeover, and reuses it when the session comes here")
  func buffersAheadOfTakeover() async {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    c.client.prepareTakeover()
    c.client.prepareTakeover()
    await c.settle()
    let current = c.snapshot.session.current!
    #expect(c.engine.preloaded?.entryId == current.id)
    #expect(c.engine.preloaded?.url == url("https://music.test/api/v1/stream/\(track(1))"))
    #expect(c.loads.isEmpty)
    #expect(c.resolver.calls.count == 1)
    c.client.dispatch(.transfer(deviceId: phoneId))
    await c.settle()
    c.transport.flush()
    #expect(c.loads.first?.entryId == current.id)
    #expect(c.loads.first?.autoplay == true)
    // Resolved once for the takeover; the load took the same answer.
    #expect(c.resolver.calls.filter { $0.id == current.id }.count == 1)
  }

  @Test("invalidating a takeover drops its buffer and excludes late resolutions for the same entry")
  func invalidatesTakeover() async throws {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    let current = try #require(c.snapshot.session.current)
    c.client.prepareTakeover()
    await c.settle()
    #expect(c.engine.preloaded?.entryId == current.id)
    c.client.invalidateDescriptors(forTrackIds: [current.trackId])
    #expect(c.engine.preloaded == nil)

    let clock = c.clock
    let late = Box<CheckedContinuation<Void, Never>?>(nil)
    c.resolver.once = [{ entry in
      await withCheckedContinuation { late.value = $0 }
      return descriptor(entry, now: clock.now())
    }]
    c.client.prepareTakeover()
    await flushTasks()
    let pending = try #require(late.value)
    c.client.invalidateAllDescriptors()
    let localURL = "file:///cache/local.flac"
    c.resolver.implementation = { entry in
      var file = descriptor(entry, now: clock.now())
      file.url = localURL
      return file
    }
    c.client.prepareTakeover()
    await c.settle()
    pending.resume()
    await c.settle()
    #expect(c.engine.preloaded?.url == url(localURL))
  }

  @Test("a transfer resolving an invalidated takeover loads the new file")
  func transferDuringDescriptorInvalidation() async throws {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1), seed: 1), webId)
    await c.settle()
    c.client.prepareTakeover()
    await c.settle()
    let current = try #require(c.engine.preloaded)
    let clock = c.clock
    let file = "file:///cache/download.flac"
    c.resolver.implementation = { entry in
      var local = descriptor(entry, now: clock.now())
      local.url = file
      return local
    }
    c.client.dispatch(.transfer(deviceId: phoneId))
    c.client.forgetPlayback(trackId: track(1))
    #expect(c.engine.preloaded == nil)
    await c.settle()
    #expect(c.loads.map(\.entryId) == [current.entryId])
    #expect(c.loads.first?.url == url(file))
  }

  @Test("drops what it buffered for a takeover once another song plays elsewhere")
  func dropsTakeoverBuffer() async {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1, 2), seed: 1), webId)
    await c.settle()
    c.client.prepareTakeover()
    await c.settle()
    #expect(c.engine.preloaded != nil)
    c.server.apply(.next, webId)
    c.transport.flush()
    await c.settle()
    #expect(c.engine.preloaded == nil)
    #expect(!c.snapshot.isActiveDevice)
  }

  @Test("prepares no takeover on the device that plays")
  func noTakeoverWhilePlaying() async {
    let c = setup()
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2), seed: 1))
    await c.settle()
    let preloaded = c.engine.preloaded
    c.client.prepareTakeover()
    await c.settle()
    #expect(c.engine.preloaded == preloaded)
  }

  @Test("waits for a preparing entry, then loads it")
  func waitsForPreparing() async {
    let c = setup()
    await c.settle()
    c.client.dispatch(.playTracks(tracks: [QueueSeed(trackId: track(1), albumId: nil, durationMs: 200_000, state: .preparing)], seed: 1))
    await c.settle()
    #expect(c.loads.isEmpty)
    c.server.apply(.setEntryState(trackId: track(1), state: .ready))
    c.transport.flush()
    await c.settle()
    #expect(c.loads.count == 1)
  }

  @Test("applies volume times normalization gain")
  func volumeTimesNormalization() async {
    let c = await playingHere()
    c.client.dispatch(.setVolume(deviceId: phoneId, value: 0.5))
    #expect(c.calls("setGain").last == .setGain(0.5))
    c.client.setNormalization(.track)
    #expect(close(c.engine.loaded?.gain, 0.5 * normalizedGain))
    await c.settle()
  }

  @Test("leaves the volume out of the gain when the system applies it")
  func systemVolume() async {
    let c = setup(systemVolume: true)
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2), seed: 1))
    await c.settle()
    c.client.dispatch(.setVolume(deviceId: phoneId, value: 0.5))
    #expect(c.snapshot.session.volumes[phoneId] == 0.5)
    #expect(c.calls("setGain").isEmpty)
    c.client.setNormalization(.track)
    #expect(close(c.engine.loaded?.gain, normalizedGain))
    await c.settle()
  }

  @Test("gapless playback keeps volume and normalization changes made after preload", arguments: [true, false])
  func gaplessGain(systemVolume: Bool) async throws {
    let c = setup(systemVolume: systemVolume)
    await c.settle()
    c.client.dispatch(.playTracks(tracks: seeds(1, 2, 3), seed: 1))
    await c.settle()
    let first = try #require(c.snapshot.session.current)
    #expect(c.engine.preloaded?.gain == 1)
    if systemVolume {
      c.client.setNormalization(.track)
    } else {
      c.client.dispatch(.setVolume(deviceId: phoneId, value: 0.5))
    }
    await c.settle()
    let expected = systemVolume ? normalizedGain : 0.5
    #expect(close(c.engine.loaded?.gain, expected))
    let updates = c.calls("setGain").count
    c.engine.finish()
    #expect(close(c.engine.loaded?.gain, expected))
    c.engine.repeatEnd(first.id)
    c.engine.buffer()
    c.engine.resume()
    await c.settle()
    #expect(trackOf(c.snapshot.session.current) == 2)
    #expect(c.calls("setGain").count == updates + 1)
    #expect(c.loads.count == 1)
    #expect(c.seeks.isEmpty)
    #expect(c.server.commands.filter { $0.command.type == "trackEnded" }.count == 1)
  }

  @Test("reports on status changes and every 10 seconds, only while active")
  func reports() async {
    let c = await playingHere()
    let entryId = c.snapshot.session.current!.id
    #expect(c.server.reports.map(\.status) == [.buffering, .playing])
    c.engine.buffer()
    c.engine.resume()
    c.transport.flush()
    #expect(c.server.reports.map(\.status) == [.buffering, .playing, .buffering, .playing])
    await c.advance(10_000)
    c.transport.flush()
    #expect(c.server.reports.last?.entryId == entryId)
    #expect(c.server.reports.last?.status == .playing)
    #expect(c.server.reports.last?.at == c.clock.now() + serverOffset)
    let count = c.server.reports.count
    c.server.apply(.transfer(deviceId: webId), webId)
    c.transport.flush()
    await c.advance(30_000)
    c.transport.flush()
    #expect(c.server.reports.count == count)
  }

  @Test("reads the position from the engine while active")
  func positionFromEngine() async {
    let c = await playingHere()
    await c.advance(4000)
    c.engine.seek(1234)
    #expect(c.client.positionMs() == 1234)
  }

  @Test("stops the engine on dispose")
  func stopsOnDispose() async {
    let c = await playingHere()
    c.client.dispose()
    #expect(c.engine.status.state == .idle)
  }

  @Test("stays stopped when a command is rejected, acknowledged, or timed out after disposal", arguments: ["rejected", "acknowledged", "timed out"])
  func staysStoppedAfterLateCommandReply(result: String) async {
    let c = await playingHere()
    c.server.rejecting = result == "rejected"
    if result == "acknowledged" {
      c.client.dispatch(.setRepeat(.off))
    } else {
      c.client.dispatch(.pause)
    }
    if result != "timed out" { c.transport.flushToServer() }
    let loads = c.loads.count
    c.client.dispose()
    if result == "timed out" { await c.advance(11_000) }
    await c.settle()
    #expect(c.engine.status.state == .idle)
    #expect(c.loads.count == loads)
  }

  @Test("stays stopped when a late sync reply arrives after disposal")
  func staysStoppedAfterLateSyncReply() async {
    let c = await playingHere()
    c.server.sendsOps = true
    c.server.loseOps = 1
    c.server.apply(.enqueue(tracks: seeds(8), placement: .last), webId)
    c.server.apply(.enqueue(tracks: seeds(9), placement: .last), webId)
    c.transport.deliverOne()
    c.transport.deliverOne()
    c.transport.flushToServer()
    let loads = c.loads.count
    c.client.dispose()
    await c.settle()
    #expect(c.engine.status.state == .idle)
    #expect(c.loads.count == loads)
  }

  @Test("ignores a late trackEnded refusal after disposal")
  func staysStoppedAfterLateTrackEndedRefusal() async {
    let c = await playingHere(2)
    c.engine.finish()
    c.server.apply(.transfer(deviceId: webId), webId)
    c.transport.flushToServer()
    let loads = c.loads.count
    c.client.dispose()
    await c.settle()
    #expect(c.engine.status.state == .idle)
    #expect(c.loads.count == loads)
  }

  @Test("discards a takeover on disposal", arguments: [true, false])
  func discardsTakeoverOnDispose(buffered: Bool) async {
    let c = setup()
    c.server.apply(.playTracks(tracks: seeds(1), seed: 1), webId)
    await c.settle()
    c.client.prepareTakeover()
    if buffered {
      await c.settle()
      #expect(c.engine.preloaded != nil)
    }
    c.client.dispose()
    await c.settle()
    #expect(c.engine.preloaded == nil)
  }

  @Test("accepts new replies after restarting on a connected transport")
  func acceptsRepliesAfterRestart() async {
    let c = await playingHere()
    c.client.dispose()
    c.client.start()
    await c.settle()
    c.client.dispatch(.next)
    await c.settle()
    #expect(c.server.session.current?.trackId == track(2))
    #expect(c.engine.status.entryId == c.server.session.current?.id)
    #expect(c.engine.status.state == .playing)
    #expect(c.client.save().pending.isEmpty)
  }

  @Test("a disposed session cannot reload or stop a shared player owned by a newer session", arguments: [true, false])
  func sharedPlayerTeardownIsolation(reloadCase: Bool) async {
    let serverA = FakeServer()
    let sharedEngine = ClockEngine(now: { serverA.clock.now() })
    sharedEngine.durationMs = 200_000
    let first = setup(server: serverA, id: phoneId, engine: sharedEngine)
    await first.settle()
    first.client.dispatch(.playTracks(tracks: seeds(1, 2), seed: 1))
    await first.settle()

    if reloadCase {
      serverA.rejecting = true
      first.client.dispatch(.pause)
      first.transport.flushToServer()
    } else {
      serverA.sendsOps = true
      serverA.loseOps = 1
      serverA.apply(.enqueue(tracks: seeds(8), placement: .last), webId)
      serverA.apply(.transfer(deviceId: webId), webId)
      serverA.apply(.enqueue(tracks: seeds(9), placement: .last), webId)
      first.transport.deliverOne()
      first.transport.deliverOne()
      first.transport.deliverOne()
      first.transport.flushToServer()
    }

    first.client.dispose()
    #expect(sharedEngine.status.state == .idle)

    let serverB = FakeServer()
    let second = setup(server: serverB, id: phoneId, engine: sharedEngine)
    await second.settle()
    second.client.dispatch(.playTracks(tracks: seeds(10, 11), seed: 1))
    await second.settle()
    let secondEntry = second.snapshot.session.current!.id
    let loadsBeforeLateReply = sharedEngine.calls.filter { $0.name == "load" }.count
    let stopsBeforeLateReply = sharedEngine.calls.filter { $0.name == "stop" }.count

    await first.settle()
    #expect(sharedEngine.status.entryId == secondEntry)
    #expect(sharedEngine.status.state == .playing)
    #expect(sharedEngine.calls.filter { $0.name == "load" }.count == loadsBeforeLateReply)
    #expect(sharedEngine.calls.filter { $0.name == "stop" }.count == stopsBeforeLateReply)
  }
}
