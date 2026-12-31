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
        let tracks = value.tracks
        let hasPlayable = tracks.contains(where: app.canPlay)
        DetailPager(palette: palette) {
          HeroPage(
            title: summary.name, subtitle: summary.ownerName.isEmpty ? "Playlist" : summary.ownerName, palette: palette,
            canPlay: hasPlayable, download: (.playlist, summary.id),
            play: { app.play(tracks, context: context) }, menu: .playlist(summary)
          ) {
            if summary.artworks.isEmpty {
              MadeCover(name: summary.name, artworks: [], points: 140, cornerRadius: 0)
            } else {
              MosaicCover(artworks: summary.artworks, points: 140, cornerRadius: 0)
            }
          }
        } content: {
          SongsPage(
            tracks: tracks, rowIDs: value.items.map(\.itemId), hasPlayable: hasPlayable, context: context, download: (.playlist, summary.id, summary.name),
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
  let tracks: [TrackSummary]
  /// Each position has its own row identity, even when a playlist holds a recording twice.
  let rowIDs: [String]
  let hasPlayable: Bool
  let context: PlaybackContext
  var download: (kind: DownloadKind, id: String, title: String)?
  var footer: [String] = []
  var empty: (title: String, message: String)
  /// Liked Songs pages in its songs; the list asks for more near its end.
  var paged: PagedLoader<TrackSummary>?
  @Environment(AppModel.self) private var app

  @State private var shuffling = false
  @State private var shuffleTask: Task<Void, Never>?

  /// A long list (Liked Songs pages in thousands) puts Shuffle and Download first, where the
  /// crown does not have to travel to every song to reach them; a short one keeps them under
  /// its songs, as an album's page does.
  private var actionsFirst: Bool { paged != nil || tracks.count > 25 }

  var body: some View {
    List {
      if actionsFirst, !tracks.isEmpty {
        actions
        if let download { DownloadStatusRow(kind: download.kind, id: download.id, title: download.title) }
      }
      ForEach(rowIDs.enumerated(), id: \.element) { index, _ in
        let track = tracks[index]
        Button { app.tapSong(tracks, at: index, context: context) } label: { SongRow(track: track) }
          .actionMenu(.track(track, in: tracks, at: index, context: context))
          .accessibilityIdentifier("track-\(index)")
          .onAppear { paged?.appeared(index: index, app) }
      }
      if let paged { LoadMoreRow(loader: paged) }
      if !actionsFirst, !tracks.isEmpty { actions }
      if tracks.isEmpty, paged?.isLoading != true {
        EmptyStateView(title: empty.title, message: empty.message, symbol: "music.note.list").listRowBackground(Color.clear)
      }
      if !actionsFirst, let download { DownloadStatusRow(kind: download.kind, id: download.id, title: download.title) }
      if !footer.isEmpty, !tracks.isEmpty { DetailsFooter(lines: footer) }
    }
    .onDisappear {
      shuffleTask?.cancel()
      shuffleTask = nil
      shuffling = false
    }
  }

  private var actions: some View {
    HStack(spacing: 6) {
      // A long list's actions come first, so its Play is here too (a short list's is on its first page, with its Shuffle under the songs).
      if actionsFirst {
        PageActionButton(symbol: "play.fill", label: "Play \(context.title ?? "")") { app.play(tracks, context: context) }
          .disabled(!hasPlayable)
          .accessibilityIdentifier("playAll")
      }
      PageActionButton(symbol: "shuffle", label: "Shuffle \(context.title ?? "")", busy: shuffling) { shuffle(tracks) }
        .disabled(!hasPlayable || shuffling)
        .accessibilityIdentifier("shuffle")
      if let download { DownloadButton(kind: download.kind, id: download.id, title: download.title) }
    }
    .listRowBackground(Color.clear)
    .listRowInsets(EdgeInsets(top: actionsFirst ? 2 : 6, leading: 0, bottom: actionsFirst ? 6 : 2, trailing: 0))
  }

  /// Shuffles the whole list: a paged one reads its other pages first (up to 500 songs, as the
  /// iPhone's Liked Songs shuffle does), so the mix includes more than the first page.
  private func shuffle(_ shown: [TrackSummary]) {
    guard let paged, paged.hasMore, !app.isOffline else {
      app.play(shown, context: context, shuffle: true)
      return
    }
    shuffling = true
    shuffleTask?.cancel()
    shuffleTask = Task {
      await paged.loadAll(app, upTo: 500)
      shuffling = false
      shuffleTask = nil
      guard !Task.isCancelled else { return }
      app.play(Array(paged.items.prefix(500)), context: context, shuffle: true)
    }
  }
}
