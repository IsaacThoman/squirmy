import Foundation
import OSLog
import UIKit
import WatchConnectivity

/// Implemented by the app target (`SquirmyWatchReactHost`), which owns React Native.
@objc public protocol SquirmyWatchReactHosting {
  @MainActor static func start()
}

/**
 * The phone's end of WatchConnectivity, for the life of the process: iOS launches the app in the
 * background for a watch's message, before React Native runs. Messages are dictionaries keyed by
 * `t` (docs/architecture.md, "Apple Watch"):
 *
 * - The watch asks (`sendMessage` with a reply): `signIn.server` is answered here from the
 *   phone's last `phone.context`; `signIn.approve` and `phone.wake` go to JavaScript, which is
 *   started without a window when it is not running, and are answered `{ok: false, error: "timeout"}`
 *   when it takes too long. The same requests may come as user info, without a reply.
 * - The watch tells (`updateApplicationContext`): `watch.status`, its account and downloads.
 * - The phone tells: `phone.context` (application context, kept here so it can be sent again to a
 *   watch that pairs later), and `download.add`, `download.remove` and `signOut` (queued user
 *   info, and a message too while the watch app is open).
 *
 * One serial queue orders JavaScript's calls and WatchConnectivity's callbacks.
 */
final class WatchBridge: NSObject, WCSessionDelegate {
  static let shared = WatchBridge()

  let queue = DispatchQueue(label: "squirmy.watch-bridge", qos: .utility)
  private let logger = Logger(subsystem: "squirmy", category: "watch")
  private let contextKey = "SquirmyWatchPhoneContext"
  private let outboxKey = "SquirmyWatchOutbox"
  /// The newest `watch.status` that came as a message or user info (see `noteStatus`).
  private let statusKey = "SquirmyWatchStatus"
  /// A cold start, restoring the account and reaching the server all fit.
  private let requestTimeout: TimeInterval = 25
  /// How long the phone stays awake after a `phone.wake`, for the playback the watch hands it next.
  private let handoverTime: TimeInterval = 20
  private let jsRequests: Set<String> = ["signIn.approve", "phone.wake"]

  private var session: WCSession?
  private var emit: ((String, [String: Any]) -> Void)?
  private var attachmentToken: UUID?
  private var listening = false

  private struct Request {
    let id: String
    let message: [String: Any]
    let reply: (([String: Any]) -> Void)?
    let awake: BackgroundTime
    var delivered = false
  }
  private var pending: [String: Request] = [:]
  /// Arrival order, so queued requests reach JavaScript as they came.
  private var order: [String] = []

  /// The build embeds the watch app (the config plugin sets `SquirmyWatchApp`).
  static var embedsWatchApp: Bool {
    Bundle.main.object(forInfoDictionaryKey: "SquirmyWatchApp") as? Bool == true
  }

  func start() {
    queue.async {
      self.startSync()
    }
  }

  /// Synchronously activates WCSession during background launch before `didFinishLaunchingWithOptions` returns.
  func startSynchronously() {
    queue.sync {
      self.startSync()
    }
  }

  /// Must be called on `queue`.
  func startSync() {
    guard self.session == nil, Self.embedsWatchApp, WCSession.isSupported() else { return }
    let session = WCSession.default
    self.session = session
    session.delegate = self
    session.activate()
  }

  // MARK: JavaScript

  func attach(token: UUID, _ emit: @escaping (String, [String: Any]) -> Void) {
    attachmentToken = token
    self.emit = emit
    listening = false
  }

  func detach(token: UUID) {
    guard attachmentToken == token else { return }
    attachmentToken = nil
    emit = nil
    listening = false
    // Reset delivered flags so pending requests re-deliver after a React Native reload.
    for id in order {
      pending[id]?.delivered = false
    }
  }

  func setListening(_ listening: Bool) {
    self.listening = listening && emit != nil
    if self.listening { order.forEach(deliver) }
  }

  func respond(_ id: String, _ reply: [String: Any]) {
    finish(id, plist(reply))
  }

