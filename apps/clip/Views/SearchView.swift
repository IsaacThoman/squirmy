import SwiftUI

/// Each zoom belongs to one tile in one list. Opening the same album twice in
/// a stack can therefore return to two different covers.
struct JamRoute: Hashable {
  let page: JamPage
  let zoom: JamPageZoom?
  let preview: JamBrowsePreview?

  init(page: JamPage) {
    self.page = page
    self.zoom = nil
    self.preview = nil
  }

  init(item: LibraryItem, revision: Int, zoom: JamPageZoom?) {
    self.page = item.jamPage
    self.zoom = zoom
    self.preview = JamBrowsePreview(item: item, revision: revision)
  }

  @MainActor @ViewBuilder func destination<Content: View>(@ViewBuilder content: (JamPage) -> Content) -> some View {
    content(page).environment(\.jamPageZoom, zoom)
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
    case .mixes: "Mixes, genres, moods"
    }
  }
}

struct JamSearch: View {
  let focusRequest: Int
  @State private var input = ""
  @State private var scope = JamSearchScope.catalog(.all)
  @State private var filter = JamFilter()
  @State private var filtering = false
  // These live for the guest session only. No host history is read or written.
  @State private var recents: [JamResult] = []
  @State private var recentsRevision: Int?
  @State private var index = JamSearchIndex.pending
  @State private var indexRetry = 0
  @State private var directoryRetry = 0
  @State private var focused = false
  @State private var blurRequest = 0
  @State private var keyboardBottom: CGFloat?
  @State private var previous: JamSearchPreview?
  @State private var page: JamSearchPage?
  @State private var answers = JamBrowseCache<JamQuery, JamSearchPage>()
  @State private var request: Request?
  @State private var delayed = Wait.none
  @State private var cards: [SearchCard]?
  @State private var loadedDirectory: Directory?
  @State private var covers = [String: Artwork]()
  @State private var browseFailed = false
  @EnvironmentObject private var client: JamClient
  @Environment(\.dynamicTypeSize) private var size
  @Environment(\.jamContentBottom) private var contentBottom
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.colorSchemeContrast) private var contrast
  private var scale: CGFloat { ListMetrics.fontScale(UIContentSizeCategory(size)) }

  private struct Request: Equatable {
    let query: JamQuery
    var offset = 0
    var debounce = false
  }

  private struct Selection: Equatable {
    let text: String
    let catalog: JamQuery?
  }

  private enum Wait { case none, first, refinement }

  private struct Directory: Equatable {
    let revision: Int
    let genres: Bool
    let retry: Int
  }

  private var query: String { input.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var active: Bool { JamSearchKey.active(query) }
  private var tooLong: Bool { query.utf16.count > 200 }
  private var shared: Bool { client.live?.allowLibraryEdits != nil }
  private var genres: Bool { client.api.supportsLibraryFilters }
  private var catalog: JamQuery? {
    guard active, !tooLong, case .catalog(let kind) = scope else { return nil }
    return JamQuery(text: query, scope: kind, filter: filter)
  }
  private var searchLibrary: Bool {
    shared && !tooLong && scope.usesLibrary(for: query) && (scope != .catalog(.all) || !filter.collectionOnly)
  }
  private var needsIndex: Bool {
    searchLibrary || (shared && !active && recents.contains(where: \.needsSummary))
  }

  var body: some View {
    let revision = client.libraryRevision
    let directory = Directory(revision: revision, genres: genres, retry: directoryRetry)
    JamTabPage { _, titleWidth in
      titleRow(width: titleWidth)
    } content: { width, row in
      VStack(spacing: 0) {
        VStack(spacing: 6) {
          if row == nil { titleRow(width: nil).frame(minHeight: 48) }
          BrowseSearchField(placeholder: shared || scope != .catalog(.all) ? scope.placeholder : "Songs, albums, artists", text: $input,
                            focusRequest: focusRequest, blurRequest: blurRequest, cancels: true,
                            textColor: .jamText, mutedColor: .jamMuted,
                            onFocusChange: { focused = $0 })
        }
        .padding(.horizontal, 22).padding(.top, row?.contentTop ?? 12)
        .foregroundStyle(Color.jamText).buttonStyle(.plain)
        results(width: width, revision: revision)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .overlay(alignment: .top) { JamScrollEdge(solid: 0, fade: 12) }
      }
    }
    .sheet(isPresented: $filtering) {
      JamFilterEditor(draft: filter) { filter = $0 }
        .presentationDetents([.medium, .large])
    }
    .task(id: shared && client.connected ? directory : nil) {
      guard shared else { cards = []; loadedDirectory = nil; return }
      guard client.connected,
            loadedDirectory?.revision != directory.revision || loadedDirectory?.genres != directory.genres else { return }
      browseFailed = false
      do {
        let updated: [SearchCard]
        if directory.genres {
          let page = try await client.api.genres()
          updated = JamGenre.searchLanding(page.items).map {
            SearchCard(id: $0.name, title: $0.name, page: .genre($0.name, total: $0.albumCount))
          }
        } else {
          // Hosts predating the genre directory can still browse by artist.
          let albums = try await client.api.library(.albums, sort: .recent, cursor: nil)
          updated = JamSearchLibrary.representatives(albums.items).compactMap { album in
            guard let artist = album.artists.first else { return nil }
            return SearchCard(id: artist.id, title: artist.name, page: .artist(artist.id), art: album.artwork)
          }
        }
        guard !Task.isCancelled, directory.revision == client.libraryRevision, shared else { return }
        loadedDirectory = directory
        cards = updated
        covers = covers.filter { id, _ in updated.contains { $0.id == id } }
      } catch {
        if !Task.isCancelled { browseFailed = true }
      }
    }
    // Typing another letter does not reload every playlist. A new Library
    // revision invalidates the in-memory index without disturbing the cursor.
    // Reconnecting automatically retries an index load that failed offline.
    .task(id: needsIndex && client.connected ? [revision, indexRetry] : nil) {
      guard needsIndex, client.connected, index.current(at: revision) == nil else { return }
      index = .pending
      do {
        try await Task.sleep(for: .milliseconds(150))
        let updated = try await JamSearchLibrary.load(client.api, revision: revision)
        try Task.checkCancellation()
        guard revision == client.libraryRevision, shared else { return }
        recents = JamSearchIndex.refreshed(recents, from: updated)
        index = .ready(updated)
      } catch {
        if !Task.isCancelled, revision == client.libraryRevision { index = .failed(revision: revision) }
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { notification in
      keyboardBottom = keyboardInset(for: notification)
    }
    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
      keyboardBottom = nil
    }
    .onChange(of: active && !tooLong) { if !active || tooLong { previous = nil } }
    .onChange(of: shared) {
      guard !shared else { return }
      index = .pending
      previous = nil
      if scope == .playlists || scope == .mixes { scope = .catalog(.all) }
    }
    .onChange(of: Selection(text: query, catalog: catalog)) { before, next in
      guard before.catalog != next.catalog else { return }
      page = next.catalog.flatMap { answers.value(for: $0, revision: revision) }
      // A scope change asks with the already-settled term. Only typing
      // another term incurs the phone's 150ms debounce.
      request = page == nil ? next.catalog.map { Request(query: $0, debounce: before.text != $0.text) } : nil
    }
    .task(id: request) {
      if let request { await load(request) }
    }
  }

  /// Keep one native list throughout editing. A response changes only the
  /// rows, without rebuilding the scroll view or stealing keyboard focus.
  private func results(width: CGFloat, revision: Int) -> some View {
    let library = searchLibrary ? index.current(at: revision) : nil
    let libraryFailed = searchLibrary && index.canRetry(at: revision)
    let indexing = searchLibrary && library == nil && !libraryFailed
    let answer = page?.query == catalog ? page : catalog.flatMap { answers.value(for: $0, revision: revision) }
    let pending = catalog != nil && (answer == nil || request?.query == catalog)
    let found = scope == .catalog(.all)
      ? JamSearchPreview.mixed(answer?.items ?? [], scores: answer?.scores ?? [:], library: library, previous: previous,
                               query: query, revision: revision, pending: pending && answer?.failure == nil)
      : (answer?.items ?? []) + (library?.matches(query, scope: scope) ?? [])
    let waiting = active && !tooLong && found.isEmpty && (pending || indexing) && answer?.failure == nil
    let current = active && !tooLong && !waiting
      ? JamSearchPreview(text: query, scope: scope, items: found, revision: revision, filter: filter) : nil
    let kept = waiting ? previous?.rows(for: query, scope: scope, revision: revision, filter: filter, shared: shared) ?? [] : []
    let wait: Wait = waiting ? (kept.isEmpty ? .first : .refinement) : .none
    let landing = !active || (wait == .first && delayed != .first)
    let recent = Array(index.visible(recents, at: revision, shared: shared).prefix(10))
    let rows = landing ? recent : (waiting ? kept : found)
    let faded = wait == .refinement && delayed == .refinement
    let more: (() -> Void)?
    if !pending, let answer, answer.failure == nil, let offset = answer.next {
      more = {
        guard catalog == answer.query, page?.next == offset, request == nil else { return }
        request = Request(query: answer.query, offset: offset)
      }
    } else { more = nil }
    let retryAll = {
      if let answer, answer.failure != nil { request = Request(query: answer.query, offset: answer.offset) }
      if libraryFailed { indexRetry += 1 }
    }
    let hasRecent = !recent.isEmpty || (!active && needsIndex)
    let header: AnyView?
    let footer: AnyView?
    if landing {
      header = hasRecent ? AnyView(recentTitle) : nil
      footer = hasRecent && focused ? nil : AnyView(
        SearchLanding(cards: cards, covers: $covers, genres: genres, width: width, empty: !hasRecent,
                      failed: browseFailed, retry: { directoryRetry += 1 }, blur: { blurRequest += 1 })
      )
    } else if tooLong {
      header = AnyView(SearchNotice(title: "Search Too Long", message: "Try a shorter search."))
      footer = nil
    } else if waiting {
      header = kept.isEmpty ? AnyView(SearchBusy(first: true)) : nil
      footer = kept.isEmpty ? nil : AnyView(SearchBusy())
    } else if rows.isEmpty {
      if answer?.failure == .catalog {
        header = AnyView(SearchNotice(title: "Couldn’t Search the Catalog", message: "Nothing on your server matches “\(query)”.",
                                      retry: retryAll, busy: pending))
      } else if answer?.failure != nil || libraryFailed {
        header = AnyView(SearchNotice(title: "Search Isn’t Available", message: "Check your connection to the server.",
                                      retry: retryAll, busy: pending))
      } else {
        let narrow = scope != .catalog(.all) || filter.collectionOnly
        header = AnyView(SearchNotice(title: "No Results",
                                      message: narrow ? "Search everything, or try another spelling." : "Try a different song, album, or artist.",
                                      reset: narrow ? reset : nil))
      }
      footer = nil
    } else {
      if answer?.failure == .catalog {
        header = AnyView(SearchRetry(message: "Couldn’t search the catalog. Only music on your server is listed.", busy: pending, retry: retryAll))
      } else if answer?.failure == .search || libraryFailed {
        header = AnyView(SearchRetry(message: "Some results didn’t load.", busy: pending, retry: retryAll))
      } else {
        header = nil
      }
      if answer?.failure == .more {
        footer = AnyView(SearchRetry(message: "More results didn’t load.", busy: pending, retry: retryAll))
      } else {
        footer = pending ? AnyView(SearchBusy()) : nil
      }
    }
    let listBottom = focused ? (keyboardBottom ?? contentBottom) : contentBottom
    let heartTarget: RefreshSearchHearts.Target? = landing
      ? (recents.contains(where: { !$0.isCollection }) ? .recents : nil)
      : catalog.map(RefreshSearchHearts.Target.search)
    return SearchRows(items: rows, query: landing ? "" : query, mixed: landing || scope == .catalog(.all),
                      enabled: !faded, remember: { remember($0, fromLanding: landing) }, blur: { blurRequest += 1 },
                      header: header, footer: footer, more: more)
      .environment(\.jamContentBottom, listBottom)
      .opacity(faded ? 0.6 : 1)
      .accessibilityHidden(faded)
      .modifier(RefreshSearchHearts(items: landing ? $recents : Binding(get: { page?.items ?? [] }, set: { page?.items = $0 }),
                                    target: heartTarget,
                                    originalRevision: landing ? recentsRevision : answer?.revision))
      .onChange(of: current) {
        if let current { previous = current }
      }
      .task(id: wait) {
        // The phone times these separately. Typing through several terms
        // keeps the same timer, while a change of presentation starts anew.
        delayed = .none
        guard wait != .none else { return }
        do { try await Task.sleep(for: .milliseconds(wait == .first ? 400 : 300)) } catch { return }
        if !Task.isCancelled { delayed = wait }
      }
  }

  private func load(_ request: Request) async {
    let search = request.query
    guard !Task.isCancelled, self.request == request, search == catalog else { return }
    let initial = JamSearchPage(query: search, revision: client.libraryRevision)
    do {
      if request.debounce && page == nil { try await Task.sleep(for: .milliseconds(150)) }
      let deadline = ContinuousClock.now + .seconds(120)
      var waiting = false
      repeat {
        let result = try await client.api.search(search.text, scope: search.scope, filter: search.filter,
                                                 offset: request.offset, limit: search.limit, wait: waiting)
        try Task.checkCancellation()
        guard self.request == request, search == catalog else { return }
        // Another task may have refreshed earlier rows during the network read.
        var answer = page ?? initial
        answer.received(result, at: request.offset, libraryRevision: client.libraryRevision)
        page = answer
        if result.status == .ready, answer.revision == client.libraryRevision {
          answers.store(answer, for: search, revision: answer.revision)
        }
        waiting = result.status == .pending
        if waiting {
          guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
          try await Task.sleep(for: .milliseconds(150))
        }
      } while waiting
    } catch {
      guard !Task.isCancelled, self.request == request, search == catalog else { return }
      var answer = page ?? initial
      answer.failed(at: request.offset)
      page = answer
    }
    self.request = nil
  }

  private var recentTitle: some View {
    let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                                         : AnyLayout(HStackLayout(alignment: .center))
    return VStack(alignment: .leading, spacing: 0) {
      layout {
        Text("Recently Viewed").font(.system(size: 22 * scale, weight: .bold))
          .foregroundStyle(Color.jamText).accessibilityAddTraits(.isHeader)
        if !size.isAccessibilitySize { Spacer() }
        BrowseButton(label: "Clear all recently viewed", title: "Clear", textColor: .jamText, accentColor: .jamAccent) {
          UISelectionFeedbackGenerator().selectionChanged()
          recents.removeAll()
          recentsRevision = nil
        }
      }
      if !active && needsIndex && index.current(at: client.libraryRevision) == nil {
        if index.canRetry(at: client.libraryRevision) {
          SearchRetry(message: "Couldn’t load Library.", retry: { indexRetry += 1 })
        } else {
          ProgressView().accessibilityLabel("Refreshing Library").frame(maxWidth: .infinity, minHeight: 56)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 22).padding(.top, 6)
  }

  private func titleRow(width: CGFloat?) -> some View {
    let options: [JamSearchScope] = [.catalog(.all), .catalog(.track), .catalog(.album), .catalog(.artist)]
    return HStack(spacing: 12) {
      BrowseTitleMenu(title: scope == .catalog(.all) ? "Search" : scope.label, hint: "Chooses what Search finds",
                      size: width == nil ? 34 * min(scale, 1.3) : 34, singleLine: width != nil,
                      textColor: .jamText, chevronColor: .jamMuted) {
        Section { scopes(shared ? options + [.playlists] : options) }
        Section("Words in Songs") { scopes([.catalog(.lyrics), .catalog(.credits)]) }
        if shared {
          Section {
            scopes([.mixes])
            if case .catalog = scope { filters }
          }
        } else { Section { filters } }
      }
      .menuOrder(.fixed).tint(.primary)
      .frame(width: width, alignment: .leading)
      if width != nil { Spacer(minLength: 0) }
      if case .catalog = scope, filter.collectionOnly { filterButton }
    }
    .foregroundStyle(Color.jamText).buttonStyle(.plain)
  }

  private func scopes(_ choices: [JamSearchScope]) -> some View {
    Picker(selection: Binding(get: { scope }, set: { next in
      UISelectionFeedbackGenerator().selectionChanged()
      scope = next
    }), label: EmptyView()) {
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

  private var filterButton: some View {
    Button {
      UISelectionFeedbackGenerator().selectionChanged()
      filtering = true
    } label: {
      Label("Filters", systemImage: "line.3.horizontal.decrease.circle.fill")
        .font(browseLabelFont)
        .foregroundStyle(Color.jamAccent)
        .lineLimit(1)
        .padding(.horizontal, 14)
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .jamInteractiveGlass()
    .overlay { if reduceTransparency || contrast == .increased { Capsule().strokeBorder(.secondary, lineWidth: 1) } }
    .fixedSize()
    .accessibilityLabel("Filters")
    .accessibilityValue("Collection only")
  }

  private func reset() {
    scope = .catalog(.all)
    filter = JamFilter()
  }

  private func remember(_ item: JamResult, fromLanding: Bool) {
    if !fromLanding {
      let current = client.libraryRevision
      let pageIsCurrent = page?.revision == current
      if recents.isEmpty {
        recentsRevision = pageIsCurrent ? current : nil
      } else if !pageIsCurrent || recentsRevision != current {
        recentsRevision = nil
      }
    }
    if recents.first == item { return }
    recents.removeAll { $0.id == item.id }
    recents.insert(item, at: 0)
    recents = Array(recents.prefix(20))
  }

  private func keyboardInset(for notification: Notification) -> CGFloat? {
    guard let end = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
          let scene = UIApplication.shared.connectedScenes.first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene,
          let window = scene.windows.first(where: \.isKeyWindow) ?? scene.windows.first else {
      return nil
    }
    let frame = window.convert(end, from: scene.screen.coordinateSpace)
    return JamTabRow.keyboardBottomInset(content: contentBottom, window: window.bounds, keyboard: frame)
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

  @ViewBuilder fileprivate func jamInteractiveGlass() -> some View {
    if #available(iOS 26, *) {
      glassEffect(.regular.interactive(), in: .capsule)
    } else {
      background(.regularMaterial, in: Capsule())
    }
  }
}

private struct SearchRows: View {
  let items: [JamResult]
  let query: String
  let mixed: Bool
  let enabled: Bool
  let remember: (JamResult) -> Void
  let blur: () -> Void
  var header: AnyView?
  var footer: AnyView?
  var more: (() -> Void)?
  private var source = JamListSource()

  var body: some View { results() }

  private func results() -> some View {
    var list = JamListContent()
    list.rowsEnabled = enabled
    var slots = [String: AnyView]()
    list.addSection("header", slot: "header")
    slots["header"] = AnyView(VStack(spacing: 0) {
      Color.clear.frame(height: 12)
      header
    })
    var source = self.source
    source.openedFromSearch = remember
    var trackCounts = [String: Int]()
    for (run, group) in JamSearchRun.group(items).enumerated() {
      let id = "results:\(run)"
      switch group {
      case .songs(let tracks):
        let selection = JamSelection(tracks: tracks, context: .search(query))
        let rowIDs = tracks.map { track -> String in
          let occurrence = trackCounts[track.id, default: 0]
          trackCounts[track.id] = occurrence + 1
          return occurrence == 0 ? "search:track:\(track.id)" : "search:track:\(track.id):\(occurrence)"
        }
        list.addSongs(selection, source: source, section: id, ids: rowIDs,
                      insetTrailing: 22, mixed: mixed, onSelect: { index in
                        blur()
                        if tracks.indices.contains(index) { remember(.track(tracks[index])) }
                      })
      case .collections(let rows):
        list.addCollections(rows, source: source, section: id, layout: .rows(42), onSelect: { index in
          blur()
          if rows.indices.contains(index) { remember(JamResult(opening: rows[index])) }
        }, subtitle: { item in
          switch item {
          case .artist: "Artist"
          case .album(let album, _, _): "\(albumTypeLabel(album.type)) · \(album.artistCredit)"
          default: item.jamByline
          }
        })
      case .note(let note): list.addNote(note, section: id)
      }
    }
    list.addSection("footer", slot: "footer")
    slots["footer"] = footer ?? AnyView(Color.clear.frame(height: 0))
    return JamNativeList(content: list, slots: slots, onEnd: more)
  }
}

private struct SearchCard: Identifiable {
  let id: String
  let title: String
  let page: JamPage
  var art: Artwork?
}

private struct SearchLanding: View {
  let cards: [SearchCard]?
  @Binding var covers: [String: Artwork]
  let genres: Bool
  let width: CGFloat
  let empty: Bool
  let failed: Bool
  let retry: () -> Void
  let blur: () -> Void
  @Environment(\.displayScale) private var scale
  @EnvironmentObject private var client: JamClient
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    if let cards, !cards.isEmpty {
      let titleScale = min(1.3, ListMetrics.fontScale(UIContentSizeCategory(size)))
      let grid = JamBrowseLayout.cards(width: width, count: cards.count, accessibility: size.isAccessibilitySize)
      let items = cards.map { card in
        let art = card.art ?? covers[card.id]
        let tone = Color(uiColor: UIColor(hex: JamCoverTone.hex(art)))
        return BrowseCard(id: card.id, title: card.title, width: grid.side, color: tone,
                          cover: client.artworkAPI.cover(art, size: JamBrowseLayout.artworkSize(grid.side, scale: scale)), dim: false)
      }
      VStack(alignment: .leading, spacing: 0) {
        Text(genres ? "Browse by Genre" : "Browse by Artist")
          .font(.system(size: 22 * titleScale, weight: .bold)).foregroundStyle(Color.jamText).accessibilityAddTraits(.isHeader)
          .padding(.top, 22).padding(.bottom, 13)
        BrowseCardGrid(items: items, columns: grid.columns, quietColor: .jamMuted, radius: 12) { id in
          guard let card = cards.first(where: { $0.id == id }) else { return }
          blur()
          open(card.page)
        }
        .background {
          // As in useGenreCovers, only these first six need a representative
          // album. Keep the art between queries. Leaving the landing cancels.
          if genres && client.connected {
            ForEach(cards) { card in
              Color.clear.task(id: card.id) {
                guard covers[card.id] == nil, let art = try? await client.api.genreCover(card.id),
                      !Task.isCancelled else { return }
                covers[card.id] = art
              }
            }
          }
        }
      }
      .padding(.horizontal, 22)
      .frame(maxWidth: .infinity, alignment: .leading)
    } else if empty {
      if failed {
        SearchNotice(title: genres ? "Couldn’t Load Genres" : "Couldn’t Load Artists",
                     message: "Check your connection to the server.", retry: retry)
      } else if cards == nil {
        ProgressView().accessibilityLabel("Loading genres").padding(.vertical, 60)
      } else {
        SearchNotice(title: "Search Your Music", message: "Find songs, albums, artists and playlists by name.")
      }
    }
  }
}

private struct SearchNotice: View {
  let title: String
  let message: String
  var reset: (() -> Void)?
  var retry: (() -> Void)?
  var busy = false

  var body: some View {
    RemoteEmpty(title: title, symbol: retry == nil ? "magnifyingglass" : "wifi.exclamationmark", message: message) {
      if let action = retry ?? reset {
        Button {
          UISelectionFeedbackGenerator().selectionChanged()
          action()
        } label: {
          if busy { ProgressView().accessibilityLabel("Trying again") }
          else { Text(retry == nil ? "Search Everything" : "Try Again") }
        }
        .buttonStyle(.glassProminent).controlSize(.large).tint(.jamAccent).disabled(busy)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(.horizontal, 22).padding(.top, 22)
  }
}

private struct SearchBusy: View {
  var first = false

  var body: some View {
    ProgressView().tint(.jamMuted).accessibilityLabel("Searching")
      .frame(maxWidth: .infinity).padding(.vertical, first ? 48 : 20)
  }
}

private struct SearchRetry: View {
  let message: String
  var busy = false
  let retry: () -> Void

  var body: some View {
    VStack(spacing: 2) {
      Text(message).font(.footnote).foregroundStyle(Color.jamMuted).multilineTextAlignment(.center)
      if busy {
        ProgressView().accessibilityLabel("Trying again").frame(width: 44, height: 44)
      } else {
        BrowseButton(label: "Try again", title: "Try Again", textColor: .jamText, accentColor: .jamAccent) {
          UISelectionFeedbackGenerator().selectionChanged()
          retry()
        }
      }
    }
    .padding(.horizontal, 34).padding(.vertical, 12).frame(maxWidth: .infinity)
  }
}

/// Keep the ordering, current scroll position, snippets and the participant's
/// own Recent list while the host or another guest changes hearts.
private struct RefreshSearchHearts: ViewModifier {
  enum Target: Equatable {
    case recents
    case search(JamQuery)
  }

  @Binding var items: [JamResult]
  var target: Target?
  var originalRevision: Int?
  @State private var state = JamSearchHeartState<Target>()
  @EnvironmentObject private var client: JamClient

  private struct Request: Equatable {
    let target: Target
    let revision: Int
    let ids: [String]
  }

  func body(content: Content) -> some View {
    let revision = client.libraryRevision
    let unchecked = (client.connected && client.live?.libraryVersion != nil ? target : nil).map {
      state.pending(in: items, target: $0, revision: revision, originalRevision: originalRevision)
    } ?? []
    let request = target.flatMap { target in
      unchecked.isEmpty ? nil : Request(target: target, revision: revision, ids: unchecked.map(\.id))
    }
    content.task(id: request) {
      guard let request, !unchecked.isEmpty else { return }
      do {
        try await Task.sleep(for: .milliseconds(120))
        guard client.connected, request.revision == client.libraryRevision, request.target == target else { return }
        let updated = try await client.api.refreshedLikes(unchecked)
        try Task.checkCancellation()
        guard client.connected, request.revision == client.libraryRevision, request.target == target else { return }
        items = JamSearchLikes.merging(updated, into: items)
        state.markChecked(request.ids, target: request.target, revision: request.revision)
      } catch {
        if !Task.isCancelled, client.connected { client.notice = "Couldn’t refresh Library hearts. Try again." }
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
