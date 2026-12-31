import SwiftUI

/**
 * Search: the system's field (keyboard, dictation, Scribble) with what was opened lately and a
 * few suggestions under it, no keyboard first; then Top results and each kind (songs, artists,
 * albums, playlists) with See all. It searches
 * everything on the server and the online catalog, as the iPhone app does, or only the
 * library (the scope under the field); music that cannot play shows gray and still opens, and
 * a catalog that could not answer says so. Once results show, the large title and the field
 * tuck away (the crown brings the field back to edit the words) and the rows are compact, so
 * several results fit on the first screen. Offline it searches what is downloaded.
 */
struct SearchView: View {
  var initialQuery: String?
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var query = ""
  /// The text the results are for; empty shows recent searches.
  @State private var searched = ""
  @State private var loadedKey: SearchKey?
  @State private var results = Loader<SearchResponse>()
  @State private var merged: SearchMerge?
  /// What the library holds lately, for the suggestions before anything is typed.
  @State private var suggested = Loader<Page<LibraryItem>>()
  @AppStorage("searchScope") private var scope: SearchScope = .all

  var body: some View {
    ScrollViewReader { proxy in
      List {
        if searched.isEmpty {
          SearchHome(suggested: suggested)
        } else {
          Group {
            if app.isOffline {
              OfflineNote(text: results.value == nil ? "Offline · searching downloads" : "Offline · showing saved results")
                .id(Self.resultsTop)
            } else {
              SearchScopePicker(scope: $scope, resultsTop: Self.resultsTop)
            }
          }
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
          if results.value == nil, app.isOffline || results.error?.isConnectivity == true {
            OfflineResults(query: searched, offline: app.isOffline) { Task { await run(refresh: true) } }
          } else if let value = results.value, let merged {
            SearchResultsList(query: searched, merged: merged, catalogStatus: value.catalogStatus, scope: scope) { Task { await run(refresh: true) } }
          } else if let error = results.error {
            EmptyStateView.loadFailed(error) { Task { await run(refresh: true) } }.listRowBackground(Color.clear)
          } else {
            SkeletonRows(count: 4, compact: true).listRowBackground(Color.clear)
          }
        }
      }
      .listSectionSpacing(.compact)
      .environment(\.defaultMinListRowHeight, 30)
      .searchable(text: $query, prompt: "Search")
      // The large title and the field are the way in; with results they make room for them,
      // and the bar keeps the query in sight (the field, a turn of the crown up, edits it).
      .navigationTitle(searched.isEmpty ? "Search" : "“\(searched)”")
      .toolbarTitleDisplayMode(searched.isEmpty ? .large : .inline)
      .toolbarForegroundStyle(Theme.text, for: .navigationBar)
      .largeTextScrollEdge()
      .onChange(of: results.value) { _, response in merged = response.map(SearchMerge.init) }
      .onChange(of: displayedSearch) { _, request in
        guard request != nil else { return }
        withAnimation(reduceMotion ? nil : Motion.snappy(false)) { proxy.scrollTo(Self.resultsTop, anchor: .top) }
      }
    }
    .task(id: query) {
      let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
      guard text != searched else { return }
      if text.isEmpty {
        searched = ""
        return
      }
      // Dictation can arrive in pieces; wait for it to settle.
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
      searched = text
    }
    .task(id: SearchKey(query: searched, scope: scope, offline: app.isOffline)) {
      let key = SearchKey(query: searched, scope: scope, offline: app.isOffline)
      guard !key.query.isEmpty else {
        loadedKey = nil
        results = Loader()
        merged = nil
        return
      }
      if loadedKey?.query != key.query || loadedKey?.scope != key.scope {
        loadedKey = key
        results = Loader()
        merged = nil
      } else if !key.offline, results.value == nil, results.error?.isConnectivity == true {
        // Reconnected after an offline search: retry automatically.
        loadedKey = key
      } else if (results.value != nil && results.value?.catalogStatus != .pending) || results.error != nil {
        loadedKey = key
        return
      }
      loadedKey = key
      await run()
    }
    .task {
      RecentResults.shared.load(for: app.account)
      await suggested.load(app, LibraryView.endpoint)
    }
    .onChange(of: scope) { _, _ in Haptics.tap() }
    .onAppear {
      if let initialQuery, query.isEmpty { query = initialQuery }
    }
  }