  func state() -> [String: Any] {
    let activated = session?.activationState == .activated
    let paired = activated && session?.isPaired == true
    let installed = paired && session?.isWatchAppInstalled == true
    var state: [String: Any] = [
      "supported": session != nil,
      "paired": paired,
      "installed": installed,
      "reachable": installed && session?.isReachable == true,
    ]
    // What the watch last said about itself; WatchConnectivity keeps it across launches.
    if installed, let session, let status = latestStatus(session) {
      state["status"] = status.filter { $0.key != "installation" }
    }
    if installed, let session {
      state["deliveries"] = outbox().filter { installation($0, matches: session) }
        .sorted { sentAt($0) > sentAt($1) }
        .map { $0.filter { $0.key != "installation" && $0.key != "transferAttempt" } }
    }
    return state
  }

  /// `phone.context`: kept, and sent now when a watch with the app is there.
  func setContext(_ context: [String: Any]) {
    var context = plist(context)
    context["t"] = "phone.context"
    UserDefaults.standard.set(context, forKey: contextKey)
    publishContext()
  }

  /// For the watch app: queued as user info, which arrives even when it is not running, and as a
  /// message while it is open, which arrives now. Both copies carry the same `sentAt`, by which
  /// the watch takes each command once.
  func send(_ message: [String: Any]) throws {
    guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else {
      throw WatchUnavailable()
    }
    var message = plist(message)
    message["sentAt"] = Date().timeIntervalSince1970
    message["deliveryId"] = UUID().uuidString
    message["transferAttempt"] = UUID().uuidString
    var delivery = message
    delivery["installation"] = session.watchDirectoryURL?.lastPathComponent
    delivery["state"] = "queued"
    var messages = outbox()
    let replaced = messages.filter { installation($0, matches: session) && isSameTarget($0, message) }
    let replacedIds = Set(replaced.compactMap { $0["deliveryId"] as? String })
    messages.removeAll { replacedIds.contains($0["deliveryId"] as? String ?? "") }
    saveOutbox([delivery] + messages)
    for pending in session.outstandingUserInfoTransfers where replacedIds.contains(pending.userInfo["deliveryId"] as? String ?? "") { pending.cancel() }
    enqueue(message, on: session)
  }

  func retryDelivery(_ id: String) throws {
    var messages = outbox()
    guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
          let index = messages.firstIndex(where: { $0["deliveryId"] as? String == id && installation($0, matches: session) }),
          let state = messages[index]["state"] as? String
    else { throw WatchUnavailable() }
    if ["accepted", "held"].contains(state) { return }
    guard ["queued", "unconfirmed", "failed"].contains(state) else { throw WatchUnavailable() }
    for pending in session.outstandingUserInfoTransfers where pending.userInfo["deliveryId"] as? String == id { pending.cancel() }
    messages[index]["state"] = "queued"
    messages[index]["transferAttempt"] = UUID().uuidString
    let delivery = messages[index]
    saveOutbox(messages)
    enqueue(delivery.filter { $0.key != "installation" && $0.key != "state" }, on: session)
  }

