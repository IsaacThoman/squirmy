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

/// As in the phone app, the mini-player is a bottom accessory and the
/// expanded player covers the tabs. Collapse it without discarding a search.
private struct JamShell: View {
  let live: JamSnapshot
  let close: (() -> Void)?
  @EnvironmentObject private var client: JamClient
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var selected: RemoteTab
  @State private var paths: [RemoteTab: [JamPage]] = [:]
  @State private var expanded: Bool
  @State private var page: JamPlayerPage = .cover
  @State private var sessionOpen = false
  @State private var miniFrame: CGRect = .zero

  init(live: JamSnapshot, close: (() -> Void)?) {
    self.live = live
    self.close = close
    _expanded = State(initialValue: live.state.current != nil)
    _selected = State(initialValue: live.state.current == nil ? .search : .home)
  }

  private var session: () -> Void { { sessionOpen = true } }

  var body: some View {
    // Preserve the window insets before widening the animation mask to the edges.
    GeometryReader { window in
      ZStack {
        browser
          .environment(\.jamPlayerCovering, expanded)
          .allowsHitTesting(!expanded)
          .accessibilityHidden(expanded)
        if expanded {
          JamNowPlaying(live: live, insets: window.safeAreaInsets, page: $page,
                        collapse: { present(false) }, browse: browse, session: session)
            .ignoresSafeArea(.container)
            .transition(reduceMotion ? .opacity : .modifier(
              active: JamPanelTransition(progress: 0, mini: miniFrame),
              identity: JamPanelTransition(progress: 1, mini: miniFrame)))
            .zIndex(1)
        }
      }
    }
    .preferredColorScheme(expanded ? .dark : nil)
    .sheet(isPresented: $sessionOpen) {
      JamSessionSheet(close: close)
        .presentationDetents([.fraction(0.74), .large])
        .presentationBackground(Color(uiColor: .systemGroupedBackground))
        .tint(.primary)
    }
    .sheet(item: $client.playlistPicker) { picker in
      JamPlaylistSheet(tracks: picker.tracks) { playlist in
        selected = .library
        paths[.library] = [.playlist(playlist.id)]
        present(false)
      }
      .presentationDetents([.medium, .large])
      .presentationBackground(Color(uiColor: .systemGroupedBackground))
    }
    .onChange(of: live.state.current?.id) { id in
      if id == nil && page == .lyrics { page = .cover }
      if id == nil && !live.canPlayQueue { present(false) }
    }
    .onChange(of: client.confirmation) { message in
      if let message { UIAccessibility.post(notification: .announcement, argument: message) }
    }
  }

  @ViewBuilder private var browser: some View {
    if #available(iOS 26, *) {
      tabs
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory { compact }
    } else {
      tabs
    }
  }

  @ViewBuilder private var tabs: some View {
    if #available(iOS 18, *) {
      TabView(selection: $selected) {
        Tab("Home", systemImage: "music.note.house", value: RemoteTab.home) { stack(.home) }
        Tab("Library", systemImage: "music.note.list", value: RemoteTab.library) { stack(.library) }
        Tab(value: RemoteTab.search, role: .search) { stack(.search) }
      }
    } else {
      TabView(selection: $selected) {
        stack(.home).tabItem { Label("Home", systemImage: "music.note.house") }.tag(RemoteTab.home)
        stack(.library).tabItem { Label("Library", systemImage: "music.note.list") }.tag(RemoteTab.library)
        stack(.search).tabItem { Label("Search", systemImage: "magnifyingglass") }.tag(RemoteTab.search)
      }
    }
  }

  private func stack(_ tab: RemoteTab) -> some View {
    NavigationStack(path: Binding(get: { paths[tab] ?? [] }, set: { paths[tab] = $0 })) {
      Group {
        switch tab {
        case .home: JamHome(live: live, session: session, expand: { page = $0; present(true) }, browse: browse)
        case .library: JamLibrary()
        case .search: JamSearch()
        }
      }
      .toolbar(.hidden, for: .navigationBar)
      .navigationDestination(for: JamPage.self) { page in
        switch page {
        case .album(let id): JamAlbum(id: id)
        case .artist(let id): JamArtist(id: id)
        case .liked: JamLibrarySongs(liked: true)
        case .playlist(let id): JamPlaylistPage(id: id)
        case .mix(let id): JamMixPage(id: id)
        case .releases(let id, let key, let title): JamReleases(id: id, section: key, title: title)
        }
      }
    }
    .environment(\.openJamPage, { destination in paths[tab, default: []].append(destination) })
    .safeAreaInset(edge: .bottom, spacing: 0) { legacyCompact }
  }

  @ViewBuilder private var legacyCompact: some View {
    if #available(iOS 26, *) { EmptyView() }
    else {
      compact.frame(minHeight: 56).padding(.horizontal, 12)
        .background(.regularMaterial)
    }
  }

  private var compact: some View {
    JamMiniPlayer(live: live, visible: !expanded, session: session, expand: { present(true) })
      .background {
        GeometryReader { item in
          Color.clear
            .onAppear { miniFrame = item.frame(in: .global) }
            .onChange(of: item.frame(in: .global)) { miniFrame = $0 }
        }
      }
  }

  private func browse(_ destination: JamPage?) {
    if let destination {
      if paths[selected]?.last != destination { paths[selected, default: []].append(destination) }
    } else {
      paths[.search] = []
      selected = .search
    }
    present(false)
  }

  private func present(_ open: Bool) {
    if open { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
    withAnimation(reduceMotion ? .easeOut(duration: 0.22) : .spring(response: 0.39, dampingFraction: 1)) {
      expanded = open
    }
  }
}

/// Keep the full player laid out at its final size as it grows out of the
/// accessory. The window and artwork never reflow to a 50pt-high layout.
private struct JamPanelTransition: AnimatableModifier {
  var progress: CGFloat
  let mini: CGRect
  var animatableData: CGFloat {
    get { progress }
    set { progress = newValue }
  }

  func body(content: Content) -> some View {
    GeometryReader { frame in
      let window = frame.frame(in: .global)
      let origin = mini.isEmpty ? CGRect(x: window.minX + 12, y: window.maxY - 120,
                                        width: window.width - 24, height: 52) : mini
      let t = min(1, max(0, progress))
      let height = origin.height + (window.height - origin.height) * t
      let width = origin.width + (window.width - origin.width) * t
      let top = (origin.minY - window.minY) * (1 - t)
      let left = (origin.minX - window.minX) * (1 - t)
      content
        .offset(y: top)
        .mask {
          RoundedRectangle(cornerRadius: 36 * (1 - pow(t, 6)), style: .continuous)
            .frame(width: width, height: height)
            .position(x: left + width / 2, y: top + height / 2)
        }
        .opacity(min(1, t * 4))
    }
    .ignoresSafeArea()
  }
}
