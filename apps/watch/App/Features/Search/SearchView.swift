import SwiftUI

/// Search. A working stub until the designed screen replaces it: a field, recent searches and results.
struct SearchView: View {
  var initialQuery: String?
  @Environment(AppModel.self) private var app
  @State private var query = ""
  @State private var results = Loader<SearchResponse>()

  var body: some View {
    List {
      TextField("Search", text: $query)
        .onSubmit { Task { await search() } }
        .accessibilityIdentifier("searchField")
      if results.value == nil && !results.isLoading {
        ForEach(app.settings.recentSearches, id: \.self) { recent in
          Button { query = recent; Task { await search() } } label: { NavigationRow(title: recent, symbol: "clock.arrow.circlepath", tint: Theme.secondary) }
        }
      }
      if let library = results.value?.library {
        if !library.tracks.isEmpty {
          Section("Songs") {
            ForEach(Array(library.tracks.enumerated()), id: \.element.id) { index, track in
              Button { app.play(library.tracks, from: index, context: .search(query)) } label: { SongRow(track: track) }
                .actionMenu(.track(track))
            }
          }
        }
        if !library.artists.isEmpty {
          Section("Artists") {
            ForEach(library.artists) { artist in
              NavigationLink(value: Route.artist(artist.id)) { Text(artist.name) }.actionMenu(.artist(artist))
            }
          }
        }
        if !library.albums.isEmpty {
          Section("Albums") {
            ForEach(library.albums) { album in
              NavigationLink(value: Route.album(album.id)) { Text(album.title) }.actionMenu(.album(album))
            }
          }
        }
      }
      if results.isLoading { ProgressView().listRowBackground(Color.clear) }
    }
    .navigationTitle("Search")
    .task {
      if let initialQuery, query.isEmpty {
        query = initialQuery
        await search()
      }
    }
  }

  private func search() async {
    let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return }
    app.settings.rememberSearch(text)
    await results.load(app, .search(text, limit: 10))
  }
}
