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
    let count = requested
    let cursor = pages.revision == revision ? pages.cursor : nil
    content(pages.rows, JamPageFooter(loading: loading, failed: failed, cursor: cursor) {
      guard count == requested, revision == client.libraryRevision else { return }
      if failed { attempt += 1 } else { requested += 1 }
    })
    .task(id: [revision, requested, attempt]) {
      if pages.revision == revision && pages.count == requested && !failed { return }
      loading = true
      failed = false
      do {
        let result = try await pages.loaded(revision: revision, pageCount: count) { cursor in
          try await load(client.api, cursor)
        }
        guard !Task.isCancelled, count == requested, revision == client.libraryRevision else { return }
        pages = result
      } catch {
        guard !Task.isCancelled, count == requested, revision == client.libraryRevision else { return }
        failed = true
      }
      loading = false
    }
  }
}

struct JamPageFooter: View {
  let loading: Bool
  let failed: Bool
  var cursor: String?
  let action: () -> Void
  @Environment(\.jamArtworkPage) private var artwork
  private var ink = CatalogInk()
  var more: Bool { cursor != nil }
  var complete: Bool { !loading && !failed && !more }
  var loadMore: (() -> Void)? { !loading && !failed && more ? action : nil }

  var body: some View {
    if !complete {
      VStack(spacing: 2) {
        if loading {
          ProgressView().accessibilityLabel("Loading Library")
        } else {
          if failed { Text("Couldn’t load music.").font(.footnote).foregroundStyle(ink.muted) }
          BrowseButton(label: failed ? "Try again" : "Load more", title: failed ? "Try Again" : "Load More",
                       textColor: ink.text, accentColor: artwork ? ink.text : .jamAccent) {
            UISelectionFeedbackGenerator().selectionChanged()
            action()
          }
        }
      }
      .frame(maxWidth: .infinity, minHeight: 56)
      .catalogRow()
    }
  }
}

struct JamLoadFailure: View {
  let action: () -> Void

