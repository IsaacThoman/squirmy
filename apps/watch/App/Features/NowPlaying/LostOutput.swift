import Foundation

/**
 * A device that stopped answering while it played (the TV switched off mid-song). Now Playing
 * says "Reconnecting…" in the artist's place while the server waits for it (about 20 seconds),
 * then "<name> disconnected" (`DisconnectedWording`) and offers Play here and Try again in the transport's. Squirmy Connect decides when that is (`disconnectedOutput`); this is the one
 * place Now Playing reads it from, so the screen does not depend on how Connect tracks it.
 * The DEBUG `SQUIRMY_LOST_OUTPUT=<name>` shows it (as a TV, or `<name>|<kind>`, and
 * `<name>|<kind>|reconnecting` for the grace period), for screenshots.
 */
struct LostOutput: Equatable {
  var name: String
  /// What it is, for its glyph on the output button while it is gone.
  var kind: DeviceKind
  /// The server still waits for it to come back: "Reconnecting…", and the choices only after.
  var reconnecting = false
}

extension AppModel {
  /// The device that dropped out while it played, if the wearer has not chosen what to do yet.
  var lostOutput: LostOutput? {
    #if DEBUG
      if let hook = ProcessInfo.processInfo.environment["SQUIRMY_LOST_OUTPUT"], !hook.isEmpty {
        let parts = hook.split(separator: "|").map(String.init)
        if let name = parts.first, !name.isEmpty {
          return LostOutput(name: name, kind: parts.count > 1 ? DeviceKind(rawValue: parts[1]) ?? .other : .tv, reconnecting: parts.count > 2 && parts[2] == "reconnecting")
        }
      }
    #endif
    return disconnectedOutput.map { LostOutput(name: $0.name, kind: $0.kind, reconnecting: $0.reconnecting) }
  }

  /// Plays on this watch from where the lost device was.
  func playHereAfterLosingOutput() async {
    report(await playHereAfterDisconnect(), on: DeviceIdentity.localName)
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
      // The output page's words; where the toast's two lines have no room, without the device's
      // name, which the line above it says. VoiceOver hears the whole.
      let failure = HandoffFailure(reason, device: name)
      notice = Notice(failure.message, kind: .error, short: failure.short, spoken: failure.message)
    }
  }
}
