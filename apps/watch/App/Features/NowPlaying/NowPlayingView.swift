import SwiftUI

/**
 * Now Playing as the root presents it: full screen, its own layer for the menu and toasts.
 * Two pages, one above the other as Apple's paged players are: Now Playing, and a swipe below
 * it Up next. Each page keeps a place for toasts: Now Playing its transport's, which steps
 * aside while one shows (as Apple's "★ Favorited" does), and Up next its foot, the list ending
 * above it, so a toast never lies over a title or the cover.
 */
struct NowPlayingScreen: View {
  @State private var rest = PlayerRest()

  var body: some View {
    NavigationStack {
      PlayerPager()
        .modifier(DebugAlwaysOn())
    }
    // The clock's band is the navigation bar's, out of the page's reach even with the toolbar
    // hidden: at rest a tap there wakes the player as a tap anywhere else does.
    .overlay {
      if rest.resting {
        VStack(spacing: 0) {
          Color.clear
            .frame(height: rest.band)
            .contentShape(Rectangle())
            .onTapGesture { rest.wakes &+= 1 }
          Spacer(minLength: 0)
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
      }
    }
    .environment(rest)
    .presentationLayer(ownToasts: true)
  }
}

/// Now Playing at rest, as the screen around its pages sees it (see `NowPlayingScreen`).
@MainActor @Observable final class PlayerRest {
  var resting = false
  /// The clock's band: from the screen's top to the foot of the toolbar's row.
  var band: CGFloat = 0
  /// Bumped by a tap on the band; the player wakes.
  var wakes = 0
}

/// Now Playing and Up next, paged vertically; the page dots by the crown say Up next is there.
struct PlayerPager: View {
  @Environment(Navigator.self) private var navigator
  @Environment(AppModel.self) private var app
  @Environment(PlayerRest.self) private var rest
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    @Bindable var navigator = navigator
    TabView(selection: $navigator.playerPage) {
      NowPlayingView()
        .tag(PlayerPagerPage.nowPlaying)
      UpNextPage()
        .tag(PlayerPagerPage.upNext)
    }
    .tabViewStyle(.verticalPage)
    .sensoryFeedback(.selection, trigger: navigator.playerPage)
    // Both pages lie over the cover's colours, drawn once behind them (a page's own
    // container background does not show in a cover's stack); Up next darkens them for its rows.
    .background {
      ZStack {
        ArtworkBackdrop(palette: app.playerPalette, animated: app.playingNow && navigator.playerPage == .nowPlaying
                          && !rest.resting && navigator.sheet == nil && scenePhase == .active)
        Color.black.opacity(navigator.playerPage == .upNext ? 0.32 : 0)
          .animation(.easeInOut(duration: 0.3), value: navigator.playerPage)
      }
      .ignoresSafeArea()
    }
  }
}

/// Up next as the player's second page: the queue over the cover's colours, with Close, and
/// its toasts (Undo) at the foot, the list ending above them.
private struct UpNextPage: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var toastShows = false

  var body: some View {
    VStack(spacing: 0) {
      // The list draws past its foot (under the bezel): while a toast shows, it fades out above it.
      QueueView()
        .modifier(ToastFadeMask(active: toastShows, band: 6, fade: 30))
        .animation(Motion.arrive(reduceMotion), value: toastShows)
      ToastSlot(active: navigator.playerPage == .upNext) { toastShows = $0 > 0 }
    }
    .toolbar {
      ToolbarItem(placement: .topBarLeading) {
        Button { navigator.closePlayer() } label: { Image(systemName: "xmark") }
          .accessibilityLabel("Close")
      }
    }
    .containerBackground(for: .tabView) { Color.clear }
  }
}

/// The DEBUG `SQUIRMY_ALWAYS_ON=1`: draws Now Playing as with the wrist down, which the Simulator cannot.
private struct DebugAlwaysOn: ViewModifier {
  func body(content: Content) -> some View {
    #if DEBUG
      if TestHooks.alwaysOn {
        content.environment(\.isLuminanceReduced, true)
      } else {
        content
      }
    #else
      content
    #endif
  }
}

/**
 * Now Playing, laid out as Apple's player: the cover's colours full bleed, a close button and
 * the output/menu button by the clock, the cover with nothing over it, the title and artist,
 * and the transport with the song's progress round the play button.
 *
 * - Under the title, a chip names the other device that plays (it opens the devices), the
 *   sleep timer or being offline; trouble and waiting ("Getting this song…") take the artist's
 *   line for as long as they last. Playing on this watch shows nothing more: the output button
 *   says where.
 * - The cover takes the room the text leaves, never less than 45 % of the width (37 % beside
 *   the chip, 60 % at rest): on the smallest watches and at large text sizes the chip gives way, and the
 *   artist's line names the device for a few seconds as the player opens or wakes. The title
 *   and artist always keep two lines of their own.
 * - After eight seconds untouched while playing (and in Always On) it rests: the controls go
 *   first, then the cover grows to two thirds of the width under the clock, ringed by the
 *   song's progress in Squirmy's lavender. A tap anywhere, the crown or a new state wakes it:
 *   the cover settles back first, then the controls return, so nothing overlaps on the way.
 * - The crown is the volume: the system's when the watch plays, the playing device's when
 *   another does. Double Tap plays and pauses; holding a skip button scrubs; VoiceOver can
 *   move through the song on the cover ("Position", adjustable).
 */
