// swift-tools-version: 6.2
import PackageDescription

// The clip and the phone compile the guest client directly. Run its tests on macOS.
let package = Package(
  name: "SquirmyRemote",
  platforms: [.macOS(.v15)],
  dependencies: [.package(path: "../watch/SquirmyKit")],
  targets: [
    .target(name: "SquirmyRemote", dependencies: ["SquirmyKit"], path: "Remote"),
    .testTarget(name: "SquirmyRemoteTests", dependencies: ["SquirmyRemote", "SquirmyKit"], path: "Tests"),
  ]
)