  private struct SearchKey: Equatable {
    let query: String
    let scope: SearchScope
    let offline: Bool
  }

  private static let resultsTop = "results-top"

  /// Scroll once for each query or scope, after its rows exist. Catalog updates leave the crown where it is.
  private var displayedSearch: ObjectIdentifier? {
    guard !searched.isEmpty, (results.value != nil && merged != nil) || results.error != nil else { return nil }
    return ObjectIdentifier(results)
  }

  private func run(refresh: Bool = false) async {
    let text = searched
    let scope = scope
    let results = self.results
    guard !text.isEmpty else { return }
    await results.load(app, scope.endpoint(text, limit: 20), maxAge: 120, refresh: refresh)
    // The online catalog may still be answering: ask again for its part, a few times.
    for wait in [1.5, 2.5, 4.0] {
      guard !app.isOffline, results.value?.catalogStatus == .pending, text == searched, scope == self.scope else { return }
      do { try await Task.sleep(for: .seconds(wait)) } catch { return }
      guard !Task.isCancelled, !app.isOffline, self.results === results, text == searched, scope == self.scope else { return }
      await results.load(app, scope.endpoint(text, limit: 20), refresh: true)
    }
  }
}

/**
 * Where a search looks: everything (the server's music and the online catalog, whose music shows
 * gray until it can play) or only what is in the user's library.
 */
enum SearchScope: String, CaseIterable, Hashable {
  case all, library

  var title: String { self == .all ? "All" : "Library" }

  func endpoint(_ text: String, limit: Int, kind: BrowseRoute.SearchSection? = nil, offset: Int = 0) -> Endpoint<SearchResponse> {
    switch self {
    case .all: .search(text, limit: limit, scope: "server", type: kind?.apiType, offset: offset)
    case .library: .search(text, limit: limit, scope: "library", type: kind?.apiType, offset: offset, catalog: false)
    }
  }
}

/// All or Library: two small pills under the field (so three results fit under them on the first screen), the chosen one filled light.
private struct SearchScopePicker: View {
  @Binding var scope: SearchScope
  let resultsTop: String
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let stacked = typeSize.isAccessibilitySize && ScreenSize.isSmallOrRegular
    Group {
      if stacked {
        pill(.all)
        // Start at the last pill so a full-size result fits below it on a short screen.
        pill(.library).id(resultsTop)
      } else {
        HStack(spacing: 5) {
          ForEach(SearchScope.allCases, id: \.self) { option in pill(option) }
        }
        .id(resultsTop)
      }
    }
    .animation(Motion.snappy(reduceMotion), value: scope)
  }

  private func pill(_ option: SearchScope) -> some View {
    let on = option == scope
    return Button { scope = option } label: {
      Text(option.title)
        .font(.caption.weight(.semibold))
        .foregroundStyle(on ? Theme.onAccent : Theme.text)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .padding(.vertical, 5)
        .frame(maxWidth: .infinity, minHeight: 30)
        .background(on ? Theme.accent : Theme.surface, in: Capsule())
        .contentShape(Capsule())
    }
    .buttonStyle(PlainRowStyle())
    .accessibilityAddTraits(on ? .isSelected : [])
    .accessibilityHint(option == .all ? "Searches everything on your server and the catalog" : "Searches only your library")
    .accessibilityIdentifier("scope-\(option.rawValue)")
  }
}

/**
 * What Search shows before anything is typed, as the iPhone's does: what the wearer opened
 * lately (with Clear), then a few songs, albums and artists from the library to start from.
 * Everything is a tap away; the keyboard is only for what is not here.
 */
private struct SearchHome: View {
  let suggested: Loader<Page<LibraryItem>>
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var recents: RecentResults { .shared }