struct NowPlayingView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.isLuminanceReduced) private var dimmed
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(PlayerRest.self) private var screenRest
  @Environment(\.layoutDirection) private var layoutDirection
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.scenePhase) private var scenePhase
  @State private var output = AudioOutput.shared
  private enum RestPhase { case awake, hidingControls, growingCover, resting, waking }
  @State private var phase = RestPhase.awake
  @State private var sequence: Task<Void, Never>?
  /// Bumped on every touch; restarts the idle countdown.
  @State private var touches = 0
  @State private var volumeShown = false
  @State private var volumeHide: Task<Void, Never>?
  @State private var scrubber = PlayerScrubber()
  /// The text's line heights at this text size: the cover takes the room they leave.
  @State private var lines = PlayerLines()
  /// The clock band's height with the toolbar up, kept while it hides so nothing jumps.
  @State private var band: CGFloat = 0
  /// The cover grows into place as the player opens.
  @State private var arrived = false
  /// A toast shows in the transport's place.
  @State private var toastHeight: CGFloat = 0
  /// The remote device is named in the artist's place (where the chip has no room).
  @State private var namesDevice = false
  @State private var namesDeviceTask: Task<Void, Never>?

  /// Now Playing's text stops growing here: past it the cover would shrink to a stamp (sooner
  /// on 40 and 41 mm, where the title and artist keep two lines of their own).
  static var largestText: DynamicTypeSize { ScreenSize.isCompact ? .accessibility1 : .accessibility2 }

  var body: some View {
    let session = app.snapshot.session
    let current = session.current
    let summary = current.flatMap { app.summary(of: $0) }
    let palette = app.playerPalette
    let resting = dimmed || phase == .growingCover || phase == .resting
    let controlsHidden = dimmed || phase != .awake
    let toastUp = toastHeight > 0
    let crownLeading = ScreenSize.crownOnLeft == (layoutDirection == .leftToRight)
    let remoteId = app.remoteDevice?.id
    let onPage = navigator.playerPage == .nowPlaying
    let lost = app.lostOutput
    let crownEnabled = remoteId != nil && !app.playsHere && app.connection == .online && lost == nil
      && onPage && navigator.sheet == nil && !dimmed && scenePhase == .active
    let eligible = current != nil && app.playingNow && !voiceOver && !dimmed && scenePhase == .active
      && onPage && navigator.sheet == nil && scrubber.entry == nil && !toastUp && lost == nil
    let chip = chipStatus(current, resting: resting)
    let trouble = troubleStatus(current, lost: lost)

    GeometryReader { outer in
      let inset = outer.safeAreaInsets.top
      GeometryReader { proxy in
        // Laid out on the whole screen, as Apple's: the cover rises between the toolbar's buttons.
        let layout = PlayerLayout(
          size: proxy.size, band: band > 0 ? band : inset, lines: lines, chip: chip != nil, resting: resting,
          empty: summary == nil, accessibility: typeSize.isAccessibilitySize, toastHeight: toastHeight,
          lostChoices: lost?.reconnecting == false)
        ZStack(alignment: .bottom) {
          VStack(spacing: 0) {
            cover(summary, current: current, size: layout.cover, resting: resting)
              .padding(.top, layout.top)
            // Where the chip has no room, the device that plays is named in the artist's place
            // for a few seconds as the player opens, wakes or changes device.
            info(summary, current: current, palette: palette, trouble: trouble ?? (layout.showsChip ? nil : fallbackLine(chip)), resting: resting)
              .padding(.top, layout.gap)
            if layout.showsChip, let chip {
              chipView(chip, palette: palette, maxWidth: proxy.size.width - 24, resting: resting)
                .padding(.top, PlayerLayout.chipGap)
                .transition(.opacity.combined(with: .scale(scale: 0.9)))
            }
            Spacer(minLength: 0)
          }
          .frame(width: proxy.size.width, height: proxy.size.height)
          // The transport's place: a toast while one shows, or what to do about a lost device.
          ZStack {
            if let lost, !controlsHidden, !toastUp {
              lostActions(lost, stacked: layout.stacksChoices)
            }
            ToastSlot(active: onPage) { height in
              toastHeight = height
              // A full eight seconds from a toast's coming and going: the controls never leave
              // just as the wearer reaches back for them.
              wake()
            }
            .fixedSize(horizontal: false, vertical: true)
          }
          .frame(height: layout.transportHeight, alignment: .bottom)
          .padding(.horizontal, layout.small ? 6 : 8)
          .padding(.bottom, layout.transportMargin)
        }
        // The playing device's level, under the toolbar's button and beside the pager's dots
        // (watchOS puts its own crown bar in their place as it turns); it ends above the title.
        .overlay(alignment: crownLeading ? .topLeading : .topTrailing) {
          if !app.playsHere, let remoteId, !dimmed {
            VolumeIndicator(level: app.volume(of: remoteId), color: palette.tint, height: layout.volumeBar(below: inset))
              .opacity(volumeShown ? 1 : 0)
              .animation(.easeOut(duration: 0.2), value: volumeShown)
              .padding(.top, inset)
              .padding(crownLeading ? .leading : .trailing, 12)
          }
        }
      }
      .ignoresSafeArea()
      .onChange(of: inset, initial: true) { _, inset in
        if !controlsHidden || band == 0 { band = inset }
      }
    }
    .background { PlayerLineMeasure(lines: $lines) }
    // At rest a tap anywhere wakes it: on the page through the tap below, on the clock's band
    // through the screen around the pages. A swipe still turns to Up next (which wakes it too).
    .onChange(of: resting && onPage, initial: true) { _, value in screenRest.resting = value }
    .onChange(of: band, initial: true) { _, value in screenRest.band = value }
    .onChange(of: screenRest.wakes) { _, _ in wake() }
    // By the crown: the system's own volume control while this watch plays (it takes the crown
    // and shows itself as the volume changes).
    .overlay(alignment: crownLeading ? .topLeading : .topTrailing) {
      if app.playsHere, !dimmed {
        SystemVolumeControl(focused: navigator.sheet == nil && onPage && scenePhase == .active)
          .frame(width: 32, height: 32)
          .opacity(volumeShown ? 1 : 0.02)
          .animation(.easeOut(duration: 0.25), value: volumeShown)
          .padding(.top, 10)
      }
    }
    .modifier(RemoteVolume(enabled: crownEnabled, value: Binding(
      get: { remoteId.map { app.volume(of: $0) } ?? 1 },
      set: { value in
        guard crownEnabled, let remoteId, navigator.sheet == nil, app.remoteDevice?.id == remoteId,
              app.volume(of: remoteId) != value else { return }
        app.setVolume(value, of: remoteId)
        showVolume()
      }
    )))
    .toolbar {
      if !controlsHidden && !toastUp && lost == nil {
        transport(current: current, playing: app.playingNow, small: ScreenSize.isCompact)
      }
      ToolbarItem(placement: .topBarLeading) {
        // The toolbar names this button "xmark" whatever identifier it is given; UI tests find it by its label.
        Button { navigator.closePlayer() } label: { Image(systemName: "xmark") }
          .accessibilityLabel("Close")
      }
      ToolbarItem(placement: .topBarTrailing) {
        Button {
          wake()
          navigator.showMenu(.nowPlaying)
        } label: { OutputGlyph(symbol: outputSymbol) }
          .accessibilityLabel("More")
          .accessibilityValue(outputName)
          .accessibilityIdentifier("nowPlayingMore")
      }
    }
    .toolbarVisibility(controlsHidden ? .hidden : .automatic, for: .navigationBar)
    .containerBackground(for: .tabView) { Color.clear }
    .contentShape(Rectangle())
    .simultaneousGesture(TapGesture().onEnded { wake() })
    .task(id: IdleCountdown(eligible: eligible, touches: touches)) {
      guard eligible else { return }
      try? await Task.sleep(for: .seconds(8))
      if !Task.isCancelled { rest() }
    }
    .onChange(of: eligible) { _, canRest in if !canRest && !dimmed { wake() } }
    .onChange(of: dimmed, initial: true) { wasReduced, reduced in
      if reduced {
        sequence?.cancel()
        scrubber.freeze()
        phase = .resting
      } else if wasReduced {
        scrubber.cancel()
        wake()
      }
    }
    .onChange(of: voiceOver) { _, enabled in if enabled { wake() } }
    .onChange(of: current) { old, new in
      guard old?.id != new?.id || old?.trackId != new?.trackId else { return }
      scrubber.cancel()
      wake()
    }
    .onChange(of: output.volume) { _, _ in if app.playsHere { showVolume() } }
    .onChange(of: remoteId, initial: true) { _, _ in nameDevice() }
    .sensoryFeedback(.selection, trigger: scrubber.entry?.id)
    .onDisappear {
      sequence?.cancel()
      phase = .awake
      screenRest.resting = false
      volumeHide?.cancel()
      volumeShown = Self.keepsVolumeShown
      namesDeviceTask?.cancel()
      namesDevice = false
      scrubber.cancel()
    }
    .onAppear {
      if Self.keepsVolumeShown { volumeShown = true }
      withAnimation(Motion.spring(reduceMotion)?.delay(0.08)) { arrived = true }
    }
  }

  /// The DEBUG `SQUIRMY_SHOW_VOLUME=1`, for screenshots of the indicator.
  private static var keepsVolumeShown: Bool {
    #if DEBUG
      TestHooks.showsVolume
    #else
      false
    #endif
  }

  // MARK: Parts

  private func cover(_ summary: TrackSummary?, current: QueueEntry?, size: CGFloat, resting: Bool) -> some View {
    Group {
      if let summary {
        CoverView(artwork: summary.album?.artwork, points: 140, cornerRadius: size * 0.08)
      } else {
        EmptyCoverTile(symbol: "music.note").clipShape(RoundedRectangle(cornerRadius: size * 0.08, style: .continuous))
      }
    }
    .frame(width: size, height: size)
    .shadow(color: .black.opacity(0.35), radius: 10, y: 5)
    .opacity(current?.state == .failed ? 0.6 : dimmed ? 0.72 : 1)
    .privacySensitive()
    .id(summary?.album?.id ?? "none")
    .transition(.opacity.combined(with: .scale(scale: 0.94)))
    .animation(Motion.arrive(reduceMotion), value: summary?.album?.id)
    // At rest and in Always On the song's progress rings the cover in Squirmy's lavender.
    .background {
      if resting, phase == .resting || dimmed, let current, current.durationMs > 0 {
        RestingProgress(cornerRadius: size * 0.08, dimmed: dimmed)
          // In softly; out at once, so it never lingers at the grown size as the cover shrinks.
          .transition(.asymmetric(insertion: .opacity, removal: .identity))
      }
    }
    .overlay {
      if let current, current.durationMs > 0 {
        SeekElement(duration: Double(current.durationMs), ticking: voiceOver && app.playingNow && !dimmed)
      }
    }
    .scaleEffect(arrived || reduceMotion ? 1 : 0.78)
  }

  @ViewBuilder
  private func info(_ summary: TrackSummary?, current: QueueEntry?, palette: ArtworkPalette, trouble: PlayerStatus?, resting: Bool) -> some View {
    // Two still lines, the title and under it the artist, as Apple's; a title too long for its
    // line scrolls (once at rest), and what is happening takes the artist's line while it lasts.
    VStack(spacing: 1) {
      if let summary {
        MarqueeText(text: summary.title, explicit: summary.explicit == true, passes: resting ? 1 : nil, still: dimmed)
          .font(.system(.headline, weight: .semibold))
          .foregroundStyle(.white.opacity(dimmed ? 0.8 : 1))
          .privacySensitive()
          .accessibilityIdentifier("nowPlayingTitle")
        // The artist, the device or trouble in turn, one after the other in the same place: never
        // two texts drawn over each other, as a cross-dissolve would.
        SequentialLine(line: scrubber.entry != nil ? .scrub : trouble.map { .status($0) } ?? .artist(summary.artistCredit)) { line in
          switch line {
          case .scrub:
            ScrubReadout(scrubber: scrubber, color: palette.tint.opacity(dimmed ? 0.65 : 1))
          case .status(let trouble):
            StatusTime(status: trouble) { troubleLine($0, palette: palette) }
          case .artist(let credit):
            Text(credit)
              .font(.footnote.weight(.medium))
              .foregroundStyle(palette.tint.opacity(dimmed ? 0.7 : 1))
              .lineLimit(1)
              .privacySensitive()
              .accessibilityIdentifier("nowPlayingArtist")
          }
        }
      } else {
        Text(current == nil ? "Not playing" : "Loading…")
          .font(.system(.headline, weight: .semibold))
          .foregroundStyle(.white.opacity(dimmed ? 0.75 : 1))
          .accessibilityIdentifier("nowPlayingTitle")
        if current == nil {
          Text("Shuffle your Liked Songs or pick something from Home.")
            .font(.footnote)
            .foregroundStyle(palette.secondary.opacity(dimmed ? 0.7 : 1))
            .multilineTextAlignment(.center)
            .lineLimit(2)
            .minimumScaleFactor(0.85)
        }
      }
    }
    .dynamicTypeSize(...Self.largestText)
    .padding(.horizontal, 6)
    .animation(Motion.snappy(reduceMotion), value: trouble)
    .animation(Motion.snappy(reduceMotion), value: scrubber.entry?.id)
  }

  /// Trouble or waiting in the artist's place: a spinner or a symbol, and what is happening.
  private func troubleLine(_ status: PlayerStatus, palette: ArtworkPalette) -> some View {
    // Whole with its glyph, else without it, else its short form (the lost device's name by the
    // warning glyph), else a little
    // smaller: never cut off, and never in the title's place. VoiceOver hears the whole of it.
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 4) {
        if status.tone == .busy {
          ProgressView().controlSize(.mini).tint(palette.tint)
        } else if let symbol = status.symbol {
          Image(systemName: symbol).imageScale(.small)
        }
        Text(status.text).lineLimit(1)
      }
      Text(status.text).lineLimit(1)
      if let short = status.short {
        HStack(spacing: 4) {
          if let symbol = status.symbol { Image(systemName: symbol).imageScale(.small) }
          Text(short).lineLimit(1)
        }
        Text(short).lineLimit(1).minimumScaleFactor(0.7)
      } else {
        Text(status.text).lineLimit(1).minimumScaleFactor(0.7)
      }
    }
    .font(.footnote.weight(.medium))
    .foregroundStyle(status.tone == .error ? Theme.danger : palette.tint)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(status.spoken ?? status.text)
    .accessibilityIdentifier(status.lineIdentifier)
  }

  private func chipView(_ status: PlayerStatus, palette: ArtworkPalette, maxWidth: CGFloat, resting: Bool) -> some View {
    StatusTime(status: status) { status in
      // At rest a tap only wakes the player.
      StatusChip(status: status, palette: palette, opens: status.tone == .device && !dimmed && !resting) {
        navigator.show(.devices)
      }
      .frame(maxWidth: maxWidth)
      .fixedSize(horizontal: false, vertical: true)
    }
  }

  /// A lost device: play here, or ask it again.
  @ViewBuilder private func lostActions(_ lost: LostOutput, stacked: Bool) -> some View {
    if lost.reconnecting {
      // The server waits for it a little: the choices come if it does not return.
      ProgressView().accessibilityHidden(true)
    } else {
      lostChoices(stacked: stacked)
    }
  }

  private func lostChoices(stacked: Bool) -> some View {
    let layout = stacked ? AnyLayout(VStackLayout(spacing: 3)) : AnyLayout(HStackLayout(spacing: 6))
    return layout {
      Button {
        Task { await app.retryLostOutput() }
      } label: {
        Text("Try again").frame(maxWidth: .infinity)
      }
      .buttonStyle(LostOutputStyle(prominent: false))
      .accessibilityIdentifier("lostRetry")
      Button {
        Task { await app.playHereAfterLosingOutput() }
      } label: {
        Text("Play here").frame(maxWidth: .infinity)
      }
      .buttonStyle(LostOutputStyle(prominent: true))
      .accessibilityIdentifier("lostPlayHere")
    }
    .font(.system(.footnote, weight: .semibold))
    .dynamicTypeSize(...Self.largestText)
  }

  /// The transport in the bottom bar's corners and centre, as Apple's; with nothing to play,
  /// ways to start something.
  @ToolbarContentBuilder
  private func transport(current: QueueEntry?, playing: Bool, small: Bool) -> some ToolbarContent {
    ToolbarItemGroup(placement: .bottomBar) {
      if current == nil {
        Button { navigator.open(.home) } label: { Image(systemName: "house.fill") }
          .accessibilityLabel(HomeView.title)
        Button {
          Task {
            guard let songs = await app.fetchLikedSongs() else { return }
            if songs.isEmpty {
              app.notice = Notice("No liked songs yet", symbol: "heart")
            } else {
              app.play(songs, context: .liked, shuffle: true)
            }
          }
        } label: {
          Image(systemName: "shuffle").font(.system(size: 19, weight: .bold)).frame(width: small ? 44 : 52, height: small ? 44 : 52)
        }
        .buttonStyle(GlassCircleStyle(tint: Theme.accent, prominent: true))
        .accessibilityLabel("Shuffle Liked Songs")
        .accessibilityIdentifier("shuffleLiked")
        Button { navigator.open(.library) } label: { Image(systemName: "square.stack.fill") }
          .accessibilityLabel("Library")
      } else {
        skipButton(direction: -1, size: small ? 34 : 38)
        playButton(playing: playing, size: small ? 44 : 52)
        skipButton(direction: 1, size: small ? 34 : 38)
      }
    }
  }

  private func playButton(playing: Bool, size: CGFloat) -> some View {
    Button {
      app.togglePlay()
      wake()
    } label: {
      ZStack {
        Image(systemName: playing ? "pause.fill" : "play.fill")
          .font(.system(size: size * 0.36, weight: .bold))
          .contentTransition(.symbolEffect(.replace))
        PlayRing(scrubber: scrubber, ticking: playing && !dimmed)
          .padding(3)
      }
      .frame(width: size, height: size)
      .contentShape(Circle())
    }
    .buttonStyle(PlayerDiscStyle())
    .sensoryFeedback(.impact(weight: .light), trigger: playing)
    .handGestureShortcut(.primaryAction)
    .accessibilityLabel(playing ? "Pause" : "Play")
    .accessibilityValue(positionDescription)
    .accessibilityIdentifier("playPause")
  }

  private func skipButton(direction: Double, size: CGFloat) -> some View {
    Button {
      if direction < 0 { app.previous() } else { app.next() }
      wake()
    } label: {
      Image(systemName: direction < 0 ? "backward.fill" : "forward.fill")
        .font(.system(size: size * 0.36, weight: .bold))
        .foregroundStyle(.white)
        .frame(width: size, height: size)
        .background(PlayerDiscStyle.fill(pressed: false, solid: reduceTransparency), in: Circle())
    }
    .buttonStyle(HoldableButtonStyle(minimumDuration: 0.4, pressedScale: 0.9, onHold: {
      scrubber.begin(direction, app: app)
    }, onRelease: {
      scrubber.finish(app: app)
      wake()
    }))
    .accessibilityLabel(direction < 0 ? "Previous" : "Next")
    .accessibilityHint(direction < 0 ? "Hold to rewind" : "Hold to fast-forward")
    .accessibilityIdentifier(direction < 0 ? "previous" : "next")
  }

  // MARK: State

  /// The playing device's glyph; while one is lost, its own (not this watch's: it is not playing here).
  private var outputSymbol: String {
    if let remote = app.remoteDevice { return deviceKindSymbol(remote.kind) }
    if let lost = app.lostOutput { return deviceKindSymbol(lost.kind) }
    return output.symbol
  }

  private var outputName: String {
    if let remote = app.remoteDevice { return remote.name }
    if let lost = app.lostOutput { return lost.name }
    return output.name
  }

  private var positionDescription: String {
    guard let current = app.snapshot.session.current, current.durationMs > 0 else { return "" }
    return "\(formatDuration(app.positionMs())) of \(formatDuration(current.durationMs))"
  }

  /// What takes the artist's line while it lasts: a lost device, trouble, or waiting for the song.
  private func troubleStatus(_ current: QueueEntry?, lost: LostOutput?) -> PlayerStatus? {
    guard let current else { return nil }
    if let lost, lost.reconnecting { return PlayerStatus(symbol: "dot.radiowaves.left.and.right", text: "Reconnecting…", tone: .quiet, spoken: "Reconnecting to \(lost.name)") }
    if let lost {
      return PlayerStatus(
        symbol: "exclamationmark.triangle.fill", text: DisconnectedWording.message(lost.name), tone: .error,
        spoken: "\(DisconnectedWording.message(lost.name)). Try again, or play here.", short: DisconnectedWording.short(lost.name))
    }
    if app.snapshot.outage != nil || current.state == .failed {
      return PlayerStatus(symbol: "exclamationmark.triangle.fill", text: "Couldn’t play this song", tone: .error)
    }
    if current.state == .preparing { return PlayerStatus(symbol: nil, text: "Getting this song…", tone: .busy) }
    if app.snapshot.session.stalled { return PlayerStatus(symbol: nil, text: "Still loading…", tone: .busy) }
    return nil
  }

  /**
   * The chip under the title: another device that plays (always, as it says where the sound
   * is), the sleep timer and being offline (not at rest). Nothing when this watch plays: the
   * output button by the clock says where.
   */
  private func chipStatus(_ current: QueueEntry?, resting: Bool) -> PlayerStatus? {
    guard current != nil, app.lostOutput == nil else { return nil }
    if !app.playsHere {
      if app.isOffline {
        return resting ? nil : PlayerStatus(symbol: "wifi.slash", text: "Offline", tone: .quiet)
      }
      if !app.sessionConfirmed && app.snapshot.session.activeDeviceId != nil {
        return PlayerStatus(symbol: nil, text: "Connecting…", tone: .busy)
      }
      if let remote = app.remoteDevice {
        return PlayerStatus(symbol: deviceKindSymbol(remote.kind), text: remote.name, tone: .device, spoken: "\(app.playingNow ? "Playing" : "Paused") on \(remote.name)")
      }
    }
    guard !resting else { return nil }
    if app.snapshot.session.sleepTimer != nil {
      return PlayerStatus(symbol: "moon.zzz.fill", text: "Sleep timer", tone: .quiet, sleepTimer: true)
    }
    return nil
  }

  /// The device that plays, named in the artist's place while `namesDevice` (the chip has no room).
  private func fallbackLine(_ chip: PlayerStatus?) -> PlayerStatus? {
    guard var chip else { return nil }
    if chip.tone != .device {
      chip.lineIdentifier = "playerStatus"
      return chip
    }
    guard namesDevice, let remote = app.remoteDevice else { return nil }
    return PlayerStatus(symbol: chip.symbol, text: "On \(remote.name)", tone: .device, spoken: chip.spoken, short: remote.name, lineIdentifier: "nowPlayingDevice")
  }

  /// Names the remote device in text for a few seconds (where the chip gives way).
  private func nameDevice() {
    namesDeviceTask?.cancel()
    guard app.remoteDevice != nil else {
      namesDevice = false
      return
    }
    withAnimation(Motion.snappy(reduceMotion)) { namesDevice = true }
    namesDeviceTask = Task { @MainActor in
      try? await Task.sleep(for: .seconds(4))
      guard !Task.isCancelled else { return }
      withAnimation(Motion.snappy(reduceMotion)) { namesDevice = false }
    }
  }

  // MARK: Idle, volume, scrubbing

  /// A touch: back from rest if resting (the cover settles first, then the controls return),
  /// and eight more seconds before resting again.
  private func wake() {
    touches &+= 1
    guard phase != .awake, phase != .waking else { return }
    nameDevice()
    sequence?.cancel()
    // Only the shrinking cover's completion can bring the transport and toolbar back.
    withAnimation(Motion.spring(reduceMotion), completionCriteria: .removed) {
      phase = .waking
    } completion: {
      guard phase == .waking else { return }
      withAnimation(Motion.fade) { phase = .awake }
    }
  }

  private struct IdleCountdown: Equatable {
    let eligible: Bool
    let touches: Int
  }

  private func rest() {
    guard phase == .awake else { return }
    withAnimation(Motion.fade) { phase = .hidingControls }
    sequence = Task {
      try? await Task.sleep(for: .milliseconds(reduceMotion ? 0 : 170))
      guard !Task.isCancelled else { return }
      withAnimation(Motion.spring(reduceMotion), completionCriteria: .removed) {
        phase = .growingCover
      } completion: {
        guard phase == .growingCover else { return }
        withAnimation(Motion.fade) { phase = .resting }
      }
    }
  }

  private func showVolume() {
    wake()
    volumeShown = true
    volumeHide?.cancel()
    volumeHide = Task {
      try? await Task.sleep(for: .seconds(1.6))
      guard !Task.isCancelled, !Self.keepsVolumeShown else { return }
      volumeShown = false
    }
  }

}

