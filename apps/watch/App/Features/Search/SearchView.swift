import SwiftUI

/**
 * Search: the system's field (keyboard, dictation, Scribble), recent searches, then Top
 * Results and each kind (songs, artists, albums, playlists) with See All. It searches the
 * whole server, as the iPhone app does; music that cannot play shows gray and still opens.
 * Offline it searches what is downloaded.
 */
struct SearchView: View {
  var initialQuery: String?
  @Environment(AppModel.self) private var app
  @State private var query = ""
  /// The text the results are for; empty shows recent searches.
  @State private var searched = ""
  @State private var results = Loader<SearchResponse>()

  var body: some View {
    List {
      if searched.isEmpty {
        RecentSearches { pick($0) }
      } else if results.value == nil, app.isOffline || results.error?.isConnectivity == true {
        OfflineResults(query: searched, offline: app.isOffline)
      } else if let value = results.value {
        SearchResultsList(query: searched, response: value)
      } else if let error = results.error {
        EmptyStateView.loadFailed(error) { Task { await run(refresh: true) } }.listRowBackground(Color.clear)
      } else {
        SkeletonRows(count: 4).listRowBackground(Color.clear)
      }
    }
    .searchable(text: $query, prompt: "Search")
    .browseTitle("Search")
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
      app.settings.rememberSearch(text)
      results = Loader()
      await run()
    }
    .onAppear {
      if let initialQuery, query.isEmpty { query = initialQuery }
    }
  }

  private func pick(_ text: String) {
    Haptics.tap()
    query = text
  }

  private func run(refresh: Bool = false) async {
    let text = searched
    guard !text.isEmpty else { return }
    await results.load(app, .search(text, limit: 20, scope: "server"), maxAge: 120, refresh: refresh)
    // The online catalog may still be answering: ask once more for its part.
    if results.value?.catalogStatus == .pending, text == searched {
      try? await Task.sleep(for: .seconds(2))
      if text == searched { await results.load(app, .search(text, limit: 20, scope: "server"), refresh: true) }
    }
  }
}

