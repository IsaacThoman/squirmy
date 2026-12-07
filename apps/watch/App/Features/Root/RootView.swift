import SwiftUI

/**
 * The app's root: a launch screen while the saved account is read, onboarding while signed
 * out, and once signed in the root stack (`RootMenu` and every `Route`), Now Playing over it,
 * and the sheet layer. It follows `app.route` (deep links, `SQUIRMY_ROUTE`, widgets).
 */
struct RootView: View {
  @Environment(AppModel.self) private var app
  @State private var navigator = Navigator()
  /// The onboarding has gone: the root's stack may be made (see `body`).
  @State private var onboardingGone = true

  var body: some View {
    Group {
      switch app.phase {
      case .launching:
        LaunchView()
      case .signedOut:
        NavigationStack { OnboardingView() }
          .presentationLayer()
          .onAppear { onboardingGone = false }
          .onDisappear { onboardingGone = true }
      case .ready:
        // Made while the onboarding's stack (a page pushed, its title inline) is still
        // leaving, the root's stack takes its title collapsed under the clock: it waits a frame.
        if onboardingGone { MainView() } else { Color.black }
      }
    }
    .environment(navigator)
    .animation(.easeInOut(duration: 0.3), value: app.phase)
  }
}

/// Signed in: the root stack, Now Playing over it, and the sheet layer.
private struct MainView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator

  var body: some View {
    @Bindable var navigator = navigator
    NavigationStack(path: $navigator.path) {
      RootMenu()
        .navigationDestination(for: Route.self) { route in
          RouteDestination(route: route).nowPlayingButton()
        }
    }
    // Any move at launch cancels Now Playing opening by itself over it (scrolling the root
    // does too, in RootMenu). A tap gesture here would take the list rows' taps.
    .onChange(of: navigator.path) { app.userInteracted() }
    .onChange(of: navigator.sheet) { app.userInteracted() }
    .onChange(of: navigator.isPlayerOpen) { app.userInteracted() }
    .fullScreenCover(isPresented: $navigator.isPlayerOpen, onDismiss: { navigator.coverDidDismiss(.player) }) {
      NowPlayingScreen()
    }
    .presentationLayer()
    .onChange(of: app.route, initial: true) { _, route in
      guard let route else { return }
      app.route = nil
      navigator.follow(route)
    }
  }
}

/// The screen for a route on the root stack. Now Playing's routes never land here: the navigator opens the player.
struct RouteDestination: View {
  let route: Route

  var body: some View {
    switch route {
    case .home: HomeView()
    case .radio: RadioView()
    case .library: LibraryView()
    case .search(let query): SearchView(initialQuery: query)
    case .downloads: DownloadsView()
    case .settings: SettingsView()
    case .likedSongs: LikedSongsView()
    case .playlists: PlaylistsView()
    case .artists: ArtistsView()
    case .albums: AlbumsView()
    case .songs: SongsView()
    case .album(let id): AlbumView(id: id)
    case .artist(let id): ArtistView(id: id)
    case .playlist(let id): PlaylistView(id: id)
    case .mix(let id): MixView(id: id)
    case .signIn: OnboardingView()
    case .browse(let route): BrowseDestination(route: route)
    case .nowPlaying, .queue, .devices, .lyrics: EmptyView()
    }
  }
}

/// While the saved account is read: the worm, for the moment it takes.
private struct LaunchView: View {
  var body: some View {
    VStack(spacing: 10) {
      WormMark(size: 54)
      ProgressView().controlSize(.small)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Squirmy is starting")
  }
}
