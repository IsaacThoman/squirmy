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
    try await app.readyForIntent()
    try await app.playForIntent(item, shuffle: shuffle)
    MusicMemory.remember([item])
    let destination = app.intentDestination
    await app.settleIntent()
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
    try await app.readyForIntent()
    try await app.playForIntent(.liked, shuffle: shuffle)
    let destination = app.intentDestination
    await app.settleIntent()
    return .result(dialog: "Playing your Liked Songs\(destination).")
  }
}

struct ShuffleLibraryIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Shuffle Library"
  static let description = IntentDescription("Shuffles the songs in your Squirmy library.")

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let app = try IntentHost.model()
    try await app.readyForIntent()
    let songs = try await app.intentFetch(.libraryTracks(limit: 200)).items
    guard app.play(songs, context: PlaybackContext(type: .other, title: "Songs"), shuffle: true) else { throw SquirmyIntentError.nothingToPlay }
    let destination = app.intentDestination
    await app.settleIntent()
    return .result(dialog: "Shuffling your library\(destination).")
  }
}

struct StartRadioIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Start Radio"
  static let description = IntentDescription("Starts a radio of music like the song playing in Squirmy.")

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let app = try IntentHost.model()
    try await app.readyForIntent()
    await app.confirmedForIntent()
    guard let song = app.intentCurrentSong else { throw SquirmyIntentError.nothingPlaying }
    await app.startRadio(.track(song.id))
    await app.settleIntent()
    return .result(dialog: song.title.map { "Starting a radio like \($0)." } ?? "Starting a radio like this song.")
  }
}

struct PauseIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Pause"
  static let description = IntentDescription("Pauses what Squirmy plays, on whichever device is playing.")

  @MainActor
  func perform() async throws -> some IntentResult {
    let app = try IntentHost.model()
    try await app.readyForIntent()
    await app.confirmedForIntent()
    app.pauseForIntent()
    await app.settleIntent()
    return .result()
  }
}

struct ResumeIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Resume"
  static let description = IntentDescription("Resumes what Squirmy played last, where it played.")

  @MainActor
  func perform() async throws -> some IntentResult {
    let app = try IntentHost.model()
    try await app.readyForIntent()
    await app.confirmedForIntent()
    try app.resumeForIntent()
    await app.settleIntent()
    return .result()
  }
}

struct NextTrackIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Next Song"
  static let description = IntentDescription("Skips to the next song in Squirmy.")

  @MainActor
  func perform() async throws -> some IntentResult {
    let app = try IntentHost.model()
    try await app.readyForIntent()
    await app.confirmedForIntent()
    guard app.snapshot.session.current != nil else { throw SquirmyIntentError.nothingPlaying }
    app.session?.dispatch(.next)
    await app.settleIntent()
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
    try await app.readyForIntent()
    await app.confirmedForIntent()
    guard let song = app.intentCurrentSong else { throw SquirmyIntentError.nothingPlaying }
    guard await app.setLiked(.track, song.id, true) else { throw SquirmyIntentError.server("Squirmy couldn’t save it. Try again in a moment.") }
    return .result(dialog: song.title.map { "Saved \($0) to your library." } ?? "Saved to your library.")
  }
}

extension AppModel {
  /// Plays an item Siri named: an album, a playlist, a mix, an artist's top songs (or radio), a song, or Liked Songs.
  func playForIntent(_ item: MusicEntity, shuffle: Bool) async throws {
    guard let kind = item.kind else { throw SquirmyIntentError.notFound }
    let id = item.itemId ?? ""
    let played: Bool
    switch kind {
    case .liked:
      let songs = try await intentFetch(.likedTracks(limit: 200)).items
      guard !songs.isEmpty else { throw SquirmyIntentError.server("You haven’t hearted any songs yet.") }
      played = play(songs, context: .liked, shuffle: shuffle)
    case .album:
      let album = try await intentFetch(.album(id))
      played = play(album.tracks, context: .album(album.summary), shuffle: shuffle)
    case .playlist:
      let playlist = try await intentFetch(.playlist(id))
      played = play(playlist.tracks, context: .playlist(playlist.summary), shuffle: shuffle)
    case .mix:
      let mix = try await intentFetch(.mix(id))
      played = play(mix.tracks, context: .mix(mix.summary), shuffle: shuffle)
    case .artist:
      let artist = try await intentFetch(.artist(id))
      if artist.topTracks.isEmpty && artist.radio {
        await startRadio(.artist(id))
        return
      }
      played = play(artist.topTracks, context: .artist(artist.summary), shuffle: shuffle)
    case .song:
      let song = try await intentFetch(.track(id))
      played = play([song], context: nil)
    }
    if !played { throw SquirmyIntentError.nothingToPlay }
  }
}
