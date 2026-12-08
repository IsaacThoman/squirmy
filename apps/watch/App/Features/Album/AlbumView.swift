import SwiftUI

/**
 * An album, as Apple's album page on the watch: the cover with Play and the "…", then its
 * songs (numbers, the playing one moving, gray ones that cannot play), Shuffle, the heart and
 * Download under them, then the details, more by the artist, other versions and similar songs.
 */
struct AlbumView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var album = Loader<AlbumDetail>()

  var body: some View {
    Group {
      if let value = album.value {
        let palette = ArtworkPalette.of(value.artwork)
        DetailPager(palette: palette) {
          HeroPage(
            title: value.title, subtitle: value.artistCredit, explicit: value.tracks.contains { $0.explicit == true }, palette: palette,
            canPlay: value.tracks.contains(where: app.canPlay), download: (.album, value.id),
            play: { app.play(value.tracks, context: .album(value.summary)) },
            menu: .album(value.summary)
          ) {
            CoverView(artwork: value.artwork, points: 140, cornerRadius: 0)
          }
        } content: {
          AlbumSongs(album: value, loader: album)
        }
      } else if let error = album.error {
        ScrollView { EmptyStateView.loadFailed(error) { Task { await album.load(app, .album(id), refresh: true) } } }
      } else {
        HeroSkeleton()
      }
    }
    .task { await album.load(app, .album(id)) }
  }
}

/// The album's second page: songs by disc, then Shuffle, the heart and Download, details, more by the artist, versions.
private struct AlbumSongs: View {
  let album: AlbumDetail
  let loader: Loader<AlbumDetail>
  @Environment(AppModel.self) private var app

  var body: some View {
    let tracks = album.tracks
    let context = PlaybackContext.album(album.summary)
    let discs = album.discs.filter { !$0.tracks.isEmpty }
    List {
      ForEach(discs, id: \.disc) { disc in
        Section {
          ForEach(disc.tracks) { track in
            let index = tracks.firstIndex(of: track) ?? 0
            Button { app.tapSong(tracks, at: index, context: context) } label: {
              SongRow(track: track, leading: .number(track.position), subtitle: track.artistCredit, showsSubtitle: track.artistCredit != album.artistCredit)
            }
            .actionMenu(.track(track, in: tracks, at: index, context: context, shownOn: MenuSubject.ShownOn(albumId: album.id)))
            .accessibilityIdentifier("track-\(index)")
          }
        } header: {
          if discs.count > 1 { BrowseHeader(title: disc.title.map { "Disc \(disc.disc): \($0)" } ?? "Disc \(disc.disc)") }
        }
      }
      AlbumActions(album: album, loader: loader)
      DownloadStatusRow(kind: .album, id: album.id, title: album.title)
      DetailsFooter(lines: details)
      if let more = album.moreBy, !more.albums.isEmpty {
        Section {
          ForEach(more.albums.prefix(4)) { other in
            NavigationLink(value: Route.album(other.id)) {
              CollectionRow(title: other.title, subtitle: other.kindAndYear, download: app.downloadState(.album, other.id), faded: other.isFaded(app), art: .cover(other.artwork))
            }
            .actionMenu(.album(other))
          }
          if more.albums.count > 4 {
            SeeAllLink(route: .artist(more.artist.id), label: "See all", subject: "by \(more.artist.name)").seeAllRow()
          }
        } header: {
          BrowseHeader(title: "More by \(more.artist.name)")
        }
      }
      if !album.versions.isEmpty {
        Section {
          ForEach(album.versions) { version in
            NavigationLink(value: Route.album(version.id)) {
              CollectionRow(title: version.title, subtitle: version.kindAndYear, faded: version.isFaded(app), art: .cover(version.artwork))
            }
            .actionMenu(.album(version))
          }
        } header: {
          BrowseHeader(title: "Other versions")
        }
      }
      if !app.isOffline && !album.summary.isFaded(app) {
        SimilarSongsSection(seed: .album, id: album.id)
      }
    }
    .refreshable { await loader.load(app, .album(album.id), refresh: true) }
  }

  private var details: [String] {
    var lines = ["\(plural(album.tracks.count, "song")), \(formatTotalDuration(album.durationMs > 0 ? album.durationMs : album.tracks.reduce(0) { $0 + $1.durationMs }))"]
    if let date = album.releaseDate.flatMap(Self.formatDate) ?? album.year.map(String.init) { lines.append(date) }
    if let label = album.label, !label.isEmpty { lines.append(label) }
    if !album.genres.isEmpty { lines.append(album.genres.prefix(3).joined(separator: ", ")) }
    return lines
  }

  /// "2019-08-02" → "2 August 2019" in the watch's language; a bare year stays as it is.
  private static func formatDate(_ text: String) -> String? {
    let parser = DateFormatter()
    parser.locale = Locale(identifier: "en_US_POSIX")
    parser.dateFormat = "yyyy-MM-dd"
    guard let date = parser.date(from: String(text.prefix(10))) else { return text.count == 4 ? text : nil }
    return date.formatted(date: .long, time: .omitted)
  }
}

/// Shuffle, the heart and Download, under an album's songs.
private struct AlbumActions: View {
  let album: AlbumDetail
  let loader: Loader<AlbumDetail>
  @Environment(AppModel.self) private var app

  var body: some View {
    HStack(spacing: 6) {
      PageActionButton(symbol: "shuffle", label: "Shuffle \(album.title)") {
        app.play(album.tracks, context: .album(album.summary), shuffle: true)
      }
      .disabled(!album.tracks.contains(where: app.canPlay))
      .accessibilityIdentifier("shuffle")
      HeartButton(liked: app.liked(.album, album.id, loaded: album.liked) ?? album.liked, title: album.title) { liked in
        loader.update { $0.liked = liked }
        let saved = await app.setLiked(.album, album.id, liked)
        if !saved { loader.update { $0.liked = !liked } }
        return saved
      }
      DownloadButton(kind: .album, id: album.id, title: album.title)
    }
    .listRowBackground(Color.clear)
    .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 2, trailing: 0))
  }
}
