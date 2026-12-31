import SwiftUI

private extension DownloadPauseReason {
  var message: String {
    switch self {
    case .offline: "Waiting for a connection"
    case .cellular: "Waiting for Wi-Fi"
    case .storage: "Free up space to continue downloads"
    }
  }

  var symbol: String {
    switch self {
    case .offline: "wifi.slash"
    case .cellular: "wifi"
    case .storage: "externaldrive.badge.exclamationmark"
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
  @State private var storageSample: (free: Int64, total: Int64)?

  var body: some View {
    let downloads = app.downloads
    let index = downloads.index
    let collections = index.orderedCollections.filter { $0.kind != .track }
    let singles = index.orderedCollections.filter { $0.kind == .track }
    let songs = index.downloadedTracks
    let failed = index.orderedCollections.contains { downloads.state(of: $0.id) == .failed }
    let freeBytes = storageSample.flatMap { $0.free > 0 || $0.total > 0 ? $0.free : nil }
    let totalBytes = storageSample.flatMap { $0.total > 0 ? $0.total : nil }
    List {
      ContentTitle("Downloads")
      if let reason = downloads.pausedReason {
        OfflineNote(text: reason.message, symbol: reason.symbol).listRowBackground(Color.clear)
      }
      if index.orderedCollections.isEmpty {
        EmptyStateView(title: "Nothing downloaded", message: "Download albums and playlists from their “…” menu, or from Squirmy on your iPhone.")
          .listRowBackground(Color.clear)
        // Before anything is saved: what room there is for it.
        if let free = freeBytes {
          FreeSpaceLine(free: free, total: totalBytes)
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("storage")
        }
      } else {
        StorageSummary(bytes: downloads.storageBytes, songs: songs.count, storageSample: storageSample)
        if !songs.isEmpty {
          PlayShuffleButtons(tracks: songs, context: DownloadedSongsView.context)
          NavigationLink(value: Route.browse(.downloadedSongs)) {
            NavigationRow(title: "All songs", symbol: "music.note", detail: "\(songs.count)")
          }
          .accessibilityIdentifier("downloadedSongs")
        }
        if !collections.isEmpty {
          Section {
            ForEach(collections) { DownloadRow(collection: $0) }
          } header: { BrowseHeader(title: "Albums & playlists") }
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
              Label("Try failed again", systemImage: "arrow.clockwise").frame(maxWidth: .infinity)
            }
            .buttonStyle(.glass)
          }
          Button(role: .destructive) { confirmRemoveAll = true } label: {
            Label("Remove all", systemImage: "trash").frame(maxWidth: .infinity)
          }
          .buttonStyle(.glass)
          .accessibilityIdentifier("removeAll")
          NavigationLink(value: Route.settings) {
            Text("Download settings")
              .font(.footnote)
              .foregroundStyle(Theme.accent)
              .frame(maxWidth: .infinity, minHeight: 38)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
        .listRowBackground(Color.clear)
      }
    }
    .browseTitle("Downloads", inContent: true)
    .task(id: app.downloads.storageBytes) {
      storageSample = await DeviceStorage.sampleAsync()
    }
    .confirmationDialog("Remove every download from this watch?", isPresented: $confirmRemoveAll, titleVisibility: .visible) {
      Button("Remove all", role: .destructive) {
        downloads.removeAll()
        app.session?.forgetPlayback()
        Haptics.success()
      }
    }
  }
}

/**
 * How much the downloads take against what the watch has: their size, a bar of the whole storage
 * (other things dim, Squirmy's downloads lavender, the rest free), and what is free. Below a
 * gigabyte it warns, since a download that will not fit is refused before it starts.
 */
private struct StorageSummary: View {
  let bytes: Int64
  let songs: Int
  let storageSample: (free: Int64, total: Int64)?
  @Environment(\.dynamicTypeSize) private var typeSize
  /// Free space the watch counts as low.
  static let lowBytes: Int64 = 1_000_000_000

  var body: some View {
    let free = storageSample.flatMap { $0.free > 0 || $0.total > 0 ? $0.free : nil }
    let total = storageSample.flatMap { $0.total > 0 ? $0.total : nil }
    let low = free.map { $0 < Self.lowBytes } ?? false
    VStack(alignment: .leading, spacing: 5) {
      if typeSize.isAccessibilitySize && ScreenSize.isSmallOrRegular {
        VStack(alignment: .leading, spacing: 2) {
          Text(formatBytes(bytes)).font(.headline.monospacedDigit())
          Text(plural(songs, "song")).font(.footnote).foregroundStyle(Theme.secondary)
        }
      } else {
        HStack(alignment: .firstTextBaseline) {
          Text(formatBytes(bytes)).font(.headline.monospacedDigit())
          Spacer(minLength: 4)
          Text(plural(songs, "song")).font(.footnote).foregroundStyle(Theme.secondary)
        }
      }
      if let free {
        if let total, total > 0 {
          GeometryReader { proxy in
            let width = proxy.size.width
            let squirmy = bytes > 0 ? max(4, width * Double(bytes) / Double(total)) : 0
            let other = max(0, width * Double(max(0, total - free - bytes)) / Double(total))
            ZStack(alignment: .leading) {
              Capsule().fill(Color.white.opacity(0.16))
              if other + squirmy > 0 {
                Capsule().fill(Theme.quiet.opacity(0.55)).frame(width: min(width, other + squirmy))
              }
              if squirmy > 0 {
                Capsule().fill(low ? Theme.danger : Theme.accent).frame(width: min(width, squirmy))
              }
            }
          }
          .frame(height: 5)
        }
        FreeSpaceLine(free: free, total: total)
      }
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Downloads use \(formatBytes(bytes)), \(plural(songs, "song"))" + (free.map { ". \(formatBytes($0)) free" + (total.map { " of \(formatBytes($0))" } ?? "") + (low ? ". Low on space" : "") } ?? ""))
    .accessibilityIdentifier(storageSample == nil ? "storageLoading" : "storage")
  }
}

/// A download: its cover, title and where it is (songs and size, progress, waiting, failed).
private struct DownloadRow: View {
  let collection: DownloadCollection
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
        Button { app.downloads.retryFailed() } label: { Label("Try again", systemImage: "arrow.clockwise") }.tint(Theme.accent)
      }
    }
    .accessibilityActions {
      Button("Remove download") { confirmRemove = true }
      if state == .failed { Button("Try download again") { app.downloads.retryFailed() } }
    }
    .confirmationDialog("Remove “\(collection.title)” from this watch?", isPresented: $confirmRemove, titleVisibility: .visible) {
      Button("Remove", role: .destructive) { remove() }
    }
  }

