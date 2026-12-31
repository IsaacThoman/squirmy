import Foundation

/**
 * What the iPhone app asks of the watch over WatchConnectivity: download this, remove that, sign
 * out (see the README's protocol table). The phone sends each one twice, at once while the watch
 * app is reachable and queued for when it is not, so the same one can arrive again, or an older
 * one after a newer; `PhoneInbox` sorts that out.
 */
public struct PhoneCommand: Codable, Sendable, Equatable {
  public enum Action: Codable, Sendable, Equatable {
    case download(kind: DownloadKind, id: String, title: String)
    case removeDownload(kind: DownloadKind, id: String)
    case signOut
  }

  /// The account it is for: `accountKey(serverURL:userId:)`.
  public var accountKey: String
  public var action: Action
  /// When the phone sent it, in seconds since 1970; both copies carry the same.
  public var sentAt: Double?
  /// Identifies the same outbox item across foreground, queued, and retried delivery.
  public var deliveryId: String?

  public init(accountKey: String, action: Action, sentAt: Double?, deliveryId: String? = nil) {
    self.accountKey = accountKey
    self.action = action
    self.sentAt = sentAt.flatMap { $0.isFinite ? $0 : nil }
    self.deliveryId = deliveryId.flatMap { $0.isEmpty ? nil : $0 }
  }

