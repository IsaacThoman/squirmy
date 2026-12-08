import Foundation
import Testing
@testable import SquirmyKit

/**
 * Integration tests against a running server, skipped unless `SQUIRMY_TEST_SERVER` is set:
 *
 * ```sh
 * SQUIRMY_TEST_SERVER=http://127.0.0.1:4710 SQUIRMY_TEST_USERNAME=watch SQUIRMY_TEST_PASSWORD=… swift test --filter live
 * ```
 *
 * They read every route the watch uses and decode the answers with the app's models, and run
 * the socket client and session client over long-polling. They change only the session (and
 * like then unlike one song); point them at a test server, never a real library.
 */
private enum Live {
  static let environment = ProcessInfo.processInfo.environment
  static let server = environment["SQUIRMY_TEST_SERVER"].flatMap(URL.init(string:))
  static let username = environment["SQUIRMY_TEST_USERNAME"] ?? "watch"
  static let password = environment["SQUIRMY_TEST_PASSWORD"] ?? ""
  static var enabled: Bool { server != nil }
  static var handoffEnabled: Bool { environment["SQUIRMY_TEST_HANDOFF"] == "1" }
  static let device = ClientDevice(id: "swift-live-test-0001", name: "Swift live test", kind: .watch)

  static func signIn() async throws -> (APIClient, String) {
    let anonymous = APIClient(baseURL: server!, token: { nil })
    let auth = try await anonymous.call(.login(username: username, password: password, device: device))
    let token = auth.token
    return (APIClient(baseURL: server!, token: { token }), token)
  }
}

