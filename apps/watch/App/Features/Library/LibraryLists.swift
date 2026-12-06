import SwiftUI

/**
 * The Library's lists: Playlists, Artists, Albums and Songs. Each pages in from the server as
 * the crown nears its end (a library may hold thousands), shows the saved pages offline, and
 * sorts where the server can (the choice is remembered). Every row has its menu.
 */
struct PlaylistsView: View {
  @Environment(AppModel.self) private var app
  @State private var playlists = PagedLoader<PlaylistSummary> { .playlists(limit: 100, cursor: $0) }
  @State private var creating = false

  var body: some View {
    List {
      if !app.isOffline {
        TextFieldLink(prompt: Text("Playlist name")) {
          HStack(spacing: 9) {
            Image(systemName: "plus")
              .font(.system(size: 16, weight: .semibold))
              .foregroundStyle(Theme.accent)
              .frame(width: 38, height: 38)
              .background(Theme.surface, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            Text("New playlist").foregroundStyle(Theme.text)
            Spacer(minLength: 0)
            if creating { ProgressView().controlSize(.small).frame(width: 20) }
          }
        } onSubmit: { name in
          Task { await create(name) }
        }
        .accessibilityIdentifier("newPlaylist")
      }
      ForEach(playlists.items) { playlist in
        NavigationLink(value: Route.playlist(playlist.id)) {
          CollectionRow(title: playlist.name, subtitle: playlist.detail(app), download: app.downloadState(.playlist, playlist.id), art: .mosaic(playlist.artworks))
        }
        .actionMenu(.playlist(playlist))
        .onAppear { playlists.appeared(playlist, app) }
      }
      LoadMoreRow(loader: playlists)
      LoadState(
        isLoading: playlists.isLoading, error: playlists.error, isEmpty: playlists.isEmpty,
        empty: EmptyStateView(title: "No playlists yet", message: "Make one here, or on your iPhone.", symbol: "music.note.list")
      ) { Task { await playlists.load(app, refresh: true) } }
    }
    .browseTitle("Playlists")
    .task { await playlists.load(app) }
    .refreshable { await playlists.load(app, refresh: true) }
  }

  private func create(_ name: String) async {
    creating = true
    defer { creating = false }
    if await app.createPlaylist(named: name, adding: []) {
      app.notice = Notice("Made “\(name.trimmingCharacters(in: .whitespaces))”", kind: .success, symbol: "music.note.list")
      Haptics.success()
      await playlists.load(app, refresh: true)
    }
  }
}

struct ArtistsView: View {
  @Environment(AppModel.self) private var app
  @AppStorage("library.sort.artists") private var sort = LibraryListSort.title
  @State private var artists = PagedLoader<ArtistSummary> { .libraryArtists(sort: .title, limit: 100, cursor: $0) }

  var body: some View {
    List {
      SortPicker(sort: $sort, options: [.title, .recent])
      ForEach(artists.items) { artist in
        NavigationLink(value: Route.artist(artist.id)) {
          CollectionRow(title: artist.name, faded: artist.blocked, art: .portrait(artist.image))
        }
        .actionMenu(.artist(artist))
        .onAppear { artists.appeared(artist, app) }
      }
      LoadMoreRow(loader: artists)
      LoadState(
        isLoading: artists.isLoading, error: artists.error, isEmpty: artists.isEmpty,
        empty: EmptyStateView(title: "No artists yet", message: "Heart an artist, or a song or album of theirs.", symbol: "music.mic")
      ) { Task { await artists.load(app, refresh: true) } }
    }
    .browseTitle("Artists")
    .task(id: sort) {
      let sort = sort.server
      await artists.reset(app) { .libraryArtists(sort: sort, limit: 100, cursor: $0) }
    }
    .refreshable { await artists.load(app, refresh: true) }
  }
}

struct AlbumsView: View {
  @Environment(AppModel.self) private var app
  @AppStorage("library.sort.albums") private var sort = LibraryListSort.title
  @State private var albums = PagedLoader<AlbumSummary> { .collectionAlbums(sort: .title, limit: 100, cursor: $0) }

