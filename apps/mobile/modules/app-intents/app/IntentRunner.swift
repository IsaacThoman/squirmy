import AppIntents
import Foundation
import UIKit
internal import SquirmyAppIntents

/// A request JavaScript turned down, said by Siri or shown by Shortcuts in JavaScript's words.
@available(iOS 17.0, *)
struct SquirmyIntentError: Error, CustomLocalizedStringResourceConvertible {
  let message: String

  var localizedStringResource: LocalizedStringResource {
    LocalizedStringResource(stringLiteral: message)
  }
}

/**
 * Runs an intent's request in JavaScript, where the session client and the API client are,
 * starting React Native first when the app was launched in the background for it. The answer
 * comes once the command reached the server, and for a play, once the music started.
 */
@available(iOS 17.0, *)
enum IntentRunner {
  /// A cold start, the server's answer and the first audio all fit.
  private static let defaultTimeout: TimeInterval = 25

  @MainActor
  private final class BackgroundLease {
    private var taskID: UIBackgroundTaskIdentifier = .invalid
    private var onExpire: (() -> Void)?

    init(name: String, onExpire: @escaping () -> Void) {
      self.onExpire = onExpire
      taskID = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
        // UIKit invokes expiration on the main thread and needs the lease back before we return.
        MainActor.assumeIsolated { self?.expire() }
      }
    }

    private func expire() {
      let handler = onExpire
      onExpire = nil
      handler?()
      end()
    }

    func end() {
      onExpire = nil
      guard taskID != .invalid else { return }
      let id = taskID
      taskID = .invalid
      UIApplication.shared.endBackgroundTask(id)
    }
  }

  @MainActor
  static func run(_ action: String, _ payload: [String: Any] = [:], timeout: TimeInterval = defaultTimeout) async throws -> [String: Any] {
    let deadline = Date().addingTimeInterval(timeout)
    SquirmyReactHost.startIfNeeded()
    let requestTask = Task { @MainActor in
      try await SquirmyIntentBridge.shared.request(action, payload, timeout: deadline.timeIntervalSinceNow)
    }
    let lease = BackgroundLease(name: "SquirmyIntent.\(action)") {
      requestTask.cancel()
    }
    defer { lease.end() }
    do {
      return try await withTaskCancellationHandler {
        try await requestTask.value
      } onCancel: {
        requestTask.cancel()
      }
    } catch let failure as SquirmyIntentFailure {
      throw SquirmyIntentError(message: failure.message)
    } catch is CancellationError {
      throw SquirmyIntentError(message: "Squirmy couldn’t finish that in the background. Open the app and try again.")
    }
  }
}
