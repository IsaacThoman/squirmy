// swift-tools-version:5.9
// Exercise playback controls and MediaPlayer integration on a simulator without linking Expo.
// xcodebuild test -scheme SquirmyPlaybackControls -destination 'platform=iOS Simulator,name=iPhone 17e'
import PackageDescription

let package = Package(
  name: "SquirmyPlaybackControls",
  platforms: [.iOS("26.0")],
  products: [.library(name: "SquirmyPlaybackControls", targets: ["SquirmyPlaybackControls"])],
  targets: [
    .target(
      name: "SquirmyPlaybackControls", path: "ios",
      exclude: [
        "DarkStageModule.swift", "LyricBreaksModule.swift", "NowPlayingModule.swift",
        "ScrubberTimesModule.swift", "SquirmyNowPlaying.podspec", "SystemVolumeModule.swift",
      ],
      sources: [
        "LyricBreaks.swift", "PlaybackClock.swift", "SliderBarView.swift",
        "LoadingBackgroundTask.swift", "NowPlayingInfo.swift", "RemoteCommands.swift", "VolumeRoute.swift",
      ],
      swiftSettings: [.define("SQUIRMY_GUEST_UI")]
    ),
    .testTarget(name: "SquirmyPlaybackControlsTests", dependencies: ["SquirmyPlaybackControls"], path: "Tests"),
  ]
)
