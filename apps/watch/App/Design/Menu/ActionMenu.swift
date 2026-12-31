import SwiftUI

// MARK: One-line API

/// The round "…" button that opens a menu: on cards, on a page's first screen.
struct MenuButton: View {
  let subject: MenuSubject
  var size: CGFloat = 30
  var tint: Color?
  @Environment(Navigator.self) private var navigator

  init(_ subject: MenuSubject, size: CGFloat = 30, tint: Color? = nil) {
    self.subject = subject
    self.size = size
    self.tint = tint
  }

  var body: some View {
    GlassCircleButton(symbol: "ellipsis", label: "More", size: size, tint: tint) { navigator.showMenu(subject) }
  }
}

extension View {
  /**
   * Gives a row or card its "…" menu: a long press opens it (the row's own tap still plays or
   * opens), as does a swipe from the trailing edge in a `List`, and VoiceOver's actions list
   * it as "More".
   */
  func actionMenu(_ subject: MenuSubject) -> some View {
    modifier(ActionMenuModifier(subject: subject))
  }
}

private struct ActionMenuModifier: ViewModifier {
  let subject: MenuSubject
  @Environment(Navigator.self) private var navigator

  func body(content: Content) -> some View {
    content
      .buttonStyle(HoldableButtonStyle(onHold: { navigator.showMenu(subject) }))
      .swipeActions(edge: .trailing) {
        Button { navigator.showMenu(subject) } label: { Label("More", systemImage: "ellipsis") }
          .tint(Theme.surface)
      }
      .accessibilityAction(named: "More") { navigator.showMenu(subject) }
  }
}

// MARK: The sheet

/**
 * The full-screen layer over Now Playing or the root: a "…" menu or a player page, over the
 * blurred colours of what it is about, with a close button. Pickers push inside it.
 */
struct SheetContainer: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(Navigator.self) private var navigator
  @Environment(AppModel.self) private var app

  var body: some View {
    @Bindable var navigator = navigator
    NavigationStack(path: $navigator.sheetPath) {
      Group {
        switch navigator.sheetRoot {
        case .menu(let subject)?: ActionMenuView(subject: subject).id(subject)
        case .page(let page)?: PlayerPageView(page: page)
        case nil: Color.clear
        }
      }
      .transition(reduceMotion ? AnyTransition.opacity : AnyTransition(.blurReplace))
      .animation(.easeInOut(duration: 0.3), value: navigator.sheetRoot)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          // The toolbar names this button "xmark" whatever identifier it is given; UI tests find it by its label.
          Button { navigator.dismissSheet() } label: { Image(systemName: "xmark") }
            .accessibilityLabel("Close")
        }
      }
      .sheetBackdrop(artwork)
      .navigationDestination(for: SheetStep.self) { step in
        SheetStepView(step: step).sheetBackdrop(artwork)
      }
    }
    .presentationLayer(isSheet: true)
  }

  /// The cover whose colours the sheet takes: the subject's, else what plays.
  private var artwork: Artwork? {
    switch navigator.sheetRoot {
    case .menu(let subject)?: subject.artwork(app) ?? app.currentArtwork
    default: app.currentArtwork
    }
  }
}

/// A pushed step of the sheet.
struct SheetStepView: View {
  let step: SheetStep

  var body: some View {
    switch step {
    case .menu(let subject): ActionMenuView(subject: subject)
    case .more(let subject): ActionMenuView(subject: subject, screen: .more)
    case .page(let page): PlayerPageView(page: page)
    case .addToPlaylist(let source): AddToPlaylistView(source: source)
    case .sleepTimer: SleepTimerView()
    case .share(let request): ShareView(request: request)
    }
  }
}

/// A player page (Playing Next, the devices, lyrics) as the sheet shows it.
struct PlayerPageView: View {
  let page: PlayerPage

  var body: some View {
    switch page {
    case .queue: QueueView()
    case .devices: DevicesView()
    case .lyrics: LyricsView()
    }
  }
}

extension View {
  /// The sheet's background: the blurred colours of `artwork`, darkened for the pills over it.
  func sheetBackdrop(_ artwork: Artwork?) -> some View {
    modifier(SheetBackdrop(artwork: artwork))
  }
}

private struct SheetBackdrop: ViewModifier {
  let artwork: Artwork?

  func body(content: Content) -> some View {
    let palette = ArtworkPalette.of(artwork)
    content
      .environment(\.sheetPalette, palette)
      .containerBackground(for: .navigation) {
        ZStack {
          ArtworkBackdrop(palette: palette)
          Color.black.opacity(0.32)
        }
        .ignoresSafeArea()
      }
  }
}

