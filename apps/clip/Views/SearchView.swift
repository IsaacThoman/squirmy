import SwiftUI

/// A namespace belongs to a single list. Opening the same album twice in
/// a stack can therefore return to two different covers.
struct JamRoute: Hashable {
  let page: JamPage
  let zoom: Namespace.ID?
  let preview: JamBrowsePreview?

  init(page: JamPage) {
    self.page = page
    self.zoom = nil
    self.preview = nil
  }

  init(item: LibraryItem, revision: Int, zoom: Namespace.ID?) {
    self.page = item.jamPage
    self.zoom = zoom
    self.preview = JamBrowsePreview(item: item, revision: revision)
  }

  @MainActor @ViewBuilder func destination<Content: View>(@ViewBuilder content: (JamPage) -> Content) -> some View {
    if let zoom {
      content(page).navigationTransition(.zoom(sourceID: "cover", in: zoom))
    } else {
      content(page)
    }
  }
}

private struct OpenJamRoute: EnvironmentKey {
  static let defaultValue: (JamRoute) -> Void = { _ in }
}

extension EnvironmentValues {
  var openJamRoute: (JamRoute) -> Void {
    get { self[OpenJamRoute.self] }
    set { self[OpenJamRoute.self] = newValue }
  }

  var openJamPage: (JamPage) -> Void {
    let open = openJamRoute
    return { open(JamRoute(page: $0)) }
  }
}

private extension JamSearchScope {
  var icon: String {
    switch self {
    case .catalog(.all): "magnifyingglass"
    case .catalog(.track): "music.note"
    case .catalog(.album): "square.stack"
    case .catalog(.artist): "music.mic"
    case .catalog(.lyrics): "quote.bubble"
    case .catalog(.credits): "person.2"
    case .playlists: "music.note.list"
    case .mixes: "waveform"
    }
  }

  var placeholder: String {
    switch self {
    case .catalog(.all): "Songs, albums, artists, playlists, mixes"
    case .catalog(.track): "Song titles"
    case .catalog(.album): "Album titles"
    case .catalog(.artist): "Artist names"
    case .catalog(.lyrics): "Words from the lyrics"
    case .catalog(.credits): "Songwriters, producers, players"
    case .playlists: "Playlist names"
    case .mixes: "Mix names"
    }
  }
}

struct JamSearch: View {
  let focusRequest: Int
  @State private var input = ""
  @State private var scope = JamSearchScope.catalog(.all)
  @State private var filter = JamFilter()
  @State private var filtering = false
  @State private var previous: [JamResult] = []
  // Guests' recents last only for this session and never update the host's history.
  @State private var recents: [JamResult] = []
  @State private var albums: [AlbumSummary]?
  @State private var index = JamSearchIndex.pending
  @State private var retry = 0
  @State private var focused = false
  @State private var blurRequest = 0
  @EnvironmentObject private var client: JamClient
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

