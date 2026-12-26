#if os(iOS)
import Foundation
import os

/**
 * What JavaScript has sent for each list, by the id it gave the list. A list's data can arrive
 * before its view is made, and outlives a view that is made again; the view reads it here.
 * Everything but `shift` is used on the main thread only.
 */
final class ListRegistry {
  static let shared = ListRegistry()

  final class Store {
    var snapshot: ListSnapshot?
    var items: [String: ItemContent] = [:]
    /**
     * Rows JavaScript dropped, kept until a snapshot without them is applied: one held back
     * while a row is carried still shows them, and would otherwise show them empty.
     */
    var retired = Set<String>()
    weak var view: ListView?
    /** Where the last view left the list, for the next view made of it to take up. */
    var place: ListView.Place?

    /** Forgets the dropped rows that the snapshot just applied no longer has. */
    func purgeRetired(keeping ids: Set<String>) {
      for id in retired where !ids.contains(id) { items.removeValue(forKey: id) }
      retired.subtract(retired.subtracting(ids))
    }
  }

  private var stores: [String: Store] = [:]
  /** How far each list's `home` is from the top of its view, for the sync `nowPlayingShift`. */
  private let shifts = OSAllocatedUnfairLock(initialState: [String: Double]())

  func store(_ listId: String) -> Store {
    if let store = stores[listId] { return store }
    let store = Store()
    stores[listId] = store
    return store
  }

  /** The list's store, if it has one, without making one. */
  func existing(_ listId: String) -> Store? {
    stores[listId]
  }

  func release(_ listId: String) {
    stores.removeValue(forKey: listId)
    shifts.withLock { _ = $0.removeValue(forKey: listId) }
  }

  func setSnapshot(_ listId: String, _ sent: ListSnapshot) {
    let store = store(listId)
    // Sections whose ids didn't change come without them, and a page's ids as an append.
    let snapshot = sent.resolved(after: store.snapshot)
    store.snapshot = snapshot
    store.view?.apply(snapshot: snapshot)
  }

  func update(_ listId: String, _ update: ItemsUpdate) {
    let store = store(listId)
    var changed: [String] = []
    for (id, content) in update.items where store.items[id] != content {
      store.items[id] = content
      store.retired.remove(id)
      changed.append(id)
    }
    // A long list sends content only for the rows near the view and drops the rest as the view
    // moves on: they go here too, so the list holds only rows kept up to date (one held longer
    // would show what it showed then), and no more of them however far it is scrolled. While a
    // row is carried they wait, as a snapshot held back for the drop may still show them.
    let moving = store.view?.isMovingRows == true
    for id in update.removed ?? [] where store.items[id] != nil {
      if moving { store.retired.insert(id) } else { store.items.removeValue(forKey: id) }
    }
    // Every row id of a long list is thousands of strings: the set is made only when there is
    // something to forget.
    if !store.retired.isEmpty, store.view == nil || store.view?.isMovingRows == false {
      store.purgeRetired(keeping: Set(store.snapshot?.sections.flatMap { [$0.header].compactMap { $0 } + $0.items } ?? []))
    }
    if !changed.isEmpty { store.view?.itemsChanged(changed) }
  }

  func setShift(_ listId: String, _ shift: Double?) {
    shifts.withLock { $0[listId] = shift }
  }

  func shift(_ listId: String) -> Double? {
    shifts.withLock { $0[listId] }
  }
}
#endif
