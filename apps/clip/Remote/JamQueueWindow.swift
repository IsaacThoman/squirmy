#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// One window over all the queue's sections, as in queueNear in queueList.ts.
/// The native list reports whole chunks. Keep the next chunk's summaries
/// ready across a heading, and use the wider window only for cached rows.
struct JamQueueWindow {
  enum Behind: String, CaseIterable {
    case history, previous
    var prefix: String { self == .history ? "h:" : "p:" }

    func entries(in behind: (history: [QueueEntry], previous: [QueueEntry])) -> [QueueEntry] {
      self == .history ? behind.history : behind.previous
    }

    static func entry(_ item: String, in live: JamSnapshot?) -> (list: Behind, entry: QueueEntry)? {
      guard let live, let list = allCases.first(where: { item.hasPrefix($0.prefix) }),
            let entry = list.entries(in: live.behind).first(where: { $0.id == item.dropFirst(2) }) else { return nil }
      return (list, entry)
    }
  }

  struct Section {
    let id: String
    let items: [String]
    let entries: [QueueEntry]
    let start: Int
  }

  /// A scrub or an arriving cover should never rebuild thousands of row IDs.
  /// Compare the actual queue because a local prediction precedes its version.
  final class Cache {
    private var previous: (queue: SessionQueue?, autoplay: Bool, window: JamQueueWindow)?

    func window(_ live: JamSnapshot) -> JamQueueWindow {
      if let previous, previous.autoplay == live.state.autoplay, previous.queue == live.queue {
        return previous.window
      }
      let window = JamQueueWindow(live, reusing: previous?.window)
      previous = (live.queue, live.state.autoplay, window)
      return window
    }
  }

  let sections: [Section]
  private let home: Int

  init(_ live: JamSnapshot, reusing previous: JamQueueWindow? = nil) {
    var sections = [Section]()
    var start = 0
    func add(_ id: String, _ entries: [QueueEntry], item: (QueueEntry) -> String) {
      guard !entries.isEmpty else { return }
      let ids = previous?.sections.first { $0.id == id && $0.entries == entries }?.items ?? entries.map(item)
      sections.append(Section(id: id, items: ids, entries: entries, start: start))
      start += entries.count
    }
    let played = live.behind
    for list in Behind.allCases { add(list.rawValue, list.entries(in: played)) { list.prefix + $0.id } }
    home = start
    if let queue = live.queue {
      for list in live.visibleLists { add(list.rawValue, list.entries(in: queue), item: list.itemID) }
    }
    self.sections = sections
  }

  func forEach(near ranges: [String: [Int]], ahead: Int, _ visit: (Section, Range<Int>) -> Void) {
    var low = Int.max, high = -1
    for section in sections {
      guard let range = ranges[section.id], let first = range.first, let last = range.last else { continue }
      // An edit can shrink the section before UIKit reports its new range.
      let end = section.entries.count - 1
      low = min(low, section.start + max(0, min(end, first)))
      high = max(high, section.start + max(0, min(end, last)))
    }
    if low > high { low = home; high = home }
    for section in sections {
      let first = max(0, low - ahead - section.start)
      let end = min(section.entries.count, high + ahead + 1 - section.start)
      if first < end { visit(section, first..<end) }
    }
  }
}

extension QueueMoveList {
  // As in the phone's queueItemId, a row changes identity when it changes
  // section. An old Add to Queue swipe must never become Move to end.
  private var rowPrefix: String {
    switch self {
    case .manual: "m:"
    case .queue: "q:"
    case .autoplayQueue: "a:"
    }
  }

  func itemID(_ entry: QueueEntry) -> String { rowPrefix + entry.id }

  func entryID(_ item: String) -> String? {
    item.hasPrefix(rowPrefix) ? String(item.dropFirst(rowPrefix.count)) : nil
  }
}

extension JamSnapshot {
  func displayedUpcoming(_ item: String) -> JamUpcomingEntry? {
    guard let queue else { return nil }
    for list in visibleLists {
      guard let id = list.entryID(item) else { continue }
      let entries = list.entries(in: queue)
      guard let index = entries.firstIndex(where: { $0.id == id }) else { return nil }
      return JamUpcomingEntry(entry: entries[index], list: list, index: index, count: entries.count)
    }
    return nil
  }

  /// Both the carried row and its new neighbour must still belong to the
  /// sections UIKit saw. A vanished neighbour isn't a drop at the start.
  func queueDrop(_ item: String, from source: String, into destination: String,
                 after neighbour: String?) -> (entry: QueueEntry, target: JamQueueDestination)? {
    guard let row = displayedUpcoming(item), row.list.rawValue == source,
          let list = UpcomingList(rawValue: destination) else { return nil }
    let after = neighbour.flatMap(list.entryID)
    guard neighbour == nil || after != nil,
          let target = JamQueueDestination.place(entryID: row.entry.id, into: list, after: after, in: self) else { return nil }
    return (row.entry, target)
  }
}

extension JamUpcomingEntry {
  /// Manual entries move even when unavailable. Adding another copy needs a
  /// playable song. Use the same rule at touch-down and on release.
  func leadingSwipe(_ song: TrackSummary?) -> String? {
    guard canAppend else { return nil }
    if list == .manual { return "end" }
    return song != nil && canPlay(song) ? "last" : nil
  }
}
