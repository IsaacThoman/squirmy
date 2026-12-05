import AppIntents
import Foundation

/**
 * What the App Intents (Siri, Shortcuts, the Smart Stack's play button) need from the app. The
 * system may launch the app just to run one, with no window: every intent first waits for the
 * saved account (`readyForIntent`), and before returning gives the server a moment to take what
 * it sent (`settleIntent`), since the app may be suspended right after.
 */
extension AppModel {
  /// Called once as the model starts: intents find it through `IntentHost`, and the widgets' button through its handler.
  func serveIntents() {
    IntentHost.app = self
    PlayPauseIntent.handler = { [weak self] play in
      guard let self else { return }
      try await self.readyForIntent()
      await self.confirmedForIntent()
      if play { try self.resumeForIntent() } else { self.pauseForIntent() }
      await self.settleIntent()
    }
  }

  /// Signed in, with a session: else the intent fails with a reason Siri reads out.
  @discardableResult
  func readyForIntent() async throws -> SessionClient {
    await launch()
    guard phase == .ready, let session else { throw SquirmyIntentError.signedOut }
    return session
  }

  /// Waits (up to 4 s) for the server's word on what plays, so a session restored from disk
  /// does not decide what Pause or Resume does (see `playingNow`).
  func confirmedForIntent() async {
    for _ in 0..<20 where !sessionConfirmed && network.isOnline {
      try? await Task.sleep(for: .milliseconds(200))
    }
  }

  /// Gives the server up to 8 s to acknowledge the commands just sent.
  func settleIntent() async {
    for _ in 0..<40 {
      guard let session, network.isOnline else { return }
      if session.save().pending.isEmpty { return }
      try? await Task.sleep(for: .milliseconds(200))
    }
  }

  func pauseForIntent() {
    if playingNow { session?.dispatch(.pause) }
  }

  func resumeForIntent() throws {
    guard snapshot.session.current != nil else { throw SquirmyIntentError.nothingPlaying }
    guard !playingNow else { return }
    session?.dispatch(.play(playHere: shouldPlayHere && snapshot.session.activeDeviceId == nil))
  }

  /// A page from the cache when fresh enough (and offline), else from the server; errors become Siri's words.
  func intentFetch<T>(_ endpoint: Endpoint<T>, maxAge: TimeInterval = 300) async throws -> T {
    do {
      for try await cached in load(endpoint, maxAge: maxAge) { return cached.value }
    } catch {
      let apiError = error.asAPIError
      throw apiError.status == 404 ? SquirmyIntentError.notFound : SquirmyIntentError.server(apiError.userMessage)
    }
    throw SquirmyIntentError.notFound
  }

  /// Where a new list plays, for Siri's answer: "on Living Room TV", or nothing for this watch.
  var intentDestination: String {
    guard !shouldPlayHere, let device = remoteDevice else { return "" }
    return " on \(device.name)"
  }

  /// The song playing, with its title when the track store has it.
  var intentCurrentSong: (id: String, title: String?)? {
    guard let current = snapshot.session.current else { return nil }
    return (current.trackId, tracks?.peek(current.trackId, current.albumId)?.title)
  }
}

/**
 * The app's model, for intents. The app creates it as it starts (before the system performs an
 * intent it launched the app for), so an intent finds it here.
 */
@MainActor
enum IntentHost {
  static weak var app: AppModel?

  static func model() throws -> AppModel {
    guard let app else { throw SquirmyIntentError.signedOut }
    return app
  }
}

/// Why an intent could not run, in words Siri can say.
enum SquirmyIntentError: Error, CustomLocalizedStringResourceConvertible {
  case signedOut
  case nothingPlaying
  case nothingToPlay
  case notFound
  case server(String)

  var localizedStringResource: LocalizedStringResource {
    switch self {
    case .signedOut: "Open Squirmy on your watch and sign in first."
    case .nothingPlaying: "Nothing is playing in Squirmy."
    case .nothingToPlay: "There’s nothing to play there yet."
    case .notFound: "Squirmy couldn’t find that."
    case .server(let message): "\(message)"
    }
  }
}

#if DEBUG
  extension AppModel {
    /**
     * `SQUIRMY_INTENT=<name>` runs one intent once signed in, as Siri would, for UI tests:
     * `liked`, `shuffle`, `radio`, `pause`, `resume`, `next`, `heart`, or `play:<entity id>`
     * (`play:album:<id>`). What it says, or why it failed, shows as a toast.
     */
    func runTestIntent(_ spec: String) async {
      for _ in 0..<150 where phase != .ready || connection != .online {
        try? await Task.sleep(for: .milliseconds(200))
      }
      do {
        switch spec {
        case "liked": _ = try await PlayLikedSongsIntent().perform()
        case "shuffle": _ = try await ShuffleLibraryIntent().perform()
        case "radio": _ = try await StartRadioIntent().perform()
        case "pause": _ = try await PauseIntent().perform()
        case "resume": _ = try await ResumeIntent().perform()
        case "next": _ = try await NextTrackIntent().perform()
        case "heart": _ = try await HeartSongIntent().perform()
        case let play where play.hasPrefix("play:"):
          let id = String(play.dropFirst(5))
          let item = try await MusicQuery().entities(for: [id]).first ?? MusicEntity(id: id, title: id, subtitle: nil)
          _ = try await PlayMusicIntent(item: item).perform()
        default: return
        }
        notice = Notice("Intent \(spec) done", kind: .success)
        // Playing opened Now Playing; the screen the test asked for goes back on top.
        if let name = ProcessInfo.processInfo.environment["SQUIRMY_ROUTE"], let wanted = Route(name), wanted != .nowPlaying {
          try? await Task.sleep(for: .milliseconds(600))
          route = wanted
        }
      } catch let error as SquirmyIntentError {
        notice = Notice(String(localized: error.localizedStringResource), kind: .error)
      } catch {
        notice = Notice(error.localizedDescription, kind: .error)
      }
    }
  }
#endif
