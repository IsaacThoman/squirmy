import Foundation

public extension SessionClientSnapshot {
  /// Nothing plays on another device the user can see, so a new list plays on this device.
  func shouldPlayHere(deviceId: String, isOffline: Bool) -> Bool {
    if isOffline { return true }
    guard let active = session.activeDeviceId, active != deviceId else { return true }
    return !devices.contains { $0.id == active } || !session.playing
  }

  /// Whether the active device is absent or unreachable from this client right now.
  func isActiveDeviceUnavailable(deviceId: String, isOffline: Bool) -> Bool {
    guard let active = session.activeDeviceId else { return true }
    return isOffline || (active != deviceId && !devices.contains { $0.id == active })
  }

  /// Whether a deliberate queue jump should claim playback on this device.
  func shouldPlayQueueEntryHere(deviceId: String, isOffline: Bool) -> Bool {
    guard connection != .online else { return false }
    return isActiveDeviceUnavailable(deviceId: deviceId, isOffline: isOffline)
  }
}

public extension SessionClient {
  /**
   * Resumes playback, taking over locally when the session is offline or its active device is
   * unavailable. Online, a live paused remote resumes where it is, and an away playing remote
   * uses `.play(playHere: false)` so the server verifies it is still away instead of hijacking
   * a device that just returned.
   */
  @discardableResult
  func resumePlayback(isOffline: Bool) -> String? {
    let snapshot = self.snapshot
    let state = snapshot.session
    let shouldTakeOver = snapshot.shouldPlayHere(deviceId: device.id, isOffline: isOffline)
      && snapshot.isActiveDeviceUnavailable(deviceId: device.id, isOffline: isOffline)
    if shouldTakeOver, let active = state.activeDeviceId, active != device.id, state.playing {
      // The reducer rejects `.play(playHere: true)` while another device is still marked playing,
      // and `isAway` is false while disconnected. Reconnect drops these playback commands
      // if that remote is still live.
      if snapshot.connection != .online, let current = state.current, current.isPlayable {
        if current.durationMs > 0 && positionAt(state, serverNow()) >= Double(current.durationMs) {
          // Reanchor at the end so Play restarts this song. A queued seek to zero would
          // also rewind a different song the server advanced to while we were offline.
          dispatch(.pause)
          return dispatch(.play(playHere: true))
        }
        return dispatch(.transfer(deviceId: device.id, play: true))
      }
      return dispatch(.play(playHere: false))
    }
    return dispatch(.play(playHere: shouldTakeOver))
  }
}
