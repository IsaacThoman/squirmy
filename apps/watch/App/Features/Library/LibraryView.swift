import SwiftUI

/**
 * The Library, as Apple's on the watch: Liked Songs as the hero tile, rows to Playlists,
 * Artists, Albums, Songs and Downloaded, then what the user pinned and what they added
 * lately as grids of covers. Every tile has its menu; offline it shows what was saved.
 */
struct LibraryView: View {
  @Environment(AppModel.self) private var app
  @State private var items = Loader<Page<LibraryItem>>()

  /// The Library's first page, which starts with every pin; menus read them from it (`AppModel.refreshPinBook()`).
  static let endpoint: Endpoint<Page<LibraryItem>> = .libraryItems(sort: .recent, limit: 40)
  private var endpoint: Endpoint<Page<LibraryItem>> { Self.endpoint }

  var body: some View {
    let all = items.value?.items ?? []
    let pinned = all.filter { $0.pinned && $0.pinTarget.kind != .liked }
    let recent = Array(all.filter { !$0.pinned }.prefix(8))
    let likedPinned = all.first { $0.pinTarget.kind == .liked }?.pinned ?? false
    List {
      if app.isOffline {
        OfflineNote(text: "Offline · showing what was saved").listRowBackground(Color.clear)
      }
      LikedHero(pinned: likedPinned)
      NavigationLink(value: Route.playlists) { NavigationRow(title: "Playlists", symbol: "music.note.list") }
        .accessibilityIdentifier("library-playlists")
      NavigationLink(value: Route.artists) { NavigationRow(title: "Artists", symbol: "music.mic") }
        .accessibilityIdentifier("library-artists")
      NavigationLink(value: Route.albums) { NavigationRow(title: "Albums", symbol: "square.stack") }
        .accessibilityIdentifier("library-albums")
      NavigationLink(value: Route.songs) { NavigationRow(title: "Songs", symbol: "music.note") }
        .accessibilityIdentifier("library-songs")
      NavigationLink(value: Route.downloads) { NavigationRow(title: "Downloaded", symbol: "arrow.down.circle", detail: downloadedDetail) }
        .accessibilityIdentifier("library-downloaded")
      if !pinned.isEmpty {
        Section {
          CoverGrid(items: pinned)
        } header: { BrowseHeader(title: "Pinned") }
      }
      if !recent.isEmpty {
        Section {
          CoverGrid(items: recent)
        } header: { BrowseHeader(title: "Recently Added") }
      } else if items.value == nil, items.error == nil {
        Section {
          CoverGridSkeleton()
        } header: { BrowseHeader(title: "Recently Added") }
      }
    }
    .browseTitle("Library")
    .task { await items.load(app, endpoint) }
    .refreshable { await items.load(app, endpoint, refresh: true) }
  }

  private var downloadedDetail: String? {
    let count = app.downloads.index.orderedCollections.count
    return count == 0 ? nil : plural(count, "item")
  }
}

/// Liked Songs as the Library's first tile: Squirmy's heart, centred, with its menu.
private struct LikedHero: View {
  var pinned: Bool

  var body: some View {
    NavigationLink(value: Route.likedSongs) {
      VStack(spacing: 5) {
        LikedSongsTile(cornerRadius: 12)
          .frame(width: 66, height: 66)
          .shadow(color: Theme.violet.opacity(0.5), radius: 8, y: 2)
        Text("Liked Songs").font(.footnote.weight(.semibold)).foregroundStyle(Theme.text)
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 2)
    }
    .actionMenu(.liked(pinned: pinned))
    .listRowBackground(Color.clear)
    .accessibilityLabel("Liked Songs")
    .accessibilityIdentifier("library-liked")
  }
}

/// Two columns of covers, as Apple's Recently Added: each opens its page, a hold opens its menu.
struct CoverGrid: View {
  let items: [LibraryItem]

  var body: some View {
    LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)], spacing: 6) {
      ForEach(items) { item in
        NavigationLink(value: item.route) {
          item.art.view(points: ScreenSize.width / 2, cornerRadius: item.art.isRound ? nil : 8)
            .aspectRatio(1, contentMode: .fit)
            .overlay(alignment: .topTrailing) {
              if item.pinned {
                Image(systemName: "pin.fill")
                  .font(.system(size: 9, weight: .bold))
                  .padding(4)
                  .background(.black.opacity(0.5), in: Circle())
                  .padding(4)
              }
            }
        }
        .actionMenu(item.menu)
        .accessibilityLabel(item.accessibilityLabel)
      }
    }
    .listRowBackground(Color.clear)
    .listRowInsets(EdgeInsets(top: 2, leading: 0, bottom: 2, trailing: 0))
  }
}

private struct CoverGridSkeleton: View {
  var body: some View {
    LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)], spacing: 6) {
      ForEach(0..<4, id: \.self) { _ in
        RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Theme.surface).aspectRatio(1, contentMode: .fit)
      }
    }
    .shimmering()
    .listRowBackground(Color.clear)
    .accessibilityLabel("Loading")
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

  var art: CollectionArt {
    switch self {
    case .album(let album, _, _): .cover(album.artwork)
    case .artist(let artist, _, _): .portrait(artist.image)
    case .playlist(let playlist, _, _): .mosaic(playlist.artworks)
    case .liked: .liked
    }
  }

  var accessibilityLabel: String {
    let kind = switch self {
    case .album(let album, _, _): "Album by \(album.artistCredit)"
    case .artist: "Artist"
    case .playlist: "Playlist"
    case .liked: "Playlist"
    }
    return [title, kind, pinned ? "Pinned" : nil].compactMap { $0 }.joined(separator: ", ")
  }
}
