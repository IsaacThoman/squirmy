/// Playback and visible visualizers share one system idle timer. Restore the
/// original setting only after the last reason to stay awake goes away.
struct PlaybackIdleTimer {
  var active = false
  var playing = false
  var visualizers = 0
  private var previous: Bool?

  /// Returns nil when UIKit needs no change.
  mutating func update(currentlyDisabled: Bool) -> Bool? {
    if active && (playing || visualizers > 0) {
      if previous == nil { previous = currentlyDisabled }
      return currentlyDisabled ? nil : true
    }
    guard let previous else { return nil }
    self.previous = nil
    return currentlyDisabled == previous ? nil : previous
  }
}
