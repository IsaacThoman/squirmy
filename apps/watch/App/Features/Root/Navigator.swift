import Observation
import SwiftUI

/// A page of the player, shown full screen over Now Playing with a close button. Up next is
/// also the page below Now Playing (`PlayerPagerPage.upNext`), where the navigator shows it.
enum PlayerPage: String, Hashable, Sendable {
  case queue, devices, lyrics
}

/// The player's own pages, one above the other: Now Playing, and Up next a swipe below it.
enum PlayerPagerPage: Hashable, Sendable {
  case nowPlaying, upNext
}

/// What covers the root stack: Now Playing, or a sheet.
enum Cover: Hashable {
  case player, sheet
}

/// What a sheet (the full-screen layer over Now Playing or a page) starts with.
enum SheetRoot: Hashable {
  case menu(MenuSubject)
  case page(PlayerPage)
}

/// A step pushed inside a sheet: another menu, a page, or one of a menu's pickers.
enum SheetStep: Hashable {
  case menu(MenuSubject)
  /// A long menu's rare entries (its More).
  case more(MenuSubject)
  case page(PlayerPage)
  case addToPlaylist(PlaylistSource)
  case sleepTimer
  case share(ShareRequest)
}

/// The songs "Add to playlist" adds: given, or an album's, loaded when picked.
enum PlaylistSource: Hashable {
  case tracks([TrackSummary])
  case album(String)
}

/// Something to make a public link for.
struct ShareRequest: Hashable {
  var kind: ShareKind
  var id: String
  var albumId: String?
  var title: String
  var subtitle: String?
  var artwork: Artwork?
}

/**
 * Where the app is: the root stack's path, whether Now Playing is up, and the sheet over the
 * top of it all (a "…" menu or a player page). One in the environment; every screen moves
 * with it rather than presenting things itself, so a menu opened from a row in Playing Next
 * and "Go to Album" from Now Playing's menu both land in the right place:
 *
 * ```swift
 * @Environment(Navigator.self) private var navigator
 * navigator.open(.album(id))           // closes what covers the stack, then pushes
 * navigator.showMenu(.track(track))    // the "…" menu, over whatever is on top
 * navigator.openPlayer(.queue)         // Now Playing, on its Up next page
 * ```
 *
 * Inside the root stack a plain `NavigationLink(value: Route.album(id))` works too.
 */
@MainActor
@Observable
final class Navigator {
  /// The root stack.
  var path: [Route] = []
  /// Now Playing is presented.
  var isPlayerOpen = false
  /// The player's page: Now Playing or Up next below it.
  var playerPage: PlayerPagerPage = .nowPlaying
  /// The sheet's presentation; a new one presents a new sheet.
  var sheet: SheetPresentation?
  /// What the sheet shows first; changing it swaps the sheet's content in place (the menu's "Up Next").
  private(set) var sheetRoot: SheetRoot?
  /// Steps pushed inside the sheet.
  var sheetPath: [SheetStep] = []
  /// The detail pages on screen in the root stack that show their cover page: one makes room for a
  /// toast itself (its cover moves up), so the toast needs no scrim there.
  var coverPages: Set<UUID> = []

  struct SheetPresentation: Identifiable, Equatable {
    let id = UUID()
    /// The layer that presents it.
    let host: UUID
  }

  /// The layers that can present a sheet and show toasts, bottom first: the root, Now Playing, a sheet.
  @ObservationIgnored private var hosts: [(id: UUID, isSheet: Bool)] = []
  private(set) var topHost: UUID?
  /// A page to show once Now Playing is up.
  @ObservationIgnored private var pendingPage: PlayerPage?
  @ObservationIgnored private var pendingPageTask: Task<Void, Never>?
  /// The covers asked for and not yet gone (their `onDismiss` says when they have).
  @ObservationIgnored private var covers: Set<Cover> = []
  /// A push waiting for the covers to go: pushing while one slides away drops the push.
  @ObservationIgnored private var pendingPush: (() -> Void)?
  @ObservationIgnored private var pendingPushRun = 0

  /// Clears every route, sheet, cover and pending transition (on sign-out or account switch).
  func reset() {
    pendingPageTask?.cancel()
    pendingPageTask = nil
    pendingPage = nil
    pendingPush = nil
    pendingPushRun += 1
    covers.removeAll()
    coverPages.removeAll()
    sheet = nil
    sheetRoot = nil
    sheetPath = []
    isPlayerOpen = false
    playerPage = .nowPlaying
    path = []
    hosts.removeAll { $0.isSheet }
    topHost = hosts.last?.id
  }

  // MARK: Moving

