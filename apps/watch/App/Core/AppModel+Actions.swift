import Foundation
import UIKit
import WatchKit

/**
 * What screens do. Every playback action is a session command: it applies at once (the
 * session client is optimistic) and reaches the server, and so every device, when online.
 * Library actions (hearts, pins, playlists) call the API and mark the cached pages they change
 * as stale.
 */
struct DisconnectedOutput: Equatable {
  let id: String
  let name: String
  let kind: DeviceKind
  let entryId: String
  /// The server still waits for it (its grace period, `DEVICE_GRACE_MS`): "Reconnecting…" rather
  /// than the choices, which come once the server lets it go.
  var reconnecting = true
}

extension AppModel {
  // MARK: Playing

  /// The id of this watch as a session device.
  var deviceId: String { DeviceIdentity.id }

  /// The session's state for screens: what plays, where, the queue, devices. Empty while signed out.
  var snapshot: SessionClientSnapshot { session?.snapshot ?? .empty }

  /// This watch plays the audio.
  var playsHere: Bool { snapshot.isActiveDevice }

  /// This watch can verify its own playback. Remote playback needs a live connection and output.
  var playingNow: Bool {
    snapshot.session.playing && (playsHere || (connection == .online && snapshot.away == nil && disconnectedOutput == nil))
  }

  /// The device playing, when it is another one.
  var remoteDevice: DeviceInfo? {
    guard let active = snapshot.session.activeDeviceId, active != deviceId else { return nil }
    return snapshot.devices.first { $0.id == active }
  }

  /**
   * Plays `tracks` from `index` (the row tapped; nil plays the list from its first song that
   * plays), with the list they came from as the context ("Playing from <album>"). Plays where
   * the session plays now; on this watch when nothing plays elsewhere or `here` is set.
   */
  @discardableResult
  func play(_ tracks: [TrackSummary], from index: Int? = nil, context: PlaybackContext?, shuffle: Bool = false, here: Bool? = nil) -> Bool {
    // A gray song tapped in a list says why and plays nothing, rather than the next song in its place.
    let picked = index.flatMap { tracks.indices.contains($0) ? tracks[$0] : nil } ?? (tracks.count == 1 ? tracks.first : nil)
    if let picked, let reason = grayReason(picked) {
      notice = Notice(reason, kind: .info, symbol: "nosign")
      Haptics.failure()
      return false
    }
    let playable = tracks.enumerated().filter { canPlay($0.element) }
    guard !playable.isEmpty else {
      notice = Notice("None of these songs can play.", kind: .error)
      Haptics.failure()
      return false
    }
    self.tracks?.prime(tracks)
    // The index into the playable songs of the one tapped (or the first that plays).
    let start = playable.firstIndex { $0.offset >= (index ?? 0) } ?? 0
    let seeds = playable.prefix(commandTrackLimit).map { QueueSeed(track: $0.element) }
    let playHere = here ?? shouldPlayHere
    let sent = session?.dispatch(.playTracks(
      tracks: Array(seeds), startIndex: shuffle ? nil : start, shuffle: shuffle ? true : nil, seed: randomSeed(), context: context,
      startedFrom: tracks.count == 1 ? .song : .collection, playHere: playHere
    )) != nil
    if sent { Haptics.start() } else { Haptics.failure() }
    if sent && settings.autoOpenNowPlaying { route = .nowPlaying }
    return sent
  }

  /// Nothing plays on another device the user can see, so a new list plays on the watch.
  var shouldPlayHere: Bool {
    guard let active = snapshot.session.activeDeviceId, active != deviceId else { return true }
    return !snapshot.devices.contains { $0.id == active } || !snapshot.session.playing
  }

  func togglePlay() {
    guard let session, disconnectedOutput == nil else { return }
    if playingNow { session.dispatch(.pause) } else { session.dispatch(.play(playHere: shouldPlayHere && session.snapshot.session.activeDeviceId == nil)) }
    Haptics.tap()
  }