/// Only the readout and the play ring observe the changing position while a skip button is held.
@MainActor @Observable private final class PlayerScrubber {
  private(set) var entry: QueueEntry?
  private(set) var positionMs = 0.0
  private(set) var durationMs = 0.0
  private(set) var direction = 1.0
  @ObservationIgnored private var task: Task<Void, Never>?

  func begin(_ direction: Double, app: AppModel) {
    guard let entry = app.snapshot.session.current, entry.durationMs > 0 else { return }
    cancel()
    Haptics.tap()
    self.entry = entry
    self.direction = direction
    durationMs = Double(entry.durationMs)
    let limit = max(0, durationMs - 1000)
    positionMs = min(limit, max(0, app.positionMs()))
    task = Task {
      let start = ContinuousClock.now
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(100))
        guard !Task.isCancelled, app.currentEntryId == entry.id, app.currentTrackId == entry.trackId else { return }
        let held = start.duration(to: .now)
        let rate: Double = held < .seconds(1.5) ? 10 : held < .seconds(3.5) ? 25 : 50
        positionMs = min(limit, max(0, positionMs + direction * rate * 100))
      }
    }
  }

  func finish(app: AppModel) {
    if let entry, entry.id == app.currentEntryId, entry.trackId == app.currentTrackId {
      app.seek(to: positionMs)
      Haptics.tap()
    }
    cancel()
  }

  func freeze() {
    task?.cancel()
    task = nil
  }

  func cancel() {
    freeze()
    entry = nil
  }
}

