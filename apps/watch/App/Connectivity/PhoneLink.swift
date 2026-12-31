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
  /// Serialized semantic snapshot of the last `watch.status` sent (before `sentAt`).
  @ObservationIgnored private var lastPublishedStatus: Data?
  /// The sign-in last told the phone by message (see `publishStatus`).
  @ObservationIgnored private var toldSignIn: String?
  @ObservationIgnored private var pendingObservation: NSKeyValueObservation?
  @ObservationIgnored private var waiters: [UUID: Waiter] = [:]

  private final class Waiter {
    let id = UUID()
    let condition: @MainActor () -> Bool
    var continuation: CheckedContinuation<Void, Never>?
    var timeoutTask: Task<Void, Never>?

    init(condition: @escaping @MainActor () -> Bool) {
      self.condition = condition
    }
  }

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
        case "account_changed": "The account on your iPhone changed. Try again."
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

  isolated deinit {
    pendingObservation?.invalidate()
    pendingObservation = nil
    let remaining = Array(waiters.keys)
    for id in remaining { finishWaiter(id) }
  }

  func start() {
    guard let session else { return }
    session.delegate = self
    if pendingObservation == nil {
      pendingObservation = session.observe(\.hasContentPending, options: [.new]) { @Sendable [weak self] _, _ in
        DispatchQueue.main.async { [weak self] in
          MainActor.assumeIsolated { self?.wakeWaiters() }
        }
      }
    }
    session.activate()
  }

  // MARK: Watch → phone

  /// `signIn.server`: the server and account the phone is signed in to.
  func requestServer() async throws -> PhoneServer {
    let reply = try await send(["t": "signIn.server"])
    guard let server = (reply["serverUrl"] as? String).flatMap(URL.init(string:)), let userId = reply["userId"] as? String else { throw LinkError.refused("unavailable") }
    return PhoneServer(serverURL: server, userId: userId, username: reply["username"] as? String ?? "", displayName: reply["displayName"] as? String)
  }

  /// `signIn.approve`: use the same account the phone named in `signIn.server`.
  func approve(userCode: String, accountKey: String) async throws {
    _ = try await send(["t": "signIn.approve", "userCode": userCode, "accountKey": accountKey])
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

  private func sendReceipts() {
    guard let session, session.activationState == .activated else { return }
    let receipts = inbox.unsentReceipts
    guard !receipts.isEmpty else { return }
    for receipt in receipts {
      let message = ["t": "watch.delivery", "deliveryId": receipt.deliveryId, "result": receipt.result.rawValue]
      session.transferUserInfo(message)
      if session.isReachable { session.sendMessage(message, replyHandler: nil, errorHandler: nil) }
    }
    inbox.markReceiptsSent(receipts)
    saveInbox()
  }

  /**
   * Sends `watch.status` as the application context, which the system delivers when it sees fit
   * (it can wait until the phone app is next opened). A change of sign-in also goes as a message
   * while the phone is reachable, so an open phone app shows it at once; `sentAt` lets the phone
   * keep the newest of the two. Download progress and a launch do not, so they never wake the phone app.
   */
  private func publishStatus() {
    guard let session, session.activationState == .activated, var status else { return }
    // Only a change while the app runs: a launch alone does not wake the phone app.
    let signIn = "\(status["signedIn"] as? Bool == true)|\(status["accountKey"] as? String ?? "")"
    let previous = toldSignIn
    let signInChanged = previous != nil && previous != signIn
    // Compare semantic content before stamping `sentAt` so identical snapshots are not re-sent.
    let fingerprint = statusFingerprint(status)
    if !signInChanged, let fingerprint, fingerprint == lastPublishedStatus { return }
    status["sentAt"] = Date().timeIntervalSince1970
    do {
      try session.updateApplicationContext(status)
      lastPublishedStatus = fingerprint
    } catch {
      Self.logger.error("couldn’t send watch.status: \(error.localizedDescription, privacy: .public)")
    }
    toldSignIn = signIn
    guard signInChanged, session.isReachable else { return }
    session.sendMessage(status, replyHandler: nil) { @Sendable error in
      PhoneLink.logger.notice("watch.status message not taken: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func statusFingerprint(_ status: [String: Any]) -> Data? {
    if JSONSerialization.isValidJSONObject(status),
       let data = try? JSONSerialization.data(withJSONObject: status, options: [.sortedKeys]) {
      return data
    }
    return try? PropertyListSerialization.data(fromPropertyList: status, format: .binary, options: 0)
  }

  /// Just launched, the session may still be activating or not have found the phone yet: on a
  /// watch (and a simulator more so) that can take several seconds after the app is in front.
  private static let reachWait: Duration = .seconds(10)

  private func send(_ message: [String: Any]) async throws -> [String: Any] {
    guard let session else { throw LinkError.unreachable }
    let type = message["t"] as? String ?? ""
    // A message WatchConnectivity says it never sent (the phone stopped being reachable just then)
    // goes again once the phone is back; so does `signIn.server`, which only reads. Anything else
    // that may have arrived is not sent twice.
    var attempt = 0
    while true {
      attempt += 1
      await wait(upTo: Self.reachWait) { session.activationState == .activated && session.isReachable }
      guard session.activationState == .activated, session.isReachable else {
        Self.logger.error("\(type, privacy: .public): the phone isn’t reachable")
        throw LinkError.unreachable
      }
      Self.logger.log("asking the phone: \(type, privacy: .public)")
      do {
        return try await deliver(message, type: type, on: session)
      } catch let failure as SendFailure {
        if Task.isCancelled { throw CancellationError() }
        guard attempt < 2, failure.notSent || type == "signIn.server" else { throw LinkError.unreachable }
        try await Task.sleep(for: .milliseconds(500))
      }
    }
  }

  /// WatchConnectivity's failure to send or answer a message.
  private struct SendFailure: Error {
    /// The message never left the watch.
    var notSent: Bool
  }

  private static let deliverTimeout: Duration = .seconds(20)

  private func deliver(_ message: [String: Any], type: String, on session: WCSession) async throws -> [String: Any] {
    let gate = SingleShotContinuation<SendableDictionary>()
    let timeout = Task {
      try? await Task.sleep(for: Self.deliverTimeout)
      gate.resume(throwing: SendFailure(notSent: false))
    }
    defer { timeout.cancel() }
    // WatchConnectivity answers on its own queue: the handlers must not be bound to the main actor.
    let answer: SendableDictionary = try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        if Task.isCancelled {
          continuation.resume(throwing: CancellationError())
          return
        }
        gate.install(continuation)
        session.sendMessage(message, replyHandler: { @Sendable reply in
          gate.resume(returning: SendableDictionary(reply))
        }, errorHandler: { @Sendable error in
          PhoneLink.logger.error("\(type, privacy: .public) failed: \(error.localizedDescription, privacy: .public)")
          gate.resume(throwing: SendFailure(notSent: (error as? WCError)?.code == .notReachable))
        })
      }
    } onCancel: {
      gate.resume(throwing: CancellationError())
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

  private func wait(upTo limit: Duration, until condition: @escaping @MainActor () -> Bool) async {
    if condition() || Task.isCancelled { return }
    let waiter = Waiter(condition: condition)
    await withTaskCancellationHandler {
      await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        if condition() || Task.isCancelled {
          continuation.resume()
          return
        }
        waiter.continuation = continuation
        self.waiters[waiter.id] = waiter
        waiter.timeoutTask = Task { @MainActor [weak self, id = waiter.id] in
          try? await Task.sleep(for: limit)
          self?.finishWaiter(id)
        }
      }
    } onCancel: {
      Task { @MainActor [weak self, id = waiter.id] in
        self?.finishWaiter(id)
      }
    }
  }

  private func finishWaiter(_ id: UUID) {
    guard let waiter = waiters.removeValue(forKey: id) else { return }
    waiter.timeoutTask?.cancel()
    waiter.timeoutTask = nil
    let continuation = waiter.continuation
    waiter.continuation = nil
    continuation?.resume()
  }

  fileprivate func wakeWaiters() {
    let ready = waiters.values.filter { $0.condition() }.map(\.id)
    for id in ready { finishWaiter(id) }
  }

  // MARK: Commands waiting for a sign-in

  /// Handles a command while signed out and persists its inbox state and receipt atomically.
  func receiveSignedOut(_ command: PhoneCommand) {
    _ = inbox.receiveSignedOut(command)
    saveInbox()
    sendReceipts()
  }

  /// Checks whether a signed-in command should execute; persists and sends any replayed or declined receipt.
  func prepareSignedIn(_ command: PhoneCommand, accountKey: String, allowsSignOut: Bool) -> PhoneInbox.SignedInDecision {
    let decision = inbox.prepareSignedIn(command, accountKey: accountKey, allowsSignOut: allowsSignOut)
    if case .handled = decision {
      saveInbox()
      sendReceipts()
    }
    return decision
  }

  /// Persists durable completion of a signed-in command and any cancelled held downloads atomically.
  func completeSignedIn(_ command: PhoneCommand) {
    inbox.completeSignedIn(command)
    saveInbox()
    sendReceipts()
  }

  /// Persists durable completion of a held download atomically.
  func completeHeld(_ command: PhoneCommand) {
    inbox.completeHeld(command)
    saveInbox()
    sendReceipts()
  }

  /// The downloads asked for while signed out, now that `accountKey` signed in.
  func downloadsForSignIn(accountKey: String) -> [PhoneCommand] {
    let downloads = inbox.downloadsForSignIn(accountKey: accountKey)
    if !downloads.ignored.isEmpty {
      saveInbox()
      sendReceipts()
    }
    return downloads.pending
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
    lastPublishedStatus = nil
    UserDefaults.standard.removeObject(forKey: Self.inboxKey)
  }

  // MARK: Phone → watch

  fileprivate func received(_ message: [String: Any]) {
    defer { wakeWaiters() }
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
    let activated = activationState == .activated
    let context: [String: Any] = activated ? session.receivedApplicationContext : [:]
    let sendable = SendableDictionary(context)
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.refresh()
        if activated {
          self.publishStatus()
          self.sendReceipts()
          if !sendable.value.isEmpty { self.received(sendable.value) }
        }
        self.wakeWaiters()
      }
    }
  }

  nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        self?.refresh()
        self?.wakeWaiters()
      }
    }
  }

  nonisolated func sessionCompanionAppInstalledDidChange(_ session: WCSession) {
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        self?.refresh()
      }
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    let sendable = SendableDictionary(applicationContext)
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.received(sendable.value) }
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    let sendable = SendableDictionary(userInfo)
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.received(sendable.value) }
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    let sendable = SendableDictionary(message)
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.received(sendable.value) }
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    let sendable = SendableDictionary(message)
    let reply = SendableReply(replyHandler)
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        self?.received(sendable.value)
        reply.call(["ok": true])
      }
    }
  }
}