  func next() {
    session?.dispatch(.next)
    Haptics.tap()
  }

  /// Back to the start of the song, or to the one before when near its start (the reducer decides).
  func previous() {
    session?.dispatch(.previous())
    Haptics.tap()
  }

  func seek(to positionMs: Double) { session?.dispatch(.seek(positionMs: max(0, positionMs))) }

  /// Where the current song is now, from the engine or the session clock. Poll it (a `TimelineView`).
  func positionMs() -> Double { session?.positionMs() ?? 0 }

  func setShuffle(_ on: Bool) { session?.dispatch(.setShuffle(on, seed: randomSeed())) }
  func setRepeat(_ mode: RepeatMode) { session?.dispatch(.setRepeat(mode)) }
  func setAutoplay(_ on: Bool) { session?.dispatch(.setAutoplay(on)) }
  func setSleepTimer(_ request: SleepTimerRequest?) { session?.dispatch(.setSleepTimer(request)) }
  func setRate(_ rate: Double) { session?.dispatch(.setRate(rate)) }

  /// The sleep timer's menu: lengths, then the ends that fit what plays. `id` matches `sleepTimerChoiceId`.
  var sleepTimerMenu: [SleepTimerChoice] { sleepTimerChoices(snapshot.session.context) }
  /// The id of the choice the running timer came from, to mark it in the menu.
  var sleepTimerChosen: String? { sleepTimerChoiceId(snapshot.session.sleepTimer) }

  /// The time left ("12:04") or the end it waits for ("End of song") while a sleep timer runs. Poll it (a `TimelineView`).
  func sleepTimerText() -> String? {
    guard let session else { return nil }
    let snapshot = session.snapshot
    return sleepTimerLabel(Session(state: snapshot.session, queue: snapshot.queue), now: session.serverNow(), positionMs: session.positionMs())
  }

  // MARK: Queue

  func playNext(_ tracks: [TrackSummary]) { enqueue(tracks, .next, "Playing next") }
  func addToQueue(_ tracks: [TrackSummary]) { enqueue(tracks, .last, "Added to queue") }

  private func enqueue(_ tracks: [TrackSummary], _ placement: EnqueuePlacement, _ message: String) {
    let playable = tracks.filter(canPlay)
    guard !playable.isEmpty else { return }
    self.tracks?.prime(playable)
    if session?.dispatch(.enqueue(tracks: playable.prefix(commandTrackLimit).map(QueueSeed.init(track:)), placement: placement)) != nil {
      notice = Notice(message, kind: .success)
      Haptics.success()
    }
  }

  /// Plays an entry of the queue or its history.
  func jump(to entryId: String) { session?.dispatch(.playQueueEntry(entryId: entryId)) }
  func removeFromQueue(_ entryId: String) { session?.dispatch(.removeFromQueue(entryId: entryId)) }
  func moveInQueue(_ entryId: String, to index: Int) { session?.dispatch(.moveInQueue(entryId: entryId, toIndex: index)) }
  func clearQueue() { session?.dispatch(.clearQueue) }

  /// The summary of a queue entry (nil until fetched; reading it observes the arrival).
  func summary(of entry: QueueEntry) -> TrackSummary? { tracks?.summary(of: entry) }

  // MARK: Devices and volume

  /// A turn covers roughly the remote volume range at low sensitivity, the same on every size.
  static let remoteCrownVolumeStep = 1.0 / 64

  /// Moves playback to a device (this watch: `deviceId`). Keeps playing or paused as it was.
  func transfer(to deviceId: String) async -> SessionMoveResult {
    guard let session else { return .failed("offline") }
    return await session.handoff(to: deviceId)
  }

  /// Continue the interrupted song only after the person chooses where to play it.
  func playHereAfterDisconnect() async -> SessionMoveResult {
    await recoverDisconnectedOutput(on: deviceId)
  }