  var body: some View {
    let recent = recents.items
    let known = Set(recent.map(\.key))
    let suggestions = (suggested.value?.items ?? []).compactMap(\.searchResult).filter { !known.contains($0.key) }.prefix(recent.isEmpty ? 5 : 3)
    Group {
      if !recent.isEmpty {
        Section {
          ForEach(Array(recent.prefix(5).enumerated()), id: \.element.key) { offset, result in
            SearchResultRow(result: result, songs: [], query: "", remembers: false)
              .accessibilityIdentifier("recent-\(offset)")
          }
          Button(role: .destructive) {
            withAnimation(Motion.snappy(reduceMotion)) { recents.clear() }
            Haptics.tap()
          } label: {
            Text("Clear").font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondary).frame(maxWidth: .infinity, minHeight: 24)
          }
          .buttonStyle(.plain)
          .listRowBackground(Color.clear)
          .accessibilityLabel("Clear recently viewed")
          .accessibilityIdentifier("clearRecents")
        } header: { BrowseHeader(title: "Recently viewed", compact: true) }
      }
      if !suggestions.isEmpty {
        Section {
          ForEach(Array(suggestions.enumerated()), id: \.element.key) { offset, result in
            SearchResultRow(result: result, songs: [], query: "")
              .accessibilityIdentifier("suggested-\(offset)")
          }
        } header: { BrowseHeader(title: "Suggested", compact: true) }
      }
      if recent.isEmpty && suggestions.isEmpty && suggested.value != nil || suggested.error != nil && recent.isEmpty {
        EmptyStateView(
          title: "Search Squirmy", message: "Find songs, artists, albums and playlists on your server.", symbol: "magnifyingglass"
        )
        .listRowBackground(Color.clear)
      }
    }
  }
}

extension LibraryItem {
  /// The library item as a Search result (a saved mix and Liked Songs are not one).
  var searchResult: SearchResult? {
    switch self {
    case .album(let album, _, _): .album(album)
    case .artist(let artist, _, _): .artist(artist)
    case .playlist(let playlist, _, _): .playlist(playlist)
    case .mix, .liked: nil
    }
  }
}

/**
 * The results of a search: the best few of every kind, then each kind's first few with See All.
 * The library's and the online catalog's answers are one list per kind.
 */
private struct SearchResultsList: View {
  let query: String
  let merged: SearchMerge
  let catalogStatus: CatalogStatus
  let scope: SearchScope
  let retry: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let catalogFailed = catalogStatus == .failed && scope == .all
    if merged.isEmpty {
      if catalogStatus == .pending && scope == .all {
        SkeletonRows(count: 3, compact: true).listRowBackground(Color.clear)
      } else if catalogFailed {
        EmptyStateView(
          title: "Couldn’t search the catalog", message: "Nothing on your server matches “\(query)”.", symbol: "wifi.exclamationmark",
          action: ("Try again", "arrow.clockwise", retry)
        )
        .listRowBackground(Color.clear)
      } else {
        EmptyStateView(
          title: "No results",
          message: scope == .library ? "Nothing in your library matches “\(query)”. Search All to look everywhere." : "Try a different song, album, or artist.",
          symbol: "magnifyingglass"
        )
        .listRowBackground(Color.clear)
      }
    } else {
      if catalogFailed {
        Label("Couldn’t search the catalog. Only music on your server is listed.", systemImage: "wifi.exclamationmark")
          .font(.footnote)
          .foregroundStyle(Theme.secondary)
          .listRowBackground(Color.clear)
          .accessibilityIdentifier("catalogFailed")
      }
      if !merged.top.isEmpty {
        Section {
          ForEach(merged.top.enumerated(), id: \.element.result.key) { offset, hit in
            SearchResultRow(result: hit.result, songs: merged.tracks, songIndex: hit.songIndex, query: query)
              .accessibilityIdentifier("topResult-\(offset)")
          }
        }
      }
      ForEach(BrowseRoute.SearchSection.allCases, id: \.self) { kind in
        let rows = merged.results(kind)
        if !rows.isEmpty {
          Section {
            ForEach(rows.prefix(kind.preview).enumerated(), id: \.element.key) { offset, result in
              SearchResultRow(result: result, songs: merged.tracks, songIndex: offset, query: query, labelled: false)
                .accessibilityIdentifier("\(kind.rawValue)-\(offset)")
            }
            if rows.count > kind.preview {
              SeeAllLink(route: .browse(.searchResults(query: query, kind: kind)), subject: kind.title)
                .accessibilityIdentifier("seeAll-\(kind.rawValue)")
                .seeAllRow()
            }
          } header: { BrowseHeader(title: kind.title, compact: true) }
        }
      }
      if catalogStatus == .pending && scope == .all {
        HStack(spacing: 6) {
          ProgressView().controlSize(.mini)
          Text("Searching the catalog…")
        }
        .font(.footnote)
        .foregroundStyle(Theme.secondary)
        .listRowBackground(Color.clear)
      } else if merged.hasUnavailable(app) {
        Label("Music in gray can’t play here.", systemImage: "circle.dashed")
          .font(.footnote)
          .foregroundStyle(Theme.quiet)
          .listRowBackground(Color.clear)
      }
    }
  }
}

