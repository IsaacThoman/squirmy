import SwiftUI

/**
 * Home, titled "Listen now" as the iPhone's and the web's Home pages are, with the server's
 * sections in the server's order: Jump back in first and untitled (its covers say what they
 * are, `homeSectionTitled` in client-core), then each section under its name. A feed of big
 * cards tinted by each cover, a few per section and then See all; cards shrink and fade as they
 * leave the screen. Songs sections are rows that play the section from the one tapped (from its
 * mix where it is one); every card opens its page and has its "…". Offline it shows the last
 * Home it had, what cannot play without the server greyed.
 */
struct HomeView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @State private var home = Loader<HomeResponse>()

  var body: some View {
    let sections = (home.value?.sections ?? []).filter { !$0.isEmpty }
    ScrollView {
      LazyVStack(spacing: 8) {
        ContentTitle(Self.title)
        if app.isOffline, home.value != nil {
          OfflineNote(text: "Offline · downloads still play").padding(.horizontal, 6)
        }
        ForEach(sections) { section in
          Section {
            sectionItems(section, limit: section.isTracks ? 4 : 3)
          } header: {
            if section.isTitled { BrowseHeader(title: section.title) }
          }
        }
        if home.value == nil {
          if let error = home.error {
            HomeFailure(error: error) { Task { await home.load(app, .home(), refresh: true) } }
          } else {
            SkeletonCard()
            SkeletonCard()
          }
        } else if sections.isEmpty {
          EmptyStateView(title: "Nothing here yet", message: "Play some music and Home fills with what you love.", action: ("Search", "magnifyingglass", { navigator.open(.search(nil)) }))
        }
      }
      .padding(.horizontal, ScreenSize.isCompact ? 2 : 4)
      .padding(.bottom, 6)
    }
    .browseTitle(Self.title, inContent: true)
    .task { await home.load(app, .home()) }
    .refreshable { await home.load(app, .home(), refresh: true) }
  }

  @ViewBuilder private func sectionItems(_ section: HomeSection, limit: Int) -> some View {
    switch section {
    case .tracks(let id, let title, let tracks, let mix):
      HomeSongs(tracks: tracks, shown: limit, context: HomeSection.songsContext(id: id, title: title, mix: mix))
      if tracks.count > limit || mix != nil {
        SeeAllLink(route: .browse(.homeSection(id)), subject: title)
      }
    default:
      let cards = section.cards
      ForEach(cards.prefix(limit)) { item in HomeCard(item: item) }
      if cards.count > limit {
        SeeAllLink(route: .browse(.homeSection(section.id)), subject: section.title)
          .padding(.top, 2)
      }
    }
  }

  /// The page's title on the iPhone and the web, and the root's row for it.
  static let title = "Listen now"
}

/// Home could not load and nothing was saved: offline, the downloads still play.
struct HomeFailure: View {
  let error: APIError
  let retry: () -> Void
  @Environment(Navigator.self) private var navigator

  var body: some View {
    if error.isConnectivity {
      let offline = error == .offline || error.code == "offline"
      EmptyStateView(
        title: offline ? "You’re offline" : "Can’t reach your server", message: "Home needs a connection. Your downloads still play.",
        symbol: offline ? "wifi.slash" : "wifi.exclamationmark", action: ("Downloads", "arrow.down.circle", { navigator.open(.downloads) })
      )
    } else {
      EmptyStateView.failed(error, retry: retry)
    }
  }
}

/// A Home songs section's first songs, as platters: a tap plays the whole section from there.
private struct HomeSongs: View {
  let tracks: [TrackSummary]
  let shown: Int
  let context: PlaybackContext
  @Environment(AppModel.self) private var app

  var body: some View {
    ForEach(Array(tracks.prefix(shown).enumerated()), id: \.element.id) { index, track in
      let unavailable = app.isOffline && app.downloads.localFile(trackId: track.id, albumId: track.album?.id) == nil
      Button { app.tapSong(tracks, at: index, context: context) } label: { SongRow(track: track).platter() }
        .actionMenu(.track(track, in: tracks, at: index, context: context))
        .saturation(unavailable ? 0 : 1)
        .opacity(unavailable ? Theme.fadedOpacity + 0.1 : 1)
    }
  }
}

/** One of Home's cards: albums, playlists, mixes, Liked Songs and artists open their page. */
struct HomeCard: View {
  let item: HomeItem
  @Environment(AppModel.self) private var app

  var body: some View {
    let unavailable = app.isOffline && !item.playsOffline(app)
    NavigationLink(value: item.route) {
      TintedCard(
        artwork: item.artwork, title: item.title, subtitle: item.cardSubtitle, download: item.download(app), circle: item.isArtist,
        menu: item.menu, tile: item.tile
      )
    }
    .actionMenu(item.menu)
    .accessibilityIdentifier("homeCard")
    // Offline, what needs the server is greyed; what was downloaded still plays.
    .saturation(unavailable ? 0 : 1)
    .opacity(unavailable ? Theme.fadedOpacity + 0.1 : 1)
    .accessibilityValue(unavailable ? "Needs a connection" : "")
  }
}

