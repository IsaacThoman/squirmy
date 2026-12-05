import SwiftUI

/**
 * Library. A working stub until the designed screen replaces it: the rows to each list and
 * the recently played items.
 */
struct LibraryView: View {
  @Environment(AppModel.self) private var app
  @State private var items = Loader<Page<LibraryItem>>()

  var body: some View {
    List {
      NavigationLink(value: Route.likedSongs) { NavigationRow(title: "Liked Songs", symbol: "heart.fill") }
      NavigationLink(value: Route.playlists) { NavigationRow(title: "Playlists", symbol: "music.note.list") }
      NavigationLink(value: Route.artists) { NavigationRow(title: "Artists", symbol: "music.mic") }
      NavigationLink(value: Route.albums) { NavigationRow(title: "Albums", symbol: "square.stack") }
      NavigationLink(value: Route.songs) { NavigationRow(title: "Songs", symbol: "music.note") }
      NavigationLink(value: Route.downloads) { NavigationRow(title: "Downloaded", symbol: "arrow.down.circle") }
      if let list = items.value?.items, !list.isEmpty {
        Section("Recently Played") {
          ForEach(list.prefix(12)) { item in
            NavigationLink(value: item.route) {
              HStack(spacing: 8) {
                LibraryItemArt(item: item).frame(width: 34, height: 34)
                Text(item.title).lineLimit(2)
              }
            }
            .actionMenu(item.menu)
          }
        }
      }
    }
    .navigationTitle("Library")
    .task { await items.load(app, .libraryItems(limit: 24)) }
  }
}

extension LibraryItem {
  var route: Route {
    switch self {
    case .album(let album, _, _): .album(album.id)
    case .artist(let artist, _, _): .artist(artist.id)
    case .playlist(let playlist, _, _): .playlist(playlist.id)
    case .liked: .likedSongs
    }
  }

  var title: String {
    switch self {
    case .album(let album, _, _): album.title
    case .artist(let artist, _, _): artist.name
    case .playlist(let playlist, _, _): playlist.name
    case .liked: "Liked Songs"
    }
  }

  var menu: MenuSubject {
    switch self {
    case .album(let album, _, let pinned): .album(album, pinned: pinned)
    case .artist(let artist, _, let pinned): .artist(artist, pinned: pinned)
    case .playlist(let playlist, _, let pinned): .playlist(playlist, pinned: pinned)
    case .liked(_, let pinned): .liked(pinned: pinned)
    }
  }
}

private struct LibraryItemArt: View {
  let item: LibraryItem

  var body: some View {
    switch item {
    case .album(let album, _, _): CoverView(artwork: album.artwork, points: 34, cornerRadius: Theme.thumbRadius)
    case .artist(let artist, _, _): CoverView(artwork: artist.image, points: 34, circle: true, symbol: "music.mic")
    case .playlist(let playlist, _, _): CoverView(artwork: playlist.artworks.first, points: 34, cornerRadius: Theme.thumbRadius, symbol: "music.note.list")
    case .liked: LikedSongsTile()
    }
  }
}