  /// From a `download.add`, `download.remove` or `signOut` message; nil for anything else or incomplete.
  public init?(message: [String: Any]) {
    guard let type = message["t"] as? String, let accountKey = message["accountKey"] as? String, !accountKey.isEmpty else { return nil }
    let kind = (message["kind"] as? String).flatMap(DownloadKind.init(rawValue:))
    let id = (message["id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    let action: Action
    switch (type, kind, id) {
    case ("signOut", _, _): action = .signOut
    case ("download.add", let kind?, let id?): action = .download(kind: kind, id: id, title: message["title"] as? String ?? "")
    case ("download.remove", let kind?, let id?): action = .removeDownload(kind: kind, id: id)
    default: return nil
    }
    let rawSentAt: Double?
    if let number = message["sentAt"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
      rawSentAt = number.doubleValue
    } else {
      rawSentAt = nil
    }
    self.init(
      accountKey: accountKey,
      action: action,
      sentAt: rawSentAt,
      deliveryId: message["deliveryId"] as? String
    )
  }

  /// What it changes: a download and its removal are about the same thing, so the later one wins.
  var target: String {
    switch action {
    case .download(let kind, let id, _), .removeDownload(let kind, let id): "\(accountKey)|\(DownloadCollection.id(kind, id))"
    case .signOut: "\(accountKey)|signOut"
    }
  }
}

public enum PhoneDeliveryResult: String, Codable, Sendable, Equatable, Hashable {
  case accepted
  case held
  case ignored
}

public struct PhoneDeliveryReceipt: Codable, Sendable, Equatable, Hashable {
  public var deliveryId: String
  public var result: PhoneDeliveryResult

  public init(deliveryId: String, result: PhoneDeliveryResult) {
    self.deliveryId = deliveryId
    self.result = result
  }
}

/**
 * The phone's commands as the watch has taken them: kept across launches, so a queued copy of one
 * already carried out is dropped even after the app was quit.
 */
public struct PhoneInbox: Codable, Sendable, Equatable {
  public enum SignedInDecision: Sendable, Equatable {
    /// Carry out the command now, then call `completeSignedIn(_:)` only after durable success.
    case execute
    /// Already resolved, declined, stale, or still held; no execution needed and receipt is queued.
    case handled(PhoneDeliveryResult)
  }

  /// The newest `sentAt` taken for each target.
  private var newest: [String: Double] = [:]
  /// Downloads asked for while the watch was signed out, until their account signs in.
  public private(set) var waiting: [PhoneCommand] = []
  /// Bounded terminal delivery outcomes (`accepted` or `ignored`), oldest first.
  private var outcomes: [PhoneDeliveryReceipt] = []
  /// Delivery receipts not yet handed to an activated WatchConnectivity session, oldest first.
  public private(set) var unsentReceipts: [PhoneDeliveryReceipt] = []

  static let capacity = 200

  private enum CodingKeys: String, CodingKey {
    case newest
    case waiting
    case outcomes
    case unsentReceipts
  }

  public init() {}

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    newest = try container.decodeIfPresent([String: Double].self, forKey: .newest) ?? [:]
    waiting = try container.decodeIfPresent([PhoneCommand].self, forKey: .waiting) ?? []
    outcomes = (try container.decodeIfPresent([PhoneDeliveryReceipt].self, forKey: .outcomes) ?? []).filter { $0.result != .held }
    unsentReceipts = try container.decodeIfPresent([PhoneDeliveryReceipt].self, forKey: .unsentReceipts) ?? []
  }

  /// The known outcome for this delivery: terminal outcomes persist across account changes and
  /// launches, while a currently held command reports `.held`.
  public func outcome(for command: PhoneCommand) -> PhoneDeliveryResult? {
    guard let id = command.deliveryId, !id.isEmpty else { return nil }
    if let recorded = outcomes.first(where: { $0.deliveryId == id }) { return recorded.result }
    if waiting.contains(where: { $0.deliveryId == id }) { return .held }
    return nil
  }

  /// Pure check matching `accept(_:)` without advancing the watermark.
  public func canAccept(_ command: PhoneCommand) -> Bool {
    if outcome(for: command) != nil { return false }
    // A message without a time cannot be told apart from its copy: carrying it out twice is harmless.
    guard let sentAt = command.sentAt else { return true }
    if let signOutAt = newest["\(command.accountKey)|signOut"], sentAt <= signOutAt { return false }
    if let last = newest[command.target], sentAt <= last { return false }
    return true
  }

  /// Whether to carry the command out: false for a second copy, and for one older than what was already taken.
  public mutating func accept(_ command: PhoneCommand) -> Bool {
    guard canAccept(command) else { return false }
    guard let sentAt = command.sentAt else { return true }
    newest[command.target] = sentAt
    if newest.count > Self.capacity, let oldest = newest.min(by: { $0.value < $1.value }) { newest[oldest.key] = nil }
    return true
  }

  /// A command for an account the watch is signed out of: a download waits for that account's
  /// sign-in, and its removal (or the account's sign-out) takes it back.
  public mutating func hold(_ command: PhoneCommand) {
    switch command.action {
    case .download:
      dropHeld { $0.target == command.target }
      waiting.append(command)
      if waiting.count > Self.capacity {
        let overflow = waiting.count - Self.capacity
        let evicted = Array(waiting.prefix(overflow))
        waiting.removeFirst(overflow)
        for dropped in evicted { recordTerminal(.ignored, for: dropped) }
      }
    case .removeDownload:
      dropHeld { $0.target == command.target }
    case .signOut:
      dropHeld { $0.accountKey == command.accountKey }
    }
  }

  /// Handles a command while signed out: replays known outcomes without re-execution, holds new
  /// downloads, applies new removals/sign-outs to held downloads, and marks stale commands ignored.
  @discardableResult
  public mutating func receiveSignedOut(_ command: PhoneCommand) -> PhoneDeliveryResult {
    if let existing = outcome(for: command) {
      replay(existing, for: command)
      return existing
    }
    guard accept(command) else {
      recordTerminal(.ignored, for: command)
      return .ignored
    }
    hold(command)
    switch command.action {
    case .download:
      queueReceipt(id: command.deliveryId, result: .held)
      return .held
    case .removeDownload, .signOut:
      recordTerminal(.accepted, for: command)
      return .accepted
    }
  }

  /// Decides how to handle a command while signed in without advancing the watermark ahead of
  /// durable work. Replays terminal outcomes across account changes, declines mismatches and stale
  /// commands as ignored, and keeps currently held downloads for the active account `.held`.
  public mutating func prepareSignedIn(_ command: PhoneCommand, accountKey: String, allowsSignOut: Bool) -> SignedInDecision {
    if let existing = outcome(for: command) {
      if existing == .held && command.accountKey != accountKey {
        if let id = command.deliveryId, !id.isEmpty, dropHeld(where: { $0.deliveryId == id }).isEmpty {
          recordTerminal(.ignored, for: command)
        }
        return .handled(.ignored)
      }
      replay(existing, for: command)
      return .handled(existing)
    }
    guard command.accountKey == accountKey,
          command.action != .signOut || allowsSignOut else {
      // Do not advance the `|signOut` watermark when sign-out was declined for an independent login.
      if command.action != .signOut { _ = accept(command) }
      recordTerminal(.ignored, for: command)
      return .handled(.ignored)
    }
    guard canAccept(command) else {
      recordTerminal(.ignored, for: command)
      return .handled(.ignored)
    }
    return .execute
  }

  /// Commits a signed-in command after durable success: advances the watermark, marks any
  /// superseded held commands ignored, and records the command accepted.
  public mutating func completeSignedIn(_ command: PhoneCommand) {
    _ = accept(command)
    switch command.action {
    case .download, .removeDownload:
      dropHeld { $0.target == command.target }
    case .signOut:
      dropHeld { $0.accountKey == command.accountKey }
    }
    recordTerminal(.accepted, for: command)
  }

  /// Commits a held download after durable success.
  public mutating func completeHeld(_ command: PhoneCommand) {
    if let id = command.deliveryId, !id.isEmpty {
      waiting.removeAll { $0.deliveryId == id }
    } else {
      waiting.removeAll { $0 == command }
    }
    recordTerminal(.accepted, for: command)
  }

  /// Keep this account’s requests until each download is committed. Mark requests cancelled by
  /// signing in to a different account ignored so retries and reloads preserve the true outcome.
  public mutating func downloadsForSignIn(accountKey: String) -> (pending: [PhoneCommand], ignored: [PhoneCommand]) {
    let ignored = dropHeld { $0.accountKey != accountKey }
    return (waiting, ignored)
  }

  /// Clears receipts only after they have been handed to an activated WatchConnectivity session.
  public mutating func markReceiptsSent(_ receipts: [PhoneDeliveryReceipt]) {
    guard !receipts.isEmpty else { return }
    let sent = Set(receipts)
    unsentReceipts.removeAll { sent.contains($0) }
  }

  @discardableResult
  private mutating func dropHeld(where predicate: (PhoneCommand) -> Bool) -> [PhoneCommand] {
    let dropped = waiting.filter(predicate)
    guard !dropped.isEmpty else { return [] }
    waiting.removeAll(where: predicate)
    for command in dropped { recordTerminal(.ignored, for: command) }
    return dropped
  }

  private mutating func replay(_ result: PhoneDeliveryResult, for command: PhoneCommand) {
    guard let id = command.deliveryId, !id.isEmpty else { return }
    if result != .held, let index = outcomes.firstIndex(where: { $0.deliveryId == id }) {
      let existing = outcomes.remove(at: index)
      outcomes.append(existing)
    }
    queueReceipt(id: id, result: result)
  }

  private mutating func recordTerminal(_ result: PhoneDeliveryResult, for command: PhoneCommand) {
    guard let id = command.deliveryId, !id.isEmpty else { return }
    if let index = outcomes.firstIndex(where: { $0.deliveryId == id }) {
      // Preserve the first terminal outcome; refresh recency and replay it.
      let existing = outcomes.remove(at: index)
      outcomes.append(existing)
      queueReceipt(id: id, result: existing.result)
      return
    }
    queueReceipt(id: id, result: result)
    outcomes.append(PhoneDeliveryReceipt(deliveryId: id, result: result))
    trimOutcomes()
  }

  private mutating func queueReceipt(id: String?, result: PhoneDeliveryResult) {
    guard let id, !id.isEmpty else { return }
    if let index = unsentReceipts.firstIndex(where: { $0.deliveryId == id }) {
      // Never flip or downgrade a terminal receipt already queued for delivery.
      if unsentReceipts[index].result != .held { return }
      unsentReceipts.remove(at: index)
    }
    unsentReceipts.append(PhoneDeliveryReceipt(deliveryId: id, result: result))
    trimUnsentReceipts()
  }

  private mutating func trimUnsentReceipts() {
    while unsentReceipts.count > Self.capacity {
      if let index = unsentReceipts.firstIndex(where: { $0.result == .held }) {
        unsentReceipts.remove(at: index)
      } else {
        unsentReceipts.removeFirst()
      }
    }
  }

  private mutating func trimOutcomes() {
    guard outcomes.count > Self.capacity else { return }
    let unsentIds = Set(unsentReceipts.map(\.deliveryId))
    while outcomes.count > Self.capacity {
      if let index = outcomes.firstIndex(where: { !unsentIds.contains($0.deliveryId) }) {
        outcomes.remove(at: index)
      } else {
        outcomes.removeFirst()
      }
    }
  }
}

extension AuthResponse {
  /// A phone may have approved the code with another account. Only discard the newly issued token.
  func checkedPairingSession(on server: URL, phoneAccountKey: String?, discard: (String) -> Void) -> AuthResponse? {
    if let phoneAccountKey, accountKey(serverURL: server, userId: user.id) != phoneAccountKey {
      discard(token)
      return nil
    }
    return self
  }
}

/**
 * The account's name in the WatchConnectivity protocol, written as the iPhone app writes it
 * (`accountKey` of its server address and user id): the server's root without a trailing slash,
 * with the scheme and host in lower case and any path a reverse proxy serves it under.
 */
public func accountKey(serverURL: URL, userId: String) -> String {
  "\(serverRoot(serverURL))|\(userId)"
}

/// `HTTPS://Music.Example.com/squirmy/` → `https://music.example.com/squirmy`.
public func serverRoot(_ url: URL) -> String {
  var text = url.absoluteString
  while text.hasSuffix("/") { text.removeLast() }
  guard let separator = text.range(of: "://") else { return text }
  let rest = text[separator.upperBound...]
  let path = rest.firstIndex(of: "/") ?? rest.endIndex
  return "\(text[..<separator.lowerBound].lowercased())://\(rest[..<path].lowercased())\(rest[path...])"
}
