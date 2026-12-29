import Foundation

/**
 * Applies `session:queueOps` to the queue held (see "Queue diffs" in the session contract),
 * ported from `applyQueueOps` in `packages/client-core/src/session/queue-ops.ts`. The server
 * diffs; clients only apply.
 */

/// The entry lists in the order refs are resolved against the base queue.
private let entryLists: [QueueListName] = [.manual, .queue, .history, .autoplayQueue, .playedInCycle]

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

/**
 * The queue after `ops`, or nil when they do not apply: an index past the end, an unknown
 * ref, an item of the wrong kind for its list, a patch that changes an entry's id, or (when
 * `lengths` is given) lengths that differ afterwards. The caller then asks for the whole queue.
 */
public func applyQueueOps(_ base: SessionQueue, _ ops: [QueueOp], lengths: QueueLengths? = nil) -> SessionQueue? {
  let resolver = Entries(base)
  var result = base
  for op in ops {
    let list: QueueListName
    switch op {
    case .splice(let name, _, _, _), .permute(let name, _, _), .patch(let name, _, _), .removeIds(let name, _): list = name
    }
    if list == .playOrder {
      if case .patch = op { return nil }
      guard apply(op, to: &result.playOrder, id: { $0 }, resolve: { item in
        if case .id(let id) = item { return id }
        return nil
      }) else { return nil }
    } else {
      func applyEntries(_ items: inout [QueueEntry]) -> Bool {
        apply(op, to: &items, id: { $0.id }) { item in
          switch item {
          case .entry(let entry):
            resolver.inline(entry)
            return entry
          case .ref(let id, let skipped):
            guard var entry = resolver.get(id) else { return nil }
            if let skipped { entry.skipped = skipped ? true : nil }
            return entry
          case .id: return nil
          }
        }
      }
      let applied: Bool = switch list {
      case .manual: applyEntries(&result.manual)
      case .queue: applyEntries(&result.queue)
      case .history: applyEntries(&result.history)
      case .autoplayQueue: applyEntries(&result.autoplayQueue)
      case .playedInCycle: applyEntries(&result.playedInCycle)
      case .playOrder: false
      }
      if !applied { return nil }
    }
  }
  if let lengths, result.lengths != lengths { return nil }
  return result
}

private func apply<Element>(_ op: QueueOp, to items: inout [Element], id: (Element) -> String, resolve: (QueueOpItem) -> Element?) -> Bool {
  switch op {
  case .splice(_, let at, let remove, let insert):
    guard at >= 0, at <= items.count, remove >= 0, remove <= items.count - at else { return false }
    var inserted: [Element] = []
    inserted.reserveCapacity(insert.count)
    for item in insert {
      guard let value = resolve(item) else { return false }
      inserted.append(value)
    }
    items.replaceSubrange(at..<at + remove, with: inserted)
  case .removeIds(_, let ids):
    let removed = Set(ids)
    items.removeAll { removed.contains(id($0)) }
  case .permute(_, let at, let from):
    guard at >= 0, at <= items.count, from.count <= items.count - at else { return false }
    var seen = [Bool](repeating: false, count: from.count)
    var reordered: [Element] = []
    reordered.reserveCapacity(from.count)
    for index in from {
      guard from.indices.contains(index), !seen[index] else { return false }
      seen[index] = true
      reordered.append(items[at + index])
    }
    items.replaceSubrange(at..<at + from.count, with: reordered)
  case .patch(_, let at, let entry):
    guard items.indices.contains(at), let value = resolve(entry), id(value) == id(items[at]) else { return false }
    items[at] = value
  }
  return true
}
