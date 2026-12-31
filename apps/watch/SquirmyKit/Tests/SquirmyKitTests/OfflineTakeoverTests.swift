import Foundation
import Testing
@testable import SquirmyKit

private func track(_ n: Int) -> String { "00000000-0000-4000-8000-" + String(format: "%012d", n) }
private func seeds(_ ns: Int...) -> [QueueSeed] { ns.map { QueueSeed(trackId: track($0), albumId: nil, durationMs: 200_000) } }
private func trackOf(_ entry: QueueEntry?) -> Int? { entry.map { Int($0.trackId.suffix(12))! } }
private func localURL(_ n: Int) -> URL { URL(string: "file:///downloads/\(track(n)).m4a")! }

private func stored(_ saved: SavedSession) throws -> SavedSession {
  try JSONDecoder().decode(SavedSession.self, from: JSONEncoder().encode(saved))
}

@MainActor
private func setupWatchWithRemotePlaying(downloaded: Set<Int> = [1, 2, 3, 4]) async -> (watch: ClientContext, remote: ClientContext, server: FakeServer) {
  let server = FakeServer()
  let remote = setup(server: server, id: webId)
  await remote.settle()
  let watch = setup(server: server, id: phoneId)
  let clock = server.clock
  watch.resolver.implementation = { entry in
    if let n = trackOf(entry), downloaded.contains(n) {
      var local = descriptor(entry, now: clock.now())
      local.url = localURL(n).absoluteString
      return local
    }
    throw APIError.offline
  }
  await watch.settle()
  // Broadcast live device list so watch retains both watch and remote when disconnecting.
  for transport in server.transports { transport.push("devices", server.devices()) }
  await watch.settle()
  await remote.settle()
  remote.client.dispatch(.playTracks(tracks: seeds(1, 2), seed: 1))
  await remote.settle()
  await watch.settle()
  return (watch, remote, server)
}

@MainActor
@Suite("Watch offline local playback takeover")
struct OfflineTakeoverTests {
  // MARK: Warm offline

  @Test("warm offline: starting a downloaded selection claims playback on the watch when a remote device was playing")
  func warmOfflinePlaySelectionTakesOver() async {
    let (watch, _, _) = await setupWatchWithRemotePlaying()
    #expect(watch.snapshot.session.activeDeviceId == webId)
    #expect(watch.snapshot.session.playing)
    #expect(watch.snapshot.devices.contains { $0.id == webId })

    watch.transport.disconnect()
    #expect(watch.snapshot.connection == .offline)
    #expect(watch.snapshot.away == nil)
    #expect(watch.snapshot.devices.contains { $0.id == webId })
    #expect(watch.engine.status.state == .idle)

    let playHere = watch.snapshot.shouldPlayHere(deviceId: phoneId, isOffline: true)
    #expect(playHere)
    watch.client.dispatch(.playTracks(tracks: seeds(3, 4), startIndex: 0, seed: 2, playHere: playHere))
    await watch.settle()

    #expect(watch.snapshot.isActiveDevice)
    #expect(watch.snapshot.session.activeDeviceId == phoneId)
    #expect(watch.snapshot.session.playing)
    #expect(trackOf(watch.snapshot.session.current) == 3)
    #expect(watch.engine.status.state == .playing)
    #expect(watch.loads.last?.url == localURL(3))
  }

  @Test("warm offline: resuming a downloaded current song takes over when a remote device was playing")
  func warmOfflineResumeTakesOverMidSong() async {
    let (watch, _, _) = await setupWatchWithRemotePlaying()
    await watch.advance(15_000)
    watch.transport.disconnect()
    await watch.advance(5_000)
    #expect(watch.engine.status.state == .idle)

    let id = watch.client.resumePlayback(isOffline: true)
    #expect(id != nil)
    await watch.settle()

    #expect(watch.snapshot.isActiveDevice)
    #expect(watch.snapshot.session.activeDeviceId == phoneId)
    #expect(watch.snapshot.session.playing)
    #expect(trackOf(watch.snapshot.session.current) == 1)
    #expect(watch.engine.status.state == .playing)
    #expect(watch.loads.last?.url == localURL(1))
    #expect(watch.loads.last?.startMs == 20_000)
  }

  @Test("warm offline: resuming after the stale remote clock passed the song end restarts from 0")
  func warmOfflineResumePastEndRestartsAtZero() async {
    let (watch, _, _) = await setupWatchWithRemotePlaying()
    watch.transport.disconnect()
    // Remote track is 200s long; 10 minutes pass offline before the wearer taps Play.
    await watch.advance(600_000)

    watch.client.resumePlayback(isOffline: true)
    await watch.settle()

    #expect(watch.snapshot.isActiveDevice)
    #expect(watch.snapshot.session.playing)
    #expect(watch.engine.status.state == .playing)
    #expect(watch.loads.last?.url == localURL(1))
    #expect(watch.loads.last?.startMs == 0)
  }

