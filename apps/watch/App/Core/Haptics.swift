import WatchKit

/// The app's haptics, by meaning, so every screen taps the wrist the same way for the same thing.
@MainActor
enum Haptics {
  /// A control did what was asked (play, pause, skip).
  static func tap() { WKInterfaceDevice.current().play(.click) }
  /// Something was saved or added (a heart, Add to Queue, a download).
  static func success() { WKInterfaceDevice.current().play(.success) }
  /// Something could not be done.
  static func failure() { WKInterfaceDevice.current().play(.failure) }
  /// Playback started on this watch or moved to it.
  static func start() { WKInterfaceDevice.current().play(.start) }
  /// Playback stopped or moved away.
  static func stop() { WKInterfaceDevice.current().play(.stop) }
  /// The crown reached an end (volume at 0 or 100).
  static func limit() { WKInterfaceDevice.current().play(.directionUp) }
}
