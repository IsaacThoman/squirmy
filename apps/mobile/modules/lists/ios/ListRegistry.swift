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
    weak var view: ListView?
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

  func release(_ listId: String) {
    stores.removeValue(forKey: listId)
    shifts.withLock { _ = $0.removeValue(forKey: listId) }
  }

  func setSnapshot(_ listId: String, _ snapshot: ListSnapshot) {
    let store = store(listId)
    store.snapshot = snapshot
    store.view?.apply(snapshot: snapshot)
  }

  func update(_ listId: String, _ update: ItemsUpdate) {
    let store = store(listId)
    var changed: [String] = []
    for (id, content) in update.items where store.items[id] != content {
      store.items[id] = content
      changed.append(id)
    }
    for id in update.removed ?? [] where store.items.removeValue(forKey: id) != nil {
      changed.append(id)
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
