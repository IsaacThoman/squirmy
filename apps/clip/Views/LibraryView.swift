import SwiftUI

private extension LibraryItem {
  var jamIsList: Bool {
    switch self {
    case .liked, .playlist, .mix: true
    case .artist, .album: false
    }
  }
}

private extension JamLibraryCategory {
  var title: String {
    switch self {
    case .items: "Library"
    case .playlists: "Playlists"
    case .mixes: "Mixes"
    case .albums: "Albums"
    case .artists: "Artists"
    case .tracks: "Songs"
    }
  }

  var symbol: String {
    switch self {
    case .items: "music.note.house"
    case .playlists: "music.note.list"
    case .mixes: "waveform"
    case .albums: "square.stack"
    case .artists: "music.mic"
    case .tracks: "music.note"
    }
  }
}

private extension JamLibrarySort {
  var label: String {
    switch self {
    case .played: "Recently Played"
    case .recent: "Recently Added"
    case .title: "Title"
    case .artist: "Artist"
    case .year: "Year"
    }
  }
}

/// Shared pagination for the grid, song lists and playlist picker. Keep the
/// previous page on screen if a refresh fails, with a retry at the bottom.
struct JamPaged<Item: Codable & Identifiable & Sendable, Content: View>: View where Item.ID: Sendable {
  let load: (JamAPI, String?) async throws -> Page<Item>
  @ViewBuilder let content: ([Item], JamPageFooter) -> Content
  @EnvironmentObject private var client: JamClient
  @State private var pages = JamLibraryPages<Item>()
  @State private var requested = 1
  @State private var attempt = 0
  @State private var loading = true
  @State private var failed = false

  var body: some View {
    let revision = client.libraryRevision
    content(pages.rows, JamPageFooter(loading: loading, failed: failed, more: pages.cursor != nil) {
      if failed { attempt += 1 } else { requested += 1 }
    })
    .task(id: [revision, requested, attempt]) {
      if pages.revision == revision && pages.count == requested && !failed { return }
      loading = true
      failed = false
      do {
        let result = try await pages.loaded(revision: revision, pageCount: requested) { cursor in
          try await load(client.api, cursor)
        }
        try Task.checkCancellation()
        pages = result
      } catch {
        if Task.isCancelled { return }
        failed = true
      }
      loading = false
    }
  }
}

struct JamPageFooter: View {
  let loading: Bool
  let failed: Bool
  let more: Bool
  let action: () -> Void
  var complete: Bool { !loading && !failed && !more }
  var loadMore: (() -> Void)? { !loading && !failed && more ? action : nil }

  var body: some View {
    if !complete {
      Group {
        if loading {
          ProgressView().accessibilityLabel("Loading Library")
        } else {
          Button(failed ? "Couldn’t Load Music · Try Again" : "Show More", action: action)
            .buttonStyle(.plain).foregroundStyle(Color.jamAccent)
        }
      }
      .frame(maxWidth: .infinity, minHeight: 56)
      .catalogRow()
    }
  }
}

private extension JamLibraryView {
  var title: String {
    switch self {
    case .large: "Large Grid"
    case .medium: "Grid"
    case .small: "Small Grid"
    case .list: "List"
    }
  }

  var symbol: String {
    switch self {
    case .large: "square.grid.2x2"
    case .medium: "square.grid.3x3"
    case .small: "square.grid.4x3.fill"
    case .list: "list.bullet"
    }
  }
}

struct JamLibrary: View {
  var retap = 0
  /// Home's Recently Added is the same browser, scoped to the server's
  /// collection. It has no personal categories, playlist index or pins.
  var collection = false
  @EnvironmentObject private var client: JamClient
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  @AppStorage("jam.libraryView") private var view = JamLibraryView.medium
  @State private var category = JamLibraryCategory.items
  @State private var order = JamLibrarySort.played
  @State private var songOrder = JamLibrarySort.recent
  @State private var searching = false
  @State private var input = ""
  @State private var blurRequest = 0
  @State private var resetRequest = 0
  private var source = JamListSource()

  private struct Feed: Equatable {
    let category: JamLibraryCategory
    let sort: JamLibrarySort
    let filtered: Bool
  }

  private struct Request: Equatable {
    let feed: Feed
    let revision: Int
    let pages: Int
    let attempt: Int
  }

  private struct Lookup: Equatable {
    let text: String
    let revision: Int
    let attempt: Int
  }

