import Foundation

/**
 * The queue's headings, in the words every Squirmy app uses (client-core's `context.ts`):
 * "Next in queue" for the songs queued by hand, "Next from: <the context's name>" for the rest
 * of what plays, "Previous from: …" for what lies behind it in this cycle.
 */
enum QueueHeadings {
  static let manual = "Next in queue"

  static func nextFrom(_ context: PlaybackContext?) -> String {
    contextTitle(context).map { "Next from: \($0)" } ?? "Next up"
  }

  static func previousFrom(_ context: PlaybackContext?) -> String {
    contextTitle(context).map { "Previous from: \($0)" } ?? "Previous"
  }

  /// The context's name as a player shows it; nil when there is nothing worth saying.
  static func contextTitle(_ context: PlaybackContext?) -> String? {
    guard let context else { return nil }
    let title = context.title?.trimmingCharacters(in: .whitespacesAndNewlines)
    let named = title.flatMap { $0.isEmpty ? nil : $0 }
    switch context.type {
    case .album, .playlist, .artist, .radio, .mix, .other: return named
    case .search: return named.map { "“\($0)”" }
    case .liked: return named ?? "Liked Songs"
    case .history: return named ?? "Recently played"
    }
  }

  /// `12 songs`.
  static func count(_ count: Int) -> String { plural(count, "song") }
}