/// WatchConnectivity's property-list dictionaries, carried to the main actor.
private struct SendableDictionary: @unchecked Sendable {
  let value: [String: Any]
  init(_ value: [String: Any]) { self.value = value }
}

private struct SendableReply: @unchecked Sendable {
  let call: ([String: Any]) -> Void
  init(_ call: @escaping ([String: Any]) -> Void) { self.call = call }
}

/// Thread-safe one-shot resumption gate for `WCSession.sendMessage` with timeout and cancellation.
private final class SingleShotContinuation<Value: Sendable>: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<Value, Error>?
  private var pending: Result<Value, Error>?
  private var completed = false

  func install(_ continuation: CheckedContinuation<Value, Error>) {
    lock.lock()
    if let pending {
      completed = true
      self.pending = nil
      lock.unlock()
      continuation.resume(with: pending)
      return
    }
    self.continuation = continuation
    lock.unlock()
  }

  func resume(returning value: Value) {
    resume(with: .success(value))
  }

  func resume(throwing error: Error) {
    resume(with: .failure(error))
  }

  private func resume(with result: Result<Value, Error>) {
    lock.lock()
    guard !completed else {
      lock.unlock()
      return
    }
    completed = true
    if let continuation {
      self.continuation = nil
      lock.unlock()
      continuation.resume(with: result)
    } else {
      pending = result
      lock.unlock()
    }
  }
}