  var body: some View {
    RemoteEmpty(title: "Couldn’t Load Music", symbol: "wifi.exclamationmark",
                message: "Check your connection to the server.") {
      Button {
        UISelectionFeedbackGenerator().selectionChanged()
        action()
      } label: {
        Text("Try Again")
      }
      .buttonStyle(.glassProminent).controlSize(.large).tint(.jamAccent)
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
  @AppStorage("jam.libraryGridSize") private var previousGrid = JamLibraryView.medium
  @State private var category = JamLibraryCategory.items
  @State private var order = JamLibrarySort.played
  @State private var songOrder = JamLibrarySort.recent
  @State private var searching = false
  @State private var focusOnOpen = false
  @State private var focusRequest = 0
  @State private var input = ""
  @State private var blurRequest = 0
  @State private var resetRequest = 0
  @State private var keyboardFrame: CGRect = .zero
  @State private var listFrame: CGRect = .zero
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

  private struct FirstPage {
    let items: JamLibraryPages<LibraryItem>
    let songs: JamLibraryPages<TrackSummary>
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
  @State private var firstPages = JamBrowseCache<Feed, FirstPage>(lifetime: .seconds(30))
  @State private var answers = JamBrowseCache<String, SearchResults>()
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
    // Playlists have no sort UI and follow edit order via /library/playlists.
    if category == .playlists { return .recent }
    if category == .mixes { return order == .played ? .played : .recent }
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
          .jamPageChrome(grid: true) { controls(width: width, option: option, inline: true) }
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
    let hold = switching && (!items.rows.isEmpty || !songs.rows.isEmpty) && failed != request && expired != request.feed && !searching
    let lists = searchingLists ? index.current(at: request.revision) : nil
    let shown: JamLibraryResults
    if let lookup, let result, result.lookup.revision == lookup.revision,
       result.lookup.text == lookup.text || failedLookup != lookup {
      // useLibraryMatches keeps the last ranked results while the next term
      // is debounced. Current playlist and mix names can narrow immediately.
      let fallback = items.revision == lookup.revision ? items.rows : []
      let candidates = searchingLists ? lists?.items ?? fallback.filter(\.jamIsList) : []
      shown = JamLibraryResults(result.matches, category: category, lists: query.collections(candidates))
    } else if switching && !hold {
      shown = JamLibraryResults()
    } else {
      let displayed = loaded?.feed ?? request.feed
      shown = JamLibraryResults(items: query.collections(items.rows, sort: displayed.sort), songs: query.songs(songs.rows))
    }
    let footer: JamPageFooter
    if let lookup {
      let missing = failedLookup == lookup || (searchingLists && index.canRetry(at: request.revision))
      let loading = !missing && (result?.lookup != lookup || (searchingLists && lists == nil))
      footer = JamPageFooter(loading: loading, failed: missing) { retry += 1 }
    } else {
      let cursor = switching || loaded?.revision != request.revision ? nil : (category == .tracks ? songs.cursor : items.cursor)
      footer = JamPageFooter(loading: loaded != request && failed != request, failed: failed == request, cursor: cursor) {
        guard self.request == request else { return }
        if failed == request { attempt += 1 } else { pages += 1 }
      }
    }

    return content(width: width, option: option, row: row, shown: shown, footer: footer, hold: hold)
      .onAppear {
        // The installed Library's inline field refocuses when its screen
        // returns, but scrolling its header back into view never summons it.
        if searching { focusRequest += 1 }
      }
      .task(id: request) { await load(request) }
      .task(id: hold ? request.feed : nil) {
        // As in LibraryList.ios, keep the old rows through a quick change of
        // sort or category. A slow host gets a skeleton after the grace period.
        guard hold else { return }
        do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
        if feed == request.feed && loaded?.feed != request.feed { expired = request.feed }
      }
      .task(id: lookup) {
        if let lookup { await search(lookup) }
        else if self.lookup == nil { result = nil; failedLookup = nil }
      }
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
    guard !Task.isCancelled, self.request == request, loaded != request else { return }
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
          if feed.category == .playlists, feed.sort == .recent, api.supportsLibraryFilters, cursor == nil {
            do {
              return try await api.library(.playlists, sort: .recent, cursor: nil)
            } catch {
              // Pin metadata is optional; fall back to edit-ordered playlists if /library/items fails.
              guard !Task.isCancelled, (error as? JamFailure)?.terminal != true else { throw error }
              let page = try await api.playlists(cursor: nil)
              return Page(items: LibraryItem.playlistRows(page.items.map(\.summary), first: true, pins: []),
                          nextCursor: page.nextCursor)
            }
          }
          return try await api.library(feed.category, sort: feed.sort, cursor: cursor)
        }
        guard !Task.isCancelled, self.request == request else { return }
        items = next
        songs = .init()
      }
      loaded = request
      if request.pages == 1 {
        firstPages.store(FirstPage(items: items, songs: songs), for: feed, revision: request.revision)
      }
    } catch {
      if !Task.isCancelled, self.request == request { failed = request }
    }
  }

  private func search(_ lookup: Lookup) async {
    guard !Task.isCancelled, self.lookup == lookup, result?.lookup != lookup else { return }
    failedLookup = nil
    if let cached = answers.value(for: lookup.text, revision: lookup.revision) {
      result = (lookup, cached)
      return
    }
    do {
      try await Task.sleep(for: .milliseconds(150))
      let matches: SearchResults
      if collection { matches = try await client.api.collectionMatches(lookup.text) }
      else { matches = try await client.api.libraryMatches(lookup.text) }
      guard !Task.isCancelled, self.lookup == lookup else { return }
      result = (lookup, matches)
      answers.store(matches, for: lookup.text, revision: lookup.revision)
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
    let filtered = !query.empty
    let pageOnScroll = query.pagesOnScroll(in: category)
    if !shown.items.isEmpty {
      let ranked = lookup != nil
      let canPin = !collection && !ranked && (displayed.category == .items || displayed.filtered)
      list.addCollections(shown.items, source: source, section: "library",
                          layout: option == .list ? .rows(50) : .grid(grid), canPin: canPin,
                          onSelect: dismiss,
                          subtitle: { ranked ? $0.jamByline : $0.jamSubtitle(sort: displayed.sort) })
    }
    if !shown.songs.isEmpty {
      if displayed.category == .items { list.addTitle("Songs", section: "found-songs", top: 18) }
      let selection = shown.selection(query: query, supportsLibraryFilters: displayed.filtered)
      let remaining = !filtered && displayed.category == .tracks
        ? footer.cursor.map { JamSongPages(cursor: $0, list: .library(displayed.sort)) } : nil
      list.addSongs(selection, source: source, insetTrailing: 22, onSelect: dismiss, remaining: remaining)
    }
    if !hold {
      if shown.empty && footer.loading && !filtered {
        let label = collection ? "Loading albums" : "Loading \(category.title.lowercased())"
        slots["footer"] = displayed.category == .tracks || option == .list
          ? AnyView(JamSkeletonRows(count: 14).accessibilityLabel(label))
          : AnyView(JamSkeletonGrid(layout: grid).accessibilityLabel(label))
      } else if shown.empty && footer.failed {
        slots["footer"] = AnyView(JamLoadFailure(action: footer.action))
      } else if shown.empty && footer.complete {
        slots["footer"] = AnyView(empty)
      } else if shown.capped && footer.complete {
        slots["footer"] = AnyView(Text("Showing the best 50 matches. Type more to narrow them down.")
          .font(.footnote).foregroundStyle(Color.jamMuted).padding(.horizontal, 22).padding(.vertical, 16))
      } else if footer.failed || footer.loading || ((!pageOnScroll || shown.empty) && footer.more) {
        // A sparse page can have a cursor but no row to scroll into view.
        slots["footer"] = AnyView(footer)
      }
    }
    if slots["footer"] != nil { list.addSection("footer", slot: "footer") }
    return JamNativeList(content: list, slots: slots, tabRow: row, tabRoot: !collection, homeRequest: retap,
                         resetRequest: resetRequest, endRows: shown.songs.isEmpty ? 1 : 25,
                         onEnd: pageOnScroll ? footer.loadMore : nil)
      .transformEnvironment(\.jamContentBottom) { bottom in
        let clearance = keyboardOverlap
        if clearance > 0 { bottom = max(bottom ?? 0, clearance + 16) }
      }
      .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { listFrame = $0 }
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
        if searching { keyboardFrame = keyboardRect(from: note) }
      }
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
        keyboardFrame = .zero
      }
      .onChange(of: searching) { _, active in
        if !active { keyboardFrame = .zero }
      }
      .allowsHitTesting(!hold)
      .accessibilityHidden(hold)
  }

  private var keyboardOverlap: CGFloat {
    guard searching, !keyboardFrame.isEmpty, !listFrame.isEmpty else { return 0 }
    let hit = listFrame.intersection(keyboardFrame)
    guard !hit.isNull, hit.width >= listFrame.width * 0.5, keyboardFrame.maxY >= listFrame.maxY - 2 else { return 0 }
    return max(0, listFrame.maxY - keyboardFrame.minY)
  }

  private func keyboardRect(from notification: Notification) -> CGRect {
    guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return .zero }
    let scene = UIApplication.shared.connectedScenes.first { $0.activationState == .foregroundActive } as? UIWindowScene
    let window = scene?.keyWindow ?? scene?.windows.first
    return window?.convert(frame, from: nil) ?? frame
  }

  private var empty: some View {
    if collection && query.empty {
      return RemoteEmpty(title: "Nothing on this server yet", symbol: "music.note.house",
                         message: "Music scanned from the server’s folders, uploaded or dropped in its inbox shows up here.")
    }
    let message: String
    switch category {
    case .items, .albums, .artists:
      message = client.canEditLibrary ? "Save music to see it here." : "Music the host saves appears here."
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
    if current != feed {
      pages = 1
      expired = nil
      if let page = firstPages.value(for: feed, revision: client.libraryRevision) {
        items = page.items
        songs = page.songs
        failed = nil
        loaded = request
      }
    }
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
            Button {
              if searching { blurRequest += 1 }
              open(.liked)
            } label: { Label("Liked Songs", systemImage: "heart") }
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
                          text: $input, autoFocus: focusOnOpen, focusRequest: focusRequest, blurRequest: blurRequest,
                          textColor: .jamText, mutedColor: .jamMuted,
                          onFocusChange: { if $0 { focusOnOpen = false } })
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
        // Opening search creates a new field. Refocuses use focusRequest.
        focusOnOpen = searching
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
                  choose {
                    if value == .list { previousGrid = view.gridSize(previous: previousGrid) }
                    view = value
                  }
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