private struct ScrubReadout: View {
  let scrubber: PlayerScrubber
  let color: Color

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: scrubber.direction < 0 ? "backward.fill" : "forward.fill").imageScale(.small)
      Text("\(formatDuration(scrubber.positionMs)) / \(formatDuration(scrubber.durationMs))").monospacedDigit()
    }
    .font(.footnote.weight(.medium))
    .foregroundStyle(color)
    .lineLimit(1)
    .minimumScaleFactor(0.8)
  }
}

extension AppModel {
  /// The colours of what plays (Now Playing and Up next); a quiet neutral with nothing.
  var playerPalette: ArtworkPalette {
    guard let current = snapshot.session.current else { return .neutral }
    return summary(of: current).map { ArtworkPalette.of($0.album?.artwork) } ?? .neutral
  }
}

/// The heights of Now Playing's lines at this text size.
struct PlayerLines: Equatable {
  var title: CGFloat = 20
  var artist: CGFloat = 17
  var chip: CGFloat = 19
  /// The "nothing playing" text, which may take two lines.
  var empty: CGFloat = 52
}

/// Measures `PlayerLines` with hidden copies of each line, drawn as Now Playing draws them.
private struct PlayerLineMeasure: View {
  @Binding var lines: PlayerLines

  var body: some View {
    VStack(spacing: 0) {
      Text("Ag").font(.system(.headline, weight: .semibold))
        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { lines.title = $0 }
      Text("Ag").font(.footnote.weight(.medium))
        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { lines.artist = $0 }
      StatusChip(status: PlayerStatus(symbol: "tv", text: "Ag", tone: .device), palette: .neutral, open: {})
        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { lines.chip = $0 }
      VStack(spacing: 1) {
        Text("Ag").font(.system(.headline, weight: .semibold))
        Text("Ag\nAg").font(.footnote).lineLimit(2)
      }
      .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { lines.empty = $0 }
    }
    .dynamicTypeSize(...NowPlayingView.largestText)
    .fixedSize()
    .hidden()
    .accessibilityHidden(true)
  }
}