  private var query: String { input.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var active: Bool { query.unicodeScalars.count >= 2 }
  private var shared: Bool { client.live?.allowLibraryEdits != nil }
  private var searchLibrary: Bool {
    shared && scope.usesLibrary && active && query.utf16.count <= 200 && (scope != .catalog(.all) || !filter.collectionOnly)
  }
  private var needsIndex: Bool {
    searchLibrary || (shared && !active && recents.contains(where: \.needsSummary))
  }

  var body: some View {
    let revision = client.libraryRevision
    JamTabPage { _, titleWidth in
      titleRow(width: titleWidth)
    } content: { _, row in
      VStack(spacing: 0) {
        VStack(spacing: 6) {
          if row == nil { titleRow(width: nil).frame(minHeight: 48) }
          BrowseSearchField(placeholder: shared ? scope.placeholder : "Songs, albums, artists", text: $input,
                            focusRequest: focusRequest, blurRequest: blurRequest, cancels: true,
                            textColor: .jamText, mutedColor: .jamMuted,
                            onFocusChange: { focused = $0 })
        }
        .padding(.horizontal, 22).padding(.top, row?.contentTop ?? 12).padding(.bottom, 12)
        .foregroundStyle(Color.jamText).buttonStyle(.plain)
        results.frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .sheet(isPresented: $filtering) {
      JamFilterEditor(draft: filter) { filter = $0 }
        .presentationDetents([.medium, .large])
    }
    .task(id: client.libraryRevision) {
      guard shared else { albums = []; return }
      let page = try? await client.api.library(.albums, sort: .recent, cursor: nil)
      guard !Task.isCancelled else { return }
      albums = JamSearchLibrary.representatives(page?.items ?? [])
    }
    // Typing another letter does not reload every playlist. A new Library
    // revision invalidates the in-memory index without disturbing the cursor.
    .task(id: needsIndex ? [revision, retry] : nil) {
      guard needsIndex, index.current(at: revision) == nil else { return }
      index = .pending
      do {
        try await Task.sleep(for: .milliseconds(190))
        let updated = try await JamSearchLibrary.load(client.api, revision: revision)
        try Task.checkCancellation()
        guard revision == client.libraryRevision, shared else { return }
        recents = JamSearchIndex.refreshed(recents, from: updated)
        index = .ready(updated)
      } catch {
        if !Task.isCancelled, revision == client.libraryRevision { index = .failed(revision: revision) }
      }
    }
  }

  private var landing: some View {
    let visible = index.visible(recents, at: client.libraryRevision, shared: shared)
    let showRecents = !visible.isEmpty || (!active && needsIndex)
    return SearchRows(items: Array(visible.prefix(10)), query: "", mixed: true, onSelect: remember,
                      header: showRecents ? AnyView(recentTitle) : nil,
                      footer: showRecents && focused ? nil : AnyView(SearchLanding(albums: albums, empty: !showRecents, blur: { blurRequest += 1 })))
  }

  @ViewBuilder private var results: some View {
    let library = index.current(at: client.libraryRevision)
    let libraryFailed = searchLibrary && index.canRetry(at: client.libraryRevision)
    let matches = searchLibrary ? library?.matches(query, scope: scope) ?? [] : []
    if !active {
      landing
        .modifier(RefreshSearchHearts(items: $recents))
        .onAppear { previous = [] }
    } else if query.utf16.count > 200 {
      RemoteEmpty(title: "Search Too Long", symbol: "text.magnifyingglass", message: "Try a shorter search.")
    } else if case .catalog(let kind) = scope {
      let search = JamQuery(text: query, scope: kind, filter: filter)
      ResultsList(query: search, previous: $previous, library: matches,
                  indexing: searchLibrary && library == nil && !libraryFailed,
                  retryLibrary: libraryFailed ? { retry += 1 } : nil,
                  landing: AnyView(landing), onSelect: remember, reset: reset)
        .id(search)
    } else if libraryFailed {
      RemoteEmpty(title: "Can’t Search", symbol: "wifi.slash", message: "Try searching again in a moment.") {
        Button("Retry") { retry += 1 }
      }
    } else if !matches.isEmpty {
      SearchRows(items: matches, query: query, mixed: false, onSelect: remember)
        .onChange(of: matches, initial: true) { previous = matches }
    } else if !shared || library != nil {
      RemoteEmpty(title: "No Results", symbol: "magnifyingglass", message: "Try another search.") {
        Button("Search Everything", action: reset)
      }
    } else {
      SearchPending(previous: previous, landing: AnyView(landing))
    }
  }

  private var recentTitle: some View {
    let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                                         : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
    return VStack(alignment: .leading, spacing: 0) {
      layout {
        Text("Recently Viewed").font(.title2.bold()).foregroundStyle(Color.jamText).accessibilityAddTraits(.isHeader)
        if !size.isAccessibilitySize { Spacer() }
        Button("Clear") { recents.removeAll() }
          .font(.subheadline).buttonStyle(.plain).foregroundStyle(Color.jamMuted).frame(minHeight: 44)
          .accessibilityLabel("Clear all recently viewed")
      }
      if !active && needsIndex && index.current(at: client.libraryRevision) == nil {
        if index.canRetry(at: client.libraryRevision) {
          LibraryRetry { retry += 1 }
        } else {
          ProgressView().accessibilityLabel("Refreshing Library").frame(maxWidth: .infinity, minHeight: 56)
        }
      }
    }
    .padding(.horizontal, 22).padding(.top, 8)
  }

  private func titleRow(width: CGFloat?) -> some View {
    let options: [JamSearchScope] = [.catalog(.all), .catalog(.track), .catalog(.artist), .catalog(.album)]
    return HStack(spacing: 12) {
      BrowseTitleMenu(title: scope == .catalog(.all) ? "Search" : scope.label, hint: "Chooses what Search finds",
                      size: width == nil ? 34 * min(scale, 1.3) : 34, singleLine: width != nil,
                      textColor: .jamText, chevronColor: .jamMuted) {
        Section { scopes(shared ? options + [.playlists, .mixes] : options) }
        Section("Words in Songs") { scopes([.catalog(.lyrics), .catalog(.credits)]) }
        if case .catalog = scope { Section { filters } }
      }
      .menuOrder(.fixed)
      .frame(width: width, alignment: .leading)
      if width != nil { Spacer(minLength: 0) }
      if case .catalog = scope, filter.collectionOnly { filters }
    }
    .foregroundStyle(Color.jamText).buttonStyle(.plain)
  }

  private func scopes(_ choices: [JamSearchScope]) -> some View {
    Picker(selection: $scope, label: EmptyView()) {
      ForEach(choices, id: \.self) { kind in
        Label(kind.label, systemImage: kind.icon).tag(kind)
      }
    }
    .pickerStyle(.inline)
  }

  private var filters: some View {
    Button { filtering = true } label: {
      Label("Filters", systemImage: filter.collectionOnly ? "line.3.horizontal.decrease.circle.fill" : "slider.horizontal.3")
    }
    .accessibilityValue(filter.collectionOnly ? "Collection only" : "All music")
  }

  private func reset() {
    scope = .catalog(.all)
    filter = JamFilter()
  }

  private func remember(_ item: JamResult) {
    blurRequest += 1
    recents.removeAll { $0.id == item.id }
    recents.insert(item, at: 0)
    recents = Array(recents.prefix(20))
  }
}

private struct LibraryRetry: View {
  let retry: () -> Void
  var body: some View {
    Button("Couldn’t Load Library · Retry", action: retry)
      .buttonStyle(.plain).foregroundStyle(Color.jamAccent).frame(maxWidth: .infinity, minHeight: 56)
  }
}

extension View {
  @ViewBuilder func jamGlass() -> some View {
    if #available(iOS 26, *) {
      glassEffect(.regular, in: .capsule)
    } else {
      background(.regularMaterial, in: Capsule())
    }
  }
}

private struct SearchRows: View {
  let items: [JamResult]
  let query: String
  let mixed: Bool
  let onSelect: (JamResult) -> Void
  var header: AnyView?
  var footer: AnyView?
  var more: (() -> Void)?
  private var source = JamListSource()

  var body: some View { results() }

  private func results() -> some View {
    var list = JamListContent()
    var slots = [String: AnyView]()
    if let header {
      list.addSection("header", slot: "header")
      slots["header"] = header
    }
    var offset = 0
    for (run, group) in JamSearchRun.group(items).enumerated() {
      let id = "results:\(run)"
      let start = offset
      let select: (Int) -> Void = { index in onSelect(items[start + index]) }
      switch group {
      case .songs(let tracks):
        let selection = JamSelection(tracks: tracks, context: .search(query))
        list.addSongs(selection, source: source, section: id, insetTrailing: 22, mixed: mixed, onSelect: select)
        offset += tracks.count
      case .collections(let rows):
        list.addCollections(rows, source: source, section: id, layout: .rows(42), onSelect: select, subtitle: { item in
          switch item {
          case .artist: "Artist"
          case .album(let album, _, _): "\(albumTypeLabel(album.type)) · \(album.artistCredit)"
          default: item.jamByline
          }
        })
        offset += rows.count
      case .note(let note): list.addNote(note, section: id)
      }
    }
    if let footer {
      list.addSection("footer", slot: "footer")
      slots["footer"] = footer
    }
    return JamNativeList(content: list, slots: slots, onEnd: more)
  }
}

/// The remote has no account genre directory. Use the same cover cards for
/// artists from albums the host has shared, without fetching each detail.
private struct SearchLanding: View {
  let albums: [AlbumSummary]?
  let empty: Bool
  let blur: () -> Void
  @State private var width: CGFloat = 0
  @Environment(\.displayScale) private var scale
  @EnvironmentObject private var client: JamClient
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let albums, !albums.isEmpty {
        Text("Browse by Artist").font(.title2.bold()).foregroundStyle(Color.jamText)
          .accessibilityAddTraits(.isHeader).padding(.top, 22).padding(.bottom, 12)
        if width > 0 { cards(albums) }
      } else if albums != nil && empty {
        RemoteEmpty(title: "Search Music", symbol: "magnifyingglass", message: "Find songs, albums and artists by name.")
          .padding(.top, 25)
      }
    }
    .padding(.horizontal, 22)
    .frame(maxWidth: .infinity, minHeight: 1, alignment: .leading)
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
  }