  // Keep the native list and its focused field mounted while the content
  // changes. Only publish a refresh after it reaches the user's current page.
  @State private var items = JamLibraryPages<LibraryItem>()
  @State private var songs = JamLibraryPages<TrackSummary>()
  @State private var pages = 1
  @State private var attempt = 0
  @State private var loaded: Request?
  @State private var failed: Request?
  @State private var expired: Feed?
  @State private var result: (lookup: Lookup, matches: SearchResults)?
  @State private var failedLookup: Lookup?
  @State private var index = JamSearchIndex.pending
  @State private var retry = 0

  private var sorts: [JamLibrarySort] {
    collection ? JamLibraryCategory.albums.sorts : category.sorts(filtered: client.api.supportsLibraryFilters)
  }
  private var query: JamLibraryQuery { JamLibraryQuery(input) }
  private var sort: JamLibrarySort {
    if category == .tracks { return songOrder }
    if category == .playlists || category == .mixes { return order == .played ? .played : .recent }
    return sorts.contains(order) ? order : .recent
  }
  private var feed: Feed { Feed(category: category, sort: sort, filtered: client.api.supportsLibraryFilters) }
  private var request: Request { Request(feed: feed, revision: client.libraryRevision, pages: pages, attempt: attempt) }
  private var lookup: Lookup? {
    let query = query
    guard collection || feed.filtered, category != .playlists, category != .mixes,
          query.ranked, query.text.utf16.count <= 200 else { return nil }
    return Lookup(text: query.text, revision: client.libraryRevision, attempt: retry)
  }

  var body: some View {
    if collection {
      GeometryReader { area in
        let width = area.size.width
        let option = view.effective(width: width, accessibility: type.isAccessibilitySize)
        library(width: width, option: option, row: nil)
          .jamPageChrome(grid: true, backLabel: "Back to Home") { controls(width: width, option: option, inline: true) }
      }
    } else {
      libraryTab
    }
  }