/// Every result of one kind (a See All of Search), a page at a time as the crown nears the end.
struct SearchKindView: View {
  let query: String
  let kind: BrowseRoute.SearchSection
  @Environment(AppModel.self) private var app
  @AppStorage("searchScope") private var scope: SearchScope = .all
  @State private var pages = SearchPages()

  var body: some View {
    let request = SearchPages.Request(query: query, kind: kind, scope: scope)
    let songs = pages.tracks
    List {
      if kind == .songs, !songs.isEmpty { PlayShuffleButtons(tracks: songs, context: .search(query)) }
      ForEach(pages.items.enumerated(), id: \.element.key) { offset, result in
        SearchResultRow(result: result, songs: songs, songIndex: offset, query: query, labelled: false)
          .accessibilityIdentifier("\(kind.rawValue)-\(offset)")
          .onAppear {
            if offset >= pages.items.count - 8, !pages.moreFailed { Task { await pages.more(app) } }
          }
      }
      if pages.moreFailed {
        Button { Task { await pages.more(app) } } label: {
          Label("Load more", systemImage: "arrow.clockwise").frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .listRowBackground(Color.clear)
      } else if pages.hasMore {
        SkeletonRows(count: 2, compact: true)
          .listRowBackground(Color.clear)
          .task(id: pages.offset) { await pages.more(app) }
      }
      LoadState(
        isLoading: !pages.hasLoaded, error: pages.error, isEmpty: pages.hasLoaded && pages.items.isEmpty && pages.error == nil,
        empty: EmptyStateView(title: "No \(kind.rawValue)", symbol: "magnifyingglass"),
        skeleton: AnyView(SkeletonRows(count: 5, compact: true))
      ) { Task { await pages.start(app, request) } }
    }
    .listSectionSpacing(.compact)
    .environment(\.defaultMinListRowHeight, 30)
    .browseTitle(kind.title)
    .task(id: request) { await pages.start(app, request) }
  }
}

/**
 * One kind of search result, page after page (`type` and `offset`), the library's and the
 * catalog's answers merged and each item once. The server pages up to 450 in.
 */
@MainActor
@Observable
final class SearchPages {
  struct Request: Equatable {
    let query: String
    let kind: BrowseRoute.SearchSection
    let scope: SearchScope
  }

  static let pageSize = 30
  private(set) var items: [SearchResult] = []
  private(set) var tracks: [TrackSummary] = []
  private(set) var hasLoaded = false
  private(set) var hasMore = false
  private var isLoadingMore = false
  private(set) var moreFailed = false
  private(set) var error: APIError?
  private(set) var offset = 0
  @ObservationIgnored private var request: Request?
  @ObservationIgnored private var generation = 0

  func start(_ app: AppModel, _ request: Request) async {
    if self.request == request, hasLoaded, error == nil { return }
    self.request = request
    generation += 1
    let run = generation
    offset = 0
    items = []
    tracks = []
    hasLoaded = false
    hasMore = false
    isLoadingMore = false
    moreFailed = false
    error = nil
    do {
      for try await cached in app.load(request.scope.endpoint(request.query, limit: Self.pageSize, kind: request.kind), maxAge: 120) {
        guard run == generation, !Task.isCancelled else { return }
        // A fresh first page after "more" loaded the next ones would drop them; keep what is shown.
        if offset > 0 { continue }
        items = []
        tracks = []
        take(cached.value, kind: request.kind)
        hasLoaded = true
        error = nil
      }
    } catch {
      guard run == generation, !Task.isCancelled else { return }
      hasLoaded = true
      if items.isEmpty { self.error = error.asAPIError }
    }
  }

  func more(_ app: AppModel) async {
    guard hasMore, !isLoadingMore, let request else { return }
    isLoadingMore = true
    moreFailed = false
    let run = generation
    defer { if run == generation { isLoadingMore = false } }
    let next = offset + Self.pageSize
    do {
      for try await cached in app.load(request.scope.endpoint(request.query, limit: Self.pageSize, kind: request.kind, offset: next), maxAge: 120) {
        guard run == generation, !Task.isCancelled else { return }
        offset = next
        take(cached.value, kind: request.kind)
        break
      }
    } catch {
      if run == generation, !Task.isCancelled { moreFailed = true }
    }
  }

