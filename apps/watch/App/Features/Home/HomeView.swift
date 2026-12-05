import SwiftUI

/// Home. A working stub until the designed feed replaces it: each section's items as tinted cards.
struct HomeView: View {
  @Environment(AppModel.self) private var app
  @State private var home = Loader<HomeResponse>()

  var body: some View {
    ScrollView {
      LazyVStack(spacing: 8) {
        ForEach(home.value?.sections ?? []) { section in
          if !section.cards.isEmpty {
            SectionHeader(title: section.title)
            ForEach(section.cards.prefix(4)) { item in
              NavigationLink(value: item.route) {
                TintedCard(artwork: item.artwork, title: item.title, subtitle: item.subtitle, menu: item.menu,
                           tile: item == .liked ? AnyView(LikedSongsTile(cornerRadius: 7)) : nil)
              }
              .buttonStyle(.plain)
            }
          }
        }
        if home.value == nil {
          if let error = home.error {
            EmptyStateView.failed(error) { Task { await home.load(app, .home(), refresh: true) } }
          } else {
            SkeletonCard()
            SkeletonCard()
          }
        }
      }
    }
    .navigationTitle("Home")
    .task { await home.load(app, .home()) }
  }
}

extension HomeItem {
  var route: Route? {
    switch self {
    case .album(let album): .album(album.id)
    case .artist(let artist): .artist(artist.id)
    case .playlist(let playlist): .playlist(playlist.id)
    case .liked: .likedSongs
    case .mix(let mix): .mix(mix.id)
    case .radio, .station: .radio
    }
  }

  var menu: MenuSubject? {
    switch self {
    case .album(let album): .album(album)
    case .artist(let artist): .artist(artist)
    case .playlist(let playlist): .playlist(playlist)
    case .liked: .liked()
    case .mix(let mix): .mix(mix)
    case .radio, .station: nil
    }
  }
}
