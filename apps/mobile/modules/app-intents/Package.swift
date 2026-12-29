// swift-tools-version:5.9
// The request bridge and SiriKit identifiers run without Expo or a simulator.
import PackageDescription

let package = Package(
  name: "SquirmyIntentBridge",
  platforms: [.macOS(.v13), .iOS("26.0")],
  targets: [
    .target(
      name: "SquirmyIntentBridge", path: "ios",
      exclude: [
        "AppIntentsModule.swift", "DownloadActivityController.swift", "IntentsHost.swift",
        "MediaSuggestionsController.swift", "PhoneSceneModule.swift", "SurfaceStore.swift",
      ],
      sources: ["IntentBridge.swift", "MediaSuggestionID.swift"]
    ),
    .testTarget(name: "SquirmyIntentBridgeTests", dependencies: ["SquirmyIntentBridge"], path: "Tests"),
  ]
)
