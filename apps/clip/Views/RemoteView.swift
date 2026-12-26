import SwiftUI

struct RemoteView: View {
  @StateObject private var client: JamClient
  @State private var confirmed: Bool
  @State private var suspended = false
  @State private var restart = 0
  private let close: (() -> Void)?

  init(invitation: JamInvitation, close: (() -> Void)? = nil) {
    _client = StateObject(wrappedValue: JamClient(invitation))
    _confirmed = State(initialValue: !invitation.bridged || JamMemory().isTrusted(invitation.origin))
    self.close = close
  }

  var body: some View {
    Group {
      if !confirmed {
        RemoteEmpty(title: "Join Listen Together", symbol: "music.note.house",
                    message: "Connect to \(client.invitation.serverLabel) as a guest? Playback and queue controls will be sent to this server.") {
          Button("Join \(client.invitation.serverLabel)") {
            JamMemory().trust(client.invitation.origin)
            confirmed = true
          }.buttonStyle(.borderedProminent)
          Link("Open in Browser", destination: client.invitation.url)
          if let close { Button("Cancel", action: close) }
        }
      } else if let failure = client.ended {
        let left = failure.code == "left"
        RemoteEmpty(title: left ? "You Left" : failure.title, symbol: "person.2.slash",
                    message: left ? "Open a link or scan a code to join again." : failure.localizedDescription) {
          if let close { Button("Done", action: close).buttonStyle(.borderedProminent) }
        }
      } else if let live = client.live {
        JamShell(live: live, close: close)
          .jamEnvironment(client)
          .task(id: client.summaryRequest(live.state.current)) {
            if let current = live.state.current { client.request(current) }
          }
          .safeAreaInset(edge: .top, spacing: 0) {
            if client.disconnected || client.notice != nil {
              HStack {
                if client.disconnected {
                  ProgressView().controlSize(.small)
                  Text("Reconnecting…")
                } else if let notice = client.notice {
                  Text(notice)
                  Spacer()
                  Button("Dismiss") { client.notice = nil }.fontWeight(.semibold)
                }
              }
              .font(.subheadline)
              .frame(maxWidth: .infinity)
              .padding(.horizontal).padding(.vertical, 10)
              .background(.regularMaterial)
            }
          }
      } else if client.disconnected {
        RemoteEmpty(title: "Can’t Connect", symbol: "wifi.slash", message: "Make sure you can reach \(client.invitation.serverLabel).") {
          Button("Try Again") { restart += 1 }.buttonStyle(.borderedProminent)
          Link("Open in Browser", destination: client.invitation.url)
          if let close { Button("Close", action: close) }
        }
      } else {
        ProgressView("Joining Listen Together…")
      }
    }
    .tint(.jamAccent)
    // A UIHostingController presented by the installed UIKit app may have no
    // SwiftUI Scene. Observe UIKit here so both launch paths start and resume.
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
      suspended = true
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
      suspended = false
    }
    .task(id: confirmed && !suspended ? restart : -1) {
      if confirmed && !suspended { await client.follow() }
    }
  }
}

extension View {
  func jamEnvironment(_ client: JamClient) -> some View {
    environmentObject(client)
      .environmentObject(client.trackStore)
      .environmentObject(client.heartStore)
      .environment(\.jamArtworkAPI, client.artworkAPI)
  }
}

struct RemoteEmpty<Actions: View>: View {
  let title: String
  let symbol: String
  let message: String
  @ViewBuilder var actions: () -> Actions

  init(title: String, symbol: String, message: String, @ViewBuilder actions: @escaping () -> Actions = { EmptyView() }) {
    self.title = title
    self.symbol = symbol
    self.message = message
    self.actions = actions
  }

  var body: some View {
    if #available(iOS 17.0, *) {
      ContentUnavailableView {
        Label(title, systemImage: symbol)
      } description: {
        if !message.isEmpty { Text(message) }
      } actions: {
        actions()
      }
    } else {
      VStack(spacing: 12) {
        Image(systemName: symbol).font(.largeTitle).foregroundStyle(.secondary)
        Text(title).font(.title2.bold())
        Text(message).foregroundStyle(.secondary)
        actions()
      }
      .multilineTextAlignment(.center)
      .padding(24)
    }
  }
}

private enum RemoteTab { case home, library, search }

struct JamHideAccessory: PreferenceKey {
  static let defaultValue = false
  static func reduce(value: inout Bool, nextValue: () -> Bool) {
    value = value || nextValue()
  }
}

/// As in the phone app, the mini-player is a bottom accessory and the
/// expanded player covers the tabs. Collapse it without discarding a search.
private struct JamShell: View {
  let live: JamSnapshot
  let close: (() -> Void)?
  @EnvironmentObject private var client: JamClient
  @Environment(\.horizontalSizeClass) private var horizontalSize
  @State private var selected: RemoteTab
  @State private var paths: [RemoteTab: [JamRoute]] = [:]
  @State private var retaps: [RemoteTab: Int] = [:]
  @State private var motion: JamPlayerMotion
  @State private var page: JamPlayerPage = .cover
  @State private var sessionOpen = false
  @State private var hideAccessory = false