/**
 * Where everything on Now Playing goes, from the room it has. The cover takes what the text,
 * the chip and the transport leave, up to about half the width awake (two thirds at rest) and
 * never less than 45 % of it: when the room runs short the chip gives way (the artist's line
 * names the device for a while instead); the title and artist keep their two lines.
 */
struct PlayerLayout: Equatable {
  var cover: CGFloat = 0
  var top: CGFloat = 0
  var showsChip = false
  var small = false
  /// The bottom bar's height and how far it sits above the screen's foot: the transport's
  /// place, where toasts show too.
  var transportHeight: CGFloat = 0
  var transportMargin: CGFloat = 0
  let gap: CGFloat
  let stacksChoices: Bool
  static let chipGap: CGFloat = 5

  init(size: CGSize, band: CGFloat, lines: PlayerLines, chip: Bool, resting: Bool, empty: Bool,
       accessibility: Bool, toastHeight: CGFloat, lostChoices: Bool) {
    small = size.width < 180
    stacksChoices = lostChoices && (size.width < 195 || accessibility)
    let buttonsHeight = stacksChoices ? 2 * max(28, lines.artist + 6) + 3 : 0
    transportHeight = max(small ? 44 : 52, buttonsHeight, toastHeight)
    transportMargin = small ? 6 : 10
    // A resting rim is drawn outside the cover's bounds on all sides.
    let rim = resting && !empty ? RestingProgress.outerExtent : 0
    gap = 3 + rim
    top = max(rim, band - (resting ? (small ? 8 : 12) : (small ? 17 : 26)))
    let bottom = resting && toastHeight == 0 ? 12 : transportHeight + transportMargin + 3
    let text = empty ? lines.empty : lines.title + 1 + lines.artist
    // A stacked toast can need most of a short display at accessibility sizes.
    // Give back the space above the cover before it can push the text into the toast.
    top = min(top, max(0, size.height - bottom - gap - text))
    let room = size.height - top - bottom - gap - text
    let chipRoom = lines.chip + Self.chipGap
    let minimumWithChip: CGFloat = resting ? (accessibility ? 0.55 : 0.6) : (accessibility ? 0.38 : 0.37)
    showsChip = chip && room - chipRoom >= size.width * minimumWithChip
    let widest = size.width * (resting ? 0.68 : 0.5)
    cover = max(0, min(widest, room - (showsChip ? chipRoom : 0)))
  }

