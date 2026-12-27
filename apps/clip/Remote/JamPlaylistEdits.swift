import Combine
import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

struct JamPlaylistMove: Encodable, Sendable, Equatable {
  struct Anchor: Encodable, Sendable, Equatable {
    let itemId: String
    let side: String
  }

  /// An undo is valid only while this copy is still between the same neighbors.
  /// Inserts elsewhere can shift the index without changing that relationship.
  struct Source: Encodable, Sendable, Equatable {
    let previousId: String?
    let nextId: String?

    init<Row>(_ rows: [Row], at index: Int, id: KeyPath<Row, String>) {
      previousId = index > 0 ? rows[index - 1][keyPath: id] : nil
      nextId = index + 1 < rows.count ? rows[index + 1][keyPath: id] : nil
    }
  }

  let itemId: String
  let toIndex: Int
  let anchor: Anchor
  var expectedSource: Source?

  // Resolve the same two playlist item IDs as the server, even if an
  // intervening insert or removal has changed both indices.
  @discardableResult
  func apply(to rows: inout [PlaylistItem]) -> Bool {
    guard let from = rows.firstIndex(where: { $0.itemId == itemId }),
          let neighbor = rows.firstIndex(where: { $0.itemId == anchor.itemId }), from != neighbor else { return false }
    if let expectedSource, Source(rows, at: from, id: \.itemId) != expectedSource { return false }
    let to = neighbor - (from < neighbor ? 1 : 0) + (anchor.side == "after" ? 1 : 0)
    if from != to { rows.insert(rows.remove(at: from), at: to) }
    return true
  }
}

/// An editing session's starting order and the order shown after all drops.
/// A playlist can contain two copies of a recording, each with its own item ID.
struct JamPlaylistDraft {
  private var original: [String]
  private(set) var rows: [PlaylistItem]

  init(_ items: [PlaylistItem]) {
    original = items.map(\.itemId)
    rows = items
  }

  /// Preview the host's first four distinct album covers. A single cover may be custom.
  func preview(_ playlist: PlaylistSummary) -> PlaylistSummary {
    guard playlist.artworks.count > 1 else { return playlist }
    var albums = Set<String>()
    var covers = [Artwork]()
    for row in rows {
      guard let album = row.track.album, let art = album.artwork, albums.insert(album.id).inserted else { continue }
      covers.append(art)
      if covers.count == 4 { break }
    }
    guard covers.count == playlist.artworks.count else { return playlist }
    var preview = playlist
    preview.artworks = covers
    return preview
  }

  @discardableResult
  mutating func move(_ item: String, after: String?) -> JamPlaylistMove? {
    guard let from = rows.firstIndex(where: { $0.itemId == item }), after != item else { return nil }
    var to = 0
    if let after {
      guard let neighbor = rows.firstIndex(where: { $0.itemId == after }) else { return nil }
      to = neighbor < from ? neighbor + 1 : neighbor
    }
    guard from != to else { return nil }
    rows.insert(rows.remove(at: from), at: to)
    let anchor = JamPlaylistMove.Anchor(itemId: after ?? rows[1].itemId, side: after == nil ? "before" : "after")
    return JamPlaylistMove(itemId: item, toIndex: to, anchor: anchor)
  }

  mutating func apply(_ move: JamPlaylistMove) {
    move.apply(to: &rows)
  }

  /// Fold another listener's edits into both versions. Only undo the local
  /// ordering among rows that stayed in order on the host. Comparing in both
  /// directions protects either possible author of an ambiguous adjacent swap.
  mutating func refresh(_ latest: [PlaylistItem]) {
    let before = rows.map(\.itemId)
    let now = latest.map(\.itemId)
    rows = latest
    guard before != now else { return }
    guard original != before else { original = now; return }
    let stable = Self.inOrder(before, relativeTo: now).intersection(Self.inOrder(now, relativeTo: before))
    var target = latest
    for move in Self.restoreMoves(original: original.filter(stable.contains), current: now) {
      move.apply(to: &target)
    }
    original = target.map(\.itemId)
  }

  var restores: [JamPlaylistMove] {
    Self.restoreMoves(original: original, current: rows.map(\.itemId))
  }

  var changed: Bool { !rows.lazy.map(\.itemId).elementsEqual(original) }

  /// As in library/reorder.ts, keep a longest increasing subsequence and
  /// put each remaining item beside one already in place.
  static func restoreMoves(original: [String], current: [String]) -> [JamPlaylistMove] {
    guard original != current else { return [] }
    let present = Set(current)
    let wanted = original.filter(present.contains)
    let stays = inOrder(current, relativeTo: wanted)
    guard let first = wanted.first(where: stays.contains) else { return [] }
    var order = current
    var moves = [JamPlaylistMove]()
    for (index, item) in wanted.enumerated() where !stays.contains(item) {
      let anchor = JamPlaylistMove.Anchor(itemId: index == 0 ? first : wanted[index - 1], side: index == 0 ? "before" : "after")
      guard let from = order.firstIndex(of: item) else { continue }
      let source = JamPlaylistMove.Source(order, at: from, id: \.self)
      order.remove(at: from)
      guard let neighbor = order.firstIndex(of: anchor.itemId) else { return [] }
      let to = neighbor + (index == 0 ? 0 : 1)
      order.insert(item, at: to)
      moves.append(JamPlaylistMove(itemId: item, toIndex: to, anchor: anchor, expectedSource: source))
    }
    return moves
  }

