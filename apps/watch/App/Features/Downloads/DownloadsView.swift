import SwiftUI

private extension DownloadPauseReason {
  var message: String {
    switch self {
    case .offline: "Waiting for a connection"
    case .cellular: "Waiting for Wi-Fi"
    case .storage: "Free up space to continue downloads"
    }
  }
}

/**
 * Downloads: what is on the watch and how much room it takes; every downloaded song shuffled
 * or one by one; each album, playlist, mix and Liked Songs with its progress, opening its
 * page; songs saved on their own. A swipe removes one (and its songs and covers no other
 * download needs); a failed one tries again. Everything here plays offline.
 */
struct DownloadsView: View {
  @Environment(AppModel.self) private var app
  @State private var confirmRemoveAll = false

  var body: some View {
    let downloads = app.downloads
    let index = downloads.index
    let collections = index.orderedCollections.filter { $0.kind != .track }
    let singles = index.orderedCollections.filter { $0.kind == .track }
    let songs = index.downloadedTracks
    let failed = index.orderedCollections.contains { downloads.progress($0.kind, $0.entityId)?.state == .failed }
    List {
      if let reason = downloads.pausedReason {
        OfflineNote(text: reason.message).listRowBackground(Color.clear)
      }
      if index.orderedCollections.isEmpty {
        EmptyStateView(title: "Nothing downloaded", message: "Download albums and playlists from their “…” menu, or from Squirmy on your iPhone.")
          .listRowBackground(Color.clear)
      } else {
        StorageSummary(bytes: downloads.storageBytes, songs: songs.count)
        if !songs.isEmpty {
          PlayShuffleButtons(tracks: songs, context: DownloadedSongsView.context)
          NavigationLink(value: Route.browse(.downloadedSongs)) {
            NavigationRow(title: "All Songs", symbol: "music.note", detail: "\(songs.count)")
          }
          .accessibilityIdentifier("downloadedSongs")
        }
        if !collections.isEmpty {
          Section {
            ForEach(collections) { DownloadRow(collection: $0) }
          } header: { BrowseHeader(title: "Albums & Playlists") }
        }
        if !singles.isEmpty {
          Section {
            ForEach(singles) { DownloadRow(collection: $0) }
          } header: { BrowseHeader(title: "Songs") }
        }
        Section {
          if failed {
            Button {
              downloads.retryFailed()
              Haptics.tap()
            } label: {
              Label("Try Failed Again", systemImage: "arrow.clockwise").frame(maxWidth: .infinity)
            }
            .buttonStyle(.glass)
          }
          Button(role: .destructive) { confirmRemoveAll = true } label: {
            Label("Remove All", systemImage: "trash").frame(maxWidth: .infinity)
          }
          .buttonStyle(.glass)
          .accessibilityIdentifier("removeAll")
          NavigationLink(value: Route.settings) {
            Text("Download settings").font(.footnote).foregroundStyle(Theme.accent).frame(maxWidth: .infinity)
          }
          .buttonStyle(.plain)
        }
        .listRowBackground(Color.clear)
      }
    }
    .browseTitle("Downloads")
    .confirmationDialog("Remove every download from this watch?", isPresented: $confirmRemoveAll, titleVisibility: .visible) {
      Button("Remove All", role: .destructive) {
        downloads.removeAll()
        app.session?.forgetPlayback()
        Haptics.success()
      }
    }
  }
}

/// How much the downloads take, as a line and a bar of the watch's free space.
private struct StorageSummary: View {
  let bytes: Int64
  let songs: Int

  var body: some View {
    let free = Self.freeBytes
    VStack(alignment: .leading, spacing: 5) {
      HStack(alignment: .firstTextBaseline) {
        Text(formatBytes(bytes)).font(.headline.monospacedDigit())
        Spacer(minLength: 4)
        Text(plural(songs, "song")).font(.footnote).foregroundStyle(Theme.secondary)
      }
      if let free {
        GeometryReader { proxy in
          let share = Double(bytes) / Double(max(1, bytes + free))
          ZStack(alignment: .leading) {
            Capsule().fill(Theme.surface)
            Capsule().fill(Theme.accent).frame(width: max(4, proxy.size.width * share))
          }
        }
        .frame(height: 5)
        Text("\(formatBytes(free)) free on this watch").font(.footnote).foregroundStyle(Theme.secondary)
      }
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Downloads use \(formatBytes(bytes)), \(plural(songs, "song"))" + (free.map { ". \(formatBytes($0)) free" } ?? ""))
    .accessibilityIdentifier("storage")
  }

  private static var freeBytes: Int64? {
    let attributes = try? FileManager.default.attributesOfFileSystem(forPath: NSHomeDirectory())
    return (attributes?[.systemFreeSize] as? NSNumber)?.int64Value
  }
}

/// A download: its cover, title and where it is (songs and size, progress, waiting, failed).
private struct DownloadRow: View {
  let collection: DownloadCollection
  @Environment(AppModel.self) private var app
  @State private var confirmRemove = false