  private func cards(_ albums: [AlbumSummary]) -> some View {
    let grid = JamBrowseLayout.cards(width: width, count: albums.count, accessibility: size.isAccessibilitySize)
    let items = albums.compactMap { album -> BrowseCard? in
      guard let artist = album.artists.first else { return nil }
      let tone = Color(uiColor: UIColor(hex: JamCoverTone.hex(album.artwork)))
      return BrowseCard(id: artist.id, title: artist.name, width: grid.side, color: tone,
                        cover: client.artworkAPI.cover(album.artwork, size: JamBrowseLayout.artworkSize(grid.side, scale: scale)), dim: false)
    }
    return BrowseCardGrid(items: items, columns: grid.columns, quietColor: .jamMuted, radius: 12) { id in
      blur()
      open(.artist(id))
    }
  }
}

/// Keep the ordering, current scroll position, snippets and the participant's
/// own Recent list while the host or another guest changes hearts.
private struct RefreshSearchHearts: ViewModifier {
  @Binding var items: [JamResult]
  var originalRevision: Int?
  @EnvironmentObject private var client: JamClient

  private struct Request: Equatable {
    let revision: Int
    let ids: [String]
  }

  func body(content: Content) -> some View {
    let catalog = items.filter { !$0.isCollection }
    let request = Request(revision: client.libraryRevision, ids: catalog.map(\.id))
    content.task(id: request) {
      guard client.live?.libraryVersion != nil, originalRevision != request.revision, !catalog.isEmpty else { return }
      do {
        try await Task.sleep(for: .milliseconds(120))
        let updated = try await client.api.refreshedLikes(catalog)
        try Task.checkCancellation()
        guard request.revision == client.libraryRevision,
              request.ids == items.compactMap({ $0.isCollection ? nil : $0.id }) else { return }
        items = JamSearchLikes.merging(updated, into: items)
      } catch {
        if !Task.isCancelled { client.notice = "Couldn’t refresh Library hearts. Try again." }
      }
    }
  }
}

