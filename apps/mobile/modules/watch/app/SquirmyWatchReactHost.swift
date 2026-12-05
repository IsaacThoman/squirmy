import Foundation
internal import SquirmyWatchBridge

/// The watch bridge's way into the app target, which owns React Native: it starts it without a
/// window when the watch asks for something only JavaScript can answer. Found by its Objective-C name.
@objc(SquirmyWatchReactHost)
final class SquirmyWatchReactHost: NSObject, SquirmyWatchReactHosting {
  @MainActor static func start() {
    SquirmyReactHost.startIfNeeded()
  }
}
