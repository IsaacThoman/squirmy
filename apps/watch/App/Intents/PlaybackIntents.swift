import AppIntents
import Foundation

/*
 * Siri and Shortcuts on the watch, matching the iPhone app's intents (same titles and phrases)
 * plus hearting the song playing. Each plays where the session plays (this watch when nothing
 * plays elsewhere) and, as an `AudioPlaybackIntent`, may start audio without opening the app.
 */

struct PlayMusicIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Play Music"
  static let description = IntentDescription("Plays an album, artist, playlist or song from Squirmy, on whichever device is playing.")

  @Parameter(title: "Music", requestValueDialog: IntentDialog("What would you like to play?"))
  var item: MusicEntity

  @Parameter(title: "Shuffle", default: false)
  var shuffle: Bool

  init() {}

  init(item: MusicEntity, shuffle: Bool = false) {
    self.item = item
    self.shuffle = shuffle
  }

  static var parameterSummary: some ParameterSummary {
    Summary("Play \(\.$item)") { \.$shuffle }
  }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let app = try IntentHost.model()
    let session = try await app.confirmedForIntent()
    try app.validateIntentSession(session)
    guard let accountKey = app.account?.key else { throw SquirmyIntentError.signedOut }
    try await app.playForIntent(item, shuffle: shuffle, on: session)
    try app.validateIntentSession(session)
    MusicMemory.remember([item], forAccount: accountKey)
    let destination = app.intentDestination
    try await app.settleIntent(session)
    return .result(dialog: "Playing \(item.title)\(destination).")
  }
}

struct PlayLikedSongsIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Play Liked Songs"
  static let description = IntentDescription("Plays the songs you hearted in Squirmy.")

  @Parameter(title: "Shuffle", default: false)
  var shuffle: Bool

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let app = try IntentHost.model()
    let session = try await app.confirmedForIntent()
    try await app.playForIntent(.liked, shuffle: shuffle, on: session)
    let destination = app.intentDestination
    try await app.settleIntent(session)
    return .result(dialog: "Playing your Liked Songs\(destination).")
  }
}

struct ShuffleLibraryIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Shuffle Library"
  static let description = IntentDescription("Shuffles the songs in your Squirmy library.")

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let app = try IntentHost.model()
    let session = try await app.confirmedForIntent()
    let songs = try await app.intentFetch(.libraryTracks(limit: 200)).items
    try app.playTracksForIntent(songs, context: PlaybackContext(type: .other, title: "Songs"), shuffle: true, on: session)
    let destination = app.intentDestination
    try await app.settleIntent(session)
    return .result(dialog: "Shuffling your library\(destination).")
  }
}

struct PauseIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Pause"
  static let description = IntentDescription("Pauses what Squirmy plays, on whichever device is playing.")

  @MainActor
  func perform() async throws -> some IntentResult {
    let app = try IntentHost.model()
    let session = try await app.confirmedForIntent()
    try app.pauseForIntent(session)
    try await app.settleIntent(session)
    return .result()
  }
}

struct ResumeIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Resume"
  static let description = IntentDescription("Resumes what Squirmy played last, where it played.")

  @MainActor
  func perform() async throws -> some IntentResult {
    let app = try IntentHost.model()
    let session = try await app.confirmedForIntent()
    try app.resumeForIntent(session)
    try await app.settleIntent(session)
    return .result()
  }
}

struct NextTrackIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Next Song"
  static let description = IntentDescription("Skips to the next song in Squirmy.")

  @MainActor
  func perform() async throws -> some IntentResult {
    let app = try IntentHost.model()
    let session = try await app.confirmedForIntent()
    try app.validateIntentSession(session)
    guard session.snapshot.session.current != nil else { throw SquirmyIntentError.nothingPlaying }
    session.dispatch(.next)
    try await app.settleIntent(session)
    return .result()
  }
}