private struct JamFilterEditor: View {
  @State var draft: JamFilter
  let save: (JamFilter) -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("Genre", text: $draft.genre)
          Picker("Decade", selection: $draft.decade) {
            Text("Any").tag(nil as Int?)
            ForEach(Array(stride(from: Calendar.current.component(.year, from: Date()) / 10 * 10, through: 1900, by: -10)), id: \.self) { year in
              Text("\(String(year))s").tag(year as Int?)
            }
          }
          Picker("Quality", selection: $draft.quality) {
            Text("Any").tag(nil as String?)
            Text("Lossless").tag("lossless" as String?)
            Text("Hi-Res").tag("hi-res" as String?)
          }
          Toggle("Include Catalog", isOn: Binding(get: { !draft.collectionOnly }, set: { draft.catalog = $0 }))
            .disabled(draft.genreValue != nil || draft.decade != nil || draft.quality != nil)
        } footer: {
          Text("Genre, decade, and quality filters search the server’s collection only.")
        }
        Button("Reset") { draft = JamFilter() }
      }
      .navigationTitle("Filters")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Apply") {
            save(draft)
            dismiss()
          }
        }
      }
    }
  }
}

/// Hold the previous list while typing, including the first search over the
/// landing page. A slow result fades the stale rows without a second spinner.
private struct SearchPending: View {
  let previous: [JamResult]
  let landing: AnyView
  @State private var slow = false

