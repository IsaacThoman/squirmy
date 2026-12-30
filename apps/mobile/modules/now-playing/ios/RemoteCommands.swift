import Foundation
import MediaPlayer

struct Favorite {
  var available = false
  var active = false
  var label = ""
}

/** The command center is shared by CarPlay, the lock screen and headsets. Install one target per command. */
final class RemoteCommands {
  private let send: (String, [String: Any]) -> Void
  private var targets: [(command: MPRemoteCommand, target: Any)] = []
  private var carPlayConnected = false
  private var showingItem = false
  private var favorite = Favorite()

  // Expo changes listeners synchronously on the JS thread. MediaPlayer can invoke a target
  // while the corresponding main-queue clear or disconnect is still on its way.
  private let lock = NSLock()
  private var listeners = Set<String>()

  init(send: @escaping (String, [String: Any]) -> Void) {
    self.send = send
  }

  func listening(_ event: String, _ enabled: Bool) {
    lock.withLock {
      if enabled { listeners.insert(event) } else { listeners.remove(event) }
    }
  }

  func deliver(_ event: String, _ payload: [String: Any]) -> MPRemoteCommandHandlerStatus {
    guard lock.withLock({ listeners.contains(event) }) else { return .commandFailed }
    send(event, payload)
    return .success
  }

  func setCarPlayConnected(_ connected: Bool) {
    guard carPlayConnected != connected else { return }
    carPlayConnected = connected
    if !showingItem { install() }
  }

  func setShowingItem(_ showing: Bool) {
    guard showingItem != showing else { return }
    showingItem = showing
    if !showing { favorite = Favorite() }
    install()
  }

  private func install() {
    for (command, target) in targets {
      command.removeTarget(target)
      command.isEnabled = false
    }
    targets.removeAll()
    let center = MPRemoteCommandCenter.shared()
    if !showingItem {
      guard carPlayConnected else { return }
      // While idle both commands mean resume. The account listener is installed before
      // CarPlay is enabled and survives replacement of the runtime's transport listener.
      for command in [center.playCommand, center.togglePlayPauseCommand] {
        let target = command.addTarget { [weak self] _ in
          self?.deliver("onIdlePlay", [:]) ?? .commandFailed
        }
        targets.append((command, target))
        command.isEnabled = true
      }
      return
    }
    forward(center.playCommand, as: "play")
    forward(center.pauseCommand, as: "pause")
    #if os(tvOS)
    // The foreground app handles the Siri Remote press.
    center.togglePlayPauseCommand.isEnabled = false
    #else
    forward(center.togglePlayPauseCommand, as: "togglePlayPause")
    #endif
    forward(center.nextTrackCommand, as: "next")
    forward(center.previousTrackCommand, as: "previous")
    forward(center.changePlaybackPositionCommand, as: "seek") { event in
      (event as? MPChangePlaybackPositionCommandEvent).map { ["positionMs": $0.positionTime * 1000] }
    }
    forward(center.changeShuffleModeCommand, as: "shuffle") { event in
      guard let event = event as? MPChangeShuffleModeCommandEvent else { return nil }
      return ["value": event.shuffleType != .off]
    }
    forward(center.changeRepeatModeCommand, as: "repeat") { event in
      guard let event = event as? MPChangeRepeatModeCommandEvent else { return nil }
      switch event.repeatType {
      case .off: return ["value": "off"]
      case .one: return ["value": "one"]
      case .all: return ["value": "all"]
      @unknown default: return nil
      }
    }
    forward(center.likeCommand, as: "favorite")
    setFavorite(favorite)
    center.skipForwardCommand.isEnabled = false
    center.skipBackwardCommand.isEnabled = false
    center.dislikeCommand.isEnabled = false
    center.bookmarkCommand.isEnabled = false
  }

  func setModes(shuffle: Bool, repeatMode: String) {
    let center = MPRemoteCommandCenter.shared()
    center.changeShuffleModeCommand.currentShuffleType = shuffle ? .items : .off
    switch repeatMode {
    case "one": center.changeRepeatModeCommand.currentRepeatType = .one
    case "all": center.changeRepeatModeCommand.currentRepeatType = .all
    default: center.changeRepeatModeCommand.currentRepeatType = .off
    }
  }

  func setFavorite(_ state: Favorite) {
    favorite = state
    let like = MPRemoteCommandCenter.shared().likeCommand
    like.isEnabled = favorite.available && showingItem
    like.isActive = favorite.active
    like.localizedTitle = favorite.label
    like.localizedShortTitle = favorite.label
  }

  private func forward(
    _ command: MPRemoteCommand,
    as name: String,
    details: @escaping (MPRemoteCommandEvent) -> [String: Any]? = { _ in [:] }
  ) {
    let target = command.addTarget { [weak self] event in
      guard let self, var payload = details(event) else { return .commandFailed }
      payload["command"] = name
      return self.deliver("onRemoteCommand", payload)
    }
    targets.append((command, target))
    command.isEnabled = true
  }
}
