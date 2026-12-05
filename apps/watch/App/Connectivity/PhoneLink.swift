import Foundation
import Observation
import WatchConnectivity

/**
 * The watch's half of the WatchConnectivity protocol (see the spec and `apps/watch/README.md`):
 * dictionaries with a type in `t`. The phone signs the watch in (it approves the watch's own
 * pairing code), sends download requests, wakes its playback session on request, and hears the
 * watch's status. The watch talks to the server itself; nothing here carries music or tokens.
 */
@MainActor
@Observable
final class PhoneLink: NSObject {
  /// What the phone last said about itself (`phone.context`).
  struct PhoneContext: Equatable, Sendable {
    var signedIn: Bool
    var accountKey: String?
    var serverURL: URL?
    var userId: String?
    var username: String?
    var deviceId: String?
    var deviceName: String?
  }

  /// The phone app is reachable for a message now (it is running or can be woken).
  private(set) var isReachable = false
  /// The Squirmy iPhone app is installed on the paired phone.
  private(set) var isCompanionInstalled = false
  private(set) var context: PhoneContext?

  @ObservationIgnored var onDownloadAdd: ((DownloadKind, String, String, String) -> Void)?
  @ObservationIgnored var onDownloadRemove: ((DownloadKind, String, String) -> Void)?
  /// The phone signed out of this account key.
  @ObservationIgnored var onSignOut: ((String) -> Void)?
  @ObservationIgnored private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

  enum LinkError: Error, LocalizedError {
    case unreachable
    case refused(String)

    var errorDescription: String? {
      switch self {
      case .unreachable: "Open Squirmy on your iPhone and try again."
      case .refused(let reason):
        switch reason {
        case "signed_out": "Sign in to Squirmy on your iPhone first."
        default: "Your iPhone couldn’t do that. Try again."
        }
      }
    }
  }

  struct PhoneServer: Sendable {
    var serverURL: URL
    var userId: String
    var username: String
    var displayName: String?
  }

  func start() {
    guard let session else { return }
    session.delegate = self
    session.activate()
  }

  // MARK: Watch → phone

  /// `signIn.server`: the server and account the phone is signed in to.
  func requestServer() async throws -> PhoneServer {
    let reply = try await send(["t": "signIn.server"])
    guard let server = (reply["serverUrl"] as? String).flatMap(URL.init(string:)), let userId = reply["userId"] as? String else { throw LinkError.refused("unavailable") }
    return PhoneServer(serverURL: server, userId: userId, username: reply["username"] as? String ?? "", displayName: reply["displayName"] as? String)
  }

  /// `signIn.approve`: the phone approves the watch's pairing code with its own session.
  func approve(userCode: String) async throws {
    _ = try await send(["t": "signIn.approve", "userCode": userCode])
  }

  /// `phone.wake`: the phone connects its playback session, so it shows up as a device to play on.
  func wakePhone() async throws -> (deviceId: String, name: String) {
    let reply = try await send(["t": "phone.wake"])
    return (reply["deviceId"] as? String ?? "", reply["name"] as? String ?? "iPhone")
  }

  /// `watch.status`, as the latest application context.
  func sendStatus(signedIn: Bool, account: Account?, deviceId: String, downloads: [[String: Any]], storageBytes: Int64) {
    guard let session, session.activationState == .activated else { return }
    var status: [String: Any] = ["t": "watch.status", "signedIn": signedIn, "deviceId": deviceId, "downloads": downloads, "storageBytes": storageBytes]
    if let account {
      status["accountKey"] = account.key
      status["serverUrl"] = account.serverURL.absoluteString
      status["username"] = account.username
    }
    try? session.updateApplicationContext(status)
  }

  private func send(_ message: [String: Any]) async throws -> [String: Any] {
    guard let session, session.activationState == .activated, session.isReachable else { throw LinkError.unreachable }
    let answer: SendableDictionary = try await withCheckedThrowingContinuation { continuation in
      session.sendMessage(message, replyHandler: { reply in
        continuation.resume(returning: SendableDictionary(reply))
      }, errorHandler: { _ in
        continuation.resume(throwing: LinkError.unreachable)
      })
    }
    let reply = answer.value
    if reply["ok"] as? Bool == false { throw LinkError.refused(reply["error"] as? String ?? "unavailable") }
    return reply
  }

  // MARK: Phone → watch

  fileprivate func received(_ message: [String: Any]) {
    switch message["t"] as? String {
    case "phone.context":
      context = PhoneContext(
        signedIn: message["signedIn"] as? Bool ?? false, accountKey: message["accountKey"] as? String,
        serverURL: (message["serverUrl"] as? String).flatMap(URL.init(string:)), userId: message["userId"] as? String,
        username: message["username"] as? String, deviceId: message["deviceId"] as? String, deviceName: message["deviceName"] as? String
      )
      if context?.signedIn == false, let key = message["accountKey"] as? String { onSignOut?(key) }
    case "download.add":
      guard let kind = (message["kind"] as? String).flatMap(DownloadKind.init(rawValue:)), let id = message["id"] as? String, let key = message["accountKey"] as? String else { return }
      onDownloadAdd?(kind, id, message["title"] as? String ?? "", key)
    case "download.remove":
      guard let kind = (message["kind"] as? String).flatMap(DownloadKind.init(rawValue:)), let id = message["id"] as? String, let key = message["accountKey"] as? String else { return }
      onDownloadRemove?(kind, id, key)
    case "signOut":
      if let key = message["accountKey"] as? String { onSignOut?(key) }
    default: break
    }
  }

  fileprivate func refresh() {
    guard let session else { return }
    isReachable = session.isReachable
    isCompanionInstalled = session.isCompanionAppInstalled
  }
}

extension PhoneLink: WCSessionDelegate {
  nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    let context = session.receivedApplicationContext as [String: Any]
    let sendable = SendableDictionary(context)
    Task { @MainActor [weak self] in
      self?.refresh()
      if !sendable.value.isEmpty { self?.received(sendable.value) }
    }
  }

  nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
    Task { @MainActor [weak self] in self?.refresh() }
  }

  nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    let sendable = SendableDictionary(applicationContext)
    Task { @MainActor [weak self] in self?.received(sendable.value) }
  }

  nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    let sendable = SendableDictionary(userInfo)
    Task { @MainActor [weak self] in self?.received(sendable.value) }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    let sendable = SendableDictionary(message)
    Task { @MainActor [weak self] in self?.received(sendable.value) }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    let sendable = SendableDictionary(message)
    Task { @MainActor [weak self] in self?.received(sendable.value) }
    replyHandler(["ok": true])
  }
}

/// WatchConnectivity's property-list dictionaries, carried to the main actor.
private struct SendableDictionary: @unchecked Sendable {
  let value: [String: Any]
  init(_ value: [String: Any]) { self.value = value }
}