  @Test("warm offline: jumping to a downloaded queue entry takes over when a remote device was playing")
  func warmOfflineJumpTakesOver() async throws {
    let (watch, _, _) = await setupWatchWithRemotePlaying()
    let second = try #require(watch.snapshot.queue.queue.first)
    watch.transport.disconnect()

    let playHere = watch.snapshot.shouldPlayQueueEntryHere(deviceId: phoneId, isOffline: true)
    #expect(playHere)
    watch.client.dispatch(.playQueueEntry(entryId: second.id, playHere: playHere))
    await watch.settle()

    #expect(watch.snapshot.isActiveDevice)
    #expect(trackOf(watch.snapshot.session.current) == 2)
    #expect(watch.engine.status.state == .playing)
    #expect(watch.loads.last?.url == localURL(2))
  }

  @Test("warm offline: resuming takes over when a remote device was paused")
  func warmOfflineResumeWhenRemotePaused() async {
    let (watch, remote, _) = await setupWatchWithRemotePlaying()
    remote.client.dispatch(.pause)
    await remote.settle()
    await watch.settle()
    #expect(!watch.snapshot.session.playing)
    #expect(watch.snapshot.session.activeDeviceId == webId)

    watch.transport.disconnect()
    watch.client.resumePlayback(isOffline: true)
    await watch.settle()

    #expect(watch.snapshot.isActiveDevice)
    #expect(watch.snapshot.session.playing)
    #expect(watch.engine.status.state == .playing)
    #expect(watch.loads.last?.url == localURL(1))
  }

  // MARK: Cold offline

  @Test("cold offline: resuming a restored session with a playing remote takes over on the watch", arguments: [true, false])
  func coldOfflineResumeTakesOver(isOffline: Bool) async throws {
    let (initialWatch, _, server) = await setupWatchWithRemotePlaying()
    await initialWatch.advance(12_000)
    let saved = try stored(initialWatch.client.save())
    initialWatch.client.dispose()

    // Cold launch: restored without connecting yet; devices list is empty.
    let cold = setup(connect: false, restore: saved, server: server, id: phoneId)
    let clock = server.clock
    cold.resolver.implementation = { entry in
      var local = descriptor(entry, now: clock.now())
      local.url = localURL(trackOf(entry) ?? 1).absoluteString
      return local
    }
    #expect(!cold.snapshot.isActiveDevice)
    #expect(cold.snapshot.session.activeDeviceId == webId)
    #expect(cold.snapshot.session.playing)
    #expect(cold.snapshot.devices.isEmpty)
    #expect(cold.engine.status.state == .idle)

    cold.client.resumePlayback(isOffline: isOffline)
    await cold.settle()

    #expect(cold.snapshot.isActiveDevice)
    #expect(cold.snapshot.session.activeDeviceId == phoneId)
    #expect(cold.snapshot.session.playing)
    #expect(cold.engine.status.state == .playing)
    #expect(cold.loads.last?.url == localURL(1))
  }

  @Test("cold offline: starting a downloaded selection and jumping a queue entry both play on the watch")
  func coldOfflinePlaySelectionAndJump() async throws {
    let (initialWatch, _, server) = await setupWatchWithRemotePlaying()
    let saved = try stored(initialWatch.client.save())
    initialWatch.client.dispose()

    let cold = setup(connect: false, restore: saved, server: server, id: phoneId)
    let clock = server.clock
    cold.resolver.implementation = { entry in
      var local = descriptor(entry, now: clock.now())
      local.url = localURL(trackOf(entry) ?? 1).absoluteString
      return local
    }
    let second = try #require(cold.snapshot.queue.queue.first)
    #expect(cold.snapshot.shouldPlayHere(deviceId: phoneId, isOffline: true))
    #expect(cold.snapshot.shouldPlayQueueEntryHere(deviceId: phoneId, isOffline: true))

    cold.client.dispatch(.playQueueEntry(entryId: second.id, playHere: cold.snapshot.shouldPlayQueueEntryHere(deviceId: phoneId, isOffline: true)))
    await cold.settle()
    #expect(cold.snapshot.isActiveDevice)
    #expect(trackOf(cold.snapshot.session.current) == 2)
    #expect(cold.engine.status.state == .playing)

    cold.client.dispatch(.playTracks(tracks: seeds(3), startIndex: 0, seed: 5, playHere: cold.snapshot.shouldPlayHere(deviceId: phoneId, isOffline: true)))
    await cold.settle()
    #expect(cold.snapshot.isActiveDevice)
    #expect(trackOf(cold.snapshot.session.current) == 3)
    #expect(cold.engine.status.state == .playing)
  }

