import SwiftUI

/**
 * An artist, as Apple's artist page on the watch: a first page that is the artist's round
 * portrait with Play (their top songs) and the "…", then the latest release, top songs,
 * Shuffle, Radio and the heart, each kind of release, appears on, similar artists and about,
 * each with See All.
 */
struct ArtistView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var artist = Loader<ArtistDetail>()

  var body: some View {
    Group {
      if let value = artist.value {
        let palette = ArtworkPalette.of(value.image)
        DetailPager(palette: palette) {
          HeroPage(
            title: value.name, round: true, palette: palette, canPlay: canPlay(value), play: { play(value, shuffle: false) },
            menu: .artist(value.summary)
          ) {
            CoverView(artwork: value.image, points: 190, circle: true, symbol: "music.mic")
          }
        } content: {
          ArtistSections(artist: value, loader: artist, play: { play(value, shuffle: $0) })
        }
      } else if let error = artist.error {
        ScrollView { EmptyStateView.loadFailed(error) { Task { await artist.load(app, .artist(id), refresh: true) } } }
      } else {
        HeroSkeleton(round: true)
      }
    }
    .task { await artist.load(app, .artist(id)) }
  }

  private func canPlay(_ artist: ArtistDetail) -> Bool {
    !artist.blocked && (artist.topTracks.contains(where: app.canPlay) || (artist.radio && !app.isOffline))
  }

  /// The artist's top songs; with none playable, their radio.
  private func play(_ artist: ArtistDetail, shuffle: Bool) {
    if artist.topTracks.contains(where: app.canPlay) {
      app.play(artist.topTracks, context: .artist(artist.summary), shuffle: shuffle)
    } else if artist.radio {
      Task { await app.startRadio(.artist(artist.id)) }
    }
  }
}

/// The artist's second page.
private struct ArtistSections: View {
  let artist: ArtistDetail
  let loader: Loader<ArtistDetail>
  let play: (Bool) -> Void
  @Environment(AppModel.self) private var app
  @State private var startingRadio = false
  @State private var aboutExpanded = false

  private let topSongs = 4
  private let releases = 3

  var body: some View {
    let context = PlaybackContext.artist(artist.summary)
    List {
      if artist.blocked {
        Label("You blocked this artist. Their songs won’t play.", systemImage: "nosign")
          .font(.footnote)
          .foregroundStyle(Theme.secondary)
          .listRowBackground(Color.clear)
      }
      if let latest = artist.latestRelease {
        Section {
          LatestReleaseCard(album: latest)
        } header: { BrowseHeader(title: "Latest release") }
      }
      if !artist.topTracks.isEmpty {
        Section {
          ForEach(Array(artist.topTracks.prefix(topSongs).enumerated()), id: \.element.id) { index, track in
            Button { app.tapSong(artist.topTracks, at: index, context: context) } label: {
              SongRow(track: track, subtitle: track.album?.title)
            }
            .actionMenu(.track(track, in: artist.topTracks, at: index, context: context, shownOn: MenuSubject.ShownOn(artistId: artist.id)))
          }
          if artist.topTracks.count > topSongs {
            SeeAllLink(route: .browse(.artistSongs(artist.id)), subject: "top songs").seeAllRow()
          }
        } header: { BrowseHeader(title: "Top songs") }
      }
      actions
      ForEach(orderedSections, id: \.key) { section in
        Section {
          ForEach(section.items.prefix(releases)) { albumRow($0) }
          if section.total > releases || section.items.count > releases {
            SeeAllLink(route: .browse(.artistReleases(artist.id, section.key)), subject: section.title).seeAllRow()
          }
        } header: { BrowseHeader(title: section.title) }
      }
      if !artist.similar.isEmpty {
        Section {
          ForEach(artist.similar.prefix(releases)) { similar in
            NavigationLink(value: Route.artist(similar.id)) {
              CollectionRow(title: similar.name, art: .portrait(similar.image))
            }
            .actionMenu(.artist(similar))
          }
          if artist.similar.count > releases {
            SeeAllLink(route: .browse(.similarArtists(artist.id)), subject: "similar artists").seeAllRow()
          }
        } header: { BrowseHeader(title: "Similar artists") }
      }
      if let bio = artist.bio?.trimmingCharacters(in: .whitespacesAndNewlines), !bio.isEmpty {
        Section {
          Button { withAnimation(.snappy) { aboutExpanded.toggle() } } label: {
            VStack(alignment: .leading, spacing: 4) {
              Text(bio).font(.footnote).foregroundStyle(Theme.text.opacity(0.9)).lineLimit(aboutExpanded ? nil : 4)
              if !artist.genres.isEmpty {
                Text(artist.genres.prefix(3).joined(separator: ", ")).font(.footnote).foregroundStyle(Theme.secondary)
              }
              Text(aboutExpanded ? "Less" : "More").font(.footnote.weight(.semibold)).foregroundStyle(Theme.accent)
            }
            .padding(.vertical, 4)
          }
          .accessibilityHint(aboutExpanded ? "" : "Shows the whole text")
        } header: { BrowseHeader(title: "About") }
      }
      if artist.topTracks.isEmpty && artist.sections.isEmpty {
        EmptyStateView(title: "Nothing here yet", message: "This artist has no music on your server.", symbol: "music.mic").listRowBackground(Color.clear)
      }
    }
    .refreshable { await loader.load(app, .artist(artist.id), refresh: true) }
  }