/// Hearts the song playing: it goes to Liked Songs and the library, as the heart in Now Playing does.
struct HeartSongIntent: AppIntent {
  static let title: LocalizedStringResource = "Heart This Song"
  static let description = IntentDescription("Saves the song playing in Squirmy to your library and Liked Songs.")

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let app = try IntentHost.model()
    let session = try await app.confirmedForIntent()
    try app.validateIntentSession(session)
    guard let song = app.intentCurrentSong else { throw SquirmyIntentError.nothingPlaying }
    let saved = await app.setLiked(.track, song.id, true, for: session, announce: false)
    try app.validateIntentSession(session)
    guard saved else { throw SquirmyIntentError.server("Squirmy couldn’t save it. Try again in a moment.") }
    return .result(dialog: song.title.map { "Saved \($0) to your library." } ?? "Saved to your library.")
  }
}

extension AppModel {
  /// Plays an item Siri named: an album, a playlist, a mix, an artist's top songs, a song, or Liked Songs.
  func playForIntent(_ item: MusicEntity, shuffle: Bool, on session: SessionClient) async throws {
    try validateIntentSession(session)
    guard let kind = item.kind else { throw SquirmyIntentError.notFound }
    switch kind {
    case .liked:
      let songs = try await likedSongsForIntent(on: session)
      guard !songs.isEmpty else { throw SquirmyIntentError.server("You haven’t hearted any songs yet.") }
      try playTracksForIntent(songs, context: .liked, shuffle: shuffle, on: session)
    case .album:
      guard let id = item.itemId, !id.isEmpty else { throw SquirmyIntentError.notFound }
      let album = try await intentFetch(.album(id))
      try playTracksForIntent(album.tracks, context: .album(album.summary), shuffle: shuffle, on: session)
    case .playlist:
      guard let id = item.itemId, !id.isEmpty else { throw SquirmyIntentError.notFound }
      let playlist = try await intentFetch(.playlist(id))
      try playTracksForIntent(playlist.tracks, context: .playlist(playlist.summary), shuffle: shuffle, on: session)
    case .mix:
      guard let id = item.itemId, !id.isEmpty else { throw SquirmyIntentError.notFound }
      let mix = try await intentFetch(.mix(id))
      try playTracksForIntent(mix.tracks, context: .mix(mix.summary), shuffle: shuffle, on: session)
    case .artist:
      guard let id = item.itemId, !id.isEmpty else { throw SquirmyIntentError.notFound }
      let artist = try await intentFetch(.artist(id))
      try playTracksForIntent(artist.topTracks, context: .artist(artist.summary), shuffle: shuffle, on: session)
    case .song:
      guard let id = item.itemId, !id.isEmpty else { throw SquirmyIntentError.notFound }
      let song = try await intentFetch(.track(id))
      try playTracksForIntent([song], context: nil, shuffle: false, on: session)
    }
  }

  /// Starts playback for a Siri/Shortcuts intent without firing UI-only side effects (toasts,
  /// haptics, or forcing a navigation route change while running headlessly).
  func playTracksForIntent(_ tracks: [TrackSummary], context: PlaybackContext?, shuffle: Bool, on session: SessionClient) throws {
    try validateIntentSession(session)
    if tracks.count == 1, let only = tracks.first, let reason = grayReason(only) {
      throw SquirmyIntentError.server(reason)
    }
    let playable = tracks.filter(canPlay)
    guard !playable.isEmpty else { throw SquirmyIntentError.nothingToPlay }
    self.tracks?.prime(tracks)
    let seeds = playable.prefix(commandTrackLimit).map(QueueSeed.init(track:))
    let sent = session.dispatch(.playTracks(
      tracks: Array(seeds), startIndex: shuffle ? nil : 0, shuffle: shuffle ? true : nil, seed: randomSeed(), context: context,
      startedFrom: tracks.count == 1 ? .song : .collection, playHere: shouldPlayHere
    )) != nil
    guard sent else { throw SquirmyIntentError.nothingToPlay }
  }
}