  // MARK: Reconnect reconciliation

  @Test("reconnect with a live remote drops offline playback takeover and does not hijack the remote", arguments: ["playTracks", "resume", "resumePastEnd", "jump"])
  func reconnectDoesNotHijackLiveRemote(action: String) async throws {
    let (watch, remote, server) = await setupWatchWithRemotePlaying()
    let remoteEntryId = server.session.current!.id
    watch.transport.disconnect()

    switch action {
    case "playTracks":
      let playHere = watch.snapshot.shouldPlayHere(deviceId: phoneId, isOffline: true)
      watch.client.dispatch(.playTracks(tracks: seeds(3, 4), startIndex: 0, seed: 9, playHere: playHere))
    case "resume":
      await watch.advance(5_000)
      watch.client.resumePlayback(isOffline: true)
    case "jump":
      let second = try #require(watch.snapshot.queue.queue.first)
      let playHere = watch.snapshot.shouldPlayQueueEntryHere(deviceId: phoneId, isOffline: true)
      watch.client.dispatch(.playQueueEntry(entryId: second.id, playHere: playHere))
    default:
      await watch.advance(600_000)
      watch.client.resumePlayback(isOffline: true)
    }
    await watch.settle()
    #expect(watch.snapshot.isActiveDevice)
    #expect(watch.engine.status.state == .playing)

    let commandsBeforeReconnect = server.commands.count
    watch.transport.connect()
    await watch.settle()
    await remote.settle()

    #expect(server.commands.count == commandsBeforeReconnect)
    #expect(server.session.activeDeviceId == webId)
    #expect(server.session.current?.id == remoteEntryId)
    #expect(server.session.playing)
    #expect(!watch.snapshot.isActiveDevice)
    #expect(watch.engine.status.state == .idle)
  }

  @Test("restarting an expired song offline does not rewind a newer song on reconnect", arguments: [false, true])
  func reconnectAfterRemoteAdvanced(coldStart: Bool) async throws {
    let (initial, remote, server) = await setupWatchWithRemotePlaying()
    let watch: ClientContext
    if coldStart {
      let saved = try stored(initial.client.save())
      initial.client.dispose()
      watch = setup(connect: false, restore: saved, server: server, id: phoneId)
      watch.resolver.implementation = initial.resolver.implementation
    } else {
      watch = initial
      watch.transport.disconnect()
    }
    await watch.advance(600_000)
    watch.client.resumePlayback(isOffline: true)
    await watch.settle()
    #expect(watch.loads.last?.url == localURL(1))
    #expect(watch.loads.last?.startMs == 0)

    remote.client.dispatch(.next)
    await remote.settle()
    remote.client.dispatch(.seek(positionMs: 45_000))
    await remote.settle()
    remote.transport.disconnect()
    server.apply(.deviceLost(deviceId: webId))
    #expect(server.session.activeDeviceId == nil)
    #expect(trackOf(server.session.current) == 2)
    #expect(positionAt(server.session, server.now()) == 45_000)

    watch.transport.connect()
    await watch.settle()
    #expect(trackOf(server.session.current) == 2)
    #expect(positionAt(server.session, server.now()) == 45_000)
  }

  @Test("cold offline takeover does not hijack a live remote upon reconnecting")
  func coldOfflineReconnectDoesNotHijackLiveRemote() async throws {
    let (initialWatch, remote, server) = await setupWatchWithRemotePlaying()
    let remoteEntryId = server.session.current!.id
    let saved = try stored(initialWatch.client.save())
    initialWatch.client.dispose()

    let cold = setup(connect: false, restore: saved, server: server, id: phoneId)
    let clock = server.clock
    cold.resolver.implementation = { entry in
      var local = descriptor(entry, now: clock.now())
      local.url = localURL(trackOf(entry) ?? 1).absoluteString
      return local
    }
    cold.client.resumePlayback(isOffline: true)
    await cold.settle()
    #expect(cold.snapshot.isActiveDevice)
    #expect(cold.engine.status.state == .playing)

    let commandsBeforeReconnect = server.commands.count
    cold.transport.connect()
    await cold.settle()
    await remote.settle()

    #expect(server.commands.count == commandsBeforeReconnect)
    #expect(server.session.activeDeviceId == webId)
    #expect(server.session.current?.id == remoteEntryId)
    #expect(!cold.snapshot.isActiveDevice)
    #expect(cold.engine.status.state == .idle)
  }

