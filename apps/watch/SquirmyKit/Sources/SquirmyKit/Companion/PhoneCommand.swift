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

  public init(accountKey: String, action: Action, sentAt: Double?) {
    self.accountKey = accountKey
    self.action = action
    self.sentAt = sentAt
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
    self.init(accountKey: accountKey, action: action, sentAt: (message["sentAt"] as? NSNumber)?.doubleValue)
    deliveryId = message["deliveryId"] as? String
  }

  /// What it changes: a download and its removal are about the same thing, so the later one wins.
  var target: String {
    switch action {
    case .download(let kind, let id, _), .removeDownload(let kind, let id): "\(accountKey)|\(DownloadCollection.id(kind, id))"
    case .signOut: "\(accountKey)|signOut"
    }
  }
}

/**
 * The phone's commands as the watch has taken them: kept across launches, so a queued copy of one
 * already carried out is dropped even after the app was quit.
 */
public struct PhoneInbox: Codable, Sendable, Equatable {
  /// The newest `sentAt` taken for each target.
  private var newest: [String: Double] = [:]
  /// Downloads asked for while the watch was signed out, until their account signs in.
  public private(set) var waiting: [PhoneCommand] = []

  static let capacity = 200

  public init() {}

  /// Whether to carry the command out: false for a second copy, and for one older than what was already taken.
  public mutating func accept(_ command: PhoneCommand) -> Bool {
    // A message without a time cannot be told apart from its copy: carrying it out twice is harmless.
    guard let sentAt = command.sentAt else { return true }
    if let signOutAt = newest["\(command.accountKey)|signOut"], sentAt <= signOutAt { return false }
    if let last = newest[command.target], sentAt <= last { return false }
    newest[command.target] = sentAt
    if newest.count > Self.capacity, let oldest = newest.min(by: { $0.value < $1.value }) { newest[oldest.key] = nil }
    return true
  }

  /// A command for an account the watch is signed out of: a download waits for that account's
  /// sign-in, and its removal (or the account's sign-out) takes it back.
  public mutating func hold(_ command: PhoneCommand) {
    switch command.action {
    case .download:
      waiting.removeAll { $0.target == command.target }
      waiting.append(command)
      if waiting.count > Self.capacity { waiting.removeFirst(waiting.count - Self.capacity) }
    case .removeDownload:
      waiting.removeAll { $0.target == command.target }
    case .signOut:
      waiting.removeAll { $0.accountKey == command.accountKey }
    }
  }

  /// Keep this account’s requests until each download is committed. Tell the phone which
  /// requests were cancelled by signing in to a different account.
  mutating func downloadsForSignIn(accountKey: String) -> (pending: [PhoneCommand], ignored: [PhoneCommand]) {
    let ignored = waiting.filter { $0.accountKey != accountKey }
    waiting.removeAll { $0.accountKey != accountKey }
    return (waiting, ignored)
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