  func retryDisconnectedOutput() async -> SessionMoveResult {
    guard let lost = disconnectedOutput else { return .ok }
    if snapshot.devices.contains(where: { $0.id == lost.id && $0.canPlay }) {
      return await recoverDisconnectedOutput(on: lost.id)
    }
    if phone.isReachable, phone.context?.deviceId == lost.id {
      return await playOnPhone(resuming: lost.entryId)
    }
    return .failed("device_unavailable")
  }

  private func recoverDisconnectedOutput(on target: String) async -> SessionMoveResult {
    guard let lost = disconnectedOutput, let session else { return .failed("output_changed") }
    let result = await transfer(to: target)
    if result == .ok { resume(entryId: lost.entryId, on: target, in: session) }
    return result
  }

  private func resume(entryId: String, on target: String, in client: SessionClient) {
    let state = client.snapshot.session
    guard client === session, state.current?.id == entryId, state.activeDeviceId == target, !state.playing else { return }
    client.dispatch(.play())
  }

  /// Wakes the paired iPhone's session over WatchConnectivity and moves playback there once it shows up.
  func playOnPhone(resuming entryId: String? = nil) async -> SessionMoveResult {
    do {
      let currentSession = session
      let phone = try await self.phone.wakePhone()
      for _ in 0..<40 where !snapshot.devices.contains(where: { $0.id == phone.deviceId }) {
        try await Task.sleep(for: .milliseconds(250))
      }
      guard session === currentSession, snapshot.devices.contains(where: { $0.id == phone.deviceId }) else {
        return .failed("phone_unreachable")
      }
      if Task.isCancelled { return .failed("cancelled") }
      if entryId != nil, disconnectedOutput == nil { return .ok }
      let result = await transfer(to: phone.deviceId)
      if result == .ok, let entryId, let currentSession { resume(entryId: entryId, on: phone.deviceId, in: currentSession) }
      return result
    } catch {
      return .failed(Task.isCancelled ? "cancelled" : "phone_unreachable")
    }
  }

  /// A device's session volume, 0–1. This watch's own volume is the system's (the crown, `VolumeControl`).
  func volume(of deviceId: String) -> Double { snapshot.session.volumes[deviceId] ?? 1 }

  /// Sets another device's volume (the crown on Now Playing while it plays remotely).
  func setVolume(_ value: Double, of deviceId: String) {
    session?.dispatch(.setVolume(deviceId: deviceId, value: min(1, max(0, value))))
  }

  // MARK: Library

  /// Hearts or un-hearts a song, album, artist or playlist. Updates kept summaries at once.
  @discardableResult
  func setLiked(_ type: LikeEntityType, _ id: String, _ liked: Bool) async -> Bool {
    guard let api else { return false }
    let key = "\(type.rawValue):\(id)"
    let before = likeChanges[key]
    if type == .track { tracks?.setLiked(id, liked) } else { likeChanges[key] = liked }
    do {
      if liked { _ = try await api.call(.like(type, id)) } else { _ = try await api.call(.unlike(type, id)) }
      await cache?.invalidate(prefixes: ["/me/likes/\(type.rawValue)", "/library/", "/home"] + cachePrefixes(forEntity: type.rawValue, id: id))
      if liked { Haptics.success() }
      if type == .track, downloads.isDownloaded(.liked, likedSongsId) { Task { await downloads.sync(force: true) } }
      return true
    } catch {
      if type == .track { tracks?.setLiked(id, !liked) } else { likeChanges[key] = before }
      notice = Notice(error.asAPIError.userMessage, kind: .error)
      Haptics.failure()
      return false
    }
  }

  @discardableResult
  func setPinned(_ kind: LibraryPinKind, _ id: String, _ pinned: Bool) async -> Bool {
    guard let api else { return false }
    do {
      _ = try await api.call(pinned ? .pin(kind, id) : .unpin(kind, id))
      pinBook?.set(MenuBuilder.pinKey(kind, id), pinned: pinned)
      await cache?.invalidate(prefixes: ["/library/items"])
      return true
    } catch {
      notice = Notice(error.asAPIError.userMessage, kind: .error)
      Haptics.failure()
      return false
    }
  }