  @Test("reconnect after the remote was lost keeps offline playback running on the watch", arguments: ["playTracks", "resume", "resumePastEnd", "jump"])
  func reconnectAfterRemoteLostKeepsWatchPlaying(action: String) async throws {
    let (watch, remote, server) = await setupWatchWithRemotePlaying()
    let second = try #require(watch.snapshot.queue.queue.first)
    watch.transport.disconnect()

    switch action {
    case "playTracks":
      let playHere = watch.snapshot.shouldPlayHere(deviceId: phoneId, isOffline: true)
      watch.client.dispatch(.playTracks(tracks: seeds(3, 4), startIndex: 0, seed: 7, playHere: playHere))
    case "resume":
      watch.client.resumePlayback(isOffline: true)
    case "resumePastEnd":
      await watch.advance(600_000)
      watch.client.resumePlayback(isOffline: true)
    default:
      let playHere = watch.snapshot.shouldPlayQueueEntryHere(deviceId: phoneId, isOffline: true)
      watch.client.dispatch(.playQueueEntry(entryId: second.id, playHere: playHere))
    }
    await watch.settle()
    await watch.advance(10_000)
    #expect(watch.engine.status.state == .playing)
    let expectedPosition = watch.engine.status.positionMs

    remote.transport.disconnect()
    server.apply(.deviceLost(deviceId: webId))
    #expect(server.session.activeDeviceId == nil)

    watch.transport.connect()
    await watch.settle()

    let expectedTrack = action == "playTracks" ? 3 : action == "jump" ? 2 : 1
    #expect(server.session.activeDeviceId == phoneId)
    #expect(server.session.playing)
    #expect(trackOf(server.session.current) == expectedTrack)
    #expect(positionAt(server.session, server.now()) == expectedPosition)
    #expect(watch.snapshot.isActiveDevice)
    #expect(watch.engine.status.state == .playing)
    #expect(watch.engine.status.positionMs == expectedPosition)
  }

  @Test("reconnect with a live paused remote drops offline takeover and stays on the remote")
  func reconnectDoesNotHijackLivePausedRemote() async {
    let (watch, remote, server) = await setupWatchWithRemotePlaying()
    watch.transport.disconnect()
    watch.client.resumePlayback(isOffline: true)
    await watch.settle()
    #expect(watch.snapshot.isActiveDevice)
    #expect(watch.engine.status.state == .playing)

    remote.client.dispatch(.pause)
    await remote.settle()
    #expect(server.session.activeDeviceId == webId)
    #expect(!server.session.playing)

    let commandsBeforeReconnect = server.commands.count
    watch.transport.connect()
    await watch.settle()

    #expect(server.commands.count == commandsBeforeReconnect)
    #expect(server.session.activeDeviceId == webId)
    #expect(!server.session.playing)
    #expect(!watch.snapshot.isActiveDevice)
    #expect(watch.engine.status.state == .idle)
  }

  @Test("warm offline: pause and resume after taking over continues locally on the watch")
  func warmOfflinePauseAndResumeAfterTakeover() async {
    let (watch, _, _) = await setupWatchWithRemotePlaying()
    watch.transport.disconnect()

    watch.client.resumePlayback(isOffline: true)
    await watch.settle()
    #expect(watch.snapshot.isActiveDevice && watch.engine.status.state == .playing)

    watch.client.dispatch(.pause)
    await watch.settle()
    #expect(watch.snapshot.isActiveDevice && !watch.snapshot.session.playing)
    #expect(watch.engine.status.state == .paused)

    watch.client.resumePlayback(isOffline: true)
    await watch.settle()
    #expect(watch.snapshot.isActiveDevice && watch.snapshot.session.playing)
    #expect(watch.engine.status.state == .playing)
  }

  @Test("transient disconnect with no user action invents no commands or engine playback")
  func transientDisconnectWithoutActionDoesNothing() async {
    let (watch, _, server) = await setupWatchWithRemotePlaying()
    let commandsBefore = server.commands.count

    watch.transport.disconnect()
    await watch.advance(5_000)
    #expect(!watch.snapshot.isActiveDevice)
    #expect(watch.engine.status.state == .idle)
    #expect(!watch.client.hasPendingCommands)

    watch.transport.connect()
    await watch.settle()
    #expect(server.commands.count == commandsBefore)
    #expect(server.session.activeDeviceId == webId)
    #expect(watch.engine.status.state == .idle)
  }

