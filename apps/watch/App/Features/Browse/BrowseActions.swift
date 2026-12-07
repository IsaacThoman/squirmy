import SwiftUI

/// The heart of an album or artist page: Squirmy's one "save to library". Answers at once.
struct HeartButton: View {
  let liked: Bool
  let title: String
  /// Saves or removes; false when it failed (the app has said why).
  let toggle: (Bool) async -> Bool
  @Environment(AppModel.self) private var app

  var body: some View {
    PageActionButton(symbol: liked ? "heart.fill" : "heart", label: liked ? "Remove \(title) from library" : "Save \(title) to library", active: liked) {
      let next = !liked
      Task {
        guard await toggle(next) else { return }
        app.notice = next ? Notice("Saved to library", kind: .success, symbol: "heart.fill") : Notice("Removed from library", kind: .success, symbol: "heart.slash")
      }
    }
    .disabled(app.isOffline)
    .accessibilityIdentifier("heart")
  }
}

/**
 * Download for a whole album, playlist, mix or Liked Songs: an arrow, a ring while it
 * downloads (a tap stops it), lit once it is on the watch (a tap offers to remove it), a mark
 * when something failed (a tap tries again).
 */
struct DownloadButton: View {
  let kind: DownloadKind
  let id: String
  let title: String
  @Environment(AppModel.self) private var app
  @State private var confirmRemove = false

  var body: some View {
    let state = app.downloadState(kind, id)
    Group {
      switch state {
      case .none:
        PageActionButton(symbol: "arrow.down", label: "Download \(title)") {
          // The page's header shows how it goes; a toast would cover its title.
          Task { await app.download(kind, id, title: title, announce: false) }
        }
        .disabled(app.isOffline)
        .accessibilityIdentifier("download")
      case .waiting, .downloading:
        let fraction = if case .downloading(let value) = state { value } else { 0.0 }
        PageActionButton(symbol: "stop.fill", label: "Stop downloading \(title)", progress: fraction) {
          app.removeDownload(kind, id)
          app.notice = Notice("Download stopped", kind: .info, symbol: "xmark.circle")
        }
        .accessibilityValue("\(Int(fraction * 100)) percent")
        .accessibilityIdentifier("downloading")
      case .done:
        PageActionButton(symbol: "arrow.down.circle.fill", label: "Downloaded. Remove \(title) from this watch", active: true) { confirmRemove = true }
          .accessibilityIdentifier("downloaded")
      case .failed:
        PageActionButton(symbol: "exclamationmark.arrow.circlepath", label: "Download failed. Try again", active: true, tint: Theme.danger) {
          app.downloads.retryFailed()
          Haptics.tap()
        }
      }
    }
    .confirmationDialog("Remove “\(title)” from this watch?", isPresented: $confirmRemove, titleVisibility: .visible) {
      Button("Remove download", role: .destructive) {
        app.removeDownload(kind, id)
        app.notice = Notice("Removed from this watch", kind: .success, symbol: "trash")
      }
    }
  }
}

/**
 * Under a list's songs while it downloads or once it is on the watch: "Downloading 4 of 12",
 * "Downloaded · 42 MB", or why it waits.
 */
struct DownloadStatusRow: View {
  let kind: DownloadKind
  let id: String
  let title: String
  @Environment(AppModel.self) private var app

  var body: some View {
    if let progress = app.downloads.progress(kind, id) {
      HStack(spacing: 8) {
        DownloadGlyph(state: DownloadState(progress), color: Theme.accent, size: 15)
        VStack(alignment: .leading, spacing: 0) {
          Text(headline(progress)).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text)
          if let detail = detail(progress) {
            Text(detail).font(.footnote).foregroundStyle(Theme.secondary)
          }
        }
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 6)
      .listRowBackground(Color.clear)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("downloadState")
      .accessibilityValue("\(progress.state.rawValue) \(progress.done)/\(progress.total)")
    }
  }

  private func headline(_ progress: CollectionProgress) -> String {
    switch progress.state {
    case .done: "Downloaded"
    case .failed: "Download failed"
    case .queued, .downloading:
      if let reason = app.downloads.pausedReason {
        switch reason {
        case .offline: "Waiting for a connection"
        case .cellular: "Waiting for Wi-Fi"
        case .storage: "Not enough room"
        }
      }
      else if progress.total == 0 { "Getting ready…" }
      else { "Downloading \(progress.done) of \(progress.total)" }
    }
  }

  private func detail(_ progress: CollectionProgress) -> String? {
    var parts: [String] = []
    if progress.state == .done { parts.append(plural(progress.done, "song")) }
    if progress.bytes > 0 { parts.append(formatBytes(progress.bytes)) }
    if progress.unavailable > 0 { parts.append("\(progress.unavailable) unavailable") }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }
}

/// Shuffle and Play for a list of songs that has no first page of its own (Songs, a See All).
struct PlayShuffleButtons: View {
  let tracks: [TrackSummary]
  let context: PlaybackContext
  @Environment(AppModel.self) private var app

  var body: some View {
    HStack(spacing: 6) {
      PageActionButton(symbol: "play.fill", label: "Play") { app.play(tracks, context: context) }
        .accessibilityIdentifier("playAll")
      PageActionButton(symbol: "shuffle", label: "Shuffle") { app.play(tracks, context: context, shuffle: true) }
        .accessibilityIdentifier("shuffle")
    }
    .disabled(!tracks.contains(where: app.canPlay))
    .listRowBackground(Color.clear)
    .listRowInsets(EdgeInsets(top: 2, leading: 0, bottom: 4, trailing: 0))
  }
}