extension HomeSection {
  var isTracks: Bool { if case .tracks = self { true } else { false } }

  /// What a songs rail's songs play from: its mix where it is one (Most played, Rediscover), so the play is recorded as the mix's.
  static func songsContext(id: String, title: String, mix: MixSummary?) -> PlaybackContext {
    mix.map(PlaybackContext.mix) ?? PlaybackContext(type: .other, id: id, title: title)
  }

  /// Jump back in leads Home with no title, as on the iPhone and the web (client-core's
  /// `homeSectionTitled`); VoiceOver still hears its name from its cards' rotor heading.
  var isTitled: Bool { id != "jump-back-in" }
}

extension HomeItem {
  /// The page a card opens.
  var route: Route {
    switch self {
    case .album(let album): .album(album.id)
    case .artist(let artist): .artist(artist.id)
    case .playlist(let playlist): .playlist(playlist.id)
    case .liked: .likedSongs
    case .mix(let mix): .mix(mix.id)
    }
  }

  var menu: MenuSubject {
    switch self {
    case .album(let album): .album(album)
    case .artist(let artist): .artist(artist)
    case .playlist(let playlist): .playlist(playlist)
    case .liked: .liked()
    case .mix(let mix): .mix(mix)
    }
  }

  var isArtist: Bool { if case .artist = self { true } else { false } }

  /// The line under a card's title, as the iPhone app's tiles say it.
  var cardSubtitle: String? {
    switch self {
    case .mix(let mix): mix.description.isEmpty ? "Mix" : mix.description
    default: subtitle
    }
  }

  /// Art other than one cover: mosaics, made covers (a mix's, an empty playlist's) and Liked Songs' heart.
  @MainActor var tile: AnyView? {
    let points: CGFloat = ScreenSize.isCompact ? 40 : 46
    return switch self {
    case .playlist(let playlist) where playlist.artworks.count >= 4: AnyView(MosaicCover(artworks: playlist.artworks, points: points, cornerRadius: 7))
    case .playlist(let playlist) where playlist.artworks.isEmpty: AnyView(MadeCover(name: playlist.name, artworks: [], points: points, cornerRadius: 7))
    case .mix(let mix): AnyView(MadeCover(name: mix.coverName, artworks: mix.artworks, points: points, cornerRadius: 7))
    case .liked: AnyView(LikedSongsTile(cornerRadius: 7))
    default: nil
    }
  }

  /// It plays without the server: downloaded (an artist's page may be kept, but not its music).
  @MainActor func playsOffline(_ app: AppModel) -> Bool {
    download(app) == .done
  }

  @MainActor func download(_ app: AppModel) -> DownloadState {
    switch self {
    case .album(let album): app.downloadState(.album, album.id)
    case .playlist(let playlist): app.downloadState(.playlist, playlist.id)
    case .mix(let mix): app.downloadState(.mix, mix.id)
    case .liked: app.downloadState(.liked, likedSongsId)
    default: .none
    }
  }
}

/// A Home section's See All: every card, or every song with Play and Shuffle.
struct HomeSectionView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var home = Loader<HomeResponse>()

  var body: some View {
    let section = home.value?.sections.first { $0.id == id }
    Group {
      switch section {
      case .tracks(let id, let title, let tracks, let mix)?:
        let context = HomeSection.songsContext(id: id, title: title, mix: mix)
        List {
          ContentTitle(title)
          PlayShuffleButtons(tracks: tracks, context: context)
          ForEach(Array(tracks.enumerated()), id: \.element.id) { index, track in
            Button { app.tapSong(tracks, at: index, context: context) } label: { SongRow(track: track) }
              .actionMenu(.track(track, in: tracks, at: index, context: context))
          }
        }
      case let section?:
        ScrollView {
          LazyVStack(spacing: 8) {
            ContentTitle(section.title)
            ForEach(section.cards) { HomeCard(item: $0) }
          }
          .padding(.horizontal, ScreenSize.isCompact ? 2 : 4)
        }
      case nil:
        ScrollView {
          if let error = home.error {
            HomeFailure(error: error) { Task { await home.load(app, .home(), refresh: true) } }
          } else if home.value != nil {
            EmptyStateView(title: "This section has moved on", message: "Home changes through the day.")
          } else {
            VStack(spacing: 8) { SkeletonCard(); SkeletonCard() }
          }
        }
      }
    }
    .browseTitle(section?.title ?? HomeView.title, inContent: section != nil)
    .task { await home.load(app, .home()) }
  }
}
