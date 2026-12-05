import SwiftUI

/**
 * The Library's lists and a plain song list the detail stubs share. Working stubs until the
 * designed screens replace them.
 */
struct LikedSongsView: View {
  var body: some View {
    TrackListView(title: "Liked Songs", endpoint: .likedTracks(limit: 200), context: .liked, download: (.liked, likedSongsId), menu: .liked())
  }
}

struct SongsView: View {
  var body: some View {
    TrackListView(title: "Songs", endpoint: .libraryTracks(limit: 200), context: PlaybackContext(type: .other, title: "Songs"))
  }
}

struct PlaylistsView: View {
  @Environment(AppModel.self) private var app
  @State private var playlists = Loader<Page<PlaylistSummary>>()

  var body: some View {
    List {
      ForEach(playlists.value?.items ?? []) { playlist in
        NavigationLink(value: Route.playlist(playlist.id)) {
          HStack(spacing: 8) {
            CoverView(artwork: playlist.artworks.first, points: 34, cornerRadius: Theme.thumbRadius, symbol: "music.note.list").frame(width: 34, height: 34)
            VStack(alignment: .leading, spacing: 1) {
              Text(playlist.name).lineLimit(2)
              Text(plural(playlist.trackCount, "song")).font(.footnote).foregroundStyle(Theme.secondary)
            }
          }
        }
        .actionMenu(.playlist(playlist))
      }
      ListLoadState(loader: playlists) { await playlists.load(app, .playlists(limit: 200), refresh: true) }
    }
    .navigationTitle("Playlists")
    .task { await playlists.load(app, .playlists(limit: 200)) }
  }
}

struct ArtistsView: View {
  @Environment(AppModel.self) private var app
  @State private var artists = Loader<Page<ArtistSummary>>()

  var body: some View {
    List {
      ForEach(artists.value?.items ?? []) { artist in
        NavigationLink(value: Route.artist(artist.id)) {
          HStack(spacing: 8) {
            CoverView(artwork: artist.image, points: 34, circle: true, symbol: "music.mic").frame(width: 34, height: 34)
            Text(artist.name).lineLimit(2)
          }
        }
        .actionMenu(.artist(artist))
      }
      ListLoadState(loader: artists) { await artists.load(app, .libraryArtists(limit: 200), refresh: true) }
    }
    .navigationTitle("Artists")
    .task { await artists.load(app, .libraryArtists(limit: 200)) }
  }
}

struct AlbumsView: View {
  @Environment(AppModel.self) private var app
  @State private var albums = Loader<Page<AlbumSummary>>()

  var body: some View {
    List {
      ForEach(albums.value?.items ?? []) { album in
        NavigationLink(value: Route.album(album.id)) {
          HStack(spacing: 8) {
            CoverView(artwork: album.artwork, points: 34, cornerRadius: Theme.thumbRadius).frame(width: 34, height: 34)
            VStack(alignment: .leading, spacing: 1) {
              Text(album.title).lineLimit(2)
              Text(album.artistCredit).font(.footnote).foregroundStyle(Theme.secondary).lineLimit(1)
            }
          }
        }
        .accessibilityLabel("\(album.title), \(album.artistCredit)")
        .actionMenu(.album(album))
      }
      ListLoadState(loader: albums) { await albums.load(app, .collectionAlbums(sort: .title, limit: 200), refresh: true) }
    }
    .navigationTitle("Albums")
    .task { await albums.load(app, .collectionAlbums(sort: .title, limit: 200)) }
  }
}

/**
 * A list of songs that plays from the one tapped with the list as its context: Liked Songs,
 * Songs, and the detail stubs. Each row has its menu.
 */
struct TrackListView: View {
  let title: String
  let endpoint: Endpoint<Page<TrackSummary>>
  let context: PlaybackContext
  var download: (DownloadKind, String)?
  var menu: MenuSubject?
  @Environment(AppModel.self) private var app
  @State private var tracks = Loader<Page<TrackSummary>>()

  var body: some View {
    let items = tracks.value?.items ?? []
    List {
      if !items.isEmpty {
        PlayShuffleRow(tracks: items, context: context)
      }
      ForEach(Array(items.enumerated()), id: \.element.id) { index, track in
        Button { app.play(items, from: index, context: context) } label: { SongRow(track: track) }
          .actionMenu(.track(track))
          .accessibilityIdentifier("track-\(index)")
      }
      if let download { DownloadRow(kind: download.0, id: download.1, title: title) }
      ListLoadState(loader: tracks, emptyTitle: "No songs yet") { await tracks.load(app, endpoint, refresh: true) }
    }
    .navigationTitle(title)
    .toolbar {
      if let menu { ToolbarItem(placement: .bottomBar) { HStack { Spacer(); MenuButton(menu) } } }
    }
    .task { await tracks.load(app, endpoint) }
  }
}

/// Play and Shuffle, side by side, at the top of a song list.
struct PlayShuffleRow: View {
  let tracks: [TrackSummary]
  let context: PlaybackContext
  @Environment(AppModel.self) private var app

  var body: some View {
    HStack(spacing: 6) {
      Button { app.play(tracks, context: context) } label: { Label("Play", systemImage: "play.fill").frame(maxWidth: .infinity) }
        .buttonStyle(.glassProminent)
        .tint(Theme.accent)
        .foregroundStyle(Theme.onAccent)
        .accessibilityIdentifier("playAlbum")
      Button { app.play(tracks, context: context, shuffle: true) } label: { Label("Shuffle", systemImage: "shuffle").frame(maxWidth: .infinity) }
        .buttonStyle(.glass)
        .accessibilityIdentifier("shuffle")
    }
    .labelStyle(.iconOnly)
    .listRowBackground(Color.clear)
  }
}

/// Download, its progress, or Remove, for a whole list.
struct DownloadRow: View {
  let kind: DownloadKind
  let id: String
  let title: String
  @Environment(AppModel.self) private var app

  var body: some View {
    if let progress = app.downloads.progress(kind, id) {
      HStack {
        DownloadGlyph(state: DownloadState(progress), color: Theme.accent, size: 16)
        Text(progress.state == .done ? "Downloaded" : "\(progress.done) of \(progress.total)")
          .font(.footnote)
          .foregroundStyle(Theme.secondary)
          .accessibilityIdentifier("downloadState")
          .accessibilityValue("\(progress.state.rawValue) \(progress.done)/\(progress.total)")
        Spacer()
        Button("Remove", role: .destructive) { app.removeDownload(kind, id) }
          .font(.footnote)
          .buttonStyle(.borderless)
      }
    } else {
      Button { Task { await app.download(kind, id, title: title) } } label: {
        NavigationRow(title: "Download", symbol: "arrow.down.circle")
      }
      .accessibilityIdentifier("download")
    }
  }
}

/// A list's loading, empty and error rows.
struct ListLoadState<Value: Decodable & Sendable>: View {
  let loader: Loader<Value>
  var emptyTitle = "Nothing here yet"
  let retry: () async -> Void

  var body: some View {
    Group {
      if loader.value == nil {
        if let error = loader.error {
          EmptyStateView.failed(error) { Task { await retry() } }
        } else {
          SkeletonRows(count: 4)
        }
      } else if let page = loader.value as? Page<TrackSummary>, page.items.isEmpty {
        EmptyStateView(title: emptyTitle)
      }
    }
    .listRowBackground(Color.clear)
  }
}
