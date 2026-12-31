import Foundation
import Observation
import SwiftUI

/**
 * A long list's data, a page at a time: the first page the stale-while-revalidate way (the
 * saved one at once, offline too, then the server's), the next ones as the list nears its end.
 * Libraries run to thousands of songs, so a list never asks for all of them up front.
 *
 * ```swift
 * @State private var albums = PagedLoader<AlbumSummary> { .albumListPage(cursor: $0) }
 * List { ForEach(albums.items) { … }.onAppear(…); LoadMoreRow(loader: albums) }
 *   .task { await albums.load(app) }
 * ```
 */
@MainActor
@Observable
final class PagedLoader<Item: Codable & Sendable & Identifiable> where Item.ID: Sendable {
  private(set) var items: [Item] = []
  /// Set only when nothing could be shown.
  private(set) var error: APIError?
  /// The first page is on its way and nothing is shown yet.
  private(set) var isLoading = false
  private var nextPageTask: Task<Void, Never>?
  var isLoadingMore: Bool { nextPageTask != nil }
  /// A later page failed; the end of the list offers to try again.
  private(set) var moreFailed = false
  /// The first answer (saved or the server's) has come.
  private(set) var hasLoaded = false
  private(set) var nextCursor: String?

  @ObservationIgnored private var page: (String?) -> Endpoint<Page<Item>>
  /// Bumped when the list starts again (a new sort), so answers for the old one are dropped.
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private var firstPageCount = 0
  private var prefetchWindow: Int { 12 }

  init(_ page: @escaping (String?) -> Endpoint<Page<Item>>) {
    self.page = page
  }

  var hasMore: Bool { nextCursor != nil }
  var isEmpty: Bool { hasLoaded && items.isEmpty && error == nil }

  /// Starts the list again from another endpoint (a new sort): the old items stay until the new ones come.
  func reset(_ app: AppModel, _ page: @escaping (String?) -> Endpoint<Page<Item>>) async {
    self.page = page
    await load(app, refresh: false, replacing: true)
  }

  func load(_ app: AppModel, refresh: Bool = false) async {
    await load(app, refresh: refresh, replacing: false)
  }

  private func load(_ app: AppModel, refresh: Bool, replacing: Bool) async {
    generation += 1
    nextPageTask?.cancel()
    nextPageTask = nil
    if replacing { nextCursor = nil }
    let run = generation
    let account = app.accountGeneration
    error = nil
    isLoading = items.isEmpty
    moreFailed = false
    var replaced = false
    defer { if run == generation { isLoading = false } }
    do {
      for try await cached in app.load(page(nil), refresh: refresh) {
        guard run == generation, account == app.accountGeneration else { return }
        takeFirst(cached.value, replacing: replacing && !replaced)
        replaced = true
        hasLoaded = true
        error = nil
      }
    } catch {
      guard run == generation, account == app.accountGeneration else { return }
      hasLoaded = true
      if items.isEmpty || replacing { self.error = error.asAPIError }
    }
  }

  /// The first page: a fresh one replaces the saved one, keeping later pages already read when they still follow on.
  private func takeFirst(_ first: Page<Item>, replacing: Bool) {
    let uniqueFirst = unique(first.items)
    if !replacing, items.count > firstPageCount, uniqueFirst.map(\.id) == items.prefix(firstPageCount).map(\.id) {
      items.replaceSubrange(0..<firstPageCount, with: uniqueFirst)
    } else {
      items = uniqueFirst
      nextCursor = first.nextCursor
    }
    firstPageCount = uniqueFirst.count
  }

  /// Row prefetch, Load more and Shuffle all await the same in-flight page.
  func loadMore(_ app: AppModel) async {
    guard !Task.isCancelled else { return }
    if let nextPageTask { return await nextPageTask.value }
    guard let cursor = nextCursor else { return }
    let run = generation
    let account = app.accountGeneration
    moreFailed = false
    let task = Task {
      defer { if generation == run { nextPageTask = nil } }
      guard !Task.isCancelled else { return }
      do {
        for try await cached in app.load(page(cursor), maxAge: 300) {
          guard generation == run, account == app.accountGeneration, nextCursor == cursor, !Task.isCancelled else { return }
          var known = Set(items.map(\.id))
          items += cached.value.items.filter { known.insert($0.id).inserted }
          nextCursor = cached.value.nextCursor
          break
        }
      } catch {
        if generation == run, account == app.accountGeneration, nextCursor == cursor, !Task.isCancelled { moreFailed = true }
      }
    }
    nextPageTask = task
    await task.value
  }

  /// Reads pages until there are no more or `limit` items are in (Shuffle on a long list wants more than the first page).
  func loadAll(_ app: AppModel, upTo limit: Int) async {
    let run = generation
    while let cursor = nextCursor, generation == run, items.count < limit, !moreFailed, !Task.isCancelled {
      await loadMore(app)
      if nextCursor == cursor { break }
    }
  }

  /// Call as a row appears: the next page starts a little before the end, so the crown never waits.
  func appeared(index: Int, _ app: AppModel) {
    guard hasMore, !isLoadingMore, !moreFailed, items.indices.contains(index), index >= items.count - prefetchWindow else { return }
    Task { await loadMore(app) }
  }

  /// Rows without an index need only check the last few items.
  func appeared(_ item: Item, _ app: AppModel) {
    guard hasMore, let index = items.suffix(prefetchWindow).firstIndex(where: { $0.id == item.id }) else { return }
    appeared(index: index, app)
  }

  /// An optimistic edit of the items shown.
  func update(_ change: (inout [Item]) -> Void) {
    change(&items)
  }

  private func unique(_ list: [Item]) -> [Item] {
    var seen = Set<Item.ID>()
    return list.filter { seen.insert($0.id).inserted }
  }
}

/// The end of a paged list: the next rows' shapes while they come, Load more when they failed.
struct LoadMoreRow<Item: Codable & Sendable & Identifiable>: View where Item.ID: Sendable {
  let loader: PagedLoader<Item>
  @Environment(AppModel.self) private var app

  var body: some View {
    Group {
      if loader.moreFailed {
        Button { Task { await loader.loadMore(app) } } label: {
          Label("Load more", systemImage: "arrow.clockwise").frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
      } else if loader.hasMore {
        SkeletonRows(count: 2)
          .task(id: loader.nextCursor) { await loader.loadMore(app) }
          .accessibilityLabel("Loading more")
      }
    }
    .listRowBackground(Color.clear)
    .listRowInsets(EdgeInsets(top: 2, leading: 0, bottom: 2, trailing: 0))
  }
}
