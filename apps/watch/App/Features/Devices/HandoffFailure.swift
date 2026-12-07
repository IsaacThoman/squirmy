import Foundation

/**
 * What a failed move of playback says, in one place for the output page (under its Try again)
 * and Now Playing's lost device (a toast). Short enough for a toast's two lines on 40 mm, and
 * specific: it names the device and what to do. `reason` is the session's error code
 * (`SessionMoveResult.failed`).
 */
func handoffFailureMessage(_ reason: String, device name: String) -> String {
  switch reason {
  case "phone_unreachable": "Open Squirmy on your iPhone and try again."
  case "device_unavailable", "receiver_disconnected": "\(name) is unavailable. Open Squirmy there."
  case "receiver_unsupported": "Update Squirmy on \(name)."
  case "receiver_failed": "\(name) couldn’t start playback."
  case "receiver_timeout", "timeout": "\(name) took too long to answer."
  case "offline", "disconnected": "Connect to your server and try again."
  case "track_not_ready": "Wait for the song to load and try again."
  case "handoff_busy": "Another transfer is in progress."
  case "already_selected": "\(name) is already playing."
  case "output_changed": "Playback changed meanwhile. Try again."
  case "server_stopped": "Your server restarted. Try again."
  default: "Couldn’t play on \(name)."
  }
}
