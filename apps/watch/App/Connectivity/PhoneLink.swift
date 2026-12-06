import Foundation
import OSLog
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

  /// A download request or sign-out from the phone, each once and never an older one after a newer.
  @ObservationIgnored var onCommand: ((PhoneCommand) -> Void)?
  @ObservationIgnored private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }
  @ObservationIgnored private var inbox = PhoneLink.savedInbox()
  /// The latest `watch.status`: sent again when the session activates, in case it was not yet.
  @ObservationIgnored private var status: [String: Any]?

  private static let inboxKey = "phoneInbox"
  fileprivate nonisolated static let logger = Logger(subsystem: "squirmy", category: "phone")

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
    var status: [String: Any] = ["t": "watch.status", "signedIn": signedIn, "deviceId": deviceId, "deviceName": DeviceIdentity.name, "downloads": downloads, "storageBytes": storageBytes]
    if let account {
      status["accountKey"] = account.key
      status["serverUrl"] = account.serverURL.absoluteString
      status["username"] = account.username
    }
    self.status = status
    publishStatus()
  }

  enum Delivery: String { case accepted, held, ignored }

  /// The watch has applied, durably held, or declined the command. Transport delivery alone cannot say which.
  func acknowledge(_ command: PhoneCommand, _ result: Delivery) {
    guard let id = command.deliveryId, let session, session.activationState == .activated else { return }
    let receipt = ["t": "watch.delivery", "deliveryId": id, "result": result.rawValue]
    session.transferUserInfo(receipt)
    if session.isReachable { session.sendMessage(receipt, replyHandler: nil, errorHandler: nil) }
  }

  private func publishStatus() {
    guard let session, session.activationState == .activated, let status else { return }
    do {
      try session.updateApplicationContext(status)
    } catch {
      Self.logger.error("couldn’t send watch.status: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func send(_ message: [String: Any]) async throws -> [String: Any] {
    guard let session else { throw LinkError.unreachable }
    // Just launched, the session may still be activating or not have found the phone yet.
    await wait(upTo: .seconds(3)) { session.activationState == .activated && session.isReachable }
    guard session.activationState == .activated, session.isReachable else { throw LinkError.unreachable }
    let type = message["t"] as? String ?? ""
    Self.logger.log("asking the phone: \(type, privacy: .public)")
    // WatchConnectivity answers on its own queue: the handlers must not be bound to the main actor.
    let answer: SendableDictionary = try await withCheckedThrowingContinuation { continuation in
      session.sendMessage(message, replyHandler: { @Sendable reply in
        continuation.resume(returning: SendableDictionary(reply))
      }, errorHandler: { @Sendable error in
        PhoneLink.logger.error("\(type, privacy: .public) failed: \(error.localizedDescription, privacy: .public)")
        continuation.resume(throwing: LinkError.unreachable)
      })
    }
    let reply = answer.value
    if reply["ok"] as? Bool == false {
      let reason = reply["error"] as? String ?? "unavailable"
      Self.logger.log("\(type, privacy: .public) refused: \(reason, privacy: .public)")
      throw LinkError.refused(reason)
    }
    Self.logger.log("\(type, privacy: .public) answered")
    return reply
  }

  /// Waits until everything the phone sent has been handed over: a background launch for it ends after this.
  func delivered(within limit: Duration = .seconds(15)) async {
    guard let session else { return }
    await wait(upTo: limit) { session.activationState == .activated && !session.hasContentPending }
  }

  private func wait(upTo limit: Duration, until condition: () -> Bool) async {
    let deadline = ContinuousClock.now + limit
    while !condition(), ContinuousClock.now < deadline, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
  }

  // MARK: Commands waiting for a sign-in

  /// Keeps a command that arrived while the watch was signed out (see `PhoneInbox.hold`).
  func hold(_ command: PhoneCommand) {
    inbox.hold(command)
    saveInbox()
  }

  func accept(_ command: PhoneCommand) -> Bool { inbox.accept(command) }

  func isHeld(_ command: PhoneCommand) -> Bool { inbox.waiting.contains(command) }

  func recordReceipt(_ command: PhoneCommand, _ result: Delivery) {
    saveInbox()
    acknowledge(command, result)
  }

  /// The downloads asked for while signed out, now that `accountKey` signed in.
  func takeWaiting(accountKey: String) -> [PhoneCommand] {
    let commands = inbox.release(accountKey: accountKey)
    saveInbox()
    return commands
  }

  private static func savedInbox() -> PhoneInbox {
    UserDefaults.standard.data(forKey: inboxKey).flatMap { try? JSONDecoder().decode(PhoneInbox.self, from: $0) } ?? PhoneInbox()
  }

  private func saveInbox() {
    if let data = try? JSONEncoder().encode(inbox) { UserDefaults.standard.set(data, forKey: Self.inboxKey) }
  }

  /// Forgets what waited and what was taken (the DEBUG `SQUIRMY_RESET`).
  func reset() {
    inbox = PhoneInbox()
    UserDefaults.standard.removeObject(forKey: Self.inboxKey)
  }

  // MARK: Phone → watch

  fileprivate func received(_ message: [String: Any]) {
    let type = message["t"] as? String ?? ""
    if type == "phone.context" {
      context = PhoneContext(
        signedIn: message["signedIn"] as? Bool ?? false, accountKey: message["accountKey"] as? String,
        serverURL: (message["serverUrl"] as? String).flatMap(URL.init(string:)), userId: message["userId"] as? String,
        username: message["username"] as? String, deviceId: message["deviceId"] as? String, deviceName: message["deviceName"] as? String
      )
      Self.logger.log("phone.context: signed in \(self.context?.signedIn == true, privacy: .public)")
      return
    }
    guard let command = PhoneCommand(message: message) else {
      Self.logger.error("ignored a message from the phone: \(type, privacy: .public)")
      return
    }
    onCommand?(command)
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
      self?.publishStatus()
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