  private var libraryTab: some View {
    JamTabPage { width, titleWidth in
      titleRow(width: width, option: view.effective(width: width, accessibility: false), titleWidth: titleWidth)
    } content: { width, row in
      let option = view.effective(width: width, accessibility: type.isAccessibilitySize)
      if client.live?.allowLibraryEdits == nil {
        VStack(alignment: .leading, spacing: 0) {
          header(width: width, option: option, row: row)
          RemoteEmpty(title: "Library Unavailable", symbol: "music.note.list",
                      message: "This server doesn’t support a shared Library yet.")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      } else {
        library(width: width, option: option, row: row)
      }
    }
    .buttonStyle(.plain)
    .foregroundStyle(Color.jamText)
  }

  private func library(width: CGFloat, option: JamLibraryView, row: JamTabRow?) -> some View {
    let request = request
    let query = query
    let lookup = lookup
    let searchingLists = !collection && lookup != nil && category == .items
    let switching = loaded?.feed != request.feed
    let hold = switching && loaded != nil && failed != request && expired != request.feed && !searching
    let lists = searchingLists ? index.current(at: request.revision) : nil
    let shown: JamLibraryResults
    if let lookup, let result, result.lookup.text == lookup.text {
      let candidates = searchingLists ? lists?.items ?? items.rows.filter(\.jamIsList) : []
      shown = JamLibraryResults(result.matches, category: category, lists: query.collections(candidates))
    } else if switching && !hold {
      shown = JamLibraryResults()
    } else {
      shown = JamLibraryResults(items: query.collections(items.rows, sort: request.feed.sort), songs: query.songs(songs.rows))
    }
    let footer: JamPageFooter
    if let lookup {
      let missing = failedLookup == lookup || (searchingLists && index.canRetry(at: request.revision))
      let loading = !missing && (result?.lookup != lookup || (searchingLists && lists == nil))
      footer = JamPageFooter(loading: loading, failed: missing, more: false) { retry += 1 }
    } else {
      let more = !switching && (category == .tracks ? songs.cursor : items.cursor) != nil
      footer = JamPageFooter(loading: loaded != request && failed != request, failed: failed == request, more: more) {
        guard self.request == request else { return }
        if failed == request { attempt += 1 } else { pages += 1 }
      }
    }

    return content(width: width, option: option, row: row, shown: shown, footer: footer, hold: hold)
      .task(id: request) { await load(request) }
      .task(id: request.feed) {
        // As in LibraryList.ios, keep the old rows through a quick change of
        // sort or category. A slow host gets a skeleton after the grace period.
        expired = nil
        guard hold else { return }
        do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
        if loaded?.feed != request.feed { expired = request.feed }
      }
      .task(id: lookup) { if let lookup { await search(lookup) } }
      .task(id: searchingLists ? [request.revision, retry] : nil) {
        if searchingLists, lists == nil { await readLists(revision: request.revision) }
      }
      .task(id: footer.loadMore != nil && !query.empty && (category == .playlists || category == .mixes)) {
        // Playlists and saved mixes have no search route. Read their own
        // pages only, never the entire mixed library to find one title.
        if !query.empty, category == .playlists || category == .mixes { footer.loadMore?() }
      }
  }

  private func load(_ request: Request) async {
    guard loaded != request else { return }
    let api = client.api
    let feed = request.feed
    failed = nil
    do {
      // A create followed by an add (or several quick hearts) can publish
      // multiple revisions. Refresh the visible pages once the edits settle.
      if let loaded, loaded.feed == feed, loaded.revision != request.revision {
        try await Task.sleep(for: .milliseconds(100))
      }
      if feed.category == .tracks {
        let current = loaded?.feed == feed ? songs : JamLibraryPages<TrackSummary>()
        let next = try await current.loaded(revision: request.revision, pageCount: request.pages) {
          try await api.songs(liked: false, sort: feed.sort, cursor: $0, limit: 200)
        }
        guard !Task.isCancelled, self.request == request else { return }
        songs = next
        items = .init()
      } else {
        let current = loaded?.feed == feed ? items : JamLibraryPages<LibraryItem>()
        let next = try await current.loaded(revision: request.revision, pageCount: request.pages) { cursor in
          if collection {
            let page = try await api.collectionAlbums(sort: feed.sort, cursor: cursor)
            return Page(items: page.items.map { .album($0, playedAt: nil, pinned: false) }, nextCursor: page.nextCursor)
          }
          return try await api.library(feed.category, sort: feed.sort, cursor: cursor)
        }
        guard !Task.isCancelled, self.request == request else { return }
        items = next
        songs = .init()
      }
      loaded = request
    } catch {
      if !Task.isCancelled, self.request == request { failed = request }
    }
  }

  private func search(_ lookup: Lookup) async {
    guard result?.lookup != lookup else { return }
    failedLookup = nil
    do {
      try await Task.sleep(for: .milliseconds(150))
      let matches: SearchResults
      if collection { matches = try await client.api.collectionMatches(lookup.text) }
      else { matches = try await client.api.libraryMatches(lookup.text) }
      guard !Task.isCancelled, self.lookup == lookup else { return }
      result = (lookup, matches)
    } catch {
      if !Task.isCancelled, self.lookup == lookup { failedLookup = lookup }
    }
  }

  private func readLists(revision: Int) async {
    index = .pending
    do {
      try await Task.sleep(for: .milliseconds(150))
      let lists = try await JamSearchLibrary.load(client.api, revision: revision)
      guard !Task.isCancelled, client.libraryRevision == revision else { return }
      index = .ready(lists)
    } catch {
      if !Task.isCancelled, client.libraryRevision == revision { index = .failed(revision: revision) }
    }
  }

  private func content(width: CGFloat, option: JamLibraryView, row: JamTabRow?,
                       shown: JamLibraryResults, footer: JamPageFooter, hold: Bool) -> some View {
    var list = JamListContent()
    list.addSection("header", slot: "header")
    var slots = ["header": AnyView(header(width: width, option: option, row: row))]
    let grid = JamBrowseLayout.grid(width: width, view: option, wrap: type >= .xxxLarge)
    let dismiss: (Int) -> Void = { _ in if searching { blurRequest += 1 } }
    let displayed = hold ? loaded?.feed ?? feed : feed
    if !shown.items.isEmpty {
      let canPin = !collection && lookup == nil && (displayed.category == .items || displayed.filtered)
      list.addCollections(shown.items, source: source, section: "library",
                          layout: option == .list ? .rows(50) : .grid(grid), canPin: canPin,
                          onSelect: dismiss, subtitle: { lookup == nil ? $0.jamSubtitle(sort: displayed.sort) : $0.jamByline })
    }
    if !shown.songs.isEmpty {
      if displayed.category == .items { list.addTitle("Songs", section: "found-songs", top: shown.items.isEmpty ? 0 : 18) }
      let selection = shown.selection(query: query, supportsLibraryFilters: displayed.filtered)
      list.addSongs(selection, source: source, insetTrailing: 22, onSelect: dismiss)
    }
    let filtered = !query.empty
    if !hold {
      if shown.empty && footer.loading && !filtered {
        let label = collection ? "Loading albums" : "Loading \(category.title.lowercased())"
        slots["footer"] = displayed.category == .tracks || option == .list
          ? AnyView(JamSkeletonRows(count: 14).accessibilityLabel(label))
          : AnyView(JamSkeletonGrid(layout: grid).accessibilityLabel(label))
      } else if shown.empty && footer.complete {
        slots["footer"] = AnyView(empty)
      } else if shown.capped && footer.complete {
        slots["footer"] = AnyView(Text("Showing the best 50 matches. Type more to narrow them down.")
          .font(.footnote).foregroundStyle(Color.jamMuted).padding(.horizontal, 22).padding(.vertical, 16))
      } else if footer.failed || footer.loading || ((filtered || shown.empty) && footer.more) {
        // A sparse page can have a cursor but no row to scroll into view.
        slots["footer"] = AnyView(footer)
      }
    }
    if slots["footer"] != nil { list.addSection("footer", slot: "footer") }
    let collectionCount = option == .list ? shown.items.count : (shown.items.count + grid.columns - 1) / grid.columns
    // The installed app can continue 300 songs beyond a tapped row. Fill
    // that window as rows come into view, without blocking a tap or draining
    // the library. One letter only narrows what's on the phone.
    let prefetch: ([String: [Int]]) -> Void = { ranges in
      guard !filtered, let more = footer.loadMore else { return }
      if let last = ranges["songs"]?.last, last >= shown.songs.count - JamSelection.songWindow, !shown.songs.isEmpty {
        more()
      } else if let last = ranges["library"]?.last, last >= collectionCount - 6, collectionCount > 0 {
        more()
      }
    }
    return JamNativeList(content: list, slots: slots, tabRow: row, tabRoot: !collection, homeRequest: retap,
                         resetRequest: resetRequest, onRange: prefetch, onEnd: filtered ? nil : footer.loadMore)
      .allowsHitTesting(!hold)
      .accessibilityHidden(hold)
  }

  private var empty: some View {
    if collection && query.empty {
      return RemoteEmpty(title: "Nothing on this server yet", symbol: "music.note.house",
                         message: "Music scanned from the server’s folders, uploaded or dropped in its inbox shows up here.")
    }
    let message: String
    switch category {
    case .items, .albums, .artists: message = "Save music to see it here."
    case .playlists: message = "Playlists the host saves appear here."
    case .mixes: message = "Mixes the host makes or saves appear here."
    case .tracks: message = "Saved songs and the songs on saved albums appear here."
    }
    let hint = query.text.utf16.count > 200 ? "Try a shorter search." : "Check the spelling or try a new search."
    return RemoteEmpty(title: query.empty ? "No \(category.title)" : "No Results",
                       symbol: query.empty ? category.symbol : "magnifyingglass", message: query.empty ? message : hint)
  }

  private func choose(_ change: () -> Void) {
    UISelectionFeedbackGenerator().selectionChanged()
    let current = feed
    change()
    if current != feed { pages = 1 }
    resetRequest += 1
  }

  private func titleRow(width: CGFloat, option: JamLibraryView, titleWidth: CGFloat?) -> some View {
    HStack(spacing: 12) {
      BrowseTitleMenu(title: category.title, hint: "Chooses what the Library shows",
                      size: titleWidth == nil ? 34 * min(scale, 1.3) : 34, singleLine: titleWidth != nil,
                      textColor: .jamText, chevronColor: .jamMuted) {
        Section {
          Picker(selection: Binding(get: { category }, set: { value in choose { category = value } }), label: EmptyView()) {
            ForEach(JamLibraryCategory.allCases, id: \.self) { group in
              Label(group.title, systemImage: group.symbol).tag(group)
            }
          }.pickerStyle(.inline)
        }
        if client.live?.allowLibraryEdits != nil {
          Section {
            Button { open(.liked) } label: { Label("Liked Songs", systemImage: "heart") }
          }
        }
      }
      .menuOrder(.fixed)
      .tint(.jamText)
      .frame(width: titleWidth, alignment: .leading)
      if titleWidth != nil { Spacer(minLength: 0) }
      if client.live?.allowLibraryEdits != nil { controls(width: width, option: option, inline: titleWidth != nil).jamGlass() }
    }
  }

  private func header(width: CGFloat, option: JamLibraryView, row: JamTabRow?) -> some View {
    let grid = !searching && category != .tracks && option != .list
    let caption: CGFloat = grid ? 23 : 16
    // Keep the guest's permission caption in the gap above the tiles. On
    // iPad the first cover starts four points under the other tabs' content.
    let top = row.map { max($0.top + 44, $0.contentTop + (grid ? 4 : 0) - caption - (searching ? 6 : 0)) }
    return VStack(alignment: .leading, spacing: 0) {
      if collection {
        Text("Recently Added")
          .font(.system(size: 34 * min(scale, 1.3), weight: .bold))
          .accessibilityAddTraits(.isHeader)
          .frame(minHeight: 48)
      } else if row == nil {
        titleRow(width: width, option: option, titleWidth: nil).frame(minHeight: 48)
      }
      if !collection, let editing = client.live?.allowLibraryEdits {
        HStack(spacing: 5) {
          Text(client.hostLibrary).lineLimit(1)
          Text("·")
          Text(editing ? "Can Edit" : "View Only").layoutPriority(1)
        }
        .font(.caption)
        .foregroundStyle(Color.jamMuted)
        .frame(minHeight: caption, alignment: .topLeading)
        .accessibilityElement(children: .combine)
      }
      if searching {
        BrowseSearchField(placeholder: collection ? "Find on this server" : "Find in the library",
                          text: $input, autoFocus: true, blurRequest: blurRequest,
                          textColor: .jamText, mutedColor: .jamMuted)
          .padding(.top, 6)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 22).padding(.top, collection ? 0 : top ?? 12)
    .padding(.bottom, searching ? 16 : collection ? caption : 0)
    .foregroundStyle(Color.jamText)
  }

  private func controls(width: CGFloat, option: JamLibraryView, inline: Bool) -> some View {
    let showViews = category != .tracks && !type.isAccessibilitySize
    let showSort = !sorts.isEmpty && lookup == nil
    let search = collection ? "Search this server" : "Search library"
    let close = collection ? "Close search of this server" : "Close library search"
    return HStack(spacing: 0) {
      if !collection && client.canEditLibrary {
        BrowseButton(label: "New Playlist", icon: "plus", textColor: .jamText, accentColor: .jamAccent) {
          guard client.canEditLibrary else { return }
          UISelectionFeedbackGenerator().selectionChanged()
          if searching { blurRequest += 1 }
          client.playlistPicker = JamPlaylistPicker(tracks: [])
        }
      }
      BrowseButton(label: searching ? close : search, icon: searching ? "xmark" : "magnifyingglass",
                   textColor: .jamText, accentColor: .jamAccent) {
        UISelectionFeedbackGenerator().selectionChanged()
        searching.toggle()
        if inline && searching { resetRequest += 1 }
        if !searching { input = "" }
      }
      if showViews || showSort {
        Menu {
          // Match NavChoices in the phone app. An inline Picker hides the
          // section headings that distinguish the two groups of checkmarks.
          if showSort {
            Section("Sort By") {
              ForEach(sorts, id: \.self) { value in
                Toggle(value.label, isOn: Binding(get: { sort == value }, set: { _ in
                  choose { if category == .tracks { songOrder = value } else { order = value } }
                }))
              }
            }
          }
          if showViews {
            Section("View As") {
              ForEach(JamLibraryView.choices(width: width), id: \.self) { value in
                Toggle(isOn: Binding(get: { option == value }, set: { _ in
                  choose { view = value }
                })) { Label(value.title, systemImage: value.symbol) }
              }
            }
          }
        } label: {
          BrowseSymbol(name: "ellipsis", size: 19, color: .jamText)
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .menuOrder(.fixed)
        .tint(.jamText)
        .accessibilityLabel(showSort && showViews ? "Sort and view" : showSort ? "Sort" : "View")
      }
    }
    .fixedSize()
  }
}

struct JamLibraryArt: View {
  let item: LibraryItem
  let size: CGFloat
  @EnvironmentObject private var client: JamClient
  @Environment(\.jamArtworkPage) private var artwork
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.displayScale) private var scale

  var body: some View {
    Art(art: item.coverArt(api: client.artworkAPI, side: size, scale: scale), size: size, dim: item.jamDim,
        theme: .jam(dark: scheme == .dark, artwork: artwork, high: contrast == .increased))
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }

  private struct Art: UIViewRepresentable {
    let art: CoverArt
    let size: CGFloat
    let dim: Bool
    let theme: ListTheme

    func makeUIView(context: Context) -> CollectionCoverView { CollectionCoverView() }
    func updateUIView(_ view: CollectionCoverView, context: Context) {
      view.configure(art, size: size, colors: ListColors(theme), dim: dim)
    }
    static func dismantleUIView(_ view: CollectionCoverView, coordinator: Void) { view.clear() }
  }
}
