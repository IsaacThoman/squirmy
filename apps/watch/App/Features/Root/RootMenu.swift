import SwiftUI

/**
 * The first screen: "Squirmy" large, the sections as full-width rows (Home, Radio, Library,
 * Search, Downloads), what plays on another device, Settings, and the server at the foot.
 * The large title tucks under the clock as it scrolls.
 */
struct RootMenu: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator

  var body: some View {
    List {
      if app.isOffline {
        OfflineNote()
          .listRowBackground(Color.clear)
      }
      Group {
        NavigationLink(value: Route.home) { NavigationRow(title: "Home", symbol: "house.fill") }
          .accessibilityIdentifier("root-home")
        NavigationLink(value: Route.radio) { NavigationRow(title: "Radio", symbol: "dot.radiowaves.left.and.right") }
          .accessibilityIdentifier("root-radio")
        NavigationLink(value: Route.library) { NavigationRow(title: "Library", symbol: "square.stack.fill") }
          .accessibilityIdentifier("root-library")
        NavigationLink(value: Route.search(nil)) { NavigationRow(title: "Search", symbol: "magnifyingglass") }
          .accessibilityIdentifier("root-search")
        NavigationLink(value: Route.downloads) {
          NavigationRow(title: "Downloads", symbol: "arrow.down.circle.fill", detail: downloadsDetail)
        }
        .accessibilityIdentifier("root-downloads")
      }
      if let remote = app.remoteDevice, let current = app.snapshot.session.current {
        Button { navigator.openPlayer() } label: { ElsewhereRow(device: remote, entry: current) }
          .accessibilityIdentifier("root-elsewhere")
      }
      Section {
        NavigationLink(value: Route.settings) { NavigationRow(title: "Settings", symbol: "gearshape.fill", tint: Theme.secondary) }
          .accessibilityIdentifier("root-settings")
      } footer: {
        RootFooter()
      }
    }
    .browseTitle("Squirmy")
    .nowPlayingButton()
    .onScrollPhaseChange { _, phase in if phase != .idle { app.userInteracted() } }
  }

  private var downloadsDetail: String? {
    let downloads = app.downloads
    if let reason = downloads.pausedReason, !downloads.index.orderedCollections.isEmpty {
      return reason == .offline ? "Waiting for a connection" : "Waiting for Wi-Fi"
    }
    let busy = downloads.index.orderedCollections.contains { downloads.index.progress(of: $0.id).map { $0.state == .downloading || $0.state == .queued } ?? false }
    return busy ? "Downloading…" : nil
  }
}

/// What plays on another device: its cover, the song, and where.
private struct ElsewhereRow: View {
  let device: DeviceInfo
  let entry: QueueEntry
  @Environment(AppModel.self) private var app

  var body: some View {
    let summary = app.summary(of: entry)
    HStack(spacing: 8) {
      CoverView(artwork: summary?.album?.artwork, points: 34, cornerRadius: Theme.thumbRadius).frame(width: 34, height: 34)
      VStack(alignment: .leading, spacing: 1) {
        Text(summary?.title ?? "Loading…").font(.body).lineLimit(1)
        Label(device.name, systemImage: deviceKindSymbol(device.kind))
          .font(.footnote)
          .foregroundStyle(Theme.accent)
          .lineLimit(1)
      }
      Spacer(minLength: 0)
      EqualizerBars(playing: app.snapshot.session.playing).frame(width: 13, height: 11)
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(summary?.title ?? "A song"), \(app.snapshot.session.playing ? "playing" : "paused") on \(device.name)")
    .accessibilityHint("Opens Now Playing")
  }
}

/// The foot of the root: the worm, and who is signed in where.
private struct RootFooter: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    VStack(spacing: 6) {
      WormMark(size: 26)
      if let account = app.account {
        Text("\(app.user?.displayName ?? (account.displayName.isEmpty ? account.username : account.displayName)) · \(account.serverURL.host() ?? account.serverURL.absoluteString)")
          .font(.caption2)
          .foregroundStyle(Theme.quiet)
          .multilineTextAlignment(.center)
          .lineLimit(2)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.top, 10)
    .accessibilityElement(children: .combine)
  }
}
