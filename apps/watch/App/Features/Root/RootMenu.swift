import SwiftUI

/**
 * The first screen: "Squirmy" large, the sections as full-width rows (Home, Radio, Library,
 * Search, Downloads), what plays on another device, Settings, and the server at the foot.
 * The large title tucks under the clock as it scrolls.
 */
struct RootMenu: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  /// The wearer has scrolled, or the list has had time to settle (see the scroll geometry below).
  @State private var placed = false
  private static let top = "root-top"

  var body: some View {
    ScrollViewReader { proxy in
      list(proxy)
    }
  }

  private func list(_ proxy: ScrollViewProxy) -> some View {
    List {
      if app.isOffline {
        OfflineNote()
          .listRowBackground(Color.clear)
      }
      Group {
        NavigationLink(value: Route.home) { NavigationRow(title: HomeView.title, symbol: "house.fill") }
          .accessibilityIdentifier("root-home")
          .id(Self.top)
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
    .onScrollPhaseChange { _, phase in
      if phase == .interacting || phase == .tracking { placed = true }
      if phase != .idle { app.userInteracted() }
    }
    // Made just after the onboarding's stack left, the bar's large title arrives after the list's
    // first layout and the list keeps its offset: it opens scrolled, the title collapsed under
    // the clock. Until the wearer scrolls, it goes back to its top edge: asked to put its first
    // row at the bottom, which it cannot, the list stops at its top with the large title shown.
    .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y > -$0.contentInsets.top + 1 } action: { _, below in
      if below && !placed { proxy.scrollTo(Self.top, anchor: .bottom) }
    }
    .task {
      for delay in [200, 500] {
        try? await Task.sleep(for: .milliseconds(delay))
        if !placed { proxy.scrollTo(Self.top, anchor: .bottom) }
      }
      try? await Task.sleep(for: .seconds(1.3))
      placed = true
    }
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
