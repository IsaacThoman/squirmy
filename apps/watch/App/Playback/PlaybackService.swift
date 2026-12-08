import AVFoundation
import Foundation
import MediaPlayer
import UIKit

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

  private var sessionActive = false
  private var activating: Task<Bool, Never>?
  private var deactivating: Task<Void, Never>?
  private var activationGeneration = 0
  private var pausedByInterruption = false
  private var shownArtworkId: String?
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
    configureSession()
    observeSystem()
    configureRemoteCommands()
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
      if case .status(let status) = event, status.state == .idle { self.deactivate() }
      self.updateNowPlaying()
    })
    updateNowPlaying()
  }

  func detach() {
    for item in cancellables { item.cancel() }
    cancellables = []
    client = nil
    tracks = nil
    engine.stop()
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    deactivate()
  }

  // MARK: Audio session

  private func configureSession() {
    // Long-form audio routes to headphones (or the speaker where the watch allows it), as Music does.
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, policy: .longFormAudio)
  }

  /// Activates the session before sound starts. On a watch this may show the route picker.
  func activate() async -> Bool {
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
    let pendingActivation = activating
    activating = nil
    deactivating = Task {
      _ = await pendingActivation?.value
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
      MainActor.assumeIsolated {
        guard let self else { return }
        // Every player object is gone: set the session up again and load the current song afresh.
        self.sessionActive = false
        self.configureSession()
        self.engine.stop()
        self.client?.forgetPlayback()
        if self.client?.snapshot.isActiveDevice == true, self.client?.snapshot.session.playing == true { self.client?.dispatch(.seek(positionMs: self.client?.positionMs() ?? 0)) }
      }
    })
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
    // Headphones gone: pause, as every player does, rather than play from somewhere else.
    guard reason == .oldDeviceUnavailable, let client, client.snapshot.isActiveDevice, client.snapshot.session.playing else { return }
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

  /// The system's Now Playing, while this watch plays. Other devices' playback shows in the app only.
  func updateNowPlaying() {
    let center = MPNowPlayingInfoCenter.default()
    guard let client, client.snapshot.isActiveDevice, let current = client.snapshot.session.current else {
      if center.nowPlayingInfo != nil { center.nowPlayingInfo = nil }
      shownArtworkId = nil
      return
    }
    let summary = tracks?.summary(of: current)
    let snapshot = client.snapshot
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: summary?.title ?? "",
      MPMediaItemPropertyArtist: summary?.artistCredit ?? "",
      MPMediaItemPropertyPlaybackDuration: Double(summary?.durationMs ?? current.durationMs) / 1000,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: client.positionMs() / 1000,
      MPNowPlayingInfoPropertyPlaybackRate: snapshot.session.playing ? snapshot.session.rate : 0,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
    ]
    if let album = summary?.album?.title { info[MPMediaItemPropertyAlbumTitle] = album }
    // Keep the cover already shown while the new one loads.
    if let artwork = center.nowPlayingInfo?[MPMediaItemPropertyArtwork], shownArtworkId == summary?.album?.artwork?.id { info[MPMediaItemPropertyArtwork] = artwork }
    center.nowPlayingInfo = info
    MPRemoteCommandCenter.shared().likeCommand.isActive = summary?.liked ?? false
    loadArtwork(summary)
  }

  private func loadArtwork(_ summary: TrackSummary?) {
    let artwork = summary?.album?.artwork
    guard let artwork, artwork.id != shownArtworkId, let baseURL else { return }
    shownArtworkId = artwork.id
    Task { [weak self] in
      guard let image = await ArtworkLoader.shared.image(artwork, pixels: 300, base: baseURL) else { return }
      await MainActor.run {
        guard let self, self.shownArtworkId == artwork.id, var info = MPNowPlayingInfoCenter.default().nowPlayingInfo else { return }
        info[MPMediaItemPropertyArtwork] = Self.mediaArtwork(image)
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
      }
    }
  }

  /// MediaPlayer asks for the image on its own queue: a closure made on the main actor would trap there.
  private nonisolated static func mediaArtwork(_ image: UIImage) -> MPMediaItemArtwork {
    MPMediaItemArtwork(boundsSize: image.size) { @Sendable _ in image }
  }
}