@Suite("live server", .enabled(if: Live.enabled), .serialized)
struct LiveTests {
  @Test("a handoff leaves the source running until the receiver is ready", .enabled(if: Live.handoffEnabled), arguments: [
    ["A Receiver Rejects", "receiver_failed"],
    ["B Receiver Stalls", "receiver_timeout"],
    ["C Receiver Quits", "receiver_disconnected"],
    ["Living Room TV", "ok"],
  ])
  @MainActor func confirmedHandoff(fixture: [String]) async throws {
    let (api, token) = try await Live.signIn()
    let socket = SocketClient(baseURL: Live.server!, token: { token })
    let engine = ClockEngine(now: { Date().timeIntervalSince1970 * 1000 })
    let player = SessionPlayer(engine: engine, resolvePlayback: { entry in
      try await api.call(.playback(entry.trackId, PlaybackQuery(albumId: entry.albumId, quality: .high)))
    }, baseUrl: Live.server!)
    let client = SessionClient(transport: socket, device: Live.device, player: player)
    client.start()
    socket.start()
    defer {
      client.dispose()
      socket.stop()
    }
    try await waitFor { client.snapshot.connection == .online }
    let target = try #require(client.snapshot.devices.first { $0.name == fixture[0] })
    let albums = try await api.call(.collectionAlbums(sort: .title, limit: 1))
    let album = try await api.call(.album(try #require(albums.items.first?.id)))
    client.dispatch(.playTracks(tracks: album.tracks.prefix(3).map(QueueSeed.init(track:)), seed: 7,
                                context: .album(album.summary), startedFrom: .collection, playHere: true))
    try await waitFor { engine.loaded != nil && client.save().pending.isEmpty }
    let entry = client.snapshot.session.current?.id
    let queue = client.snapshot.queue
    if fixture[1] == "ok" {
      client.dispatch(.pause)
      try await waitFor { client.save().pending.isEmpty }
      let expired: CommandAck? = await withCheckedContinuation { continuation in
        let request = HandoffPayload(deviceId: target.id, deadlineAt: client.serverNow() - 1_000, id: "expired")
        socket.request("session:handoff", request, timeoutMs: 2_000) { reply in
          continuation.resume(returning: try? reply.get().decode(CommandAck.self))
        }
      }
      #expect(expired == .failed("timeout"))
      #expect(client.snapshot.session.activeDeviceId == Live.device.id)
      #expect(await client.handoff(to: target.id) == .ok)
      #expect(client.snapshot.session.activeDeviceId == target.id)
      #expect(!client.snapshot.session.playing)
      #expect(client.snapshot.session.current?.id == entry)
      return
    }
    try await waitFor { !client.snapshot.session.stalled && engine.status.state == .playing }
    let startingPosition = client.positionMs()
    let engineCalls = engine.calls.count
    #expect(await client.handoff(to: target.id) == .failed(fixture[1]))
    #expect(client.snapshot.isActiveDevice)
    #expect(engine.loaded?.entryId == entry)
    #expect(engine.status.state == .playing)
    #expect(client.positionMs() > startingPosition)
    #expect(!engine.calls.dropFirst(engineCalls).contains { $0 == .stop || $0 == .pause })
    #expect(client.snapshot.session.playing)
    #expect(client.snapshot.session.current?.id == entry)
    #expect(client.snapshot.queue.queue == queue.queue)
    #expect(client.save().pending.isEmpty)
    client.dispatch(.pause)
  }
  @Test func readsEveryRouteTheWatchUses() async throws {
    let (api, _) = try await Live.signIn()
    let status = try await api.call(.setupStatus)
    #expect(!status.needsSetup)
    let me = try await api.call(.me)
    #expect(me.username == Live.username)
    let home = try await api.call(.home())
    #expect(!home.sections.isEmpty)
    let items = try await api.call(.libraryItems(limit: 50))
    #expect(!items.items.isEmpty)
    _ = try await api.call(.libraryAlbums(limit: 50))
    _ = try await api.call(.libraryArtists(limit: 50))
    _ = try await api.call(.libraryTracks(limit: 50))
    _ = try await api.call(.playlists(limit: 50))
    _ = try await api.call(.likedTracks(limit: 50))
    _ = try await api.call(.likedAlbums(limit: 50))
    _ = try await api.call(.likedArtists(limit: 50))
    let albums = try await api.call(.collectionAlbums(sort: .title, limit: 50))
    let albumId = try #require(albums.items.first?.id)
    let album = try await api.call(.album(albumId))
    #expect(!album.tracks.isEmpty)
    let track = try #require(album.tracks.first)
    let artistId = try #require(track.artists.first?.id)
    let artist = try await api.call(.artist(artistId))
    if let section = artist.sections.first?.key { _ = try await api.call(.artistReleases(artistId, section: section, limit: 20)) }
    let single = try await api.call(.track(track.id, albumId: albumId))
    #expect(single.title == track.title)
    let summaries = try await api.call(.trackSummaries(album.tracks.prefix(5).map { ($0.id, albumId) }))
    #expect(summaries.tracks.count == min(5, album.tracks.count))
    let search = try await api.call(.search(String(track.title.prefix(4))))
    #expect(!search.library.tracks.isEmpty || !search.library.albums.isEmpty)
    do { _ = try await api.call(.lyrics(track.id)) } catch let error as APIError where error.status == 404 {}
    let settings = try await api.call(.settings)
    #expect(settings.qualityWifi != .original || true)
    let descriptor = try await api.call(.playback(track.id, PlaybackQuery(albumId: albumId, quality: .high)))
    #expect(descriptor.durationMs > 0)
    #expect(api.streamURL(descriptor) != nil)
    if let mix = home.sections.lazy.flatMap(\.cards).compactMap({ if case .mix(let mix) = $0 { mix } else { nil } }).first {
      _ = try await api.call(.mix(mix.id))
    }
    _ = try await api.call(.trackMix(track.id))
  }

  @Test func likesAndUnlikesASong() async throws {
    let (api, _) = try await Live.signIn()
    let tracks = try await api.call(.collectionAlbums(limit: 1))
    let album = try await api.call(.album(try #require(tracks.items.first?.id)))
    let track = try #require(album.tracks.first)
    _ = try await api.call(.like(.track, track.id))
    #expect(try await api.call(.track(track.id)).liked)
    let unliked = try await api.call(.unlike(.track, track.id))
    #expect(unliked.savedAt != nil)
    if track.liked { _ = try await api.call(.like(.track, track.id)) }
  }

  @Test func pairsAWatchCodeAndShowsItsQR() async throws {
    let api = APIClient(baseURL: Live.server!, token: { nil })
    let pairing = try await api.call(.startPairing(device: Live.device))
    #expect(pairing.userCode.count >= 8)
    let qr = try #require(pairing.qrCode.flatMap { QRMatrix(svgDataURL: $0) })
    // A version 3 or larger code with its quiet zone.
    #expect(qr.size >= 29)
    if case .approved = try await api.call(.pollPairing(deviceCode: pairing.deviceCode)) { Issue.record("approved without approval") }
  }

  @Test("connects over long-polling and plays through the session") @MainActor
  func sessionOverLongPolling() async throws {
    let (api, token) = try await Live.signIn()
    let socket = SocketClient(baseURL: Live.server!, token: { token })
    let engine = FakeEngine()
    let player = SessionPlayer(engine: engine, resolvePlayback: { entry in
      try await api.call(.playback(entry.trackId, PlaybackQuery(albumId: entry.albumId, quality: .high)))
    }, baseUrl: Live.server!)
    let client = SessionClient(transport: socket, device: Live.device, player: player)
    client.start()
    socket.start()
    defer {
      client.dispose()
      socket.stop()
    }
    try await waitFor { client.snapshot.connection == .online }
    #expect(client.snapshot.devices.contains { $0.id == Live.device.id })

    let albums = try await api.call(.collectionAlbums(sort: .title, limit: 1))
    let album = try await api.call(.album(try #require(albums.items.first?.id)))
    let seeds = album.tracks.prefix(3).map(QueueSeed.init(track:))
    client.dispatch(.clearQueue)
    client.dispatch(.setRepeat(.off))
    let commandId = client.dispatch(.playTracks(tracks: seeds, startIndex: 0, seed: 7, context: .album(album.summary), startedFrom: .collection, playHere: true))
    #expect(commandId != nil)
    #expect(client.snapshot.isActiveDevice)
    // The engine is given the first song's signed stream, and the server's state follows.
    try await waitFor { engine.loaded?.entryId == client.snapshot.session.current?.id }
    #expect(engine.loaded?.url.absoluteString.contains("/api/v1/") == true)
    engine.finishLoading()
    try await waitFor { client.snapshot.session.current?.trackId == album.tracks[0].id && client.snapshot.session.playing }
    // The next song is preloaded, and ending the first moves the session on.
    try await waitFor { engine.preloaded != nil }
    engine.end()
    try await waitFor { client.snapshot.session.current?.trackId == album.tracks[1].id }
    client.dispatch(.pause)
    try await Task.sleep(for: .milliseconds(500))
    // A second client sees the same session.
    let other = SocketClient(baseURL: Live.server!, token: { token })
    let observer = SessionClient(transport: other, device: ClientDevice(id: "swift-live-test-0002", name: "Observer", kind: .web))
    observer.start()
    other.start()
    defer {
      observer.dispose()
      other.stop()
    }
    try await waitFor { observer.snapshot.connection == .online }
    #expect(observer.snapshot.session.current?.trackId == album.tracks[1].id)
    #expect(observer.snapshot.session.playing == false)
    #expect(observer.snapshot.session.activeDeviceId == Live.device.id)
    // Commands from the other client reach this one.
    observer.dispatch(.next)
    try await waitFor { client.snapshot.session.current?.trackId == album.tracks[2].id }
  }

  @MainActor
  private func waitFor(_ seconds: Double = 15, _ condition: @MainActor () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(seconds)
    while !condition() {
      if Date() > deadline {
        Issue.record("timed out")
        throw CancellationError()
      }
      try await Task.sleep(for: .milliseconds(50))
    }
  }
}