  private func enqueue(_ message: [String: Any], on session: WCSession) {
    session.transferUserInfo(message)
    guard session.isReachable else { return }
    session.sendMessage(message, replyHandler: nil) { [logger] error in
      logger.notice("The watch app didn’t take a message at once: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func outbox() -> [[String: Any]] { UserDefaults.standard.array(forKey: outboxKey) as? [[String: Any]] ?? [] }

  private func saveOutbox(_ messages: [[String: Any]]) {
    let pending = messages.filter { ["queued", "unconfirmed", "failed", "held"].contains($0["state"] as? String ?? "") }
    let completed = messages.filter { ["accepted", "ignored"].contains($0["state"] as? String ?? "") }
    UserDefaults.standard.set(pending + Array(completed.prefix(20)), forKey: outboxKey)
    emit?("onState", state())
  }

  private func installation(_ delivery: [String: Any], matches session: WCSession) -> Bool {
    guard let current = session.watchDirectoryURL?.lastPathComponent,
          let stored = delivery["installation"] as? String else { return false }
    return stored == current
  }

  private func isSameTarget(_ left: [String: Any], _ right: [String: Any]) -> Bool {
    left["accountKey"] as? String == right["accountKey"] as? String &&
      left["kind"] as? String == right["kind"] as? String && left["id"] as? String == right["id"] as? String
  }

  private func sentAt(_ delivery: [String: Any]) -> Double { delivery["sentAt"] as? Double ?? 0 }

  private func updateDelivery(_ id: String, _ state: String, from allowed: [String], attempt: String? = nil) {
    guard let session else { return }
    var messages = outbox()
    guard let index = messages.firstIndex(where: { $0["deliveryId"] as? String == id && installation($0, matches: session) }),
          let old = messages[index]["state"] as? String, old != state, allowed.contains(old),
          attempt == nil || messages[index]["transferAttempt"] as? String == attempt else { return }
    messages[index]["state"] = state
    saveOutbox(messages)
  }

  // MARK: The watch's status

  /**
   * A `watch.status` sent as a message (a sign-in changed while this app was open) or user info.
   * The application context carries the same, but the system can deliver it late: the newer of
   * the two by `sentAt` is the watch's state.
   */
  private func noteStatus(_ status: [String: Any]) {
    guard let session, status["t"] as? String == "watch.status" else { return }
    if let kept = latestStatus(session), sentAt(kept) > sentAt(status) { return }
    var status = plist(status)
    status["installation"] = session.watchDirectoryURL?.lastPathComponent
    UserDefaults.standard.set(status, forKey: statusKey)
    changed()
  }

  private func latestStatus(_ session: WCSession) -> [String: Any]? {
    let context = session.receivedApplicationContext
    let fromContext = context["t"] as? String == "watch.status" ? context : nil
    let noted = UserDefaults.standard.dictionary(forKey: statusKey).flatMap { installation($0, matches: session) ? $0 : nil }
    guard let noted else { return fromContext }
    guard let fromContext else { return noted }
    return sentAt(noted) > sentAt(fromContext) ? noted : fromContext
  }

  // MARK: Requests

  private func receive(_ message: [String: Any], reply: (([String: Any]) -> Void)?) {
    guard let type = message["t"] as? String else {
      reply?(["ok": false, "error": "unknown"])
      return
    }
    if type == "watch.delivery", let id = message["deliveryId"] as? String,
       let result = message["result"] as? String, ["accepted", "held", "ignored"].contains(result) {
      updateDelivery(id, result, from: ["queued", "unconfirmed", "failed", "held"])
      reply?(["ok": true])
      return
    }
    if type == "signIn.server" {
      reply?(serverAnswer())
      return
    }
    if type == "watch.status" {
      noteStatus(message)
      reply?(["ok": true])
      return
    }
    guard jsRequests.contains(type) else {
      reply?(["ok": false, "error": "unknown"])
      return
    }
    let id = UUID().uuidString
    pending[id] = Request(id: id, message: message, reply: reply, awake: BackgroundTime("Apple Watch \(type)"))
    order.append(id)
    queue.asyncAfter(deadline: .now() + requestTimeout) { [weak self] in
      self?.finish(id, ["ok": false, "error": "timeout"])
    }
    if listening {
      deliver(id)
    } else {
      DispatchQueue.main.async {
        (NSClassFromString("SquirmyWatchReactHost") as? SquirmyWatchReactHosting.Type)?.start()
      }
    }
  }

  /// The account the phone is signed in to, so the watch can sign in to the same one.
  private func serverAnswer() -> [String: Any] {
    guard let context = UserDefaults.standard.dictionary(forKey: contextKey) else {
      return ["ok": false, "error": "unavailable"]
    }
    guard context["signedIn"] as? Bool == true, let serverUrl = context["serverUrl"] as? String, let userId = context["userId"] as? String else {
      return ["ok": false, "error": "signed_out"]
    }
    var answer: [String: Any] = ["ok": true, "serverUrl": serverUrl, "userId": userId]
    answer["username"] = context["username"]
    answer["displayName"] = context["displayName"]
    return answer
  }

  private func deliver(_ id: String) {
    guard listening, let emit, var request = pending[id], !request.delivered else { return }
    request.delivered = true
    pending[id] = request
    emit("onRequest", ["id": id, "message": request.message])
  }

  private func finish(_ id: String, _ reply: [String: Any]) {
    guard let request = pending.removeValue(forKey: id) else { return }
    order.removeAll { $0 == id }
    request.reply?(reply)
    let woken = request.message["t"] as? String == "phone.wake" && reply["ok"] as? Bool == true
    queue.asyncAfter(deadline: .now() + (woken ? handoverTime : 0)) { request.awake.end() }
  }

  // MARK: Context

  private func publishContext() {
    guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
          var context = UserDefaults.standard.dictionary(forKey: contextKey) else { return }
    // Which installation of the watch app this is for (its directory changes with each): a
    // reinstalled one has no context, and one equal to the last sent would not reach it.
    context["watchInstallation"] = session.watchDirectoryURL?.lastPathComponent
    guard !NSDictionary(dictionary: session.applicationContext).isEqual(to: context) else { return }
    do {
      try session.updateApplicationContext(context)
    } catch {
      logger.error("Couldn’t update the watch’s context: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func changed() {
    publishContext()
    emit?("onState", state())
  }

  /// Property-list values only: JavaScript's null and undefined are left out.
  private func plist(_ values: [String: Any]) -> [String: Any] {
    values.compactMapValues(plistValue)
  }

  private func plistValue(_ value: Any) -> Any? {
    switch value {
    case let dictionary as [String: Any]: return plist(dictionary)
    case let array as [Any]: return array.compactMap(plistValue)
    case is NSNull: return nil
    case is String, is NSNumber, is Date, is Data: return value
    default: return nil
    }
  }

  // MARK: WCSessionDelegate

  func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    queue.async { self.changed() }
  }

  func sessionDidBecomeInactive(_ session: WCSession) {
    queue.async { self.emit?("onState", self.state()) }
  }

  func sessionDidDeactivate(_ session: WCSession) {
    // Another watch was chosen in the Watch app: talk to that one.
    session.activate()
  }

  func sessionWatchStateDidChange(_ session: WCSession) {
    queue.async { self.changed() }
  }

  func sessionReachabilityDidChange(_ session: WCSession) {
    queue.async { self.emit?("onState", self.state()) }
  }

  func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    queue.async { self.receive(message, reply: replyHandler) }
  }

  func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    queue.async { self.receive(message, reply: nil) }
  }

  func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    queue.async {
      self.receive(userInfo, reply: nil)
    }
  }

  func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    queue.async { self.changed() }
  }