/// What was searched lately, newest first, with Clear.
private struct RecentSearches: View {
  let pick: (String) -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let recents = app.settings.recentSearches
    if recents.isEmpty {
      EmptyStateView(
        title: "Search Squirmy", message: "Find songs, artists, albums and playlists on your server.", symbol: "magnifyingglass"
      )
      .listRowBackground(Color.clear)
    } else {
      Section {
        ForEach(recents, id: \.self) { recent in
          Button { pick(recent) } label: {
            Label { Text(recent).lineLimit(2) } icon: { Image(systemName: "clock.arrow.circlepath").foregroundStyle(Theme.secondary) }
          }
          .accessibilityHint("Searches again")
        }
        Button(role: .destructive) {
          withAnimation { app.settings.recentSearches = [] }
          Haptics.tap()
        } label: {
          Text("Clear Recent Searches").font(.footnote.weight(.semibold)).frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .listRowBackground(Color.clear)
      } header: { BrowseHeader(title: "Recent Searches") }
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
  @Environment(AppModel.self) private var app

  var body: some View {
    let merged = SearchMerge(response)
    if merged.isEmpty {
      EmptyStateView(title: "No results", message: "Nothing on your server matches “\(query)”.", symbol: "magnifyingglass").listRowBackground(Color.clear)
    } else {
      if !merged.top.isEmpty {
        Section {
          ForEach(Array(merged.top.enumerated()), id: \.element) { offset, result in
            SearchResultRow(result: result, songs: merged.tracks, query: query, labelled: true)
              .accessibilityIdentifier("topResult-\(offset)")
          }
        } header: { BrowseHeader(title: "Top Results") }
      }
      ForEach(BrowseRoute.SearchSection.allCases, id: \.self) { kind in
        let rows = merged.results(kind)
        if !rows.isEmpty {
          Section {
            ForEach(Array(rows.prefix(kind.preview).enumerated()), id: \.element) { offset, result in
              SearchResultRow(result: result, songs: merged.tracks, query: query)
                .accessibilityIdentifier("\(kind.rawValue)-\(offset)")
            }
            if rows.count > kind.preview {
              SeeAllLink(route: .browse(.searchResults(query: query, kind: kind)), subject: kind.title)
                .accessibilityIdentifier("seeAll-\(kind.rawValue)")
                .listRowBackground(Color.clear)
            }
          } header: { BrowseHeader(title: kind.title) }
        }
      }
      if response.catalogStatus == .pending {
        Label("Looking further…", systemImage: "globe").font(.footnote).foregroundStyle(Theme.secondary).listRowBackground(Color.clear)
      }
    }
  }
}

/// Every result of one kind (a See All of Search).
struct SearchKindView: View {
  let query: String
  let kind: BrowseRoute.SearchSection
  @Environment(AppModel.self) private var app
  @State private var results = Loader<SearchResponse>()

  var body: some View {
    let merged = results.value.map(SearchMerge.init)
    List {
      if let merged {
        let rows = merged.results(kind)
        if kind == .songs, !rows.isEmpty { PlayShuffleButtons(tracks: merged.tracks, context: .search(query)) }
        ForEach(Array(rows.enumerated()), id: \.element) { offset, result in
          SearchResultRow(result: result, songs: merged.tracks, query: query).accessibilityIdentifier("\(kind.rawValue)-\(offset)")
        }
      }
      LoadState(
        isLoading: results.value == nil, error: results.error, isEmpty: merged?.results(kind).isEmpty == true,
        empty: EmptyStateView(title: "No \(kind.rawValue)", symbol: "magnifyingglass")
      ) { Task { await results.load(app, .search(query, limit: 50, scope: "server"), refresh: true) } }
    }
    .browseTitle(kind.title)
    .task { await results.load(app, .search(query, limit: 50, scope: "server"), maxAge: 120) }
  }
}

extension BrowseRoute.SearchSection {
  /// How many a search shows before See All.
  var preview: Int { self == .songs ? 4 : 3 }
}

/// One result of any kind.
enum SearchResult: Hashable {
  case track(TrackSummary)
  case album(AlbumSummary)
  case artist(ArtistSummary)
  case playlist(PlaylistSummary)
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
  /// Top Results say what kind each one is.
  var labelled = false
  @Environment(AppModel.self) private var app

  var body: some View {
    switch result {
    case .track(let track):
      Button {
        if let index = songs.firstIndex(of: track) { app.play(songs, from: index, context: .search(query)) } else { app.play([track], context: .search(query)) }
      } label: {
        SongRow(track: track, subtitle: labelled ? "Song · \(track.artistCredit)" : track.artistCredit)
      }
      .actionMenu(.track(track))
    case .album(let album):
      NavigationLink(value: Route.album(album.id)) {
        CollectionRow(
          title: album.title, subtitle: labelled ? "\(album.kindAndYear.components(separatedBy: " · ").first ?? "Album") · \(album.artistCredit)" : album.artistCredit,
          download: app.downloadState(.album, album.id), faded: album.isFaded(app), art: .cover(album.artwork)
        )
      }
      .actionMenu(.album(album))
    case .artist(let artist):
      NavigationLink(value: Route.artist(artist.id)) {
        CollectionRow(title: artist.name, subtitle: labelled ? "Artist" : nil, faded: artist.blocked, art: .portrait(artist.image))
      }
      .actionMenu(.artist(artist))
    case .playlist(let playlist):
      NavigationLink(value: Route.playlist(playlist.id)) {
        CollectionRow(title: playlist.name, subtitle: playlist.detail(app), download: app.downloadState(.playlist, playlist.id), art: .mosaic(playlist.artworks))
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
          Button { app.play(songs, from: offset, context: .search(query)) } label: { SongRow(track: track) }
            .actionMenu(.track(track))
        }
      } header: { BrowseHeader(title: "Songs") }
    }
  }

  private func matches(_ text: String?) -> Bool {
    guard let text else { return false }
    return text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil
  }
}
