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
  @State private var query = ""
  /// The text the results are for; empty shows recent searches.
  @State private var searched = ""
  @State private var results = Loader<SearchResponse>()
  /// What the library holds lately, for the suggestions before anything is typed.
  @State private var suggested = Loader<Page<LibraryItem>>()
  @AppStorage("searchScope") private var scope: SearchScope = .all

  var body: some View {
    ScrollViewReader { proxy in
      List {
        if searched.isEmpty {
          SearchHome(suggested: suggested)
        } else {
          if !app.isOffline {
            SearchScopePicker(scope: $scope)
              .listRowBackground(Color.clear)
              .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
              .padding(.bottom, -4)
              .id(Self.resultsTop)
          }
          if results.value == nil, app.isOffline || results.error?.isConnectivity == true {
            OfflineResults(query: searched, offline: app.isOffline).id(app.isOffline ? Self.resultsTop : "offline")
          } else if let value = results.value {
            SearchResultsList(query: searched, response: value, scope: scope) { Task { await run(refresh: true) } }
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
      .onChange(of: searched) { _, text in
        guard !text.isEmpty else { return }
        Task { @MainActor in
          // After the field's own text input has gone.
          try? await Task.sleep(for: .milliseconds(150))
          withAnimation(.snappy) { proxy.scrollTo(Self.resultsTop, anchor: .top) }
        }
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
      results = Loader()
      await run()
    }
    .task {
      RecentResults.shared.load(for: app.account)
      await suggested.load(app, LibraryView.endpoint)
    }
    .onChange(of: scope) { _, _ in
      Haptics.tap()
      results = Loader()
      Task { await run() }
    }
    .onAppear {
      if let initialQuery, query.isEmpty { query = initialQuery }
    }
  }

  private static let resultsTop = "results-top"

  private func run(refresh: Bool = false) async {
    let text = searched
    let scope = scope
    guard !text.isEmpty else { return }
    await results.load(app, scope.endpoint(text, limit: 20), maxAge: 120, refresh: refresh)
    // The online catalog may still be answering: ask again for its part, a few times.
    for wait in [1.5, 2.5, 4.0] {
      guard results.value?.catalogStatus == .pending, text == searched, scope == self.scope else { return }
      try? await Task.sleep(for: .seconds(wait))
      guard text == searched, scope == self.scope else { return }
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
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    HStack(spacing: 5) {
      ForEach(SearchScope.allCases, id: \.self) { option in
        let on = option == scope
        Button { scope = option } label: {
          Text(option.title)
            .font(.caption.weight(.semibold))
            .foregroundStyle(on ? Theme.onAccent : Theme.text)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .frame(maxWidth: .infinity, minHeight: 24)
            .background(on ? Theme.accent : Theme.surface, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(PlainRowStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityHint(option == .all ? "Searches everything on your server and the catalog" : "Searches only your library")
        .accessibilityIdentifier("scope-\(option.rawValue)")
      }
    }
    .animation(Motion.snappy(reduceMotion), value: scope)
  }
}

/**
 * What Search shows before anything is typed, as the iPhone's does: what the wearer opened
 * lately (with Clear), then a few songs, albums and artists from the library to start from.
 * Everything is a tap away; the keyboard is only for what is not here.
 */
private struct SearchHome: View {
  let suggested: Loader<Page<LibraryItem>>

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
            withAnimation { recents.clear() }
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
  let response: SearchResponse
  let scope: SearchScope
  let retry: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let merged = SearchMerge(response)
    let catalogFailed = response.catalogStatus == .failed && scope == .all
    if merged.isEmpty {
      if response.catalogStatus == .pending && scope == .all {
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
          ForEach(Array(merged.top.enumerated()), id: \.element) { offset, result in
            SearchResultRow(result: result, songs: merged.tracks, query: query)
              .accessibilityIdentifier("topResult-\(offset)")
          }
        }
      }
      ForEach(BrowseRoute.SearchSection.allCases, id: \.self) { kind in
        let rows = merged.results(kind)
        if !rows.isEmpty {
          Section {
            ForEach(Array(rows.prefix(kind.preview).enumerated()), id: \.element) { offset, result in
              SearchResultRow(result: result, songs: merged.tracks, query: query, labelled: false)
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
      if response.catalogStatus == .pending && scope == .all {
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
    List {
      if kind == .songs, !pages.tracks.isEmpty { PlayShuffleButtons(tracks: pages.tracks, context: .search(query)) }
      ForEach(Array(pages.items.enumerated()), id: \.element) { offset, result in
        SearchResultRow(result: result, songs: pages.tracks, query: query, labelled: false, compact: true)
          .accessibilityIdentifier("\(kind.rawValue)-\(offset)")
          .onAppear { if offset >= pages.items.count - 8 { Task { await pages.more(app) } } }
      }
      if pages.isLoadingMore {
        SkeletonRows(count: 2, compact: true).listRowBackground(Color.clear)
      } else if pages.moreFailed {
        Button { Task { await pages.more(app) } } label: {
          Label("Load more", systemImage: "arrow.clockwise").frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .listRowBackground(Color.clear)
      }
      LoadState(
        isLoading: !pages.hasLoaded, error: pages.error, isEmpty: pages.hasLoaded && pages.items.isEmpty && pages.error == nil,
        empty: EmptyStateView(title: "No \(kind.rawValue)", symbol: "magnifyingglass"),
        skeleton: AnyView(SkeletonRows(count: 5, compact: true))
      ) { Task { await pages.start(app, query: query, kind: kind, scope: scope) } }
    }
    .listSectionSpacing(.compact)
    .environment(\.defaultMinListRowHeight, 30)
    .browseTitle(kind.title)
    .task { await pages.start(app, query: query, kind: kind, scope: scope) }
  }
}

/**
 * One kind of search result, page after page (`type` and `offset`), the library's and the
 * catalog's answers merged and each item once. The server pages up to 450 in.
 */
@MainActor
@Observable
final class SearchPages {
  static let pageSize = 30
  private(set) var items: [SearchResult] = []
  private(set) var tracks: [TrackSummary] = []
  private(set) var hasLoaded = false
  private(set) var hasMore = false
  private(set) var isLoadingMore = false
  private(set) var moreFailed = false
  private(set) var error: APIError?
  @ObservationIgnored private var request: (query: String, kind: BrowseRoute.SearchSection, scope: SearchScope)?
  @ObservationIgnored private var offset = 0

  func start(_ app: AppModel, query: String, kind: BrowseRoute.SearchSection, scope: SearchScope) async {
    request = (query, kind, scope)
    offset = 0
    do {
      for try await cached in app.load(scope.endpoint(query, limit: Self.pageSize, kind: kind), maxAge: 120) {
        // A fresh first page after "more" loaded the next ones would drop them; keep what is shown.
        if offset > 0 { continue }
        items = []
        tracks = []
        take(cached.value, kind: kind)
        hasLoaded = true
        error = nil
      }
    } catch {
      hasLoaded = true
      if items.isEmpty { self.error = error.asAPIError }
    }
  }

  func more(_ app: AppModel) async {
    guard hasMore, !isLoadingMore, let request else { return }
    isLoadingMore = true
    moreFailed = false
    defer { isLoadingMore = false }
    let next = offset + Self.pageSize
    do {
      for try await cached in app.load(request.scope.endpoint(request.query, limit: Self.pageSize, kind: request.kind, offset: next), maxAge: 120) {
        offset = next
        take(cached.value, kind: request.kind)
        break
      }
    } catch {
      moreFailed = true
    }
  }

  private func take(_ response: SearchResponse, kind: BrowseRoute.SearchSection) {
    let merged = SearchMerge(response)
    let known = Set(items)
    items += merged.results(kind).filter { !known.contains($0) }
    let knownTracks = Set(tracks.map(\.id))
    tracks += merged.tracks.filter { !knownTracks.contains($0.id) }
    let full = [response.library] + (response.catalog.map { [$0] } ?? [])
    let fullPage = full.contains { kind.count(in: $0) >= Self.pageSize }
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

  /// How many of this kind one answer holds.
  func count(in results: SearchResults) -> Int {
    switch self {
    case .songs: results.tracks.count
    case .artists: results.artists.count
    case .albums: results.albums.count
    case .playlists: results.playlists.count
    }
  }
}

/// One result of any kind.
enum SearchResult: Codable, Hashable {
  case track(TrackSummary)
  case album(AlbumSummary)
  case artist(ArtistSummary)
  case playlist(PlaylistSummary)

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
  var tracks: [TrackSummary]
  var albums: [AlbumSummary]
  var artists: [ArtistSummary]
  var playlists: [PlaylistSummary]
  var top: [SearchResult]

  init(_ response: SearchResponse) {
    let parts = [response.library] + (response.catalog.map { [$0] } ?? [])
    func merge<T: Identifiable>(_ lists: [[T]]) -> [T] where T.ID == String {
      var seen = Set<String>()
      return lists.flatMap { $0 }.filter { seen.insert($0.id).inserted }
    }
    tracks = merge(parts.map(\.tracks))
    albums = merge(parts.map(\.albums))
    artists = merge(parts.map(\.artists))
    playlists = merge(parts.map(\.playlists))
    var seen = Set<String>()
    let ranked = parts.flatMap(\.ranked).sorted { $0.score > $1.score }.filter { seen.insert("\($0.type):\($0.id)").inserted }
    var top: [SearchResult] = []
    // The single best match leads, then the ranked list.
    let lead = parts.compactMap(\.top).map { SearchRanked(type: $0.type, id: $0.id, score: 1) }
    for entry in lead + ranked where top.count < 3 {
      guard let result = Self.find(entry, tracks: tracks, albums: albums, artists: artists), !top.contains(result) else { continue }
      top.append(result)
    }
    self.top = top
  }

  private static func find(_ entry: SearchRanked, tracks: [TrackSummary], albums: [AlbumSummary], artists: [ArtistSummary]) -> SearchResult? {
    switch entry.type {
    case "track": tracks.first { $0.id == entry.id }.map(SearchResult.track)
    case "album": albums.first { $0.id == entry.id }.map(SearchResult.album)
    case "artist": artists.first { $0.id == entry.id }.map(SearchResult.artist)
    default: nil
    }
  }

  var isEmpty: Bool { tracks.isEmpty && albums.isEmpty && artists.isEmpty && playlists.isEmpty }

  /// Some of it shows gray: it can't play for this account.
  @MainActor func hasUnavailable(_ app: AppModel) -> Bool {
    tracks.contains { !app.canPlay($0) } || albums.contains { $0.isFaded(app) }
  }

  func results(_ kind: BrowseRoute.SearchSection) -> [SearchResult] {
    switch kind {
    case .songs: tracks.map(SearchResult.track)
    case .artists: artists.map(SearchResult.artist)
    case .albums: albums.map(SearchResult.album)
    case .playlists: playlists.map(SearchResult.playlist)
    }
  }
}

/// A result's row. A song plays the search's songs from itself; the rest open their page.
struct SearchResultRow: View {
  let result: SearchResult
  let songs: [TrackSummary]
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
      let index = songs.firstIndex(of: track)
      Button {
        remember()
        if let index { app.tapSong(songs, at: index, context: context) } else { app.tapSong([track], at: 0, context: context) }
      } label: {
        SongRow(track: track, subtitle: labelled ? "Song · \(track.artistCredit)" : track.artistCredit, compact: compact)
      }
      .actionMenu(.track(track, in: index == nil ? [track] : songs, at: index ?? 0, context: context))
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
          download: app.downloadState(.playlist, playlist.id), art: .mosaic(playlist.artworks), compact: compact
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
  @Environment(AppModel.self) private var app

  var body: some View {
    let index = app.downloads.index
    let songs = index.downloadedTracks.filter { matches($0.title) || matches($0.artistCredit) || matches($0.album?.title) }
    let collections = index.orderedCollections.filter { $0.kind != .track && (matches($0.title) || matches($0.subtitle)) }
    OfflineNote(text: offline ? "Offline · searching downloads" : "Server unreachable · searching downloads").listRowBackground(Color.clear)
    if songs.isEmpty && collections.isEmpty {
      EmptyStateView(title: "Nothing downloaded matches", message: "Search the whole server when it’s back.", symbol: "magnifyingglass").listRowBackground(Color.clear)
    }
    if !collections.isEmpty {
      Section {
        ForEach(collections) { collection in
          NavigationLink(value: collection.route) {
            CollectionRow(title: collection.title, subtitle: collection.subtitle, download: .done, art: collection.art)
          }
        }
      } header: { BrowseHeader(title: "Downloads") }
    }
    if !songs.isEmpty {
      Section {
        ForEach(Array(songs.enumerated()), id: \.element.id) { offset, track in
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
