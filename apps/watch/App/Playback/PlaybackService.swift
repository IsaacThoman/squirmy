import AVFoundation
import Foundation
import MediaPlayer
import Observation
import OSLog
import UIKit

private let playbackLog = Logger(subsystem: "com.isaacthoman.squirmy.watch", category: "Playback")

/**
 * The watch as an audio device: the long-form audio session, the system's Now Playing
 * information and remote commands, and what the system does to playback (interruptions, route
 * changes). It turns those into session commands, so every device sees the watch pause when its
 * headphones disconnect.
 *
 * The engine plays; the session client tells it what. This service only connects both to the system.
 */
@MainActor
final class PlaybackService {
  let engine = AudioEngine()

  private weak var client: SessionClient?
  private weak var tracks: TrackStore?
  private var baseURL: URL?
  /// Hearts the current song (the remote like command).
  var toggleLike: ((TrackSummary) -> Void)?
  /// The watch could not start audio (no headphones picked, or the route was refused).
  var onNoRoute: (() -> Void)?

  private struct NowPlayingPayload {
    var entryId: String
    var trackId: String
    var title: String
    var artist: String
    var album: String?
    var durationMs: Int
    var effectiveRate: Double
    var artworkId: String?
    var hasArtwork: Bool
    var positionMs: Double
    var anchorDate: Date

    func semanticallyMatches(_ other: NowPlayingPayload) -> Bool {
      guard entryId == other.entryId,
            trackId == other.trackId,
            title == other.title,
            artist == other.artist,
            album == other.album,
            durationMs == other.durationMs,
            effectiveRate == other.effectiveRate,
            artworkId == other.artworkId,
            hasArtwork == other.hasArtwork
      else { return false }
      let elapsedMs = effectiveRate > 0 ? max(0, other.anchorDate.timeIntervalSince(anchorDate)) * 1000 * effectiveRate : 0
      let expectedMs = positionMs + elapsedMs
      return abs(expectedMs - other.positionMs) <= 1500
    }
  }

  private var sessionActive = false
  private var audioSessionConfigured = false
  private var observingSystem = false
  private var remoteCommandsConfigured = false
  private var activating: Task<Bool, Never>?
  private var deactivating: Task<Void, Never>?
  private var activationGeneration = 0
  private var pausedByInterruption = false
  private var lastNowPlaying: NowPlayingPayload?
  private var lastLiked: Bool?
  private var loadedArtwork: (id: String, artwork: MPMediaItemArtwork)?
  private var artworkTask: (id: String, task: Task<Void, Never>)?
  private var summaryObservation: (ref: TrackRef, task: Task<Void, Never>)? {
    didSet { oldValue?.task.cancel() }
  }
  private var cancellables: [Cancellable] = []
  private var tokens: [NSObjectProtocol] = []

  init() {
    engine.prepareToPlay = { [weak self] in await self?.activate() ?? false }
    engine.onActivationFailed = { [weak self] in
      guard let self else { return }
      // The session goes on paused rather than playing silently.
      if self.client?.snapshot.isActiveDevice == true { self.client?.dispatch(.pause) }
      self.onNoRoute?()
    }
  }

  isolated deinit {
    summaryObservation?.task.cancel()
    artworkTask?.task.cancel()
    let center = NotificationCenter.default
    for token in tokens { center.removeObserver(token) }
    tokens.removeAll()
  }

  /// Follows a signed-in account's session client.
  func attach(client: SessionClient, tracks: TrackStore, baseURL: URL) {
    detach()
    self.client = client
    self.tracks = tracks
    self.baseURL = baseURL
    cancellables.append(client.subscribe { [weak self] _ in self?.updateNowPlaying() })
    cancellables.append(engine.subscribe { [weak self] event in
      guard let self else { return }
      if case .status(let status) = event {
        if status.state == .idle { self.deactivate() } else { self.ensureAudioSessionConfigured() }
      }
      self.updateNowPlaying()
    })
    updateNowPlaying()
  }

