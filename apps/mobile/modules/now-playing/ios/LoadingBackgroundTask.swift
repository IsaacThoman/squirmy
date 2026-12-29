import UIKit

/** iOS can end the loading allowance before the engine starts, or deny it altogether. */
final class LoadingBackgroundTask {
  private var task = UIBackgroundTaskIdentifier.invalid
  private var entryId: String?
  private let beginTask: (@escaping () -> Void) -> UIBackgroundTaskIdentifier
  private let endTask: (UIBackgroundTaskIdentifier) -> Void

  init(
    begin: @escaping (@escaping () -> Void) -> UIBackgroundTaskIdentifier = {
      UIApplication.shared.beginBackgroundTask(withName: "Squirmy loading", expirationHandler: $0)
    },
    end: @escaping (UIBackgroundTaskIdentifier) -> Void = { UIApplication.shared.endBackgroundTask($0) }
  ) {
    beginTask = begin
    endTask = end
  }

  func hold(_ id: String?, expired: @escaping (String) -> Void) {
    guard let id else { return end() }
    entryId = id
    guard task == .invalid else { return }
    task = beginTask { [weak self] in
      guard let self, let entry = self.entryId else { return }
      // UIKit requires synchronous release inside the expiration handler.
      self.end()
      expired(entry)
    }
    if task == .invalid {
      entryId = nil
      expired(id)
    }
  }

  func end() {
    entryId = nil
    guard task != .invalid else { return }
    let current = task
    task = .invalid
    endTask(current)
  }
}