  /// Shuffle, Radio and the heart.
  private var actions: some View {
    HStack(spacing: 6) {
      PageActionButton(symbol: "shuffle", label: "Shuffle \(artist.name)’s top songs") { play(true) }
        .disabled(artist.blocked || !artist.topTracks.contains(where: app.canPlay))
        .accessibilityIdentifier("shuffle")
      if artist.radio {
        PageActionButton(symbol: "dot.radiowaves.left.and.right", label: "Start a radio for \(artist.name)", busy: startingRadio) {
          startingRadio = true
          Task {
            await app.startRadio(.artist(artist.id))
            startingRadio = false
          }
        }
        .disabled(artist.blocked || app.isOffline || startingRadio)
        .accessibilityIdentifier("radio")
      }
      HeartButton(liked: app.liked(.artist, artist.id, loaded: artist.liked) ?? artist.liked, title: artist.name) { liked in
        loader.update { $0.liked = liked }
        let saved = await app.setLiked(.artist, artist.id, liked)
        if !saved { loader.update { $0.liked = !liked } }
        return saved
      }
    }
    .listRowBackground(Color.clear)
    .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 2, trailing: 0))
  }

  /// The artist's own releases first, Appears On last.
  private var orderedSections: [ArtistSection] {
    let shown = artist.sections.filter { !$0.items.isEmpty }
    return shown.filter { $0.key != .appearsOn } + shown.filter { $0.key == .appearsOn }
  }

  private func albumRow(_ album: AlbumSummary) -> some View {
    NavigationLink(value: Route.album(album.id)) {
      CollectionRow(
        title: album.title, subtitle: album.artists.contains { $0.id == artist.id } ? album.kindAndYear : album.artistCredit,
        download: app.downloadState(.album, album.id), faded: album.isFaded(app), art: .cover(album.artwork)
      )
    }
    .actionMenu(.album(album))
  }
}

/**
 * The artist's newest release as a block of its own, as Apple's: the cover large, tinted from its
 * colours, with its title, what it is and when. A tap opens it, a hold has its menu.
 */
private struct LatestReleaseCard: View {
  let album: AlbumSummary
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let palette = ArtworkPalette.of(album.artwork)
    // On the smallest watches a smaller cover leaves the kind and year room to be read whole; at
    // accessibility sizes there it goes above the title, so a long word stays whole, as in song rows.
    let stacked = typeSize.isAccessibilitySize && ScreenSize.isCompact
    let side: CGFloat = stacked ? 44 : ScreenSize.isCompact ? 50 : 64
    let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: ScreenSize.isCompact ? 8 : 10))
    NavigationLink(value: Route.album(album.id)) {
      layout {
        CoverView(artwork: album.artwork, points: side, cornerRadius: 9, symbol: "square.stack")
          .frame(width: side, height: side)
          .shadow(color: .black.opacity(0.3), radius: 4, y: 2)
          .opacity(album.isFaded(app) ? Theme.fadedOpacity : 1)
        VStack(alignment: .leading, spacing: 2) {
          // Unplayable, it fades as far as still reads over its own colours (4.5:1), not to the
          // list's gray, which is lost on a light cover's card.
          Text(album.title)
            .font(.headline)
            .foregroundStyle(album.isFaded(app) ? palette.secondary : .white)
            .lineLimit(3)
            .frame(maxWidth: .infinity, alignment: .leading)
          HStack(spacing: 4) {
            Text(album.kindAndYear).font(.footnote).foregroundStyle(palette.tint).lineLimit(1).minimumScaleFactor(0.85)
            Spacer(minLength: 0)
            DownloadGlyph(state: app.downloadState(.album, album.id), color: .white.opacity(0.55))
          }
        }
      }
      .padding(8)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("Latest release: \(album.title), \(album.kindAndYear)")
      .accessibilityAddTraits(.isButton)
    }
    .listRowBackground(
      ZStack {
        MeshGradient(width: 3, height: 3, points: ArtworkBackdrop.points(at: 0), colors: palette.mesh)
        LinearGradient(colors: [.white.opacity(0.1), .clear, .black.opacity(0.18)], startPoint: .topLeading, endPoint: .bottomTrailing)
      }
      .clipShape(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
    )
    .listRowInsets(EdgeInsets(top: 2, leading: 4, bottom: 2, trailing: 4))
    .actionMenu(.album(album))
    .accessibilityIdentifier("latestRelease")
  }
}