  private func take(_ response: SearchResponse, kind: BrowseRoute.SearchSection) {
    let parts = [response.library, response.catalog].compactMap { $0 }.map { kind.results(in: $0) }
    var known = Set(items.map(\.key))
    let additions = parts.joined().filter { known.insert($0.key).inserted }
    items += additions
    if kind == .songs { tracks += additions.compactMap(\.track) }
    let fullPage = parts.contains { $0.count >= Self.pageSize }
    hasMore = fullPage && offset + Self.pageSize <= 450
  }
}

extension BrowseRoute.SearchSection {
  /// How many a search shows before See All.
  var preview: Int { self == .songs ? 4 : 3 }

  /// The kind as the search API names it.
  var apiType: String {
    switch self {
    case .songs: "track"
    case .artists: "artist"
    case .albums: "album"
    case .playlists: "playlist"
    }
  }

  func results(in response: SearchResults) -> [SearchResult] {
    switch self {
    case .songs: response.tracks.map(SearchResult.track)
    case .artists: response.artists.map(SearchResult.artist)
    case .albums: response.albums.map(SearchResult.album)
    case .playlists: response.playlists.map(SearchResult.playlist)
    }
  }
}

/// One result of any kind.
enum SearchResult: Codable, Hashable {
  case track(TrackSummary)
  case album(AlbumSummary)
  case artist(ArtistSummary)
  case playlist(PlaylistSummary)

  var track: TrackSummary? {
    if case .track(let track) = self { track } else { nil }
  }

  /// What tells it from every other result: its kind and id.
  var key: String {
    switch self {
    case .track(let track): "track:\(track.id)"
    case .album(let album): "album:\(album.id)"
    case .artist(let artist): "artist:\(artist.id)"
    case .playlist(let playlist): "playlist:\(playlist.id)"
    }
  }
}

/// The library's and the catalog's answers as one list per kind, each item once, and the best of them all.
struct SearchMerge {
  typealias Hit = (result: SearchResult, songIndex: Int?)
  let tracks: [TrackSummary]
  let top: [Hit]
  private let sections: [BrowseRoute.SearchSection: [SearchResult]]

  init(_ response: SearchResponse) {
    let parts = [response.library, response.catalog].compactMap { $0 }
    var lookup: [String: Hit] = [:]
    var sections: [BrowseRoute.SearchSection: [SearchResult]] = [:]
    for kind in BrowseRoute.SearchSection.allCases {
      var rows: [SearchResult] = []
      for part in parts {
        for result in kind.results(in: part) where lookup[result.key] == nil {
          lookup[result.key] = (result, kind == .songs ? rows.count : nil)
          rows.append(result)
        }
      }
      sections[kind] = rows
    }
    self.sections = sections
    tracks = sections[.songs, default: []].compactMap(\.track)

    // Top results keep their queue indices even when rankings put a song ahead of earlier tracks.
    let lead = parts.compactMap(\.top).map { SearchRanked(type: $0.type, id: $0.id, score: 1) }
    let ranked = parts.flatMap(\.ranked).sorted { $0.score > $1.score }
    var top: [Hit] = []
    for entry in lead + ranked {
      guard let hit = lookup.removeValue(forKey: "\(entry.type):\(entry.id)") else { continue }
      top.append(hit)
      if top.count == 3 { break }
    }
    self.top = top
  }

  var isEmpty: Bool { sections.values.allSatisfy(\.isEmpty) }

  /// Some of it shows gray: it can't play for this account.
  @MainActor func hasUnavailable(_ app: AppModel) -> Bool {
    tracks.contains { !app.canPlay($0) } || results(.albums).contains {
      if case .album(let album) = $0 { album.isFaded(app) } else { false }
    }
  }

  func results(_ kind: BrowseRoute.SearchSection) -> [SearchResult] {
    sections[kind, default: []]
  }
}

/// A result's row. A song plays the search's songs from itself; the rest open their page.
struct SearchResultRow: View {
  let result: SearchResult
  let songs: [TrackSummary]
  var songIndex: Int? = nil
  let query: String
  /// Says what kind of result it is ("Album · Glass Orchard"), where kinds are mixed: Top results,
  /// what was viewed lately. A song and an album may share a title; the kind comes first, so a long
  /// artist is what gives way.
  var labelled = true
  /// A line each for the title and the detail, and a smaller cover, as Apple's results: more fit.
  var compact = true
  /// Opening or playing it puts it in Recently viewed.
  var remembers = true
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator

