import Observation
import SwiftUI

/// A page of the player, shown full screen over Now Playing with a close button.
enum PlayerPage: String, Hashable, Sendable {
  case queue, devices, lyrics
}

/// What a sheet (the full-screen layer over Now Playing or a page) starts with.
enum SheetRoot: Hashable {
  case menu(MenuSubject)
  case page(PlayerPage)
}

/// A step pushed inside a sheet: another menu, a page, or one of a menu's pickers.
enum SheetStep: Hashable {
  case menu(MenuSubject)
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
 * navigator.openPlayer(.queue)         // Now Playing, with Playing Next over it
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
  /// The sheet's presentation; a new one presents a new sheet.
  var sheet: SheetPresentation?
  /// What the sheet shows first; changing it swaps the sheet's content in place (the menu's "Up Next").
  private(set) var sheetRoot: SheetRoot?
  /// Steps pushed inside the sheet.
  var sheetPath: [SheetStep] = []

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
      let covered = sheet != nil || isPlayerOpen
      dismissSheet()
      isPlayerOpen = false
      let push = { [weak self] in
        guard let self else { return }
        if replacing || route.isSection { self.path = [route] } else if self.path.last != route { self.path.append(route) }
      }
      if covered {
        // Pushing while a cover slides away drops the push; wait for it.
        Task { @MainActor in
          try? await Task.sleep(for: .milliseconds(380))
          push()
        }
      } else {
        push()
      }
    }
  }

  /// Back to the root.
  func popToRoot() {
    dismissSheet()
    isPlayerOpen = false
    path = []
  }

  /// Presents Now Playing, with a player page over it.
  func openPlayer(_ page: PlayerPage? = nil) {
    if isPlayerOpen {
      if let page { present(.page(page)) } else { dismissSheet() }
      return
    }
    dismissSheet()
    pendingPage = page
    isPlayerOpen = true
  }

  func closePlayer() {
    dismissSheet()
    isPlayerOpen = false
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

  /// A player page over the top layer: from Now Playing's output button, say.
  func show(_ page: PlayerPage) {
    if sheet != nil { replaceSheetRoot(.page(page)) } else { present(.page(page)) }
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
    sheet = SheetPresentation(host: host)
  }

  // MARK: Layers

  func register(_ id: UUID, isSheet: Bool) {
    hosts.removeAll { $0.id == id }
    hosts.append((id, isSheet))
    topHost = id
    if !isSheet, isPlayerOpen, let page = pendingPage, hosts.count > 1 {
      pendingPage = nil
      Task { @MainActor [weak self] in
        // After the player's own presentation settles.
        try? await Task.sleep(for: .milliseconds(450))
        self?.present(.page(page))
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
    case .home, .radio, .library, .search, .downloads, .settings: true
    default: false
    }
  }
}

/**
 * Makes a view a layer that can present the "…" menu and player pages, and show toasts: the
 * root, Now Playing and each sheet are one. Only the top layer shows a toast.
 */
struct PresentationLayer: ViewModifier {
  @Environment(Navigator.self) private var navigator
  var isSheet = false
  @State private var id = UUID()

  func body(content: Content) -> some View {
    content
      .overlay(alignment: .bottom) {
        if navigator.topHost == id { ToastOverlay() }
      }
      .fullScreenCover(item: isSheet ? .constant(nil) : navigator.sheetBinding(for: id)) { _ in
        SheetContainer()
      }
      .onAppear { navigator.register(id, isSheet: isSheet) }
      .onDisappear { navigator.unregister(id) }
  }
}

extension View {
  /// A layer of presentations (see `PresentationLayer`).
  func presentationLayer(isSheet: Bool = false) -> some View {
    modifier(PresentationLayer(isSheet: isSheet))
  }
}