  init(live: JamSnapshot, close: (() -> Void)?) {
    self.live = live
    self.close = close
    _motion = State(initialValue: JamPlayerMotion(open: live.state.current != nil))
    _selected = State(initialValue: live.state.current == nil ? .search : .home)
  }

  private var session: () -> Void { { sessionOpen = true } }

  var body: some View {
    GeometryReader { window in
      let insets = window.safeAreaInsets
      browser
        .environment(\.jamPlayerCovering, motion.expanded)
        .environment(\.jamWindowTop, insets.top)
        .onPreferenceChange(JamHideAccessory.self) { hideAccessory = $0 }
        .accessibilityHidden(motion.expanded)
        .overlay {
          JamNowPlaying(live: live, window: CGSize(width: window.size.width + insets.leading + insets.trailing,
                                                   height: window.size.height + insets.top + insets.bottom),
                        insets: insets, motion: motion, page: $page, browse: browse, session: session)
            .ignoresSafeArea()
        }
    }
    .ignoresSafeArea(.keyboard)
    .preferredColorScheme(motion.covers ? .dark : nil)
    .sheet(isPresented: $sessionOpen) {
      JamSessionSheet(close: close)
        .presentationDetents([.fraction(0.74), .large])
        .presentationBackground(Color(uiColor: .systemGroupedBackground))
        .tint(.primary)
    }
    .sheet(item: $client.playlistPicker) { picker in
      JamPlaylistSheet(picker: picker) { playlist in
        selected = .library
        paths[.library] = [JamRoute(page: .playlist(playlist.id))]
        motion.close()
      }
      .presentationDetents([.medium, .large])
      .presentationBackground(Color(uiColor: .systemGroupedBackground))
    }
    .onChange(of: live.state.current?.id) { _, id in
      if id == nil && page == .lyrics { page = .cover }
      if id == nil && !live.canPlayQueue { motion.close() }
    }
    .onChange(of: client.confirmation) { _, message in
      if let message { UIAccessibility.post(notification: .announcement, argument: message) }
    }
  }

  @ViewBuilder private var browser: some View {
    if #available(iOS 26.1, *) {
      tabs
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory(isEnabled: !hideAccessory) { compact }
    } else {
      tabs
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory { if !hideAccessory { compact } }
    }
  }

  // As in the installed app's useTabRetap, only a second tap at the
  // selected tab's root focuses Search or scrolls the current list.
  // Programmatic switches from the player and playlist picker bypass it.
  private var tabSelection: Binding<RemoteTab> {
    Binding(get: { selected }, set: { tab in
      guard !motion.expanded else { return }
      if selected != tab {
        selected = tab
      } else if paths[tab]?.isEmpty == false {
        paths[tab] = []
      } else {
        retaps[tab, default: 0] += 1
      }
    })
  }

  @ViewBuilder private var tabs: some View {
    if #available(iOS 18, *) {
      TabView(selection: tabSelection) {
        Tab("Home", systemImage: "music.note.house", value: RemoteTab.home) { stack(.home) }
        Tab("Library", systemImage: "music.note.list", value: RemoteTab.library) { stack(.library) }
        Tab("Search", systemImage: "magnifyingglass", value: RemoteTab.search,
            role: horizontalSize == .regular ? nil : .search) { stack(.search) }
      }
    } else {
      TabView(selection: tabSelection) {
        stack(.home).tabItem { Label("Home", systemImage: "music.note.house") }.tag(RemoteTab.home)
        stack(.library).tabItem { Label("Library", systemImage: "music.note.list") }.tag(RemoteTab.library)
        stack(.search).tabItem { Label("Search", systemImage: "magnifyingglass") }.tag(RemoteTab.search)
      }
    }
  }

  private func stack(_ tab: RemoteTab) -> some View {
    let retap = retaps[tab, default: 0]
    return NavigationStack(path: Binding(get: { paths[tab] ?? [] }, set: { paths[tab] = $0 })) {
      Group {
        switch tab {
        case .home: JamHome(live: live, session: session, expand: { page = $0; motion.open() }, browse: browse, homeRequest: retap)
        case .library: JamLibrary(retap: retap)
        case .search: JamSearch(focusRequest: retap)
        }
      }
      .toolbar(.hidden, for: .navigationBar)
      .navigationDestination(for: JamRoute.self) { route in
        route.destination { page in
          switch page {
          case .album(let id): JamAlbum(id: id, preview: route.preview)
          case .artist(let id): JamArtist(id: id, preview: route.preview)
          case .liked: JamLikedSongs()
          case .playlist(let id): JamPlaylistPage(id: id, preview: route.preview)
          case .mix(let id): JamMixPage(id: id, preview: route.preview)
          case .releases(let id, let key, let title): JamReleases(id: id, section: key, title: title)
          }
        }
      }
    }
    .environment(\.openJamRoute, { route in paths[tab, default: []].append(route) })
  }

  private var compact: some View { JamMiniPlayer(live: live, motion: motion, session: session) }

  private func browse(_ destination: JamPage?) {
    if let destination {
      if paths[selected]?.last?.page != destination { paths[selected, default: []].append(JamRoute(page: destination)) }
    } else {
      paths[.search] = []
      selected = .search
    }
    motion.close()
  }
}