  /// The height of the crown's volume bar when its indicator starts at `start`: down to the title at most.
  func volumeBar(below start: CGFloat) -> CGFloat {
    min(46, max(16, top + cover + gap - start - VolumeIndicator.barTop))
  }
}

/// What Now Playing's line under the title says: the scrub's position, trouble or the device, or the artist.
private enum PlayerLine: Equatable {
  case scrub
  case status(PlayerStatus)
  case artist(String)

  /// A change of key fades the line out and in; within one (the scrub moving on) it updates in place.
  var key: String {
    switch self {
    case .scrub: "scrub"
    case .status(let status): "\(status.tone) \(status.text)"
    case .artist(let credit): "artist \(credit)"
    }
  }
}

/**
 * A line that gives way to another in the same place: the old text fades out, then the new one
 * is put in with no animation (so the text itself never cross-dissolves) and fades in. Only one
 * text is ever drawn. A change while it fades takes the latest line when it swaps.
 */
private struct SequentialLine<Content: View>: View {
  let line: PlayerLine
  @ViewBuilder let content: (PlayerLine) -> Content
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var shown: PlayerLine?
  @State private var target: PlayerLine?
  @State private var visible = true
  @State private var swap: Task<Void, Never>?

  var body: some View {
    content(shown ?? line)
      .opacity(visible ? 1 : 0)
      .onChange(of: line, initial: true) { _, new in
        target = new
        if reduceMotion {
          swap?.cancel()
          swap = nil
          shown = new
          visible = true
          return
        }
        guard swap == nil else { return }
        guard let shown, shown.key != new.key else {
          self.shown = new
          return
        }
        startSwap()
      }
      .onDisappear {
        swap?.cancel()
        swap = nil
        visible = true
      }
  }

