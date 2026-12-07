import Foundation

/**
 * What a failed move of playback says, in one place for the output page (under its Try again)
 * and Now Playing's lost device (a toast). Specific: it names the device and what to do.
 * `reason` is the session's error code (`SessionMoveResult.failed`). `short` is the same
 * sentence without the device's name, for a toast on Now Playing, where the line above it
 * already names the device and two lines have no room for the whole; VoiceOver hears `message`.
 */
struct HandoffFailure: Equatable {
  var message: String
  var short: String?

  init(_ reason: String, device name: String) {
    switch reason {
    case "phone_unreachable": message = "Open Squirmy on your iPhone and try again."
    case "device_unavailable", "receiver_disconnected": (message, short) = ("\(name) is unavailable. Open Squirmy there.", "Unavailable. Open Squirmy there.")
    case "receiver_unsupported": (message, short) = ("Update Squirmy on \(name).", "Update Squirmy there.")
    case "receiver_failed": (message, short) = ("\(name) couldn’t start playback.", "Couldn’t start playback.")
    case "receiver_timeout", "timeout": (message, short) = ("\(name) took too long to answer.", "Took too long to answer.")
    case "offline", "disconnected": message = "Connect to your server and try again."
    case "track_not_ready": message = "Wait for the song to load and try again."
    case "handoff_busy": message = "Another transfer is in progress."
    case "already_selected": (message, short) = ("\(name) is already playing.", "Already playing.")
    case "output_changed": message = "Playback changed meanwhile. Try again."
    case "server_stopped": message = "Your server restarted. Try again."
    default: (message, short) = ("Couldn’t play on \(name).", "Couldn’t play there.")
    }
  }
}

/**
 * A device that stopped answering while it played, in the same words everywhere (Now Playing's
 * line, the output page): "Living Room TV disconnected". Where a line has no room for it, the
 * device's name by the red warning glyph, so the wearer still knows which device dropped out
 * (Try again and Play here sit right under it); VoiceOver hears the whole of it.
 */
enum DisconnectedWording {
  static func message(_ name: String) -> String { "\(name) disconnected" }
  static func short(_ name: String) -> String { name }
}
