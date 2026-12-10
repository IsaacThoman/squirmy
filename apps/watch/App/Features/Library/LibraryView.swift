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
      ContentTitle("Library")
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
        } header: { BrowseHeader(title: "Recently added") }
      } else if items.value == nil {
        if let error = items.error {
          EmptyStateView.loadFailed(error) { Task { await items.load(app, endpoint, refresh: true) } }
            .listRowBackground(Color.clear)
        } else {
          Section {
            CoverGridSkeleton()
          } header: { BrowseHeader(title: "Recently added") }
        }
      }
    }
    .listStyle(.plain)
    .browseTitle("Library", inContent: true)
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

/**
 * Two columns of tiles, one shape for everything (a rounded square: an artist's portrait is
 * cropped to it, a playlist is its mosaic), each with its name under it. A pin shows as a small
 * chip on a dark disc, so it reads over any cover. Each opens its page, a hold opens its menu.
 */
struct CoverGrid: View {
  let items: [LibraryItem]
  @Environment(Navigator.self) private var navigator
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    CoverGridRows(count: items.count) { index in
      let item = items[index]
      Button { navigator.open(item.route) } label: {
        VStack(alignment: .leading, spacing: 3) {
          item.art.view(points: typeSize.isAccessibilitySize ? ScreenSize.width : ScreenSize.width / 2, cornerRadius: 9, square: true)
            .aspectRatio(1, contentMode: .fit)
            .overlay(alignment: .topTrailing) { if item.pinned { PinChip() } }
          Text(item.title)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(Theme.text)
            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(.accessibility, Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(item.accessibilityLabel)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("libraryTile")
      }
      .actionMenu(item.menu)
      // Keep the tile's own VoiceOver button bounds when it is alone in the last row.
      .accessibilityElement(children: .contain)
      .id(item.id)
    }
  }
}

/// Each horizontal pair is a separate List row. An unpaired last cover keeps its column width.
private struct CoverGridRows<Tile: View>: View {
  let count: Int
  @ViewBuilder let tile: (Int) -> Tile
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let columns = typeSize.isAccessibilitySize ? 1 : 2
    ForEach(0..<((count + columns - 1) / columns), id: \.self) { row in
      HStack(alignment: .top, spacing: 6) {
        ForEach(0..<columns, id: \.self) { column in
          let index = row * columns + column
          if index < count {
            tile(index).frame(minWidth: 0, maxWidth: .infinity)
          } else {
            Color.clear.frame(minWidth: 0, maxWidth: .infinity).accessibilityHidden(true)
          }
        }
      }
      .accessibilityElement(children: .contain)
      .listRowBackground(Color.clear)
      .listRowInsets(EdgeInsets(top: 2, leading: 0, bottom: 2, trailing: 0))
    }
  }
}

/// A pinned tile's mark: the pin on a dark disc, so it shows over a light cover as well as a dark one.
private struct PinChip: View {
  var body: some View {
    Image(systemName: "pin.fill")
      .font(.system(size: 10, weight: .bold))
      .foregroundStyle(Theme.accent)
      .frame(width: 20, height: 20)
      .background(.black.opacity(0.7), in: Circle())
      .padding(4)
      .accessibilityHidden(true)
  }
}

private struct CoverGridSkeleton: View {
  var body: some View {
    CoverGridRows(count: 4) { _ in
      RoundedRectangle(cornerRadius: 9, style: .continuous)
        .fill(Theme.surface)
        .aspectRatio(1, contentMode: .fit)
        .shimmering()
        .accessibilityLabel("Loading")
    }
  }
}

extension LibraryItem {
  var route: Route {
    switch self {
    case .album(let album, _, _): .album(album.id)
    case .artist(let artist, _, _): .artist(artist.id)
    case .playlist(let playlist, _, _): .playlist(playlist.id)
    case .mix(let mix, _, _): .mix(mix.id)
    case .liked: .likedSongs
    }
  }

  var title: String {
    switch self {
    case .album(let album, _, _): album.title
    case .artist(let artist, _, _): artist.name
    case .playlist(let playlist, _, _): playlist.name
    case .mix(let mix, _, _): mix.name
    case .liked: "Liked Songs"
    }
  }

  var menu: MenuSubject {
    switch self {
    case .album(let album, _, let pinned): .album(album, pinned: pinned)
    case .artist(let artist, _, let pinned): .artist(artist, pinned: pinned)
    case .playlist(let playlist, _, let pinned): .playlist(playlist, pinned: pinned)
    case .mix(let mix, _, let pinned): .mix(mix, pinned: pinned)
    case .liked(_, let pinned): .liked(pinned: pinned)
    }
  }

  var art: CollectionArt {
    switch self {
    case .album(let album, _, _): .cover(album.artwork)
    case .artist(let artist, _, _): .portrait(artist.image)
    case .playlist(let playlist, _, _): .playlist(playlist.name, playlist.artworks)
    case .mix(let mix, _, _): .made(mix.coverName, mix.artworks)
    case .liked: .liked
    }
  }

  var accessibilityLabel: String {
    let kind = switch self {
    case .album(let album, _, _): "Album by \(album.artistCredit)"
    case .artist: "Artist"
    case .playlist: "Playlist"
    case .mix: "Mix"
    case .liked: "Playlist"
    }
    return [title, kind, pinned ? "Pinned" : nil].compactMap { $0 }.joined(separator: ", ")
  }
}