  private func startSwap() {
    swap = Task { @MainActor in
      while let next = target, shown?.key != next.key {
        withAnimation(.easeIn(duration: 0.12)) { visible = false }
        do { try await Task.sleep(for: .milliseconds(140)) } catch { visible = true; swap = nil; return }
        guard !Task.isCancelled else { visible = true; swap = nil; return }
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) { self.shown = target }
        // A frame on, so the new text is in place before it starts to show.
        do { try await Task.sleep(for: .milliseconds(20)) } catch { visible = true; swap = nil; return }
        guard !Task.isCancelled else { visible = true; swap = nil; return }
        withAnimation(.easeOut(duration: 0.16)) { visible = true }
      }
      swap = nil
    }
  }
}

/// What a line or the chip says: trouble, waiting, the device that plays, the sleep timer.
struct PlayerStatus: Equatable {
  enum Tone { case error, busy, device, quiet }
  var symbol: String?
  var text: String
  var tone: Tone
  var spoken: String?
  /// Fewer words where the line has no room for `text` (a lost device: its name by the warning glyph).
  var short: String?
  var sleepTimer = false
  var lineIdentifier = "playerTrouble"
}

/// Both the chip and its artist-line fallback resolve the countdown at the time they draw.
private struct StatusTime<Content: View>: View {
  let status: PlayerStatus
  @ViewBuilder let content: (PlayerStatus) -> Content
  @Environment(AppModel.self) private var app

  var body: some View {
    if status.sleepTimer {
      if countsDown {
        TimelineView(.periodic(from: .now, by: 1)) { _ in countdown }
      } else {
        countdown
      }
    } else {
      content(status)
    }
  }

  @ViewBuilder private var countdown: some View {
    if let time = app.sleepTimerText() {
      content(PlayerStatus(symbol: status.symbol, text: time, tone: status.tone, spoken: "Sleep timer, \(time)", lineIdentifier: status.lineIdentifier))
    }
  }

  private var countsDown: Bool {
    guard let client = app.session else { return false }
    let state = client.snapshot.session
    switch state.sleepTimer {
    case .time: return true
    case .track, .queue:
      guard app.playingNow, !state.stalled else { return false }
      return sleepRemainingMs(client.session, now: client.serverNow(), positionMs: client.positionMs()) != nil
    case nil: return false
    }
  }
}

/// The chip under the title: dark, so it reads over any cover. The device's opens the devices.
private struct StatusChip: View {
  let status: PlayerStatus
  let palette: ArtworkPalette
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  var opens = false
  let open: () -> Void

  var body: some View {
    // One view whether it opens or not: switching between a button and a label as the player
    // rests or wakes would cross-fade two chips at two places while the layout moves.
    Button(action: open) { label }
      .buttonStyle(PlainRowStyle())
      .disabled(!opens)
      .accessibilityHint(opens ? "Shows the playback devices" : "")
  }

  private var label: some View {
    HStack(spacing: 4) {
      if status.tone == .busy {
        ProgressView().controlSize(.mini).tint(.white)
      } else if let symbol = status.symbol {
        Image(systemName: symbol)
          .imageScale(.small)
          .foregroundStyle(status.tone == .error ? Theme.danger : status.tone == .device ? palette.tint : .white.opacity(0.85))
      }
      // A long name gives a little of its size before it loses its end.
      Text(status.text).lineLimit(1).minimumScaleFactor(0.8)
      if opens {
        Image(systemName: "chevron.forward").font(.system(size: 8, weight: .heavy)).foregroundStyle(.white.opacity(0.55))
      }
    }
    .font(.caption2.weight(.semibold))
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .foregroundStyle(status.tone == .error ? Theme.danger : .white)
    .padding(.horizontal, ScreenSize.isCompact ? 7 : 9)
    .padding(.vertical, 2)
    .background(Capsule().fill(reduceTransparency ? Color.black : .black.opacity(0.42)))
    .overlay(Capsule().strokeBorder(.white.opacity(0.1), lineWidth: 0.5))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(status.spoken ?? status.text)
    .accessibilityAddTraits(opens ? .isButton : [])
    .accessibilityIdentifier("playerStatus")
  }
}

/**
 * At rest and in Always On, the song's progress drawn round the cover in Squirmy's lavender,
 * from the top centre clockwise, over a faint track: the brand on the screen seen most.
 */
private struct RestingProgress: View {
  let cornerRadius: CGFloat
  var dimmed = false
  @Environment(AppModel.self) private var app

  nonisolated private static let lineWidth: CGFloat = 2.5
  nonisolated private static let spacing: CGFloat = 4
  nonisolated static let outerExtent = spacing + lineWidth / 2

  var body: some View {
    let session = app.snapshot.session
    let duration = Double(session.current?.durationMs ?? 0)
    let rate = app.playingNow && !session.stalled ? session.rate : 0
    Group {
      if rate > 0 && duration > 0 {
        TimelineView(.periodic(from: .now, by: 1)) { context in
          // Always On can ask for a future date when preparing a lower-cadence display.
          // Pair this tick's engine position with its actual sample time, then project to that date.
          let sampledDate = Date.now
          let positionMs = app.progress() * duration
          let elapsedMs = context.date.timeIntervalSince(sampledDate) * 1000
          let progress = min(1, max(0, (positionMs + rate * elapsedMs) / duration))
          rim(progress: progress, animate: context.cadence == .live && !dimmed)
        }
      } else {
        rim(progress: app.progress(), animate: false)
      }
    }
    .accessibilityHidden(true)
  }

  private func rim(progress: Double, animate: Bool) -> some View {
    let shape = CoverRim(cornerRadius: cornerRadius + Self.spacing)
    return ZStack {
      shape.stroke(.white.opacity(dimmed ? 0.1 : 0.16), lineWidth: Self.lineWidth)
      shape.trim(from: 0, to: progress)
        .stroke(Theme.accent.opacity(dimmed ? 0.75 : 1), style: StrokeStyle(lineWidth: Self.lineWidth, lineCap: .round))
        .animation(animate ? .linear(duration: 1) : nil, value: progress)
    }
    .padding(-Self.spacing)
  }
}

/// A rounded rectangle traced from the middle of its top edge, clockwise, so a trim fills it as a ring would.
private struct CoverRim: Shape {
  let cornerRadius: CGFloat

