import SwiftUI

/**
 * A playlist: its cover (or a mosaic of its songs' covers) with Play and the "…", then its
 * songs with Shuffle and Download above them and the details under them.
 */
struct PlaylistView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var playlist = Loader<PlaylistDetail>()

  var body: some View {
    Group {
      if let value = playlist.value {
        let summary = value.summary
        let palette = ArtworkPalette.of(summary.artworks.first)
        let context = PlaybackContext.playlist(summary)
        DetailPager(palette: palette) {
          HeroPage(
            title: summary.name, subtitle: summary.ownerName.isEmpty ? "Playlist" : summary.ownerName, palette: palette,
            canPlay: value.tracks.contains(where: app.canPlay), play: { app.play(value.tracks, context: context) }, menu: .playlist(summary)
          ) {
            MosaicCover(artworks: summary.artworks, points: 140, cornerRadius: 0)
          }
        } content: {
          SongsPage(
            items: value.items.map { ($0.itemId, $0.track) }, context: context, download: (.playlist, summary.id, summary.name),
            footer: footer(summary), empty: ("No songs yet", "Add songs from a song’s “…” menu.")
          )
          .refreshable { await playlist.load(app, .playlist(id), refresh: true) }
        }
      } else if let error = playlist.error {
        ScrollView { EmptyStateView.loadFailed(error) { Task { await playlist.load(app, .playlist(id), refresh: true) } } }
      } else {
        HeroSkeleton()
      }
    }
    .task { await playlist.load(app, .playlist(id)) }
  }

  private func footer(_ summary: PlaylistSummary) -> [String] {
    var lines = ["\(plural(summary.trackCount, "song")), \(formatTotalDuration(summary.durationMs))"]
    if let description = summary.description?.trimmingCharacters(in: .whitespacesAndNewlines), !description.isEmpty { lines.append(description) }
    if summary.smart { lines.append("Smart playlist: it fills itself from its rules.") }
    if !summary.ownerName.isEmpty, summary.ownerId != app.account?.userId { lines.append("By \(summary.ownerName)") }
    return lines
  }
}

/**
 * The second page of a playlist, mix or Liked Songs: the songs (each plays the whole list from
 * itself, with the list as its context), then Shuffle and Download, the download's progress
 * and the details.
 */
struct SongsPage: View {
  /// Each song with an id of its own in the list (a playlist may hold a song twice).
  let items: [(id: String, track: TrackSummary)]
  let context: PlaybackContext
  var download: (kind: DownloadKind, id: String, title: String)?
  var footer: [String] = []
  var empty: (title: String, message: String)
  /// Liked Songs pages in its songs; the list asks for more near its end.
  var paged: PagedLoader<TrackSummary>?
  @Environment(AppModel.self) private var app

  var body: some View {
    let tracks = items.map(\.track)
    List {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
        Button { app.play(tracks, from: index, context: context) } label: { SongRow(track: item.track) }
          .actionMenu(.track(item.track))
          .accessibilityIdentifier("track-\(index)")
          .onAppear { if let paged { paged.appeared(item.track, app) } }
      }
      if let paged { LoadMoreRow(loader: paged) }
      if !items.isEmpty {
        HStack(spacing: 6) {
          PageActionButton(symbol: "shuffle", label: "Shuffle \(context.title ?? "")") { app.play(tracks, context: context, shuffle: true) }
            .disabled(!tracks.contains(where: app.canPlay))
            .accessibilityIdentifier("shuffle")
          if let download { DownloadButton(kind: download.kind, id: download.id, title: download.title) }
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 2, trailing: 0))
      }
      if items.isEmpty, paged?.isLoading != true {
        EmptyStateView(title: empty.title, message: empty.message, symbol: "music.note.list").listRowBackground(Color.clear)
      }
      if let download { DownloadStatusRow(kind: download.kind, id: download.id, title: download.title) }
      if !footer.isEmpty, !items.isEmpty { DetailsFooter(lines: footer) }
    }
  }
}