  /**
   * Opens a screen. Now Playing's routes open the player; anything else closes the sheet and
   * the player, then pushes it on the root stack (`replacing` starts the stack from it, as a
   * deep link does).
   */
  func open(_ route: Route, replacing: Bool = false) {
    switch route {
    case .nowPlaying: openPlayer()
    case .queue: openPlayer(.queue)
    case .devices: openPlayer(.devices)
    case .lyrics: openPlayer(.lyrics)
    default:
      pendingPageTask?.cancel()
      pendingPageTask = nil
      pendingPage = nil
      let covered = sheet != nil || isPlayerOpen || !covers.isEmpty
      dismissSheet()
      isPlayerOpen = false
      let push = { [weak self] in
        guard let self else { return }
        if replacing || route.isSection { self.path = [route] } else if self.path.last != route { self.path.append(route) }
      }
      if covered { afterCoversGo(push) } else { push() }
    }
  }

  /**
   * Runs `work` once nothing covers the root stack: when the last cover's `onDismiss` comes
   * (the end of its dismissal, however long that takes on this watch), not after a guess. A
   * cover that never finished presenting may never call back, so a second and a half is the
   * most it waits.
   */
  private func afterCoversGo(_ work: @escaping () -> Void) {
    pendingPushRun += 1
    let run = pendingPushRun
    pendingPush = work
    if covers.isEmpty {
      runPendingPush()
      return
    }
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(1500))
      guard let self, self.pendingPushRun == run else { return }
      self.runPendingPush()
    }
  }

  private func runPendingPush() {
    guard let push = pendingPush else { return }
    pendingPush = nil
    pendingPushRun += 1
    push()
  }

  /// A cover's dismissal finished (`fullScreenCover`'s `onDismiss`).
  func coverDidDismiss(_ cover: Cover) {
    covers.remove(cover)
    // A sheet over the player goes with it.
    if cover == .player { covers.remove(.sheet) }
    if covers.isEmpty { runPendingPush() }
  }

  /// Back to the root.
  func popToRoot() {
    pendingPageTask?.cancel()
    pendingPageTask = nil
    pendingPage = nil
    pendingPush = nil
    pendingPushRun += 1
    dismissSheet()
    isPlayerOpen = false
    path = []
  }

  /// Presents Now Playing: on its Up next page for `.queue`, with the devices or lyrics over it for those.
  func openPlayer(_ page: PlayerPage? = nil) {
    pendingPush = nil
    pendingPushRun += 1
    if isPlayerOpen {
      pendingPageTask?.cancel()
      pendingPageTask = nil
      pendingPage = nil
      switch page {
      case .queue?:
        dismissSheet()
        playerPage = .upNext
      case let page?:
        if sheet != nil { replaceSheetRoot(.page(page)) } else { present(.page(page)) }
      case nil:
        dismissSheet()
        playerPage = .nowPlaying
      }
      return
    }
    let waitingForSheet = sheet != nil || covers.contains(.sheet)
    dismissSheet()
    let presentPlayer = { [weak self] in
      guard let self else { return }
      self.playerPage = page == .queue ? .upNext : .nowPlaying
      self.pendingPage = page == .queue ? nil : page
      self.covers.insert(.player)
      self.isPlayerOpen = true
    }
    if waitingForSheet { afterCoversGo(presentPlayer) } else { presentPlayer() }
  }

  func closePlayer() {
    pendingPageTask?.cancel()
    pendingPageTask = nil
    pendingPage = nil
    dismissSheet()
    isPlayerOpen = false
  }

  /// Back to the Now Playing page from Up next, or from a sheet over it.
  func showNowPlaying() {
    if sheet != nil { dismissSheet() }
    playerPage = .nowPlaying
  }

  /// The "…" menu of a song, album, playlist, mix, artist, Liked Songs or what plays, over whatever is on top.
  func showMenu(_ subject: MenuSubject) {
    if sheet != nil {
      // Inside a sheet (a row of Playing Next), the menu is pushed there.
      sheetPath.append(.menu(subject))
    } else {
      present(.menu(subject))
    }
    Haptics.tap()
  }

  /// A player page over the top layer: from Now Playing's output button, say. Up next, with
  /// the player open, is its own page below Now Playing.
  func show(_ page: PlayerPage) {
    if page == .queue, isPlayerOpen {
      openPlayer(.queue)
    } else if sheet != nil {
      replaceSheetRoot(.page(page))
    } else {
      present(.page(page))
    }
  }

  /// Swaps what the sheet shows, keeping it up (the menu's "Up Next" becomes Playing Next).
  func replaceSheetRoot(_ root: SheetRoot) {
    sheetPath = []
    sheetRoot = root
  }

  /// Pushes a step inside the sheet (a picker of the menu).
  func push(_ step: SheetStep) {
    sheetPath.append(step)
  }

  func dismissSheet() {
    sheet = nil
    sheetPath = []
    // The layer under it is on top from now, not once the sheet has animated away: a toast
    // raised as it goes shows there.
    hosts.removeAll { $0.isSheet }
    topHost = hosts.last?.id
  }

  private func present(_ root: SheetRoot) {
    guard let host = hosts.last(where: { !$0.isSheet })?.id else { return }
    sheetPath = []
    sheetRoot = root
    covers.insert(.sheet)
    sheet = SheetPresentation(host: host)
  }

  // MARK: Layers

  func register(_ id: UUID, isSheet: Bool) {
    hosts.removeAll { $0.id == id }
    hosts.append((id, isSheet))
    topHost = id
    if !isSheet, isPlayerOpen, let page = pendingPage, hosts.count > 1 {
      pendingPage = nil
      pendingPageTask?.cancel()
      pendingPageTask = Task { @MainActor [weak self] in
        // After the player's own presentation settles.
        do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
        guard !Task.isCancelled, let self, self.isPlayerOpen, self.sheet == nil else { return }
        self.pendingPageTask = nil
        self.present(.page(page))
      }
    }
  }

  func unregister(_ id: UUID) {
    hosts.removeAll { $0.id == id }
    topHost = hosts.last?.id
    if sheet?.host == id { dismissSheet() }
  }

  /// The binding a layer presents its sheet with: only the layer that asked for it presents it.
  func sheetBinding(for host: UUID) -> Binding<SheetPresentation?> {
    Binding(
      get: { [weak self] in self?.sheet?.host == host ? self?.sheet : nil },
      set: { [weak self] value in
        guard let self, value == nil, self.sheet?.host == host else { return }
        self.dismissSheet()
      }
    )
  }

  /// Handles `app.route` (a deep link, a widget, `SQUIRMY_ROUTE`).
  func follow(_ route: Route) {
    open(route, replacing: true)
  }
}