  /// Blocks or unblocks a song: blocked, it grays everywhere and the session skips it.
  @discardableResult
  func setBlocked(_ track: TrackSummary, _ blocked: Bool) async -> Bool {
    guard let api else { return false }
    do {
      _ = try await api.call(blocked ? .blockTrack(track.id) : .unblockTrack(track.id))
      tracks?.refreshInvalidated([[.string("track"), .string(track.id)]])
      await cache?.invalidate(prefixes: ["/library/", "/home", "/me/likes/track"] + cachePrefixes(forEntity: "track", id: track.id))
      return true
    } catch {
      notice = Notice(error.asAPIError.userMessage, kind: .error)
      Haptics.failure()
      return false
    }
  }

  /// Makes a playlist and adds the songs to it.
  @discardableResult
  func createPlaylist(named name: String, adding tracks: [TrackSummary]) async -> Bool {
    guard let api else { return false }
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return false }
    do {
      let playlist = try await api.call(.createPlaylist(name: trimmed))
      await cache?.invalidate(prefixes: ["/playlists", "/library/items"])
      return tracks.isEmpty ? true : await addToPlaylist(playlist.id, tracks)
    } catch {
      notice = Notice(error.asAPIError.userMessage, kind: .error)
      Haptics.failure()
      return false
    }
  }

  /// A screen's data once: the cached answer when there is one (offline too), else the server's.
  func fetch<T>(_ endpoint: Endpoint<T>) async -> T? {
    do {
      for try await cached in load(endpoint) { return cached.value }
    } catch {
      notice = Notice(error.asAPIError.userMessage, kind: .error)
    }
    return nil
  }

  /// Adds songs to a playlist the user may edit.
  @discardableResult
  func addToPlaylist(_ playlistId: String, _ tracks: [TrackSummary]) async -> Bool {
    guard let api else { return false }
    do {
      let playlist = try await api.call(.addToPlaylist(playlistId, tracks: tracks.map { ($0.id, $0.album?.id) }, skipDuplicates: true))
      await cache?.invalidate(prefixes: ["/playlists", "/library/items"])
      notice = Notice("Added to \(playlist.summary.name)", kind: .success)
      Haptics.success()
      if downloads.isDownloaded(.playlist, playlistId) { Task { await downloads.sync(force: true) } }
      return true
    } catch {
      notice = Notice(error.asAPIError.userMessage, kind: .error)
      Haptics.failure()
      return false
    }
  }

  /// The playlists a song can be added to: the user's own and those they collaborate on.
  func editablePlaylists() async -> [PlaylistSummary] {
    guard let cache, let userId = account?.userId else { return [] }
    let page = try? await cache.fetch(.playlists(limit: 200))
    return (page?.items ?? []).filter { $0.canAdd(userId: userId) }
  }

  enum RadioSeed: Equatable {
    case track(String)
    case artist(String)
    case preset(RadioPreset)
  }

  /// Starts a radio station and plays it.
  func startRadio(_ seed: RadioSeed) async {
    guard let api else { return }
    do {
      let endpoint: Endpoint<RadioResponse> = switch seed {
      case .track(let id): .radio(track: id)
      case .artist(let id): .radio(artist: id)
      case .preset(let preset): .radio(preset: preset)
      }
      let radio = try await api.call(endpoint)
      guard !radio.tracks.isEmpty else {
        notice = Notice("There’s nothing to play for this station yet.", kind: .info)
        return
      }
      if session?.dispatch(.playTracks(tracks: radio.tracks, startIndex: 0, seed: randomSeed(), context: radio.context, startedFrom: .collection, playHere: shouldPlayHere)) != nil {
        Haptics.start()
        if settings.autoOpenNowPlaying { route = .nowPlaying }
      }
    } catch {
      notice = Notice(error.asAPIError.userMessage, kind: .error)
      Haptics.failure()
    }
  }

  /// A public link to a song, album or playlist, for the share sheet.
  func shareLink(_ kind: ShareKind, _ id: String, albumId: String? = nil) async -> URL? {
    guard let api, let account else { return nil }
    do {
      return try await api.call(.share(CreateShareRequest(kind: kind, id: id, albumId: albumId))).link(base: account.serverURL)
    } catch {
      notice = Notice(error.asAPIError.userMessage, kind: .error)
      return nil
    }
  }

  // MARK: Downloads

  /// `announce: false` where the page shows the download's progress itself (an album's header).
  func download(_ kind: DownloadKind, _ id: String, title: String? = nil, announce: Bool = true) async {
    do {
      try await downloads.add(kind, id, title: title)
      if announce, !downloads.showsProgressOnItsPage(kind, id) { notice = Notice("Downloading", kind: .success) }
    } catch let wontFit as DownloadWontFit {
      // Short enough to sit beside its button on the larger watches; the free space is the
      // quieter second line, and VoiceOver hears the whole of it.
      let needed = formatBytes(wontFit.needed)
      let free = formatBytes(max(0, wontFit.free))
      notice = Notice(
        "Needs \(needed)", kind: .error, symbol: "externaldrive.badge.exclamationmark",
        action: Notice.Action(title: "Free up space") { [weak self] in self?.route = .downloads },
        detail: "\(free) free", spoken: "Not enough room on this watch. The download needs \(needed); \(free) is free."
      )
      Haptics.failure()
    } catch {
      guard error.asAPIError != .cancelled else { return }
      notice = Notice(error.asAPIError.userMessage, kind: .error)
      Haptics.failure()
    }
  }

  func removeDownload(_ kind: DownloadKind, _ id: String) {
    downloads.remove(kind, id)
    session?.forgetPlayback()
  }

  // MARK: Data

  /// A screen's data: the cached answer at once, then the server's (see `ResponseCache.load`).
  func load<T>(_ endpoint: Endpoint<T>, maxAge: TimeInterval = 60, refresh: Bool = false) -> AsyncThrowingStream<Cached<T>, Error> {
    guard let cache else {
      return AsyncThrowingStream { $0.finish(throwing: APIError.signedOut) }
    }
    return cache.load(endpoint, maxAge: maxAge, refresh: refresh)
  }

  /// A cover image at `points` wide on this watch's screen.
  func artwork(_ artwork: Artwork?, points: CGFloat) async -> UIImage? {
    guard let account else { return nil }
    let pixels = Int(points * WKInterfaceDevice.current().screenScale)
    return await ArtworkLoader.shared.image(artwork, pixels: pixels, base: account.serverURL)
  }
}

extension AppModel {
  /// A song this account can play (see `grayReason(_:)`).
  func canPlay(_ track: TrackSummary) -> Bool { grayReason(track) == nil }

  /**
   * Why a song is gray, in the words the iPhone and the web use (client-core's
   * `unavailableLabel`), or nil when it plays: a blocked artist first, then the song blocked,
   * an explicit song with explicit content off for this account, and music neither on the
   * server nor fetched for an account that may request it. The server refuses all of these.
   */
  func grayReason(_ track: TrackSummary) -> String? {
    if isArtistBlocked(track.artists) { return "Artist blocked" }
    if track.blocked { return "Song blocked" }
    if track.explicit == true, user?.allowsExplicit == false { return "Explicit content is off" }
    switch track.availability {
    case .server: return nil
    case .onDemand: return user?.isRequester == true ? nil : "Not available"
    case .none: return "Not available"
    }
  }

  /// One of these artists is blocked by this account.
  func isArtistBlocked(_ artists: [ArtistRef]) -> Bool {
    guard let blocked = user?.blockedArtistIds, !blocked.isEmpty else { return false }
    return artists.contains { blocked.contains($0.id) }
  }
}