  var body: some View {
    Group {
      if !previous.isEmpty {
        SearchRows(items: previous, query: "", mixed: true, onSelect: { _ in })
          .opacity(slow ? 0.6 : 1)
          .accessibilityHidden(slow)
      } else if slow {
        ProgressView().accessibilityLabel("Searching")
      } else {
        landing
      }
    }
    .allowsHitTesting(false)
    .task {
      do {
        try await Task.sleep(for: .milliseconds(300))
        slow = true
      } catch {}
    }
  }
}

private struct ResultsList: View {
  let query: JamQuery
  @Binding var previous: [JamResult]
  let library: [JamResult]
  let indexing: Bool
  let retryLibrary: (() -> Void)?
  let landing: AnyView
  let onSelect: (JamResult) -> Void
  let reset: () -> Void
  @EnvironmentObject private var client: JamClient
  @State private var items: [JamResult] = []
  @State private var page = 0
  @State private var retry = 0
  @State private var more = false
  @State private var loading = true
  @State private var failed = false
  @State private var catalogFailed = false
  @State private var completed: Request?
  @State private var firstRevision: Int?

  private struct Request: Equatable {
    let page: Int
    let retry: Int
  }

  var body: some View {
    let request = Request(page: page, retry: retry)
    let found = items + library
    let paging = !loading && more && !failed && !catalogFailed
    Group {
      if !found.isEmpty {
        SearchRows(items: found, query: query.text, mixed: query.scope == .all, onSelect: onSelect,
                   header: retryLibrary.map { AnyView(LibraryRetry(retry: $0)) },
                   footer: loading || failed || catalogFailed ? AnyView(footer) : nil,
                   more: paging ? { page += 1 } : nil)
          .onChange(of: found, initial: true) { previous = found }
      } else if loading || indexing {
        SearchPending(previous: previous, landing: landing)
      } else if failed || catalogFailed || retryLibrary != nil {
        RemoteEmpty(title: "Can’t Search", symbol: "wifi.slash", message: "Try searching again in a moment.") {
          Button("Retry") {
            if failed || catalogFailed { retry += 1 }
            retryLibrary?()
          }
        }
      } else {
        RemoteEmpty(title: "No Results", symbol: "magnifyingglass", message: "Try another search or change the filters.") {
          if query.scope != .all || query.filter.collectionOnly { Button("Search Everything", action: reset) }
        }
      }
    }
    .modifier(RefreshSearchHearts(items: $items, originalRevision: firstRevision))
    .scrollDismissesKeyboard(.immediately)
    .task(id: request) { await load(request) }
  }

  private var footer: some View {
    Group {
      if loading {
        ProgressView()
      } else if failed || catalogFailed {
        Button(catalogFailed ? "Catalog Unavailable · Retry" : "Search Failed · Retry") { retry += 1 }
      }
    }
    .frame(maxWidth: .infinity, minHeight: 56)
  }

  private func load(_ request: Request) async {
    guard completed != request else { return }
    completed = nil
    failed = false
    loading = true
    catalogFailed = false
    let prior = request.page == 0 ? [] : items
    let seen = Set(prior.map(\.id))
    let offset = request.page * JamResults.pageSize
    do {
      if offset == 0 {
        try await Task.sleep(for: .milliseconds(190))
        firstRevision = client.libraryRevision
      }
      var pending = true
      var attempts = 0
      while pending {
        let results = try await client.api.search(query.text, scope: query.scope, filter: query.filter, offset: offset)
        try Task.checkCancellation()
        items = prior + results.items.filter { !seen.contains($0.id) }
        more = results.hasMore && offset + JamResults.pageSize <= 450
        attempts += 1
        pending = results.status == .pending && attempts < 15
        catalogFailed = results.status == .failed || (results.status == .pending && !pending)
        if pending { try await Task.sleep(for: .milliseconds(900)) }
      }
      completed = request
    } catch {
      guard !Task.isCancelled else { return }
      failed = true
    }
    loading = false
  }
}
