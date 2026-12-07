import Foundation

/**
 * A device that stopped answering while it played (the TV switched off mid-song). Now Playing
 * says "<name> disconnected" in the artist's place and offers Play here and Try again in the
 * transport's. Squirmy Connect decides when that is (`disconnectedOutput`); this is the one
 * place Now Playing reads it from, so the screen does not depend on how Connect tracks it.
 * The DEBUG `SQUIRMY_LOST_OUTPUT=<name>` shows it (as a TV, or `<name>|<kind>`), for screenshots.
 */
struct LostOutput: Equatable {
  var name: String
  /// What it is, for its glyph on the output button while it is gone.
  var kind: DeviceKind
}

extension AppModel {
  /// The device that dropped out while it played, if the wearer has not chosen what to do yet.
  var lostOutput: LostOutput? {
    #if DEBUG
      if let hook = ProcessInfo.processInfo.environment["SQUIRMY_LOST_OUTPUT"], !hook.isEmpty {
        let parts = hook.split(separator: "|", maxSplits: 1).map(String.init)
        return LostOutput(name: parts[0], kind: parts.count > 1 ? DeviceKind(rawValue: parts[1]) ?? .other : .tv)
      }
    #endif
    return disconnectedOutput.map { LostOutput(name: $0.name, kind: $0.kind) }
  }

  /// Plays on this watch from where the lost device was.
  func playHereAfterLosingOutput() async {
    report(await playHereAfterDisconnect(), on: "This Watch")
  }

  /// Asks the lost device to take playback again.
  func retryLostOutput() async {
    guard let name = disconnectedOutput?.name else { return }
    report(await retryDisconnectedOutput(), on: name)
  }

  private func report(_ result: SessionMoveResult, on name: String) {
    switch result {
    case .ok:
      Haptics.success()
    case .failed("cancelled"):
      break
    case .failed(let reason):
      Haptics.failure()
      // Specific and short enough for the toast's two lines, so it needs no short form.
      let message = switch reason {
      case "phone_unreachable": "Open Squirmy on your iPhone and try again."
      case "device_unavailable", "receiver_disconnected": "\(name) is still unavailable."
      case "receiver_failed": "\(name) couldn’t start playback."
      case "receiver_timeout", "timeout": "\(name) took too long to get ready."
      case "receiver_unsupported": "Update Squirmy on \(name)."
      case "offline", "disconnected": "Connect to your server and try again."
      case "track_not_ready": "Wait for the song to load and try again."
      default: "Couldn’t play on \(name)."
      }
      notice = Notice(message, kind: .error)
    }
  }
}