  @Test("warm connecting blip while not yet marked offline preserves remote target")
  func warmConnectingBlipDoesNotPrematurelyClaimLocal() async {
    let (watch, _, _) = await setupWatchWithRemotePlaying()
    watch.transport.disconnect()
    // AppModel reports `.connecting` (isOffline == false) during brief blips before serverLost.
    #expect(!watch.snapshot.shouldPlayHere(deviceId: phoneId, isOffline: false))
    #expect(!watch.snapshot.shouldPlayQueueEntryHere(deviceId: phoneId, isOffline: false))
  }

  // MARK: Online remote controls & shared reducer semantics

  @Test("online: remote controls stay directed at the live remote device")
  func onlineRemoteControlsPreserved() async throws {
    let (watch, remote, server) = await setupWatchWithRemotePlaying()

    // While remote is playing, new selections and queue jumps stay on remote.
    #expect(!watch.snapshot.shouldPlayHere(deviceId: phoneId, isOffline: false))
    #expect(!watch.snapshot.shouldPlayQueueEntryHere(deviceId: phoneId, isOffline: false))
    watch.client.dispatch(.playTracks(tracks: seeds(3, 4), startIndex: 0, seed: 3, playHere: watch.snapshot.shouldPlayHere(deviceId: phoneId, isOffline: false)))
    await watch.settle()
    await remote.settle()
    #expect(server.session.activeDeviceId == webId)
    #expect(trackOf(server.session.current) == 3)
    #expect(!watch.snapshot.isActiveDevice)

    let fourth = try #require(watch.snapshot.queue.queue.first)
    watch.client.dispatch(.playQueueEntry(entryId: fourth.id, playHere: watch.snapshot.shouldPlayQueueEntryHere(deviceId: phoneId, isOffline: false)))
    await watch.settle()
    await remote.settle()
    #expect(server.session.activeDeviceId == webId)
    #expect(trackOf(server.session.current) == 4)

    // While remote is paused and still listed online, resume resumes on remote rather than hijacking.
    watch.client.dispatch(.pause)
    await watch.settle()
    await remote.settle()
    #expect(!server.session.playing)
    #expect(server.session.activeDeviceId == webId)

    watch.client.resumePlayback(isOffline: false)
    await watch.settle()
    await remote.settle()
    #expect(server.session.playing)
    #expect(server.session.activeDeviceId == webId)
    #expect(!watch.snapshot.isActiveDevice)
    #expect(watch.engine.status.state == .idle)
  }

  @Test("online: resuming an away remote uses play(playHere: false) when playing and play(playHere: true) when paused")
  func onlineAwayRemoteResumeRespectsReducerSemantics() async {
    let (watch, remote, server) = await setupWatchWithRemotePlaying()
    remote.transport.disconnect()
    for transport in server.transports { transport.push("devices", server.devices()) }
    await watch.settle()
    #expect(watch.snapshot.away?.id == webId)

    // Optimistically takes over via activeDeviceAway without dispatching transfer or rejected play(playHere: true).
    watch.client.resumePlayback(isOffline: false)
    #expect(watch.snapshot.isActiveDevice)
    #expect(watch.client.save().pending.last?.command == .play(playHere: false))

    // Reset: when remote is paused and away online, resume uses play(playHere: true).
    let (watch2, remote2, server2) = await setupWatchWithRemotePlaying()
    remote2.client.dispatch(.pause)
    await remote2.settle()
    await watch2.settle()
    remote2.transport.disconnect()
    for transport in server2.transports { transport.push("devices", server2.devices()) }
    await watch2.settle()
    #expect(watch2.snapshot.away?.id == webId)
    #expect(!watch2.snapshot.session.playing)

    watch2.client.resumePlayback(isOffline: false)
    #expect(watch2.snapshot.isActiveDevice)
    #expect(watch2.client.save().pending.last?.command == .play(playHere: true))
    await watch2.settle()
    #expect(server2.session.activeDeviceId == phoneId)
    #expect(server2.session.playing)
  }

  @Test("shared reducer semantics remain unchanged: play(playHere: true) is still rejected while another device plays")
  func sharedReducerSemanticsPreserved() {
    let started = reduceSession(.initial, SessionInput(.playTracks(tracks: seeds(1, 2), seed: 1), now: 1000, commandId: "c1", deviceId: webId))
    #expect(started.activeDeviceId == webId && started.playing)
    let rejected = reduceSession(started, SessionInput(.play(playHere: true), now: 2000, commandId: "c2", deviceId: phoneId))
    #expect(rejected == started)
  }
}