  func detach() {
    for item in cancellables { item.cancel() }
    cancellables = []
    summaryObservation = nil
    artworkTask?.task.cancel()
    artworkTask = nil
    loadedArtwork = nil
    client = nil
    tracks = nil
    baseURL = nil
    engine.stop()
    if lastNowPlaying != nil {
      MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
      lastNowPlaying = nil
    }
    lastLiked = nil
    deactivate()
  }

  // MARK: Audio session

  private func ensureAudioSessionConfigured() {
    if !observingSystem {
      observingSystem = true
      observeSystem()
    }
    guard !audioSessionConfigured else { return }
    if configureSession() { audioSessionConfigured = true }
  }

  private func ensureRemoteCommandsConfigured() {
    guard !remoteCommandsConfigured else { return }
    remoteCommandsConfigured = true
    configureRemoteCommands()
  }

  @discardableResult
  private func configureSession() -> Bool {
    // Long-form audio routes to headphones (or the speaker where the watch allows it), as Music does.
    do {
      try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, policy: .longFormAudio)
      return true
    } catch {
      playbackLog.error("AVAudioSession setCategory failed: \(error.localizedDescription, privacy: .public)")
      return false
    }
  }

  /// Presents watchOS's long-form audio route picker (even if currently active on built-in speaker),
  /// and deactivates again when nothing is playing so an idle session is not leaked.
  func chooseRoute() async -> Bool {
    ensureAudioSessionConfigured()
    ensureRemoteCommandsConfigured()
    let previous = deactivating
    await previous?.value
    let active: Bool
    do {
      active = try await AVAudioSession.sharedInstance().activate(options: [])
    } catch {
      playbackLog.error("AVAudioSession route picker activation failed: \(error.localizedDescription, privacy: .public)")
      active = false
    }
    sessionActive = active
    if active && engine.status.state == .idle {
      deactivate()
    }
    return active
  }

  /// Activates the session before sound starts. On a watch this may show the route picker.
  func activate() async -> Bool {
    ensureAudioSessionConfigured()
    ensureRemoteCommandsConfigured()
    if sessionActive { return true }
    if let activating { return await activating.value }
    let generation = activationGeneration
    let previous = deactivating
    let task = Task { @MainActor [weak self] in
      await previous?.value
      guard let self, self.activationGeneration == generation else { return false }
      let active = (try? await AVAudioSession.sharedInstance().activate(options: [])) ?? false
      guard self.activationGeneration == generation else { return false }
      self.sessionActive = active
      self.activating = nil
      return active
    }
    activating = task
    return await task.value
  }

  private func deactivate() {
    guard sessionActive || activating != nil else { return }
    sessionActive = false
    activationGeneration += 1
    let generation = activationGeneration
    let pendingActivation = activating
    activating = nil
    deactivating = Task { [weak self] in
      _ = await pendingActivation?.value
      guard self?.activationGeneration == generation else { return }
      if #available(watchOS 27.0, *) {
        _ = try? await AVAudioSession.sharedInstance().deactivate(options: [.notifyOthersOnDeactivation])
      } else {
        // Older watchOS releases only expose the blocking deactivation API.
        await Task.detached(priority: .userInitiated) {
          try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
        }.value
      }
    }
  }

  private func observeSystem() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    tokens.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
      let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:))
      let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init(rawValue:)) ?? []
      MainActor.assumeIsolated { self?.interrupted(type, resume: options.contains(.shouldResume)) }
    })
    tokens.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] note in
      let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
      MainActor.assumeIsolated { self?.routeChanged(reason) }
    })
    tokens.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.handleMediaServicesReset() }
    })
  }

  private func handleMediaServicesReset() {
    // Every audio object is orphaned after a media services reset: reconfigure the session,
    // pause if this watch was actively playing (preserving session position without dispatching a
    // seek that could unexpectedly restart playback), rebuild the player, and let the user resume.
    sessionActive = false
    activationGeneration += 1
    // Keep deactivating so activate() waits for any call already inside AVAudioSession.
    activating = nil
    pausedByInterruption = false
    audioSessionConfigured = configureSession()
    if client?.snapshot.isActiveDevice == true, client?.snapshot.session.playing == true {
      client?.dispatch(.pause)
    }
    engine.resetPlayer()
    client?.forgetPlayback()
    updateNowPlaying()
  }

  private func interrupted(_ type: AVAudioSession.InterruptionType?, resume: Bool) {
    guard let client, client.snapshot.isActiveDevice else { return }
    switch type {
    case .began:
      sessionActive = false
      if client.snapshot.session.playing {
        pausedByInterruption = true
        client.dispatch(.pause)
      }
    case .ended:
      if pausedByInterruption && resume { client.dispatch(.play()) }
      pausedByInterruption = false
    default: break
    }
  }

  private func routeChanged(_ reason: AVAudioSession.RouteChangeReason?) {
    guard reason == .oldDeviceUnavailable else { return }
    // Headphones disconnected: mark session inactive so the next play presents watchOS's route picker.
    sessionActive = false
    guard let client, client.snapshot.isActiveDevice, client.snapshot.session.playing else { return }
    client.dispatch(.pause)
  }

  // MARK: Now Playing

  private func configureRemoteCommands() {
    let center = MPRemoteCommandCenter.shared()
    handle(center.playCommand) { service, _ in service.command(.play()) }
    handle(center.pauseCommand) { service, _ in service.command(.pause) }
    handle(center.togglePlayPauseCommand) { service, _ in
      guard let client = service.client else { return .commandFailed }
      return service.command(client.snapshot.session.playing ? .pause : .play())
    }
    handle(center.nextTrackCommand) { service, _ in service.command(.next) }
    handle(center.previousTrackCommand) { service, _ in service.command(.previous()) }
    handle(center.changePlaybackPositionCommand) { service, positionTime in
      guard let positionTime else { return .commandFailed }
      return service.command(.seek(positionMs: positionTime * 1000))
    }
    center.likeCommand.localizedTitle = "Favorite"
    handle(center.likeCommand) { service, _ in
      guard let summary = service.currentSummary() else { return .noActionableNowPlayingItem }
      service.toggleLike?(summary)
      return .success
    }
    center.skipForwardCommand.isEnabled = false
    center.skipBackwardCommand.isEnabled = false
  }

  /**
   * Adds a handler that runs on the main actor. The system calls handlers on the main thread; were
   * one to come from elsewhere, it is answered at once and run on the main actor after, rather than
   * trapping on the actor check. `positionTime` is a change-position event's target, in seconds.
   */
  private func handle(_ command: MPRemoteCommand, _ action: @escaping @MainActor (PlaybackService, Double?) -> MPRemoteCommandHandlerStatus) {
    command.addTarget { @Sendable [weak self] event in
      let positionTime = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime
      guard Thread.isMainThread else {
        Task { @MainActor [weak self] in if let self { _ = action(self, positionTime) } }
        return .success
      }
      return MainActor.assumeIsolated {
        guard let self else { return .commandFailed }
        return action(self, positionTime)
      }
    }
  }

  private func command(_ command: SessionCommand) -> MPRemoteCommandHandlerStatus {
    guard let client else { return .commandFailed }
    guard client.snapshot.session.current != nil else { return .noActionableNowPlayingItem }
    return client.dispatch(command) == nil ? .commandFailed : .success
  }

  private func currentSummary() -> TrackSummary? {
    guard let current = client?.snapshot.session.current else { return nil }
    return tracks?.summary(of: current)
  }

  private func observedSummary(of entry: QueueEntry) -> TrackSummary? {
    guard let tracks else { return nil }
    let summary = tracks.summary(of: entry)
    let ref = TrackRef(trackId: entry.trackId, albumId: entry.albumId)
    guard summaryObservation?.ref != ref else { return summary }
    let changes = Observations { tracks.summary(ref.trackId, ref.albumId) }
    let task = Task { [weak self] in
      var previous = summary
      for await value in changes {
        guard !Task.isCancelled else { return }
        if value != previous {
          previous = value
          self?.updateNowPlaying()
        }
      }
    }
    summaryObservation = (ref, task)
    return summary
  }

  /// The system's Now Playing, while this watch plays. Other devices' playback shows in the app only.
  func updateNowPlaying() {
    guard let client, client.snapshot.isActiveDevice, let current = client.snapshot.session.current else {
      summaryObservation = nil
      artworkTask?.task.cancel()
      artworkTask = nil
      loadedArtwork = nil
      if lastNowPlaying != nil {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        lastNowPlaying = nil
      }
      lastLiked = nil
      return
    }
    ensureRemoteCommandsConfigured()
    let summary = observedSummary(of: current)
    let liked = summary?.liked ?? false
    if lastLiked != liked {
      lastLiked = liked
      MPRemoteCommandCenter.shared().likeCommand.isActive = liked
    }
    let artwork = summary?.album?.artwork
    if artwork?.id == loadedArtwork?.id {
      if artworkTask != nil {
        artworkTask?.task.cancel()
        artworkTask = nil
      }
    } else if let artwork {
      loadArtwork(artwork)
    } else {
      artworkTask?.task.cancel()
      artworkTask = nil
      loadedArtwork = nil
    }
    let snapshot = client.snapshot
    let enginePlaying = engine.status.entryId == current.id && engine.status.state == .playing
    let effectiveRate = (snapshot.session.playing && !snapshot.session.stalled && enginePlaying) ? snapshot.session.rate : 0
    let mediaArtwork = artwork.flatMap { loadedArtwork?.id == $0.id ? loadedArtwork?.artwork : nil }
    let payload = NowPlayingPayload(
      entryId: current.id,
      trackId: current.trackId,
      title: summary?.title ?? "",
      artist: summary?.artistCredit ?? "",
      album: summary?.album?.title,
      durationMs: summary?.durationMs ?? current.durationMs,
      effectiveRate: effectiveRate,
      artworkId: artwork?.id,
      hasArtwork: mediaArtwork != nil,
      positionMs: client.positionMs(),
      anchorDate: Date()
    )
    if let lastNowPlaying, lastNowPlaying.semanticallyMatches(payload) { return }
    lastNowPlaying = payload
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: payload.title,
      MPMediaItemPropertyArtist: payload.artist,
      MPMediaItemPropertyPlaybackDuration: Double(payload.durationMs) / 1000,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: payload.positionMs / 1000,
      MPNowPlayingInfoPropertyPlaybackRate: payload.effectiveRate,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
    ]
    if let album = payload.album { info[MPMediaItemPropertyAlbumTitle] = album }
    if let mediaArtwork { info[MPMediaItemPropertyArtwork] = mediaArtwork }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }

  private func loadArtwork(_ artwork: Artwork) {
    guard artworkTask?.id != artwork.id, let baseURL else { return }
    artworkTask?.task.cancel()
    let artworkId = artwork.id
    let task = Task { [weak self] in
      let image = await ArtworkLoader.shared.image(artwork, pixels: 300, base: baseURL)
      guard !Task.isCancelled else { return }
      await MainActor.run {
        guard let self, self.artworkTask?.id == artworkId else { return }
        self.artworkTask = nil
        guard let image else { return }
        self.loadedArtwork = (artworkId, Self.mediaArtwork(image))
        self.updateNowPlaying()
      }
    }
    artworkTask = (artworkId, task)
  }

  /// MediaPlayer asks for the image on its own queue: a closure made on the main actor would trap there.
  private nonisolated static func mediaArtwork(_ image: UIImage) -> MPMediaItemArtwork {
    MPMediaItemArtwork(boundsSize: image.size) { @Sendable _ in image }
  }
}