  func path(in rect: CGRect) -> Path {
    let r = min(cornerRadius, rect.width / 2, rect.height / 2)
    var path = Path()
    path.move(to: CGPoint(x: rect.midX, y: rect.minY))
    path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
    path.addArc(center: CGPoint(x: rect.maxX - r, y: rect.minY + r), radius: r, startAngle: .degrees(-90), endAngle: .degrees(0), clockwise: false)
    path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - r))
    path.addArc(center: CGPoint(x: rect.maxX - r, y: rect.maxY - r), radius: r, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false)
    path.addLine(to: CGPoint(x: rect.minX + r, y: rect.maxY))
    path.addArc(center: CGPoint(x: rect.minX + r, y: rect.maxY - r), radius: r, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
    path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
    path.addArc(center: CGPoint(x: rect.minX + r, y: rect.minY + r), radius: r, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
    path.closeSubpath()
    return path
  }
}

private struct PlayRing: View {
  let scrubber: PlayerScrubber
  let ticking: Bool
  @Environment(AppModel.self) private var app

  var body: some View {
    if scrubber.entry != nil {
      ring(scrubber.positionMs / max(1, scrubber.durationMs))
    } else if ticking {
      TimelineView(.periodic(from: .now, by: 0.5)) { _ in
        let progress = app.progress()
        ring(progress).animation(.linear(duration: 0.5), value: progress)
      }
    } else {
      ring(app.progress())
    }
  }

  private func ring(_ progress: Double) -> some View {
    ProgressRing(progress: progress, lineWidth: 2.5, color: .white, track: .white.opacity(0.22))
  }
}

/**
 * VoiceOver's way through the song, over the cover: "Position, 1:05 of 3:20", adjustable by
 * fifteen seconds a step. Invisible, and it takes no touches.
 */
private struct SeekElement: View {
  @Environment(AppModel.self) private var app

  let duration: Double
  let ticking: Bool

  var body: some View {
    Group {
      if ticking {
        TimelineView(.periodic(from: .now, by: 1)) { _ in element(position: app.positionMs()) }
      } else {
        element(position: app.positionMs())
      }
    }
    .allowsHitTesting(false)
  }

  private func element(position: Double) -> some View {
    Color.clear
      .accessibilityElement()
      .accessibilityLabel("Position")
      .accessibilityValue("\(formatDuration(position)) of \(formatDuration(duration))")
      .accessibilityHint("Swipe up or down to move fifteen seconds")
      .accessibilityAddTraits(ticking ? .updatesFrequently : [])
      .accessibilityAdjustableAction { direction in
        let current = app.positionMs()
        switch direction {
        case .increment: app.seek(to: min(max(0, duration - 1000), current + 15_000))
        case .decrement: app.seek(to: max(0, current - 15_000))
        @unknown default: break
        }
      }
      .accessibilityIdentifier("nowPlayingSeek")
  }
}

/// Now Playing's transport: soft translucent discs that take the backdrop's colour, as Apple's do,
/// without glass rims competing with the cover. Solid with Reduce Transparency.
struct PlayerDiscStyle: ButtonStyle {
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(.white)
      .background(Self.fill(pressed: configuration.isPressed, solid: reduceTransparency), in: Circle())
      .scaleEffect(configuration.isPressed ? 0.92 : 1)
      .animation(Motion.snappy(reduceMotion), value: configuration.isPressed)
  }

  static func fill(pressed: Bool, solid: Bool) -> Color {
    if solid { return pressed ? Color(white: 0.34) : Theme.surface }
    return .white.opacity(pressed ? 0.26 : 0.15)
  }
}

/// Play here and Try again: capsules in the transport's place.
private struct LostOutputStyle: ButtonStyle {
  let prominent: Bool
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .lineLimit(1)
      .minimumScaleFactor(0.8)
      .foregroundStyle(prominent ? Theme.onAccent : .white)
      .padding(.horizontal, 8)
      .frame(maxHeight: .infinity)
      .background(prominent ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(PlayerDiscStyle.fill(pressed: configuration.isPressed, solid: reduceTransparency)), in: Capsule())
      .scaleEffect(configuration.isPressed ? 0.95 : 1)
      .animation(Motion.snappy(reduceMotion), value: configuration.isPressed)
  }
}

/// The output button's glyph: the route or device, with a small "…" badge, as Apple's.
private struct OutputGlyph: View {
  let symbol: String

  var body: some View {
    if symbol == "ellipsis" {
      Image(systemName: "ellipsis")
    } else {
      Image(systemName: symbol)
        .overlay(alignment: .bottomTrailing) {
          Image(systemName: "ellipsis.circle.fill")
            .font(.system(size: 9, weight: .bold))
            .symbolRenderingMode(.palette)
            .foregroundStyle(.black, .white)
            .offset(x: 5, y: 4)
        }
    }
  }
}

/// The crown's volume, by the crown: a speaker and a bar.
private struct VolumeIndicator: View {
  let level: Double
  let color: Color
  /// The bar's.
  let height: CGFloat
  /// From the indicator's top to its bar: the margin, the speaker and the space between.
  static let barTop: CGFloat = 2 + 12 + 4

  var body: some View {
    VStack(spacing: 4) {
      Image(systemName: level <= 0.001 ? "speaker.slash.fill" : "speaker.wave.2.fill")
        .font(.system(size: 10, weight: .semibold))
        .frame(height: 12)
        .foregroundStyle(color)
      Capsule()
        .fill(.white.opacity(0.22))
        .frame(width: 4, height: height)
        .overlay(alignment: .bottom) {
          Capsule().fill(color).frame(width: 4, height: max(4, height * level))
        }
    }
    .padding(.top, 2)
    .padding(.horizontal, 1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Volume")
    .accessibilityValue("\(Int((level * 100).rounded())) percent")
  }
}

/// The crown turns the playing device's volume while another device plays: about a full turn
/// from silent to full, as the output page's does.
private struct RemoteVolume: ViewModifier {
  let enabled: Bool
  @Binding var value: Double
  @FocusState private var focused: Bool

  func body(content: Content) -> some View {
    content
      .focusable(enabled)
      .focused($focused)
      .onChange(of: enabled, initial: true) { _, active in focused = active }
      .digitalCrownRotation($value, from: 0, through: 1, by: AppModel.remoteCrownVolumeStep, sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: true)
  }
}
