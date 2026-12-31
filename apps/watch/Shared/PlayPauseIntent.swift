import AppIntents

/**
 * The widgets' play and pause button. It names the state the widget wants, not a toggle, so a
 * widget showing a stale state never flips playback the wrong way. Being an
 * `AudioPlaybackIntent`, the system runs it in the app (waking it if needed), where
 * `handler` carries it out; the widget extension, which compiles it too, never sets one.
 */
struct PlayPauseIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Play or Pause"
  static let description = IntentDescription("Plays or pauses what Squirmy plays.")
  static let isDiscoverable = false

  @Parameter(title: "Play")
  var play: Bool

  init() {}

  init(play: Bool) {
    self.play = play
  }

  /// Set by the app as it starts: plays (true) or pauses (false) the session.
  @MainActor static var handler: (@MainActor (Bool) async throws -> Void)?

  @MainActor
  func perform() async throws -> some IntentResult {
    guard let handler = Self.handler else { throw PlayPauseIntentError.unavailable }
    try await handler(play)
    return .result()
  }
}

/**
 * The play/pause control's toggle (Control Center, the Smart Stack, the Action button): sets
 * playing to the value the control shows next, carried out in the app like `PlayPauseIntent`.
 */
struct PlayPauseControlIntent: SetValueIntent, AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Play or Pause Squirmy"
  static let description = IntentDescription("Plays or pauses what Squirmy plays.")
  static let isDiscoverable = false

  @Parameter(title: "Playing")
  var value: Bool

  init() {}

  @MainActor
  func perform() async throws -> some IntentResult {
    guard let handler = PlayPauseIntent.handler else { throw PlayPauseIntentError.unavailable }
    try await handler(value)
    return .result()
  }
}

private enum PlayPauseIntentError: Error, CustomLocalizedStringResourceConvertible {
  case unavailable

  var localizedStringResource: LocalizedStringResource {
    "Open Squirmy on your watch first."
  }
}
