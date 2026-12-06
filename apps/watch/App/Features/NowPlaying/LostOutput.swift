import Foundation

/**
 * A device that stopped answering while it played (the TV switched off mid-song). Now Playing
 * says "<name> disconnected" in the artist's place and offers Play here and Try again in the
 * transport's. Squirmy Connect decides when that is (`disconnectedOutput`); this is the one
 * place Now Playing reads it from, so the screen does not depend on how Connect tracks it.
 * The DEBUG `SQUIRMY_LOST_OUTPUT=<name>` shows it, for screenshots.
 */
struct LostOutput: Equatable {
  var name: String
}

extension AppModel {
  /// The device that dropped out while it played, if the wearer has not chosen what to do yet.
  /// Connect's `disconnectedOutput`, `playHereAfterDisconnect()` and `retryDisconnectedOutput()`
  /// plug in here and below when they reach this branch; until then only the hook sets it.
  var lostOutput: LostOutput? {
    #if DEBUG
      if let name = ProcessInfo.processInfo.environment["SQUIRMY_LOST_OUTPUT"], !name.isEmpty { return LostOutput(name: name) }
    #endif
    return nil
  }

  /// Plays on this watch from where the lost device was.
  func playHereAfterLosingOutput() async {}

  /// Asks the lost device to take playback again.
  func retryLostOutput() async {}
}
