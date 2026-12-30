import SwiftUI

struct RemoteView: View {
  private let invitation: JamInvitation
  private let close: (() -> Void)?
  private let onEnd: (() -> Void)?
  @State private var confirmed: Bool
  @State private var suspended = false
  @State private var attempt = 0

  init(invitation: JamInvitation, close: (() -> Void)? = nil, onEnd: (() -> Void)? = nil) {
    self.invitation = invitation
    self.close = close
    self.onEnd = onEnd
    _confirmed = State(initialValue: !invitation.bridged || JamMemory().isTrusted(invitation.origin))
  }

  var body: some View {
    Group {
      if !confirmed {
        RemoteEmpty(title: "Join Listen Together", symbol: "music.note.house",
                    message: "Connect to \(invitation.serverLabel) as a guest? Playback and queue controls will be sent to this server.") {
          Button("Join \(invitation.serverLabel)") {
            JamMemory().trust(invitation.origin)
            confirmed = true
          }.buttonStyle(.borderedProminent)
          Link("Open in Browser", destination: invitation.url)
          if let close { Button("Cancel", action: close) }
        }
      } else {
        RemoteSession(invitation: invitation, suspended: suspended, close: close, onEnd: onEnd) {
          attempt += 1
        }
        .id(attempt)
      }
    }
    .tint(.jamAccent)
    // A UIHostingController presented by the installed UIKit app may have no
    // SwiftUI Scene, and CarPlay can keep UIApplication foreground while the
    // phone scene locks. Scope notifications to the hosting UIWindowScene.
    .background {
      RemoteSceneObserver { next in
        if suspended != next { suspended = next }
      }
      .allowsHitTesting(false)
    }
  }
}

private struct RemoteSession: View {
  let suspended: Bool
  let close: (() -> Void)?
  let onEnd: (() -> Void)?
  let onRetry: () -> Void
  @StateObject private var client: JamClient
  @State private var retrying = false

  init(invitation: JamInvitation, suspended: Bool, close: (() -> Void)?, onEnd: (() -> Void)?, onRetry: @escaping () -> Void) {
    _client = StateObject(wrappedValue: JamClient(invitation))
    self.suspended = suspended
    self.close = close
    self.onEnd = onEnd
    self.onRetry = onRetry
  }

  var body: some View {
    Group {
      if let failure = client.ended {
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
      } else if client.disconnected {
        RemoteEmpty(title: "Can’t Connect", symbol: "wifi.slash", message: "Make sure you can reach \(client.invitation.serverLabel).") {
          Button {
            guard !retrying else { return }
            retrying = true
            onRetry()
          } label: {
            if retrying {
              ProgressView()
                .accessibilityLabel("Connecting")
            } else {
              Text("Try Again")
            }
          }
          .buttonStyle(.borderedProminent)
          .disabled(retrying)
          Link("Open in Browser", destination: client.invitation.url)
          if let close { Button("Close", action: close) }
        }
      } else {
        VStack(spacing: 16) {
          ProgressView("Joining Listen Together…")
          if let close {
            Button("Cancel", action: close)
          }
        }
        .padding(24)
      }
    }
    .onChange(of: client.ended) { _, failure in
      if failure != nil { onEnd?() }
    }
    .onReceive(client.heartStore.announcements) { message in
      UIAccessibility.post(notification: .announcement, argument: message)
    }
    .task(id: !suspended) {
      if !suspended { await client.follow() }
    }
    .background {
      RemoteCleanup(client: client)
        .allowsHitTesting(false)
    }
  }
}

/// Observes background/foreground transitions of the hosting UIWindowScene so
/// locking the phone pauses long-polling even when a CarPlay scene stays active.
private struct RemoteSceneObserver: UIViewControllerRepresentable {
  let onSuspended: (Bool) -> Void

  func makeUIViewController(context: Context) -> Controller { Controller(onSuspended: onSuspended) }
  func updateUIViewController(_ controller: Controller, context: Context) {
    controller.observerView.onSuspended = onSuspended
  }
  static func dismantleUIViewController(_ controller: Controller, coordinator: Void) {
    controller.observerView.stop()
  }

  final class Controller: UIViewController {
    let observerView = ObserverView()

    init(onSuspended: @escaping (Bool) -> Void) {
      super.init(nibName: nil, bundle: nil)
      observerView.onSuspended = onSuspended
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func loadView() {
      observerView.backgroundColor = .clear
      observerView.isUserInteractionEnabled = false
      view = observerView
    }
  }

