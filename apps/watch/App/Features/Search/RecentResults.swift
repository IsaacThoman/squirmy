import Foundation
import Observation

/**
 * What the wearer opened or played from Search, newest first, kept per account on this watch:
 * Search shows it as soon as it opens, with no keyboard first, as the iPhone's does ("recently
 * viewed results"). Typing on a watch is the slow part, so the way back to something is a tap.
 */
@MainActor
@Observable
final class RecentResults {
  static let shared = RecentResults()
  /// How many are kept.
  static let limit = 12

  private(set) var items: [SearchResult] = []
  @ObservationIgnored private var key: String?

  /// Reads the list for `account` (nil when signed out); call when Search appears.
  func load(for account: Account?) {
    let next = account.map { "search.recent.\($0.key)" }
    guard next != key else { return }
    key = next
    items = next.flatMap { UserDefaults.standard.data(forKey: $0) }.flatMap { try? JSONDecoder().decode([SearchResult].self, from: $0) } ?? []
  }

  /// The account signed out: nothing of it stays in memory, and with `wipe` (a sign-out, not an
  /// expired token) nothing on disk either, like the rest of the account's data.
  func signedOut(_ account: Account?, wipe: Bool) {
    if wipe, let account { UserDefaults.standard.removeObject(forKey: "search.recent.\(account.key)") }
    key = nil
    items = []
  }

  func add(_ result: SearchResult) {
    items = Array(([result] + items.filter { $0.key != result.key }).prefix(Self.limit))
    save()
  }

  func clear() {
    items = []
    save()
  }

  private func save() {
    guard let key else { return }
    if items.isEmpty {
      UserDefaults.standard.removeObject(forKey: key)
    } else if let data = try? JSONEncoder().encode(items) {
      UserDefaults.standard.set(data, forKey: key)
    }
  }
}