extension EnvironmentValues {
  /// The colours of the cover a sheet is drawn over: its rows' secondary text reads against them.
  @Entry var sheetPalette: ArtworkPalette?
}

extension MenuSubject {
  @MainActor func artwork(_ app: AppModel) -> Artwork? {
    switch self {
    case .nowPlaying: app.currentArtwork
    case .track(let track, _): track.album?.artwork
    case .album(let album, _): album.artwork
    case .playlist(let playlist, _): playlist.artworks.first
    case .mix(let mix, _): mix.artworks.first
    case .artist(let artist, _): artist.image
    case .liked: nil
    }
  }

  /// The header of a menu about something not on screen: what it is.
  @MainActor func header(_ app: AppModel) -> (title: String, subtitle: String?, circle: Bool, symbol: String)? {
    switch self {
    case .nowPlaying: nil
    case .track(let track, _): (track.title, track.artistCredit, false, "music.note")
    case .album(let album, _): (album.title, album.artistCredit, false, "square.stack")
    case .playlist(let playlist, _): (playlist.name, playlist.ownerName, false, "music.note.list")
    case .mix(let mix, _): (mix.name, mix.description.isEmpty ? "Mix" : mix.description, false, "sparkles")
    case .artist(let artist, _): (artist.name, "Artist", true, "music.mic")
    case .liked: ("Liked Songs", "Playlist", false, "heart.fill")
    }
  }
}

extension AppModel {
  /// The cover of what plays, if anything.
  var currentArtwork: Artwork? {
    snapshot.session.current.flatMap { summary(of: $0) }?.album?.artwork
  }
}

// MARK: The menu

/**
 * A "…" menu: tall glass pills, label left and glyph right, as Apple's player menu is. A
 * menu about something not on screen starts with what it is. Choosing an entry does it and
 * closes the sheet, opens a page in its place, or pushes a picker.
 */
struct ActionMenuView: View {
  let subject: MenuSubject
  /// The first screen, or the rare entries behind its More.
  var screen: MenuScreen = .first
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @State private var memberAlbumId: String?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let albumId = app.menuAlbumId(subject)
    let pinned = app.menuPin(for: subject, albumId: albumId, memberAlbumId: memberAlbumId)
    let builder = MenuBuilder(app: app, pinned: pinned)
    let items = builder.items(for: subject, on: screen)
    ScrollView {
      VStack(spacing: 8) {
        if screen == .more {
          ContentTitle("More")
        } else if let header = subject.header(app) {
          MenuHeader(artwork: subject.artwork(app), title: header.title, subtitle: header.subtitle, circle: header.circle, symbol: header.symbol)
            .padding(.bottom, 4)
        }
        ForEach(items) { item in
          MenuRow(item: item) { choose(item) }
            .padding(.top, item.startsGroup ? 10 : 0)
        }
      }
      .padding(.horizontal, 2)
      .padding(.bottom, 8)
    }
    .scrollIndicators(.hidden)
    .modifier(MoreTitle(shown: screen == .more))
    .accessibilityIdentifier(screen == .more ? "actionMenuMore" : "actionMenu")
    .animation(Motion.snappy(reduceMotion), value: pinned)
    .task {
      if subject.looksUpPins { await app.refreshPinBook() }
    }
    .task(id: albumId) {
      guard let albumId else { return }
      let generation = app.accountGeneration
      let member = await app.albumInLibrary(albumId)
      guard !Task.isCancelled, app.accountGeneration == generation, app.menuAlbumId(subject) == albumId else { return }
      memberAlbumId = member == true ? albumId : nil
    }
  }

  private func choose(_ item: MenuItem) {
    switch item.action {
    case .run(let work):
      // The menu goes at once, as Apple's does; what the action says (a toast) shows on the layer under it.
      Haptics.tap()
      navigator.dismissSheet()
      Task { await work() }
    case .open(let route):
      navigator.open(route)
    case .page(let page):
      // Up next is the page below Now Playing: the menu goes and the player turns to it.
      if page == .queue, navigator.isPlayerOpen { navigator.openPlayer(.queue) } else { navigator.replaceSheetRoot(.page(page)) }
    case .step(let step):
      navigator.push(step)
    }
  }
}

/// The More screen's title by the clock (the first screen has the close button there).
private struct MoreTitle: ViewModifier {
  let shown: Bool

  func body(content: Content) -> some View {
    if shown { content.pageTitle("More") } else { content }
  }
}

/// What a menu is about: a small cover and its name.
struct MenuHeader: View {
  let artwork: Artwork?
  let title: String
  var subtitle: String?
  var circle = false
  var symbol = "music.note"