extension Route {
  /// The root's own rows: opening one starts the stack from it.
  var isSection: Bool {
    switch self {
    case .home, .library, .search, .downloads, .settings: true
    default: false
    }
  }
}

/**
 * Makes a view a layer that can present the "…" menu and player pages, and show toasts: the
 * root, Now Playing and each sheet are one. Only the top layer shows a toast: at its foot, over a
 * soft scrim that blurs and darkens what lies there (the page's own backdrop stays under it, and
 * nothing is cut off in a straight line), while a screen with something there makes room for it
 * (`toastInset`: a detail page's cover moves up). With `ownToasts` its screens show toasts in the
 * place they keep for one (`ToastSlot`).
 */
struct PresentationLayer: ViewModifier {
  @Environment(Navigator.self) private var navigator
  var isSheet = false
  /// Its screens place their toasts themselves (Now Playing and Up next).
  var ownToasts = false
  @State private var id = UUID()
  @State private var toastHeight: CGFloat = 0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func body(content: Content) -> some View {
    let onTop = navigator.topHost == id
    let bottom: CGFloat = ScreenSize.isCompact ? 5 : 7
    let showing = onTop && !ownToasts && toastHeight > 0
    let scrim = showing && !(!navigator.coverPages.isEmpty && !isSheet)
    content
      .environment(\.toastLayerOnTop, onTop)
      .environment(\.toastInset, onTop && !ownToasts ? toastHeight : 0)
      .overlay(alignment: .bottom) {
        // What lies in the toast's band (a list's last rows) fades under the scrim rather than
        // showing through the pill or being cut off.
        ZStack {
          if scrim {
            ToastScrim(band: toastHeight + bottom + 4)
              .ignoresSafeArea(edges: .bottom)
              .transition(.opacity)
          }
        }
        .animation(Motion.arrive(reduceMotion), value: scrim)
      }
      .overlay(alignment: .bottom) {
        if onTop && !ownToasts {
          // Level with a detail page's bottom row, whose place it takes (see `HeroPage`).
          ToastOverlay { toastHeight = $0 }
            .padding(.horizontal, 4)
            .padding(.bottom, bottom)
            .ignoresSafeArea(edges: .bottom)
        }
      }
      .fullScreenCover(item: isSheet ? .constant(nil) : navigator.sheetBinding(for: id), onDismiss: { navigator.coverDidDismiss(.sheet) }) { _ in
        SheetContainer()
      }
      .onAppear { navigator.register(id, isSheet: isSheet) }
      .onDisappear { navigator.unregister(id) }
  }
}

extension View {
  /// A layer of presentations (see `PresentationLayer`).
  func presentationLayer(isSheet: Bool = false, ownToasts: Bool = false) -> some View {
    modifier(PresentationLayer(isSheet: isSheet, ownToasts: ownToasts))
  }
}