  private static func inOrder(_ items: [String], relativeTo original: [String]) -> Set<String> {
    let ranks = Dictionary(original.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
    var tails = [(rank: Int, index: Int)]()
    var previous = Array(repeating: -1, count: items.count)
    for (index, id) in items.enumerated() {
      guard let rank = ranks[id] else { continue }
      var low = 0
      var high = tails.count
      while low < high {
        let middle = (low + high) / 2
        if tails[middle].rank < rank { low = middle + 1 } else { high = middle }
      }
      if low > 0 { previous[index] = tails[low - 1].index }
      if low == tails.count { tails.append((rank, index)) } else { tails[low] = (rank, index) }
    }
    var stays = Set<String>()
    var index = tails.last?.index ?? -1
    while index >= 0 {
      stays.insert(items[index])
      index = previous[index]
    }
    return stays
  }
}

/// A drop is visible immediately and starts a write. Only the first write
/// may be in flight. Done leaves those writes alone, ✕ waits for them.
@MainActor
final class JamPlaylistEdits: ObservableObject {
  struct Host {
    let allowed: @MainActor () -> Bool
    let write: @MainActor (JamPlaylistMove) async -> Int?
    let read: @MainActor () async -> [PlaylistItem]?
    var stale: @MainActor () -> Void = {}
  }

  @Published private(set) var draft: JamPlaylistDraft?
  @Published private(set) var editing = false
  @Published private(set) var worker: Task<Void, Never>?
  private var confirmed = [PlaylistItem]()
  private var pending = [JamPlaylistMove]()
  private var restore: UUID?
  private var savedAt = -1
  private var displayedAt = -1
  private var displayedOrder = [String]()

  func begin(_ rows: [PlaylistItem], revision: Int) {
    // Starting again stops any further restore moves. An already-sent
    // move stays in the chain and is part of the newly displayed order.
    restore = nil
    if draft == nil {
      confirmed = rows
      displayedAt = revision
      displayedOrder = rows.map(\.itemId)
    }
    draft = JamPlaylistDraft(draft?.rows ?? rows)
    editing = true
  }

  func refresh(_ rows: [PlaylistItem], revision: Int) {
    guard draft != nil, revision >= max(displayedAt, savedAt) else { return }
    displayedAt = revision
    displayedOrder = rows.map(\.itemId)
    confirmed = rows
    var visible = rows
    // A reload can land in the middle of a burst of drags. Reapply the
    // unacknowledged moves before showing the host's additions and removals.
    for move in pending { move.apply(to: &visible) }
    draft?.refresh(visible)
    releaseIfSettled()
  }

  @discardableResult
  func drop(_ item: String, after: String?, host: Host) -> Bool {
    guard editing, host.allowed(), let move = draft?.move(item, after: after) else { return false }
    pending.append(move)
    drain(host)
    return true
  }

  func done() {
    editing = false
    releaseIfSettled()
  }

  func cancel(host: Host) {
    guard editing else { return }
    editing = false
    guard host.allowed() else { return stop() }
    guard draft?.changed == true else { return releaseIfSettled() }
    restore = UUID()
    drain(host)
  }

  /// A disconnected or read-only guest must never resume old writes.
  func stop() {
    worker?.cancel()
    worker = nil
    editing = false
    restore = nil
    pending.removeAll()
    confirmed.removeAll()
    draft = nil
    savedAt = -1
    displayedAt = -1
    displayedOrder.removeAll()
  }

  private func releaseIfSettled() {
    // The library can change during an HTTP write. The page and its
    // acknowledgement may then share a revision but still differ in order.
    if !editing, worker == nil, displayedAt >= savedAt,
       draft?.rows.lazy.map(\.itemId).elementsEqual(displayedOrder) == true {
      draft = nil
      confirmed.removeAll()
      displayedOrder.removeAll()
    }
  }

  private func drain(_ host: Host) {
    guard worker == nil else { return }
    worker = Task {
      await run(host)
      guard !Task.isCancelled else { return }
      worker = nil
      releaseIfSettled()
    }
  }

  private func run(_ host: Host) async {
    var ticket: UUID?
    var restores = [JamPlaylistMove]()
    var expected: [String]?
    while !Task.isCancelled, !pending.isEmpty || restore != nil {
      guard host.allowed() else { return stop() }
      if pending.isEmpty, let request = restore {
        // Guest writes return only {ok}. Before undoing each drag check
        // the actual order, including other viewers' intervening changes.
        let latest = await host.read()
        guard !Task.isCancelled else { return }
        guard request == restore else { continue }
        guard host.allowed() else { return stop() }
        guard let latest else { restore = nil; return }
        if ticket != request || latest.map(\.itemId) != expected {
          ticket = request
          draft?.refresh(latest)
          restores = (draft?.restores ?? []).reversed()
        }
        confirmed = latest
        guard let move = restores.popLast() else { restore = nil; return }
        if restores.isEmpty { restore = nil }
        draft?.apply(move)
        expected = draft?.rows.map(\.itemId)
        pending.append(move)
      }
      guard let move = pending.first else { continue }
      // A destination may have disappeared while an earlier write was on
      // its way. Never send a new guessed index in place of a stale anchor.
      guard confirmed.contains(where: { $0.itemId == move.itemId }),
            confirmed.contains(where: { $0.itemId == move.anchor.itemId }) else {
        pending.removeAll()
        restore = nil
        draft?.refresh(confirmed)
        host.stale()
        return
      }
      let revision = await host.write(move)
      guard !Task.isCancelled else { return }
      guard host.allowed() else { return stop() }
      guard let revision else {
        // Stop at the first refusal, including a refusal during ✕.
        // Keep any earlier successful drops, discard the unconfirmed tail.
        pending.removeAll()
        restore = nil
        editing = false
        draft = JamPlaylistDraft(confirmed)
        return
      }
      move.apply(to: &confirmed)
      savedAt = revision
      pending.removeFirst()
    }
  }
}