  var body: some View {
    HStack(spacing: 8) {
      Group {
        if artwork == nil && symbol == "heart.fill" {
          LikedSongsTile()
        } else {
          CoverView(artwork: artwork, points: 36, cornerRadius: 6, circle: circle, symbol: symbol)
        }
      }
      .frame(width: 36, height: 36)
      VStack(alignment: .leading, spacing: 0) {
        Text(title).font(.headline).lineLimit(2)
        if let subtitle, !subtitle.isEmpty {
          Text(subtitle).font(.footnote).foregroundStyle(.white.opacity(0.75)).lineLimit(1)
        }
      }
      Spacer(minLength: 0)
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

/**
 * One pill of a menu: its label on one line (a little smaller where it is just too long), and
 * wrapping only when it must; the glyph in a narrow
 * column at the trailing edge, which VoiceOver does not read.
 */
struct MenuRow: View {
  let item: MenuItem
  let action: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.sheetPalette) private var palette

  var body: some View {
    Button(action: action) {
      Group {
        if typeSize.isAccessibilitySize {
          label(showsSymbol: !ScreenSize.isSmallOrRegular)
        } else {
          // Give a long title the glyph's space before scaling its single line.
          ViewThatFits(in: .horizontal) {
            label(showsSymbol: true)
            label(showsSymbol: false)
          }
        }
      }
      .padding(.leading, ScreenSize.isCompact ? 11 : 13)
      .padding(.trailing, ScreenSize.isCompact ? 8 : 10)
      .padding(.vertical, 4)
      .frame(minHeight: 48)
      .contentShape(RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous))
    }
    .buttonStyle(MenuPillStyle())
    .accessibilityLabel(item.spoken ?? item.title)
    .accessibilityValue(item.subtitle ?? "")
    .accessibilityIdentifier("menu-\(item.id)")
  }

  private func label(showsSymbol: Bool) -> some View {
    HStack(spacing: 4) {
      VStack(alignment: .leading, spacing: 1) {
        Text(item.title)
          .font(.body)
          .foregroundStyle(item.destructive ? Theme.danger : .white)
          .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
          .minimumScaleFactor(typeSize.isAccessibilitySize ? 1 : 0.85)
          .fixedSize(horizontal: false, vertical: true)
        if let subtitle = item.subtitle {
          Text(subtitle)
            .font(.footnote)
            .foregroundStyle(palette?.secondary ?? Theme.secondary)
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            .fixedSize(horizontal: false, vertical: true)
            // Only the title decides whether the glyph fits; a long subtitle can truncate.
            .frame(idealWidth: 0, maxWidth: .infinity, alignment: .leading)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if showsSymbol, !item.symbol.isEmpty {
        Image(systemName: item.symbol)
          .font(.system(size: 14, weight: .medium))
          .foregroundStyle(item.destructive ? Theme.danger : .white.opacity(0.9))
          .frame(width: 18)
          .accessibilityHidden(true)
      }
    }
  }
}

/// The menu's pills: the platter rows draw over a cover's colours, without glass rims.
private typealias MenuPillStyle = CoverPlatterStyle

// MARK: Pickers

/// "Add to playlist": the user's playlists, and a new one.
struct AddToPlaylistView: View {
  let source: PlaylistSource
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @State private var playlists: [PlaylistSummary]?
  @State private var loadError: APIError?
  @State private var reload = 0
  @State private var adding: String?

  var body: some View {
    ScrollView {
      LazyVStack(spacing: 8) {
        ContentTitle("Add to playlist")
        TextFieldLink(prompt: Text("Playlist name")) {
          HStack {
            Label("New playlist", systemImage: "plus")
              .frame(maxWidth: .infinity, alignment: .leading)
            if adding == "__new__" { ProgressView().controlSize(.mini) }
          }
          .padding(.horizontal, 14)
          .frame(minHeight: 48)
        } onSubmit: { name in
          guard adding == nil, !app.isOffline else { return }
          adding = "__new__"
          Task { await add { await app.createPlaylist(named: name, adding: $0) } }
        }
        .buttonStyle(MenuPillStyle())
        .disabled(adding != nil || app.isOffline)
        if let playlists {
          ForEach(playlists) { playlist in
            Button {
              guard adding == nil else { return }
              adding = playlist.id
              Task { await add { await app.addToPlaylist(playlist.id, $0) } }
            } label: {
              HStack(spacing: 8) {
                CoverView(artwork: playlist.artworks.first, points: 32, cornerRadius: 5, symbol: "music.note.list").frame(width: 32, height: 32)
                Text(playlist.name).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
                if adding == playlist.id { ProgressView().controlSize(.mini) }
              }
              .padding(.horizontal, 10)
              .frame(minHeight: 50)
            }
            .buttonStyle(MenuPillStyle())
            .disabled(adding != nil || app.isOffline)
          }
          if playlists.isEmpty {
            Text("You have no playlists yet.").font(.footnote).foregroundStyle(.secondary).padding(.top, 6)
          }
        } else if let loadError {
          EmptyStateView.loadFailed(loadError) {
            self.loadError = nil
            reload += 1
          }
        } else {
          SkeletonRows(count: 3)
        }
      }
    }
    .pageTitle("Add to playlist")
    .task(id: reload) {
      loadError = nil
      do {
        playlists = try await app.loadEditablePlaylists()
      } catch {
        guard !Task.isCancelled else { return }
        let apiError = error.asAPIError
        if apiError != .cancelled { loadError = apiError }
      }
    }
  }

  private func add(_ perform: ([TrackSummary]) async -> Bool) async {
    let tracks: [TrackSummary]
    switch source {
    case .tracks(let list): tracks = list
    case .album(let id): tracks = await app.fetch(.album(id))?.tracks ?? []
    }
    guard !tracks.isEmpty else { adding = nil; return }
    if await perform(tracks) { navigator.dismissSheet() } else { adding = nil }
  }
}

/// The sleep timer: lengths and ends, the running one checked.
struct SleepTimerView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator

  var body: some View {
    ScrollView {
      VStack(spacing: 8) {
        ContentTitle("Sleep timer")
        if app.snapshot.session.sleepTimer != nil {
          TimelineView(.periodic(from: .now, by: 1)) { _ in
            if let left = app.sleepTimerText() {
              Label(left, systemImage: "moon.zzz.fill").font(.headline).foregroundStyle(Theme.accent).monospacedDigit()
            }
          }
          MenuRow(item: MenuItem(id: "off", title: "Turn off", symbol: "moon.zzz", action: .run {})) {
            app.setSleepTimer(nil)
            app.notice = Notice("Sleep timer off", kind: .success, symbol: "moon.zzz")
            Haptics.success()
            navigator.dismissSheet()
          }
        }
        ForEach(app.sleepTimerMenu) { choice in
          let chosen = app.sleepTimerChosen == choice.id
          MenuRow(item: MenuItem(id: "sleep-\(choice.id)", title: choice.label, symbol: chosen ? "checkmark" : "", action: .run {})) {
            app.setSleepTimer(choice.request)
            app.notice = Notice("Sleep timer: \(choice.label.lowercased())", kind: .success, symbol: "moon.zzz.fill")
            Haptics.success()
            navigator.dismissSheet()
          }
        }
      }
    }
    .pageTitle("Sleep timer")
  }
}

/// Share: makes a public link, then offers the system share sheet.
struct ShareView: View {
  let request: ShareRequest
  @Environment(AppModel.self) private var app
  @State private var link: URL?
  @State private var failed = false
  @State private var attempt = 0

  var body: some View {
    ScrollView {
      VStack(spacing: 10) {
        let side: CGFloat = ScreenSize.isCompact ? 54 : 72
        CoverView(artwork: request.artwork, points: 72, cornerRadius: 10).frame(width: side, height: side)
        VStack(spacing: 1) {
          Text(request.title).font(.headline).multilineTextAlignment(.center).lineLimit(2)
          if let subtitle = request.subtitle { Text(subtitle).font(.footnote).foregroundStyle(.white.opacity(0.7)).lineLimit(1) }
        }
        if let link {
          SwiftUI.ShareLink(item: link, subject: Text(request.title), message: Text(request.subtitle.map { "\(request.title) by \($0)" } ?? request.title)) {
            Label("Share", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
          }
          .buttonStyle(.glassProminent)
          .tint(Theme.accent)
          .foregroundStyle(Theme.onAccent)
          Text("Anyone with the link can listen for a week.").font(.footnote).foregroundStyle(.white.opacity(0.6)).multilineTextAlignment(.center)
        } else if failed {
          Text("Couldn’t make a link. Try again.").font(.footnote).foregroundStyle(Theme.danger)
          Button {
            failed = false
            attempt += 1
          } label: {
            Label("Try again", systemImage: "arrow.clockwise").frame(maxWidth: .infinity)
          }
          .buttonStyle(.glass)
        } else {
          // The link is on its way: the button's shape, shimmering, where it will be.
          Capsule()
            .fill(Theme.surface)
            .frame(height: 44)
            .shimmering()
            .accessibilityLabel("Making a link")
        }
      }
      .padding(.horizontal, 4)
      .animation(.easeOut(duration: 0.25), value: link)
    }
    .pageTitle("Share")
    .task(id: attempt) {
      link = await app.shareLink(request.kind, request.id, albumId: request.albumId)
      failed = link == nil
    }
  }
}
