import AppIntents

/// The phrases Siri knows on the watch: the iPhone app's, plus hearting the song playing.
struct SquirmyShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: PlayMusicIntent(),
      phrases: [
        "Play \(\.$item) in \(.applicationName)",
        "Play \(\.$item) on \(.applicationName)",
        "Play music in \(.applicationName)",
        "Play music on \(.applicationName)",
      ],
      shortTitle: "Play Music",
      systemImageName: "play.circle"
    )
    AppShortcut(
      intent: PlayLikedSongsIntent(),
      phrases: [
        "Play my liked songs in \(.applicationName)",
        "Play my liked songs on \(.applicationName)",
        "Play Liked Songs in \(.applicationName)",
      ],
      shortTitle: "Liked Songs",
      systemImageName: "heart"
    )
    AppShortcut(
      intent: ShuffleLibraryIntent(),
      phrases: [
        "Shuffle my library in \(.applicationName)",
        "Shuffle my music in \(.applicationName)",
        "Shuffle \(.applicationName)",
      ],
      shortTitle: "Shuffle Library",
      systemImageName: "shuffle"
    )
    AppShortcut(
      intent: StartRadioIntent(),
      phrases: [
        "Start radio in \(.applicationName)",
        "Start a radio from this song in \(.applicationName)",
        "Play more like this in \(.applicationName)",
      ],
      shortTitle: "Start Radio",
      systemImageName: "dot.radiowaves.left.and.right"
    )
    AppShortcut(
      intent: HeartSongIntent(),
      phrases: [
        "Heart this song in \(.applicationName)",
        "Heart this song on \(.applicationName)",
        "Like this song in \(.applicationName)",
        "Save this song in \(.applicationName)",
      ],
      shortTitle: "Heart Song",
      systemImageName: "heart.fill"
    )
    AppShortcut(intent: PauseIntent(), phrases: ["Pause \(.applicationName)"], shortTitle: "Pause", systemImageName: "pause")
    AppShortcut(
      intent: ResumeIntent(),
      phrases: ["Resume \(.applicationName)", "Resume playing in \(.applicationName)"],
      shortTitle: "Resume",
      systemImageName: "play"
    )
    AppShortcut(
      intent: NextTrackIntent(),
      phrases: ["Skip this song in \(.applicationName)", "Next song in \(.applicationName)"],
      shortTitle: "Next Song",
      systemImageName: "forward"
    )
  }

  static let shortcutTileColor: ShortcutTileColor = .purple
}
