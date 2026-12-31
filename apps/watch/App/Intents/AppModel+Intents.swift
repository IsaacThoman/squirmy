import AppIntents
import Foundation
import Observation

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
      let session = try await self.confirmedForIntent()
      if play { try self.resumeForIntent(session) } else { try self.pauseForIntent(session) }
      try await self.settleIntent(session)
    }
  }

  /// Signed in, with a session: else the intent fails with a reason Siri reads out.
  @discardableResult
  func readyForIntent() async throws -> SessionClient {
    let original = session
    let generation = account == nil ? nil : accountGeneration
    try Task.checkCancellation()
    await launch()
    try Task.checkCancellation()
    guard generation == nil || generation == accountGeneration,
          original == nil || original === session else { throw SquirmyIntentError.signedOut }
    guard phase == .ready, let session else { throw SquirmyIntentError.signedOut }
    return session
  }

  /// Waits (up to 4 s) for the server's word on what plays, so a session restored from disk
  /// does not decide what Pause or Resume does (see `playingNow`).
  func confirmedForIntent() async throws -> SessionClient {
    let session = try await readyForIntent()
    if !sessionConfirmed, !isOffline {
      let ready = Observations { self.session !== session || self.sessionConfirmed || self.isOffline }
      await waitUntil(for: .seconds(4), observing: ready) { $0 }
    }
    try validateIntentSession(session)
    return session
  }

  func validateIntentSession(_ session: SessionClient) throws {
    try Task.checkCancellation()
    guard self.session === session else { throw SquirmyIntentError.signedOut }
  }

  /// Gives the server up to 8 s to acknowledge the commands just sent, and flushes widget state before returning.
  func settleIntent(_ session: SessionClient) async throws {
    try validateIntentSession(session)
    if session.hasPendingCommands, !isOffline {
      let settled = Observations { self.session !== session || !session.hasPendingCommands || self.isOffline }
      await waitUntil(for: .seconds(8), observing: settled) { $0 }
      try validateIntentSession(session)
    }
    await flushNowPlaying()
  }

  func pauseForIntent(_ session: SessionClient) throws {
    try validateIntentSession(session)
    if playingNow { session.dispatch(.pause) }
  }

  func resumeForIntent(_ session: SessionClient) throws {
    try validateIntentSession(session)
    guard snapshot.session.current != nil else { throw SquirmyIntentError.nothingPlaying }
    guard !playingNow else { return }
    let active = snapshot.session.activeDeviceId
    let activeUnavailable = active == nil || isOffline || (active != deviceId && !snapshot.devices.contains { $0.id == active })
    session.dispatch(.play(playHere: shouldPlayHere && activeUnavailable))
  }

  /// A page from the cache when fresh enough (and offline), else from the server; errors become Siri's words.
  func intentFetch<T>(_ endpoint: Endpoint<T>, maxAge: TimeInterval = 300) async throws -> T {
    let generation = accountGeneration
    var fallback: T?
    do {
      for try await cached in load(endpoint, maxAge: maxAge) {
        try Task.checkCancellation()
        guard generation == accountGeneration else { throw SquirmyIntentError.signedOut }
        if cached.isFresh || isOffline || (cached.savedAt != .distantPast && Date().timeIntervalSince(cached.savedAt) <= maxAge) {
          return cached.value
        }
        fallback = cached.value
      }
    } catch {
      try Task.checkCancellation()
      guard generation == accountGeneration else { throw SquirmyIntentError.signedOut }
      if let fallback { return fallback }
      let apiError = error.asAPIError
      if apiError == .cancelled { throw CancellationError() }
      if apiError.isUnauthorized { throw SquirmyIntentError.signedOut }
      throw apiError.status == 404 ? SquirmyIntentError.notFound : SquirmyIntentError.server(apiError.userMessage)
    }
    try Task.checkCancellation()
    guard generation == accountGeneration else { throw SquirmyIntentError.signedOut }
    if let fallback { return fallback }
    throw SquirmyIntentError.notFound
  }

  /// Up to 500 liked songs for Siri/Shortcuts, matching the app's paged selection and offline downloads.
  func likedSongsForIntent(on session: SessionClient) async throws -> [TrackSummary] {
    try validateIntentSession(session)
    let generation = accountGeneration
    do {
      let songs = try await loadLikedSongsForPlayback { [weak self] collected in
        guard let self, self.accountGeneration == generation, self.session === session else { return false }
        return collected.contains(where: self.canPlay)
      }
      try validateIntentSession(session)
      guard generation == accountGeneration else { throw SquirmyIntentError.signedOut }
      return songs
    } catch let error as SquirmyIntentError {
      throw error
    } catch {
      try Task.checkCancellation()
      guard generation == accountGeneration, self.session === session else { throw SquirmyIntentError.signedOut }
      let apiError = error.asAPIError
      if apiError == .cancelled { throw CancellationError() }
      if apiError.isUnauthorized { throw SquirmyIntentError.signedOut }
      throw apiError.status == 404 ? SquirmyIntentError.notFound : SquirmyIntentError.server(apiError.userMessage)
    }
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
     * `liked`, `shuffle`, `pause`, `resume`, `next`, `heart`, or `play:<entity id>`
     * (`play:album:<id>`). Why it failed, if it did, shows as a toast.
     */
    func runTestIntent(_ spec: String) async {
      for _ in 0..<150 where phase != .ready || connection != .online {
        try? await Task.sleep(for: .milliseconds(200))
      }
      do {
        switch spec {
        case "liked": _ = try await PlayLikedSongsIntent().perform()
        case "shuffle": _ = try await ShuffleLibraryIntent().perform()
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