  final class ObserverView: UIView {
    var onSuspended: (Bool) -> Void = { _ in }
    private weak var observedScene: UIWindowScene?
    private var lastSuspended: Bool?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      let scene = window?.windowScene
      guard scene !== observedScene else { return }
      stop()
      guard let scene else { return }
      observedScene = scene
      let center = NotificationCenter.default
      center.addObserver(self, selector: #selector(didEnterBackground),
                         name: UIScene.didEnterBackgroundNotification, object: scene)
      center.addObserver(self, selector: #selector(willEnterForeground),
                         name: UIScene.willEnterForegroundNotification, object: scene)
      center.addObserver(self, selector: #selector(willEnterForeground),
                         name: UIScene.didActivateNotification, object: scene)
      let isBackground = scene.activationState == .background
      if lastSuspended != isBackground {
        lastSuspended = isBackground
        DispatchQueue.main.async { [weak self] in
          self?.onSuspended(isBackground)
        }
      }
    }

    @objc private func didEnterBackground() {
      report(true)
    }

    @objc private func willEnterForeground() {
      report(false)
    }

    private func report(_ suspended: Bool) {
      guard lastSuspended != suspended else { return }
      lastSuspended = suspended
      onSuspended(suspended)
    }

    func stop() {
      if let observedScene {
        NotificationCenter.default.removeObserver(self, name: UIScene.didEnterBackgroundNotification, object: observedScene)
        NotificationCenter.default.removeObserver(self, name: UIScene.willEnterForegroundNotification, object: observedScene)
        NotificationCenter.default.removeObserver(self, name: UIScene.didActivateNotification, object: observedScene)
      }
      observedScene = nil
    }
  }
}

/// Releases session UI state only when the remote is permanently dismantled,
/// avoiding false teardown during transient sheet or full-screen presentations.
private struct RemoteCleanup: UIViewControllerRepresentable {
  let client: JamClient

  func makeUIViewController(context: Context) -> Controller { Controller(client: client) }
  func updateUIViewController(_ controller: Controller, context: Context) { controller.client = client }
  static func dismantleUIViewController(_ controller: Controller, coordinator: Void) {
    controller.cleanup()
  }

  final class Controller: UIViewController {
    var client: JamClient

    init(client: JamClient) {
      self.client = client
      super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func cleanup() {
      client.playlistPicker = nil
      client.trackSheet = nil
      client.notice = nil
      client.heartStore.clear()
      client.trackStore.clear()
    }
  }
}

extension View {
  // The status bar uses the dark player's preferred scheme. Sheets in the
  // signed-in app follow the window scene even when presented over that player.
  func jamSystemSheet() -> some View {
    let windowScenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .filter { $0.session.role == .windowApplication }
    let scene = windowScenes.first { $0.activationState == .foregroundActive && $0.keyWindow != nil }
      ?? windowScenes.first { $0.activationState == .foregroundActive }
      ?? windowScenes.first { $0.activationState == .foregroundInactive && $0.keyWindow != nil }
      ?? windowScenes.first { $0.activationState == .foregroundInactive }
      ?? windowScenes.first
    let style = scene?.screen.traitCollection.userInterfaceStyle
    let scheme: ColorScheme = style == .dark ? .dark : .light
    return environment(\.colorScheme, scheme).preferredColorScheme(scheme)
  }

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

private enum RemoteTab: String { case home, library, search }

/// Each push keeps its own unique identity and origin back label so cyclic
/// routes (e.g. Artist -> Album -> Artist) never resolve to the wrong label.
private struct JamStackEntry: Hashable {
  let id = UUID()
  let route: JamRoute
  let backLabel: String
}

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
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var scheme
  @State private var selected: RemoteTab = .home
  @State private var paths: [RemoteTab: [JamStackEntry]] = [:]
  @State private var retaps: [RemoteTab: Int] = [:]
  @State private var motion: JamPlayerMotion
  @State private var page: JamPlayerPage = .cover
  @State private var sessionOpen = false
  @State private var afterCredits: JamPage?
  @State private var hideAccessory = false
  @State private var announcedExpanded: Bool

  init(live: JamSnapshot, close: (() -> Void)?) {
    self.live = live
    self.close = close
    let open = live.state.current != nil
    _motion = State(initialValue: JamPlayerMotion(open: open))
    _announcedExpanded = State(initialValue: open)
  }

  private var session: () -> Void { { sessionOpen = true } }
  private var bannerMessage: String? { client.disconnected ? "Reconnecting…" : client.notice }
  private var skipNeighbors: [QueueEntry] {
    guard client.connected else { return [] }
    let entries = JamSkipEntries(live)
    return [entries.previous, entries.next, entries.ahead].compactMap { $0 }
  }

