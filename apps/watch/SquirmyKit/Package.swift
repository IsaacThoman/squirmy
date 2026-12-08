// swift-tools-version: 6.2
import PackageDescription

// The watch app's platform-independent core: models, API and session clients, offline index.
// The watch target compiles these sources directly (see ../project.json), so this package exists
// to test them quickly on a Mac with `swift test`.
let package = Package(
  name: "SquirmyKit",
  platforms: [.macOS(.v15), .watchOS(.v26)],
  products: [.library(name: "SquirmyKit", targets: ["SquirmyKit"])],
  targets: [
    .target(name: "SquirmyKit"),
    .testTarget(name: "SquirmyKitTests", dependencies: ["SquirmyKit"]),
  ]
)
