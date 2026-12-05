import Foundation
import Observation

/**
 * One screen's data, loaded the stale-while-revalidate way: the cached answer shows at once
 * (offline too), the server's replaces it when it comes. Make one per screen with `@State` and
 * start it from `.task`:
 *
 * ```swift
 * @State private var album = Loader<AlbumDetail>()
 * var body: some View {
 *   content.task { await album.load(app, .album(id)) }
 *     .refreshable { await album.load(app, .album(id), refresh: true) }
 * }
 * ```
 */
@MainActor
@Observable
final class Loader<Value: Decodable & Sendable> {
  private(set) var value: Value?
  /// Set only when there is nothing to show.
  private(set) var error: APIError?
  private(set) var isLoading = false
  /// The value shown is the cached one and the server has not answered yet (or could not be reached).
  private(set) var isStale = false
  /// When the value shown was fetched.
  private(set) var savedAt: Date?

  init(_ initial: Value? = nil) {
    value = initial
  }

  func load(_ app: AppModel, _ endpoint: Endpoint<Value>, maxAge: TimeInterval = 60, refresh: Bool = false) async {
    isLoading = true
    defer { isLoading = false }
    do {
      for try await cached in app.load(endpoint, maxAge: maxAge, refresh: refresh) {
        value = cached.value
        savedAt = cached.savedAt
        isStale = !cached.isFresh && Date().timeIntervalSince(cached.savedAt) >= maxAge
        error = nil
      }
    } catch {
      if value == nil { self.error = error.asAPIError }
    }
  }

  /// Changes the value shown (an optimistic edit).
  func update(_ change: (inout Value) -> Void) {
    guard var value else { return }
    change(&value)
    self.value = value
  }
}
