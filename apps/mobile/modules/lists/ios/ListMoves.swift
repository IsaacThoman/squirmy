#if os(iOS)
import Foundation

/**
 * The arithmetic of carrying a row to another place: where a row may go (its own section, or
 * any section of its `moveGroup`), the order the list has while it is carried, and which row a
 * drop moved where. Plain data, so tests read it; `ListView` applies it.
 */
enum ListMoves {
  /** A section as a move sees it: its id, its rows, and whether rows can be dropped into it. */
  struct Section: Equatable {
    let id: String
    var items: [String]
    /** Rows of sections with the same group move between them; nil: only within the section. */
    let group: String?
    /** Its rows reorder (`SectionSpec.reorder`). */
    let reorders: Bool
  }

  /** A row dropped somewhere else: from where to where, and the row it now follows (nil: first). */
  struct Move: Equatable {
    let item: String
    let fromSection: String
    let toSection: String
    let from: Int
    let to: Int
    let after: String?
  }

  /**
   * Where a row carried from `original` may go when UIKit proposes `proposed`. In its own section,
   * anywhere; in another that reorders and shares its group, anywhere in it too. Proposed anywhere
   * else (a heading, the song playing, the history), it stays at the nearest end of the nearest
   * section it may go to. `sections` are as the list has them while the row is carried, the row
   * in `current`.
   */
  static func target(original: IndexPath, current: IndexPath, proposed: IndexPath, sections: [Section]) -> IndexPath {
    guard original.section < sections.count else { return current }
    let home = sections[original.section]
    let allowed = sections.indices.filter { index in
      index == original.section || (home.group != nil && sections[index].group == home.group && sections[index].reorders)
    }
    // How many places a section has for the row: one more than its rows, unless the row is among them.
    let places = { (index: Int) in sections[index].items.count + (index == current.section ? 0 : 1) }
    if allowed.contains(proposed.section) {
      return IndexPath(item: min(max(0, proposed.item), max(0, places(proposed.section) - 1)), section: proposed.section)
    }
    let above = allowed.last { $0 < proposed.section }
    let below = allowed.first { $0 > proposed.section }
    // The nearer of the two by sections; above when as near (the row was dragged down past it).
    if let above, below.map({ proposed.section - above <= $0 - proposed.section }) ?? true {
      return IndexPath(item: max(0, places(above) - 1), section: above)
    }
    return IndexPath(item: 0, section: below ?? original.section)
  }

  /** The sections with `item` taken from wherever it is and put at `at`: the order while it is carried there. */
  static func carrying(_ item: String, to at: IndexPath, in sections: [Section]) -> [Section] {
    guard at.section < sections.count else { return sections }
    var result = sections.map { section in
      var copy = section
      copy.items.removeAll { $0 == item }
      return copy
    }
    let items = result[at.section].items
    result[at.section].items.insert(item, at: min(max(0, at.item), items.count))
    return result
  }

  /**
   * The row a drop moved, from the sections before it and after it: into another section (a
   * row whose section changed), or within its own (the one row whose place changed). Nil when
   * nothing moved.
   */
  static func moved(before: [(id: String, items: [String])], after: [(id: String, items: [String])]) -> Move? {
    var sectionBefore: [String: (section: String, index: Int)] = [:]
    for section in before {
      for (index, item) in section.items.enumerated() { sectionBefore[item] = (section.id, index) }
    }
    for section in after {
      for (index, item) in section.items.enumerated() {
        guard let was = sectionBefore[item], was.section != section.id else { continue }
        return Move(item: item, fromSection: was.section, toSection: section.id, from: was.index, to: index,
                    after: index > 0 ? section.items[index - 1] : nil)
      }
    }
    let old = Dictionary(before.map { ($0.id, $0.items) }, uniquingKeysWith: { first, _ in first })
    for section in after {
      guard let was = old[section.id], was != section.items, let item = movedItem(was, section.items),
            let from = was.firstIndex(of: item), let to = section.items.firstIndex(of: item) else { continue }
      return Move(item: item, fromSection: section.id, toSection: section.id, from: from, to: to, after: to > 0 ? section.items[to - 1] : nil)
    }
    return nil
  }

  /** The one row a drag moved within a section: without it, the two orders are the same. */
  static func movedItem(_ before: [String], _ after: [String]) -> String? {
    guard before.count == after.count,
          let first = (0..<before.count).first(where: { before[$0] != after[$0] }) else { return nil }
    for candidate in [before[first], after[first]] where before.filter({ $0 != candidate }) == after.filter({ $0 != candidate }) {
      return candidate
    }
    return nil
  }

  /**
   * The row a drop carried into another section, as the next snapshot names it. The list's ids
   * can name the section (the queue's do), so the row arrives under a new id: the one id of
   * `section` in `next` that the list did not have, once `moved` has gone. Nil when there is no
   * such one id.
   */
  static func renamed(_ moved: String, into section: String, current: Set<String>, next: [(id: String, items: [String])]) -> String? {
    guard !next.contains(where: { $0.items.contains(moved) }), let items = next.first(where: { $0.id == section })?.items else { return nil }
    let arrived = items.filter { !current.contains($0) }
    return arrived.count == 1 ? arrived[0] : nil
  }
}
#endif