  private func remove() {
    withAnimation(Motion.snappy(reduceMotion)) { app.removeDownload(collection.kind, collection.entityId) }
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
      ContentTitle("Downloaded")
      if !songs.isEmpty { PlayShuffleButtons(tracks: songs, context: Self.context) }
      ForEach(Array(songs.enumerated()), id: \.element.offlineRowID) { offset, track in
        Button { app.tapSong(songs, at: offset, context: Self.context) } label: { SongRow(track: track) }
          .actionMenu(.track(track, in: songs, at: offset, context: Self.context))
          .accessibilityIdentifier("track-\(offset)")
      }
      if songs.isEmpty {
        EmptyStateView(title: "No songs downloaded", message: "Downloaded albums and playlists put their songs here.", symbol: "arrow.down.circle")
          .listRowBackground(Color.clear)
      }
    }
    .browseTitle("Downloaded", inContent: true)
  }
}

extension TrackSummary {
  /// Stable per-(track, album) identity for downloaded song lists where one recording may belong to two albums.
  var offlineRowID: String { TrackRef(self).key }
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
    // A download keeps one cover: an empty playlist's and a mix's made cover take their colour from it.
    case .playlist where artwork == nil: .playlist(title, [])
    case .playlist: .cover(artwork, symbol: "music.note.list")
    case .mix: .made(CollectionCovers.mixName(title), artwork.map { [$0] } ?? [])
    case .album, .track: .cover(artwork)
    }
  }
}

/// What is free on the watch, in the warning's red below a gigabyte.
private struct FreeSpaceLine: View {
  let free: Int64
  let total: Int64?

  var body: some View {
    let low = free < StorageSummary.lowBytes
    Label {
      Text(low ? "Low on space · \(formatBytes(free)) free" : "\(formatBytes(free)) free" + (total.map { " of \(formatBytes($0))" } ?? ""))
    } icon: {
      if low { Image(systemName: "exclamationmark.triangle.fill") }
    }
    .font(.footnote)
    .foregroundStyle(low ? Theme.danger : Theme.secondary)
  }
}