  var body: some View {
    let topTabs = horizontalSize == .regular && UIDevice.current.userInterfaceIdiom == .pad
    GeometryReader { window in
      let insets = window.safeAreaInsets
      let size = CGSize(width: window.size.width + insets.leading + insets.trailing,
                        height: window.size.height + insets.top + insets.bottom)
      JamShellHost(visible: motion.visible, expanded: motion.expanded, settled: motion.settled, touchable: motion.touchable) {
        browser
          .environment(\.jamPlayerCovering, motion.expanded)
          .environment(\.jamWindowTop, insets.top)
          .environment(\.jamContentBottom, JamTabRow.bottomInset(window: insets.bottom, topTabs: topTabs))
          .onPreferenceChange(JamHideAccessory.self) { hideAccessory = $0 }
      } player: {
        JamNowPlaying(live: live, window: size, insets: insets, motion: motion, page: $page, browse: browse, session: session)
      }
      .ignoresSafeArea()
    }
    .overlay(alignment: .top) { noticeBanner(topTabs: topTabs) }
    .ignoresSafeArea(.keyboard)
    .sheet(isPresented: $sessionOpen) {
      JamSessionSheet(close: close)
        .jamSystemSheet()
        .presentationDetents([.fraction(0.74), .large])
        .presentationBackground(Color(uiColor: .systemGroupedBackground))
        .tint(.primary)
    }
    .sheet(item: $client.trackSheet, onDismiss: {
      guard let page = afterCredits else { return }
      afterCredits = nil
      browse(page)
    }) { sheet in
      JamTrackSheetView(sheet: sheet) { afterCredits = $0 }
        .jamSystemSheet()
    }
    .jamPlaylistPicker(overPlayer: motion.covers) { playlist in
      selected = .library
      paths[.library] = [JamStackEntry(route: JamRoute(page: .playlist(playlist.id)), backLabel: "Back to Library")]
      motion.close()
    }
    .onChange(of: reduceMotion, initial: true) {
      motion.reduceMotion = reduceMotion
    }
    .task(id: skipNeighbors.map { client.summaryRequest($0) }) {
      for entry in skipNeighbors { client.request(entry) }
    }
    .onChange(of: live.state.current?.id) { _, id in
      if id == nil && page == .lyrics { page = .cover }
      if id == nil && !live.canPlayQueue { motion.close() }
    }
    .onChange(of: client.spokenConfirmation) { _, message in
      if let message { UIAccessibility.post(notification: .announcement, argument: message) }
    }
    .onChange(of: bannerMessage, initial: true) { _, message in
      if let message, !message.isEmpty {
        UIAccessibility.post(notification: .announcement, argument: message)
      }
    }
    .onChange(of: motion.settled) { _, settled in
      if settled && !announcedExpanded {
        announcedExpanded = true
        UIAccessibility.post(notification: .screenChanged, argument: nil)
      }
    }
    .onChange(of: motion.visible) { _, visible in
      if !visible && announcedExpanded {
        announcedExpanded = false
        UIAccessibility.post(notification: .screenChanged, argument: nil)
      }
    }
  }

  @ViewBuilder private func noticeBanner(topTabs: Bool) -> some View {
    if client.disconnected || client.notice != nil {
      HStack(spacing: 10) {
        if client.disconnected {
          ProgressView().controlSize(.small)
          Text("Reconnecting…")
        } else if let notice = client.notice {
          Text(notice)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 8)
          Button("Dismiss") { client.notice = nil }
            .fontWeight(.semibold)
        }
      }
      .font(.subheadline)
      .foregroundStyle(motion.expanded ? .white : .primary)
      .frame(maxWidth: 500, alignment: .leading)
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .background(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .fill(.regularMaterial)
          .shadow(color: .black.opacity(0.14), radius: 10, y: 4)
      )
      .environment(\.colorScheme, motion.expanded ? .dark : scheme)
      .padding(.horizontal, 16)
      .padding(.top, motion.expanded ? 36 : (topTabs ? 60 : 64))
    }
  }