  var body: some View {
    let progress = app.downloads.progress(collection.kind, collection.entityId)
    let state = DownloadState(progress)
    NavigationLink(value: collection.route) {
      CollectionRow(title: collection.title, subtitle: status(progress), download: state, faded: state == .failed, art: collection.art)
    }
    .accessibilityIdentifier("download-\(collection.kind.rawValue)-\(collection.entityId)")
    .swipeActions(edge: .trailing) {
      Button(role: .destructive) { remove() } label: { Label("Remove", systemImage: "trash") }
    }
    .swipeActions(edge: .leading) {
      if state == .failed {
        Button { app.downloads.retryFailed() } label: { Label("Try Again", systemImage: "arrow.clockwise") }.tint(Theme.accent)
      }
    }
    .accessibilityActions {
      Button("Remove Download") { confirmRemove = true }
      if state == .failed { Button("Try Download Again") { app.downloads.retryFailed() } }
    }
    .confirmationDialog("Remove “\(collection.title)” from this watch?", isPresented: $confirmRemove, titleVisibility: .visible) {
      Button("Remove", role: .destructive) { remove() }
    }
  }

  private func remove() {
    withAnimation { app.removeDownload(collection.kind, collection.entityId) }
    Haptics.tap()
  }

  private func status(_ progress: CollectionProgress?) -> String? {
    guard let progress else { return collection.subtitle }
    switch progress.state {
    case .done:
      let size = formatBytes(progress.bytes)
      if collection.kind == .track { return [collection.subtitle, size].compactMap { $0 }.joined(separator: " · ") }
      let missing = progress.unavailable > 0 ? " · \(progress.unavailable) unavailable" : ""
      return "\(plural(progress.done, "song")) · \(size)\(missing)"
    case .downloading:
      return progress.total > 0 ? "\(progress.done) of \(progress.total) · \(Int(progress.fraction * 100))%" : "Downloading"
    case .queued:
      if let reason = app.downloads.pausedReason { return reason.message }
      return progress.total > 0 ? "Waiting · \(progress.done) of \(progress.total)" : "Waiting"
    case .failed:
      return collection.listError ?? "Couldn’t download · swipe to retry"
    }
  }
}

/// Every song on the watch, in its downloads' order; plays offline.
struct DownloadedSongsView: View {
  @Environment(AppModel.self) private var app

  static let context = PlaybackContext(type: .other, title: "Downloaded")

  var body: some View {
    let songs = app.downloads.index.downloadedTracks
    List {
      if !songs.isEmpty { PlayShuffleButtons(tracks: songs, context: Self.context) }
      ForEach(Array(songs.enumerated()), id: \.element.id) { offset, track in
        Button { app.play(songs, from: offset, context: Self.context) } label: { SongRow(track: track) }
          .actionMenu(.track(track))
          .accessibilityIdentifier("track-\(offset)")
      }
      if songs.isEmpty {
        EmptyStateView(title: "No songs downloaded", message: "Downloaded albums and playlists put their songs here.", symbol: "arrow.down.circle")
          .listRowBackground(Color.clear)
      }
    }
    .browseTitle("Downloaded")
  }
}

extension DownloadCollection {
  var route: Route {
    switch kind {
    case .album: .album(entityId)
    case .playlist: .playlist(entityId)
    case .mix: .mix(entityId)
    case .liked: .likedSongs
    case .track: .browse(.downloadedSongs)
    }
  }

  var art: CollectionArt {
    switch kind {
    case .liked: .liked
    case .playlist: .cover(artwork, symbol: "music.note.list")
    case .mix: .cover(artwork, symbol: "sparkles")
    case .album, .track: .cover(artwork)
    }
  }
}