  var body: some View {
    row.listRowInsets(compact ? EdgeInsets(top: 3, leading: 8, bottom: 3, trailing: 8) : nil)
  }

  private var context: PlaybackContext? { query.isEmpty ? nil : .search(query) }

  private func remember() {
    if remembers { RecentResults.shared.add(result) }
  }

  /// Opens a page, remembering the result. A button rather than a `NavigationLink` with a tap
  /// gesture beside it: that gesture stops a link in a list from opening.
  private func open(_ route: Route) {
    remember()
    navigator.open(route)
  }

  @ViewBuilder private var row: some View {
    switch result {
    case .track(let track):
      let queue = songIndex == nil ? [track] : songs
      let index = songIndex ?? 0
      Button {
        remember()
        app.tapSong(queue, at: index, context: context)
      } label: {
        SongRow(track: track, subtitle: labelled ? "Song · \(track.artistCredit)" : track.artistCredit, compact: compact)
      }
      .actionMenu(.track(track, in: queue, at: index, context: context))
    case .album(let album):
      Button {
        open(.album(album.id))
      } label: {
        CollectionRow(
          title: album.title, subtitle: labelled ? "\(album.kindAndYear.components(separatedBy: " · ").first ?? "Album") · \(album.artistCredit)" : album.artistCredit,
          download: app.downloadState(.album, album.id), faded: album.isFaded(app), art: .cover(album.artwork), compact: compact
        )
      }
      .actionMenu(.album(album))
    case .artist(let artist):
      Button {
        open(.artist(artist.id))
      } label: {
        CollectionRow(title: artist.name, subtitle: labelled ? "Artist" : nil, faded: artist.blocked, art: .portrait(artist.image), compact: compact)
      }
      .actionMenu(.artist(artist))
    case .playlist(let playlist):
      Button {
        open(.playlist(playlist.id))
      } label: {
        CollectionRow(
          title: playlist.name, subtitle: labelled ? "Playlist · \(playlist.detail(app))" : playlist.detail(app),
          download: app.downloadState(.playlist, playlist.id), art: .playlist(playlist.name, playlist.artworks), compact: compact
        )
      }
      .actionMenu(.playlist(playlist))
    }
  }
}

/// Offline: the downloaded songs and collections whose names match, so music still turns up.
private struct OfflineResults: View {
  let query: String
  /// Offline, rather than the server not answering.
  var offline: Bool
  var retry: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let index = app.downloads.index
    let songs = index.downloadedTracks.filter { matches($0.title) || matches($0.artistCredit) || matches($0.album?.title) }
    let collections = index.orderedCollections.filter {
      $0.kind != .track && (index.progress(of: $0.id)?.done ?? 0) > 0 && (matches($0.title) || matches($0.subtitle))
    }
    if !offline {
      VStack(alignment: .leading, spacing: 6) {
        OfflineNote(text: "Server unreachable · searching downloads")
        Button(action: retry) { Label("Try again", systemImage: "arrow.clockwise").frame(maxWidth: .infinity) }
          .buttonStyle(.glass)
      }
      .listRowBackground(Color.clear)
    }
    if songs.isEmpty && collections.isEmpty {
      EmptyStateView(title: "Nothing downloaded matches", message: "Search the whole server when it’s back.", symbol: "magnifyingglass").listRowBackground(Color.clear)
    }
    if !collections.isEmpty {
      Section {
        ForEach(collections) { collection in
          NavigationLink(value: collection.route) {
            CollectionRow(title: collection.title, subtitle: collection.subtitle, download: app.downloadState(collection.kind, collection.entityId), art: collection.art)
          }
        }
      } header: { BrowseHeader(title: "Downloads") }
    }
    if !songs.isEmpty {
      Section {
        ForEach(Array(songs.enumerated()), id: \.element.offlineRowID) { offset, track in
          Button { app.tapSong(songs, at: offset, context: .search(query)) } label: { SongRow(track: track) }
            .actionMenu(.track(track, in: songs, at: offset, context: .search(query)))
        }
      } header: { BrowseHeader(title: "Songs") }
    }
  }

  private func matches(_ text: String?) -> Bool {
    guard let text else { return false }
    return text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil
  }
}