/// An artist's top songs, all of them.
struct ArtistSongsView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var artist = Loader<ArtistDetail>()

  var body: some View {
    List {
      ContentTitle("Top songs")
      if let value = artist.value {
        let context = PlaybackContext.artist(value.summary)
        PlayShuffleButtons(tracks: value.topTracks, context: context)
        ForEach(Array(value.topTracks.enumerated()), id: \.element.id) { index, track in
          Button { app.tapSong(value.topTracks, at: index, context: context) } label: { SongRow(track: track, subtitle: track.album?.title) }
            .actionMenu(.track(track, in: value.topTracks, at: index, context: context, shownOn: MenuSubject.ShownOn(artistId: value.id)))
        }
      }
      LoadState(isLoading: artist.value == nil, error: artist.error, isEmpty: artist.value?.topTracks.isEmpty == true, empty: EmptyStateView(title: "No songs yet")) {
        Task { await artist.load(app, .artist(id), refresh: true) }
      }
    }
    .browseTitle("Top songs", inContent: true)
    .task { await artist.load(app, .artist(id)) }
  }
}

/// One kind of an artist's releases, a page at a time.
struct ArtistReleasesView: View {
  let id: String
  let key: ArtistSectionKey
  @Environment(AppModel.self) private var app
  @State private var artist = Loader<ArtistDetail>()
  @State private var releases: PagedLoader<AlbumSummary>

  init(id: String, key: ArtistSectionKey) {
    self.id = id
    self.key = key
    _releases = State(initialValue: PagedLoader { .artistReleases(id, section: key, limit: 50, cursor: $0) })
  }

  private var title: String {
    artist.value?.sections.first { $0.key == key }?.title ?? key.fallbackTitle
  }

  var body: some View {
    List {
      ContentTitle(title)
      ForEach(releases.items) { album in
        NavigationLink(value: Route.album(album.id)) {
          CollectionRow(
            title: album.title, subtitle: key == .appearsOn ? album.artistCredit : album.kindAndYear,
            download: app.downloadState(.album, album.id), faded: album.isFaded(app), art: .cover(album.artwork)
          )
        }
        .actionMenu(.album(album))
        .onAppear { releases.appeared(album, app) }
      }
      LoadMoreRow(loader: releases)
      LoadState(isLoading: releases.isLoading, error: releases.error, isEmpty: releases.isEmpty, empty: EmptyStateView(title: "Nothing here yet")) {
        Task { await releases.load(app, refresh: true) }
      }
    }
    .browseTitle(title, inContent: true)
    .task { await releases.load(app) }
    .task { await artist.load(app, .artist(id)) }
  }
}

/// Artists like this one.
struct SimilarArtistsView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var artist = Loader<ArtistDetail>()

  var body: some View {
    List {
      ContentTitle("Similar artists")
      ForEach(artist.value?.similar ?? []) { similar in
        NavigationLink(value: Route.artist(similar.id)) {
          CollectionRow(title: similar.name, art: .portrait(similar.image))
        }
        .actionMenu(.artist(similar))
      }
      LoadState(isLoading: artist.value == nil, error: artist.error, isEmpty: artist.value?.similar.isEmpty == true, empty: EmptyStateView(title: "No similar artists yet")) {
        Task { await artist.load(app, .artist(id), refresh: true) }
      }
    }
    .browseTitle("Similar artists", inContent: true)
    .task { await artist.load(app, .artist(id)) }
  }
}

extension ArtistSectionKey {
  var fallbackTitle: String {
    switch self {
    case .album: "Albums"
    case .mixtape: "Mixtapes"
    case .ep: "EPs"
    case .single: "Singles"
    case .live: "Live albums"
    case .compilation: "Compilations"
    case .soundtrack: "Soundtracks"
    case .other: "Other releases"
    case .appearsOn: "Appears on"
    }
  }
}
