import Foundation

/**
 * Applies `session:queueOps` to the queue held (see "Queue diffs" in the session contract),
 * ported from `applyQueueOps` in `packages/client-core/src/session/queue-ops.ts`. The server
 * diffs; clients only apply.
 */

/// The entry lists in the order refs are resolved against the base queue.
private let entryLists: [QueueListName] = [.manual, .queue, .history, .autoplayQueue, .playedInCycle]

private enum Item: Equatable {
  case entry(QueueEntry)
  case id(String)

  var key: String {
    switch self {
    case .entry(let entry): entry.id
    case .id(let id): id
    }
  }
}

/// The entries a ref may name: those inlined so far (the latest wins), then the base queue's, first of each id.
private final class Entries {
  private var inlined: [String: QueueEntry] = [:]
  private var base: [String: QueueEntry]?
  private let queue: SessionQueue

  init(_ queue: SessionQueue) { self.queue = queue }

  func get(_ id: String) -> QueueEntry? {
    inlined[id] ?? baseEntries()[id]
  }

  func inline(_ entry: QueueEntry) {
    inlined[entry.id] = entry
  }

  /// Built on the first ref only: most changes need none.
  private func baseEntries() -> [String: QueueEntry] {
    if let base { return base }
    var built: [String: QueueEntry] = [:]
    for list in entryLists {
      for entry in entries(of: queue, list) where built[entry.id] == nil { built[entry.id] = entry }
    }
    base = built
    return built
  }
}

private func entries(of queue: SessionQueue, _ list: QueueListName) -> [QueueEntry] {
  switch list {
  case .manual: queue.manual
  case .queue: queue.queue
  case .history: queue.history
  case .autoplayQueue: queue.autoplayQueue
  case .playedInCycle: queue.playedInCycle
  case .playOrder: []
  }
}

private func items(of queue: SessionQueue, _ list: QueueListName) -> [Item] {
  list == .playOrder ? queue.playOrder.map(Item.id) : entries(of: queue, list).map(Item.entry)
}

/**
 * The queue after `ops`, or nil when they do not apply: an index past the end, an unknown
 * ref, an item of the wrong kind for its list, a patch that changes an entry's id, or (when
 * `lengths` is given) lengths that differ afterwards. The caller then asks for the whole queue.
 */
public func applyQueueOps(_ base: SessionQueue, _ ops: [QueueOp], lengths: QueueLengths? = nil) -> SessionQueue? {
  let resolver = Entries(base)
  var lists: [QueueListName: [Item]] = [:]
  for op in ops {
    let list = listName(op)
    guard let applied = applyOp(op, lists[list] ?? items(of: base, list), resolver) else { return nil }
    lists[list] = applied
  }
  var result = base
  for (list, values) in lists {
    if list == .playOrder {
      var ids: [String] = []
      for value in values {
        guard case .id(let id) = value else { return nil }
        ids.append(id)
      }
      result.playOrder = ids
    } else {
      var listEntries: [QueueEntry] = []
      for value in values {
        guard case .entry(let entry) = value else { return nil }
        listEntries.append(entry)
      }
      switch list {
      case .manual: result.manual = listEntries
      case .queue: result.queue = listEntries
      case .history: result.history = listEntries
      case .autoplayQueue: result.autoplayQueue = listEntries
      case .playedInCycle: result.playedInCycle = listEntries
      case .playOrder: break
      }
    }
  }
  if let lengths, result.lengths != lengths { return nil }
  return result
}

private func listName(_ op: QueueOp) -> QueueListName {
  switch op {
  case .splice(let list, _, _, _), .removeIds(let list, _), .permute(let list, _, _), .patch(let list, _, _): list
  }
}

private func applyOp(_ op: QueueOp, _ items: [Item], _ entries: Entries) -> [Item]? {
  switch op {
  case .splice(let list, let at, let remove, let insert):
    guard at >= 0, remove >= 0, at + remove <= items.count else { return nil }
    var inserted: [Item] = []
    for item in insert {
      guard let resolved = resolve(list, item, entries) else { return nil }
      inserted.append(resolved)
    }
    return Array(items[..<at]) + inserted + Array(items[(at + remove)...])
  case .removeIds(_, let ids):
    let removed = Set(ids)
    return items.filter { !removed.contains($0.key) }
  case .permute(_, let at, let from):
    guard at >= 0, at + from.count <= items.count else { return nil }
    var seen = [Bool](repeating: false, count: from.count)
    for index in from {
      guard index >= 0, index < from.count, !seen[index] else { return nil }
      seen[index] = true
    }
    var result = items
    for (i, index) in from.enumerated() { result[at + i] = items[at + index] }
    return result
  case .patch(let list, let at, let entry):
    guard list != .playOrder, at >= 0, at < items.count else { return nil }
    guard let resolved = resolve(list, entry, entries), resolved.key == items[at].key else { return nil }
    var result = items
    result[at] = resolved
    return result
  }
}

private func resolve(_ list: QueueListName, _ item: QueueOpItem, _ entries: Entries) -> Item? {
  if list == .playOrder {
    if case .id(let id) = item { return .id(id) }
    return nil
  }
  switch item {
  case .id: return nil
  case .ref(let ref): return entries.get(ref).map(Item.entry)
  case .entry(let entry):
    entries.inline(entry)
    return .entry(entry)
  }
}
