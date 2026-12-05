import SwiftUI

/// Downloads. A working stub until the designed screen replaces it: what is on the watch, storage, remove.
struct DownloadsView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    let downloads = app.downloads
    List {
      if let reason = downloads.pausedReason {
        OfflineNote(text: reason == .offline ? "Waiting for a connection" : "Waiting for Wi-Fi").listRowBackground(Color.clear)
      }
      ForEach(downloads.index.orderedCollections) { collection in
        let progress = downloads.index.progress(of: collection.id)
        NavigationLink(value: collection.route) {
          HStack(spacing: 8) {
            CoverView(artwork: collection.artwork, points: 34, cornerRadius: Theme.thumbRadius).frame(width: 34, height: 34)
            VStack(alignment: .leading, spacing: 1) {
              Text(collection.title).lineLimit(2)
              if let progress { Text("\(progress.done) of \(progress.total) · \(formatBytes(progress.bytes))").font(.footnote).foregroundStyle(Theme.secondary) }
            }
            Spacer(minLength: 0)
            DownloadGlyph(state: DownloadState(progress))
          }
        }
        .swipeActions { Button(role: .destructive) { app.removeDownload(collection.kind, collection.entityId) } label: { Label("Remove", systemImage: "trash") } }
      }
      if downloads.index.orderedCollections.isEmpty {
        EmptyStateView(title: "Nothing downloaded", message: "Download albums and playlists from their “…” menu, or from Squirmy on your iPhone.")
          .listRowBackground(Color.clear)
      }
      Section {
        Text("Storage \(formatBytes(downloads.storageBytes))").font(.footnote).foregroundStyle(Theme.secondary).accessibilityIdentifier("storage")
        if !downloads.index.orderedCollections.isEmpty {
          Button("Remove All", role: .destructive) { downloads.removeAll() }
        }
      }
    }
    .navigationTitle("Downloads")
  }
}

extension DownloadCollection {
  var route: Route {
    switch kind {
    case .album: .album(entityId)
    case .playlist: .playlist(entityId)
    case .mix: .mix(entityId)
    case .liked: .likedSongs
    case .track: .songs
    }
  }
}