  var body: some View {
    List {
      SortPicker(sort: $sort, options: [.title, .artist, .recent, .year])
      ForEach(albums.items) { album in
        NavigationLink(value: Route.album(album.id)) {
          CollectionRow(
            title: album.title, subtitle: sort == .year ? [album.year.map(String.init), album.artistCredit].compactMap { $0 }.joined(separator: " · ") : album.artistCredit,
            download: app.downloadState(.album, album.id), faded: album.isFaded(app), art: .cover(album.artwork)
          )
        }
        .accessibilityLabel("\(album.title), \(album.artistCredit)")
        .actionMenu(.album(album))
        .onAppear { albums.appeared(album, app) }
      }
      LoadMoreRow(loader: albums)
      LoadState(
        isLoading: albums.isLoading, error: albums.error, isEmpty: albums.isEmpty,
        empty: EmptyStateView(title: "No albums yet", message: "Heart an album and it’s here.", symbol: "square.stack")
      ) { Task { await albums.load(app, refresh: true) } }
    }
    .browseTitle("Albums")
    .task(id: sort) {
      let sort = sort.server
      await albums.reset(app) { .collectionAlbums(sort: sort, limit: 100, cursor: $0) }
    }
    .refreshable { await albums.load(app, refresh: true) }
  }
}

struct SongsView: View {
  @Environment(AppModel.self) private var app
  @AppStorage("library.sort.songs") private var sort = LibraryListSort.recent
  @State private var songs = PagedLoader<TrackSummary> { .libraryTracks(sort: .recent, limit: 100, cursor: $0) }

  private let context = PlaybackContext(type: .other, title: "Songs")

  var body: some View {
    let tracks = songs.items
    List {
      if !tracks.isEmpty { PlayShuffleButtons(tracks: tracks, context: context) }
      SortPicker(sort: $sort, options: [.recent, .title, .artist])
      ForEach(Array(tracks.enumerated()), id: \.element.id) { index, track in
        Button { app.tapSong(tracks, at: index, context: context) } label: { SongRow(track: track) }
          .actionMenu(.track(track, in: tracks, at: index, context: context))
          .accessibilityIdentifier("track-\(index)")
          .onAppear { songs.appeared(track, app) }
      }
      LoadMoreRow(loader: songs)
      LoadState(
        isLoading: songs.isLoading, error: songs.error, isEmpty: songs.isEmpty,
        empty: EmptyStateView(title: "No songs yet", message: "Heart a song and it’s here.", symbol: "music.note")
      ) { Task { await songs.load(app, refresh: true) } }
    }
    .browseTitle("Songs")
    .task(id: sort) {
      let sort = sort.server
      await songs.reset(app) { .libraryTracks(sort: sort, limit: 100, cursor: $0) }
    }
    .refreshable { await songs.load(app, refresh: true) }
  }
}

/// How a Library list is sorted, in the iPhone app's words.
enum LibraryListSort: String, CaseIterable, Identifiable {
  case recent, title, artist, year

  var id: String { rawValue }

  var label: String {
    switch self {
    case .recent: "Recently added"
    case .title: "Title"
    case .artist: "Artist"
    case .year: "Year"
    }
  }

  var server: LibrarySort {
    switch self {
    case .recent: .recent
    case .title: .title
    case .artist: .artist
    case .year: .year
    }
  }
}

/// The first row of a sortable list: "Sort · Title", which opens the choices.
private struct SortPicker: View {
  @Binding var sort: LibraryListSort
  let options: [LibraryListSort]

  var body: some View {
    Picker(selection: $sort) {
      ForEach(options) { option in Text(option.label).tag(option) }
    } label: {
      Label("Sort", systemImage: "arrow.up.arrow.down")
    }
    .pickerStyle(.navigationLink)
    .sensoryFeedback(.selection, trigger: sort)
    .accessibilityIdentifier("sort")
  }
}
