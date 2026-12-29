// swift-tools-version:5.9
// xcodebuild test -scheme SquirmyCarPlay -destination 'platform=iOS Simulator,name=iPhone 17 Pro'
import PackageDescription

let package = Package(
  name: "SquirmyCarPlay",
  platforms: [.iOS("26.0")],
  products: [.library(name: "SquirmyCarPlay", targets: ["SquirmyCarPlay"])],
  targets: [
    .target(
      name: "SquirmyCarPlay", path: ".",
      exclude: ["CarPlayModule.swift", "SquirmyCarPlay.podspec", "Tests"]
    ),
    .testTarget(name: "SquirmyCarPlayTests", dependencies: ["SquirmyCarPlay"], path: "Tests"),
  ]
)
