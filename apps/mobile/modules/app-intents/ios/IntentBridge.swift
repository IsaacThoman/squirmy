import Foundation

/// Why an intent could not be done, in words Siri or Shortcuts can show.
public struct SquirmyIntentFailure: Error {
  public let message: String
}

/**
 * Hands a request from an App Intent (in the app target) to JavaScript and waits for the
 * answer. Requests made before JavaScript listens wait for it, until their timeout.
 */
@MainActor
public final class SquirmyIntentBridge {
  public static let shared = SquirmyIntentBridge()

  struct Request {
    let id: String
    let action: String
    let payload: [String: Any]
    let expiresAt: Date
  }

  private var owner: UUID?
  private var emit: ((Request) -> Void)?
  private var cancel: ((String) -> Void)?
  private var queued: [Request] = []
  private var waiting: [String: CheckedContinuation<[String: Any], Error>] = [:]
  /// URLs opened while React Native was started headlessly and JS was not yet listening.
  private var pendingURLs: [String] = []
  /// Whether JavaScript's `SystemSurfaces` URL listener has mounted and drained pending URLs.
  public private(set) var isURLHandlerReady = false

  /// Whether JavaScript is listening now.
  public var isListening: Bool { emit != nil }

  private static let timedOut = SquirmyIntentFailure(message: "Squirmy didn’t respond in time. Open the app and try again.")

  public func request(_ action: String, _ payload: [String: Any] = [:], timeout: TimeInterval) async throws -> [String: Any] {
    guard timeout > 0 else { throw Self.timedOut }
    let id = UUID().uuidString
    let request = Request(id: id, action: action, payload: payload, expiresAt: Date().addingTimeInterval(timeout))
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        if Task.isCancelled {
          continuation.resume(throwing: CancellationError())
          return
        }
        waiting[id] = continuation
        if let emit {
          emit(request)
        } else {
          queued.append(request)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
          self?.abort(id, Self.timedOut)
        }
      }
    } onCancel: {
      DispatchQueue.main.async { self.abort(id, CancellationError()) }
    }
  }

  // Keep UIKit's original URL contexts and activities for Expo's scene forwarder.
  // A URL string alone cannot notify native subscribers or preserve the activity.
  private var pendingSceneEvents: [() -> Void] = []

  public func whenURLHandlerReady(_ deliver: @escaping () -> Void) {
    if isURLHandlerReady {
      deliver()
    } else {
      pendingSceneEvents.append(deliver)
    }
  }

  /// Buffers a deep-link URL when the scene connects before JS finishes booting from a headless launch.
  public func bufferURL(_ url: URL) {
    pendingURLs.append(url.absoluteString)
  }

  /// Drains any deep-link URLs buffered before JS mounted and marks the live URL handler ready.
  func takePendingURLs(owner: UUID) -> [String] {
    guard self.owner == owner else { return [] }
    isURLHandlerReady = true
    let urls = pendingURLs
    pendingURLs.removeAll()
    let events = pendingSceneEvents
    pendingSceneEvents.removeAll()
    events.forEach { $0() }
    return urls
  }

  // A new Expo module can start before the previous module's teardown arrives.
  func attach(_ owner: UUID) {
    if let previous = self.owner { detach(previous) }
    self.owner = owner
  }

  func detach(_ owner: UUID) {
    guard self.owner == owner else { return }
    stopListening(owner)
    isURLHandlerReady = false
    self.owner = nil
  }

  func listen(_ owner: UUID, emit: @escaping (Request) -> Void, cancel: @escaping (String) -> Void) {
    guard self.owner == owner else { return }
    self.emit = emit
    self.cancel = cancel
    let pending = queued
    queued.removeAll()
    for request in pending {
      if request.expiresAt.timeIntervalSinceNow > 0 {
        emit(request)
      } else {
        finish(request.id, .failure(Self.timedOut))
      }
    }
  }

  func stopListening(_ owner: UUID) {
    guard self.owner == owner, emit != nil else { return }
    // Already dispatched requests cannot safely be replayed on the next JS runtime.
    for id in Array(waiting.keys) { abort(id, CancellationError()) }
    emit = nil
    cancel = nil
  }

  func respond(_ id: String, result: [String: Any]?, error: String?) {
    if let error {
      finish(id, .failure(SquirmyIntentFailure(message: error)))
    } else {
      finish(id, .success(result ?? [:]))
    }
  }

  private func abort(_ id: String, _ error: Error) {
    guard waiting[id] != nil else { return }
    cancel?(id)
    finish(id, .failure(error))
  }

  private func finish(_ id: String, _ result: Result<[String: Any], Error>) {
    queued.removeAll { $0.id == id }
    waiting.removeValue(forKey: id)?.resume(with: result)
  }
}