  func session(_ session: WCSession, didFinish userInfoTransfer: WCSessionUserInfoTransfer, error: Error?) {
    guard let id = userInfoTransfer.userInfo["deliveryId"] as? String,
          let attempt = userInfoTransfer.userInfo["transferAttempt"] as? String else { return }
    queue.async {
      // A callback from a cancelled copy must not fail the newer transfer of the same item.
      self.updateDelivery(id, error == nil ? "unconfirmed" : "failed", from: ["queued"], attempt: attempt)
    }
  }
}

/// Background time while the watch waits: iOS may otherwise suspend an app it woke for a message
/// before JavaScript has answered. Made and ended on any queue.
private final class BackgroundTime: @unchecked Sendable {
  /// Read and written on the main queue only.
  private var id = UIBackgroundTaskIdentifier.invalid

  init(_ name: String) {
    DispatchQueue.main.async {
      self.id = UIApplication.shared.beginBackgroundTask(withName: name) { self.endNow() }
    }
  }

  func end() {
    DispatchQueue.main.async { self.endNow() }
  }

  private func endNow() {
    guard id != .invalid else { return }
    UIApplication.shared.endBackgroundTask(id)
    id = .invalid
  }
}

struct WatchUnavailable: LocalizedError {
  var errorDescription: String? { "Your Apple Watch isn’t paired, or Squirmy isn’t installed on it." }
}