  @ViewBuilder private var browser: some View {
    // Match the phone's default. Guests don't have the signed-in app's Tab Bar setting.
    if #available(iOS 26.1, *) {
      tabs
        .tabViewStyle(.tabBarOnly)
        .tabBarMinimizeBehavior(.never)
        .tabViewBottomAccessory(isEnabled: !hideAccessory) { compact }
    } else {
      tabs
        .tabViewStyle(.tabBarOnly)
        .tabBarMinimizeBehavior(.never)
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
      .navigationDestination(for: JamStackEntry.self) { entry in
        entry.route.destination { page in
          switch page {
          case .album(let id): JamAlbum(id: id, preview: entry.route.preview)
          case .artist(let id): JamArtist(id: id, preview: entry.route.preview)
          case .artistSongs(let list): ArtistSongs(list: list)
          case .liked: JamLikedSongs()
          case .playlist(let id): JamPlaylistPage(id: id, preview: entry.route.preview)
          case .mix(let id): JamMixPage(origin: .saved(id), preview: entry.route.preview)
          case .similar(let seed): JamMixPage(origin: .similar(seed))
          case .releases(let id, let key, let title, let artist, let total):
            JamAlbumGrid(title: title, artist: artist, excludingArtist: id, expected: total, showArtist: key == .appearsOn) {
              try await $0.releases(id, section: key, cursor: $1)
            }
          case .genre(let name, let total): JamGenrePage(name: name, expected: total)
          case .collectionAlbums: JamLibrary(collection: true)
          }
        }
        .environment(\.jamBackLabel, entry.backLabel)
      }
    }
    .environment(\.openJamRoute, { route in push(route, onto: tab) })
  }

  private var compact: some View { JamMiniPlayer(live: live, motion: motion, session: session) }

  private func push(_ route: JamRoute, onto tab: RemoteTab) {
    let current = paths[tab] ?? []
    guard current.last?.route.page != route.page else { return }
    let source = current.last?.route.page.backTitle ?? tab.rawValue.capitalized
    paths[tab, default: []].append(JamStackEntry(route: route, backLabel: "Back to \(source)"))
  }

  private func browse(_ destination: JamPage?) {
    if let destination {
      push(JamRoute(page: destination), onto: selected)
    } else {
      paths[.search] = []
      selected = .search
    }
    motion.close()
  }
}

/// The browser and player retain their own scroll views across presentations.
/// Group each behind one UIKit visibility boundary so the hidden layer's native
/// tab bar, lists and sliders cannot take a touch or a VoiceOver focus.
private struct JamShellHost<Browser: View, Player: View>: UIViewControllerRepresentable {
  let visible: Bool
  let expanded: Bool
  let settled: Bool
  let touchable: Bool
  @ViewBuilder var browser: () -> Browser
  @ViewBuilder var player: () -> Player
  @EnvironmentObject private var client: JamClient

  func makeUIViewController(context: Context) -> Container { Container() }

  func updateUIViewController(_ controller: Container, context: Context) {
    controller.canEdit = client.canEditLibrary
    controller.browser.rootView = AnyView(browser().environment(\.self, context.environment).jamEnvironment(client))
    controller.player.rootView = AnyView(player().environment(\.self, context.environment).jamEnvironment(client))
    controller.browser.view.isHidden = settled
    controller.browser.view.accessibilityElementsHidden = expanded
    controller.browser.view.isUserInteractionEnabled = !expanded
    // Keep player.view mounted (hidden, never removed from superview) so
    // collapsed-state tasks (loading timer, skip warmth, lyrics, reduce motion)
    // stay alive without restarting or duplicating work on expand.
    controller.player.view.isHidden = !visible
    controller.player.view.isUserInteractionEnabled = touchable
    controller.player.view.accessibilityViewIsModal = expanded
    controller.player.view.accessibilityElementsHidden = !expanded
  }

  static func dismantleUIViewController(_ controller: Container, coordinator: Void) {
    controller.browser.rootView = AnyView(EmptyView())
    controller.player.rootView = AnyView(EmptyView())
  }

  final class Container: UIViewController {
    let browser = UIHostingController(rootView: AnyView(EmptyView()))
    let player = UIHostingController(rootView: AnyView(EmptyView()))
    var canEdit = false {
      didSet {
        if oldValue && !canEdit, let view = viewIfLoaded { dismissMenus(in: view) }
      }
    }

    // UIKit snapshots actions when a menu opens. Close that snapshot when
    // edits are revoked, before the originating cell can be reconfigured.
    private func dismissMenus(in view: UIView) {
      for case let menu as UIContextMenuInteraction in view.interactions { menu.dismissMenu() }
      for child in view.subviews { dismissMenus(in: child) }
    }

    override func viewDidLoad() {
      super.viewDidLoad()
      view.backgroundColor = .clear
      browser.safeAreaRegions = .container
      player.safeAreaRegions = []
      for child in [browser, player] {
        addChild(child)
        child.view.backgroundColor = .clear
        child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        child.view.frame = view.bounds
        view.addSubview(child.view)
        child.didMove(toParent: self)
      }
    }

    override func viewIsAppearing(_ animated: Bool) {
      super.viewIsAppearing(animated)
      // As in the phone's setWindowTint, UIKit alerts and text carets inherit
      // the accent from their window. Both guest launch paths own this window.
      view.window?.tintColor = UIColor(.jamAccent)
    }
  }
}
