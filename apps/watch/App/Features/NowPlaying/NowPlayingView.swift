import SwiftUI

/**
 * Now Playing as the root presents it: full screen, its own layer for the menu and toasts.
 * Two pages, one above the other as Apple's paged players are: Now Playing, and a swipe below
 * it Up next with where the music plays. Toasts rise at the top over the cover on Now Playing,
 * clear of the title and transport, and at the foot of Up next, clear of the song playing.
 */
struct NowPlayingScreen: View {
  @Environment(Navigator.self) private var navigator

  var body: some View {
    NavigationStack {
      PlayerPager()
        .modifier(DebugAlwaysOn())
    }
    .presentationLayer(toastEdge: navigator.playerPage == .upNext ? .bottom : .top)
  }
}

/// Now Playing and Up next, paged vertically; the page dots by the crown say Up next is there.
struct PlayerPager: View {
  @Environment(Navigator.self) private var navigator
  @Environment(AppModel.self) private var app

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
        ArtworkBackdrop(palette: app.playerPalette, animated: app.playingNow && navigator.playerPage == .nowPlaying)
        Color.black.opacity(navigator.playerPage == .upNext ? 0.32 : 0)
          .animation(.easeInOut(duration: 0.3), value: navigator.playerPage)
      }
      .ignoresSafeArea()
    }
  }
}

/// Up next as the player's second page: the queue over the cover's colours, with Close.
private struct UpNextPage: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator

  var body: some View {
    QueueView()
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
 * the output/menu button by the clock, the cover, the title and artist, and the transport
 * with the song's progress round the play button. Where it plays (another device), trouble,
 * waiting, the sleep timer or a lossless format sit in a chip on the cover's lower edge, so
 * the cover keeps its size and the line never changes under the wearer; the device's chip
 * opens the devices. The crown is the volume: the system's when the watch plays, the playing
 * device's when another does. After eight seconds untouched while playing (and in Always On)
 * the controls fade and the cover grows; a tap or the crown brings them back. Double Tap plays
 * and pauses; holding a skip button scrubs.
 */
struct NowPlayingView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.isLuminanceReduced) private var dimmed
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @State private var output = AudioOutput.shared
  @State private var idle = false
  /// Bumped on every touch; restarts the idle countdown.
  @State private var touches = 0
  @State private var volumeShown = false
  @State private var volumeHide: Task<Void, Never>?
  @State private var remoteVolume = 1.0
  @State private var remoteVolumeReady = false
  @State private var scrub: Scrub?
  @State private var scrubTask: Task<Void, Never>?
  /// The title and artist lines' height: the cover takes the room they leave.
  @State private var infoHeight: CGFloat = 40
  /// The cover grows into place as the player opens.
  @State private var arrived = false
  /// The chip's height at this text size; half of it sits on the cover.
  @ScaledMetric(relativeTo: .caption2) private var chipHeight: CGFloat = 19

  /// A skip button held down: where the scrub has got to.
  struct Scrub: Equatable {
    var direction: Double
    var positionMs: Double
    var durationMs: Double
  }

  var body: some View {
    let session = app.snapshot.session
    let current = session.current
    let summary = current.flatMap { app.summary(of: $0) }
    let palette = app.playerPalette
    let resting = (idle || dimmed) && current != nil && scrub == nil
    let onPage = navigator.playerPage == .nowPlaying

    GeometryReader { outer in
      // Laid out on the whole screen, as Apple's: the cover rises between the toolbar's buttons,
      // over the transport in the bottom bar's corners and centre.
      let inset = outer.safeAreaInsets.top
      GeometryReader { proxy in
        let metrics = Metrics(size: proxy.size, inset: inset, info: infoHeight, chip: chipHeight, resting: resting)
        VStack(spacing: 0) {
          cover(summary, current: current, size: metrics.cover)
            .scaleEffect(arrived || reduceMotion ? 1 : 0.78)
            .accessibilityHidden(true)
            .padding(.top, metrics.top)
          // Straddles the cover's lower edge: two thirds over the cover, the rest reserved
          // whether or not it shows, so nothing moves when it comes and goes.
          chip(current, palette: palette, maxWidth: proxy.size.width - 20)
            .frame(height: chipHeight)
            .padding(.top, -chipHeight * Metrics.chipOverlap)
            .zIndex(1)
          info(summary, current: current, palette: palette)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { infoHeight = $0 }
            .padding(.top, metrics.gap)
          Spacer(minLength: 0)
        }
        .frame(width: proxy.size.width, height: proxy.size.height)
        .animation(Motion.spring(reduceMotion), value: resting)
      }
      .ignoresSafeArea()
    }
    // By the crown: the system's own volume control while this watch plays (it takes the crown
    // and shows itself as the volume changes), else the playing device's level.
    .overlay(alignment: .topTrailing) {
      if app.playsHere {
        if !dimmed {
          SystemVolumeControl(focused: navigator.sheet == nil && onPage)
            .frame(width: 32, height: 32)
            .opacity(volumeShown ? 1 : 0.02)
            .animation(.easeOut(duration: 0.25), value: volumeShown)
            .padding(.top, 10)
        }
      } else {
        VolumeIndicator(level: remoteVolume, color: palette.tint)
          .opacity(volumeShown ? 1 : 0)
          .animation(.easeOut(duration: 0.2), value: volumeShown)
      }
    }
    .modifier(RemoteVolume(enabled: !app.playsHere && app.remoteDevice != nil && onPage, value: $remoteVolume))
    .toolbar {
      if !resting {
        transport(current: current, playing: app.playingNow, palette: palette, small: ScreenSize.isCompact)
      }
      ToolbarItem(placement: .topBarLeading) {
        // The toolbar names this button "xmark" whatever identifier it is given; UI tests find it by its label.
        Button { navigator.closePlayer() } label: { Image(systemName: "xmark") }
          .accessibilityLabel("Close")
      }
      ToolbarItem(placement: .topBarTrailing) {
        Button { navigator.showMenu(.nowPlaying) } label: { OutputGlyph(symbol: outputSymbol) }
          .accessibilityLabel("More")
          .accessibilityValue(outputName)
          .accessibilityIdentifier("nowPlayingMore")
      }
    }
    .toolbarVisibility(resting ? .hidden : .automatic, for: .navigationBar)
    .containerBackground(for: .tabView) { Color.clear }
    .contentShape(Rectangle())
    .simultaneousGesture(TapGesture().onEnded { wake() })
    .task(id: touches) { await countDownToIdle() }
    .onChange(of: app.playingNow) { _, playing in if !playing { wake() } }
    .onChange(of: navigator.playerPage) { _, _ in wake() }
    .onChange(of: output.volume) { _, _ in if app.playsHere { showVolume() } }
    .onChange(of: remoteVolume) { _, value in
      guard remoteVolumeReady, let device = app.remoteDevice else { return }
      app.setVolume(value, of: device.id)
      showVolume()
    }
    .onChange(of: app.remoteDevice?.id, initial: true) { _, id in
      remoteVolumeReady = false
      if let id { remoteVolume = app.volume(of: id) }
      Task { remoteVolumeReady = true }
    }
    .sensoryFeedback(.selection, trigger: scrub?.direction)
    .onAppear {
      if Self.keepsVolumeShown { volumeShown = true }
      withAnimation(.spring(response: 0.5, dampingFraction: 0.78).delay(0.08)) { arrived = true }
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

  @ViewBuilder
  private func cover(_ summary: TrackSummary?, current: QueueEntry?, size: CGFloat) -> some View {
    Group {
      if let summary {
        CoverView(artwork: summary.album?.artwork, points: 140, cornerRadius: size * 0.08)
      } else {
        EmptyCoverTile(symbol: "music.note").clipShape(RoundedRectangle(cornerRadius: size * 0.08, style: .continuous))
      }
    }
    .frame(width: size, height: size)
    .shadow(color: .black.opacity(0.35), radius: 10, y: 5)
    .opacity(current?.state == .failed ? 0.6 : 1)
    .id(summary?.album?.id ?? "none")
    .transition(.opacity.combined(with: .scale(scale: 0.94)))
    .animation(Motion.arrive(reduceMotion), value: summary?.album?.id)
  }

  @ViewBuilder
  private func chip(_ current: QueueEntry?, palette: ArtworkPalette, maxWidth: CGFloat) -> some View {
    TimelineView(.periodic(from: .now, by: 1)) { _ in
      ZStack {
        if let status = status(current) {
          StatusChip(status: status, palette: palette, opens: status.tone == .device && !dimmed) {
            navigator.show(.devices)
          }
          .frame(maxWidth: maxWidth)
          .fixedSize(horizontal: false, vertical: true)
          .transition(.scale(scale: 0.85).combined(with: .opacity))
        }
      }
      .animation(Motion.arrive(reduceMotion), value: status(current))
    }
  }

  @ViewBuilder
  private func info(_ summary: TrackSummary?, current: QueueEntry?, palette: ArtworkPalette) -> some View {
    VStack(spacing: 1) {
      if let summary {
        MarqueeText(text: summary.title, explicit: summary.explicit == true)
          .font(.system(.headline, weight: .semibold))
          .foregroundStyle(.white.opacity(dimmed ? 0.8 : 1))
          .accessibilityIdentifier("nowPlayingTitle")
        if let scrub {
          HStack(spacing: 4) {
            Image(systemName: scrub.direction < 0 ? "backward.fill" : "forward.fill").imageScale(.small)
            Text("\(formatDuration(scrub.positionMs)) / \(formatDuration(scrub.durationMs))").monospacedDigit()
          }
          .font(.footnote.weight(.medium))
          .foregroundStyle(palette.tint)
        } else {
          Text(summary.artistCredit)
            .font(.footnote.weight(.medium))
            .foregroundStyle(palette.tint.opacity(dimmed ? 0.7 : 1))
            .lineLimit(1)
        }
      } else {
        Text(current == nil ? "Not Playing" : "Loading…")
          .font(.system(.headline, weight: .semibold))
          .foregroundStyle(.white)
          .accessibilityIdentifier("nowPlayingTitle")
        if current == nil {
          Text("Shuffle your Liked Songs or start a station.")
            .font(.footnote)
            .foregroundStyle(palette.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    .padding(.horizontal, 6)
  }

  /// The transport in the bottom bar's corners and centre, as Apple's; with nothing to play,
  /// ways to start something.
  @ToolbarContentBuilder
  private func transport(current: QueueEntry?, playing: Bool, palette: ArtworkPalette, small: Bool) -> some ToolbarContent {
    ToolbarItemGroup(placement: .bottomBar) {
      if current == nil {
        Button { navigator.open(.radio) } label: { Image(systemName: "dot.radiowaves.left.and.right") }
          .accessibilityLabel("Radio")
        Button {
          Task {
            guard let page = await app.fetch(.likedTracks(limit: 500)) else { return }
            if page.items.isEmpty {
              app.notice = Notice("Like a song and it will be here", symbol: "heart")
            } else {
              app.play(page.items, context: .liked, shuffle: true)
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
        skipButton(direction: -1, palette: palette, size: small ? 34 : 38)
        playButton(playing: playing, palette: palette, size: small ? 44 : 52)
        skipButton(direction: 1, palette: palette, size: small ? 34 : 38)
      }
    }
  }

  private func playButton(playing: Bool, palette: ArtworkPalette, size: CGFloat) -> some View {
    Button {
      app.togglePlay()
      wake()
    } label: {
      ZStack {
        Image(systemName: playing ? "pause.fill" : "play.fill")
          .font(.system(size: size * 0.36, weight: .bold))
          .contentTransition(.symbolEffect(.replace))
        TimelineView(.periodic(from: .now, by: 0.5)) { _ in
          ProgressRing(progress: scrub.map { $0.positionMs / max(1, $0.durationMs) } ?? app.progress(), lineWidth: 2.5, color: .white, track: .white.opacity(0.22))
            .animation(.linear(duration: 0.5), value: app.progress())
        }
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

  private func skipButton(direction: Double, palette: ArtworkPalette, size: CGFloat) -> some View {
    Button {
      if direction < 0 { app.previous() } else { app.next() }
      wake()
    } label: {
      Image(systemName: direction < 0 ? "backward.fill" : "forward.fill")
        .font(.system(size: size * 0.36, weight: .bold))
        .foregroundStyle(.white)
        .frame(width: size, height: size)
        .background(PlayerDiscStyle.fill(pressed: false), in: Circle())
    }
    .buttonStyle(HoldableButtonStyle(minimumDuration: 0.4, pressedScale: 0.9, onHold: { beginScrub(direction) }, onRelease: { endScrub() }))
    .accessibilityLabel(direction < 0 ? "Previous" : "Next")
    .accessibilityHint(direction < 0 ? "Hold to rewind" : "Hold to fast-forward")
    .accessibilityIdentifier(direction < 0 ? "previous" : "next")
  }

  // MARK: State

  private var outputSymbol: String {
    if let remote = app.remoteDevice { return deviceKindSymbol(remote.kind) }
    return output.symbol
  }

  private var outputName: String {
    if let remote = app.remoteDevice { return remote.name }
    return output.name
  }

  private var positionDescription: String {
    guard let current = app.snapshot.session.current, current.durationMs > 0 else { return "" }
    return "\(formatDuration(app.positionMs())) of \(formatDuration(current.durationMs))"
  }

  private func status(_ current: QueueEntry?) -> PlayerStatus? {
    let snapshot = app.snapshot
    guard let current else { return nil }
    if snapshot.outage != nil || current.state == .failed {
      return PlayerStatus(symbol: "exclamationmark.triangle.fill", text: "Couldn’t play this song", tone: .error)
    }
    if current.state == .preparing { return PlayerStatus(symbol: nil, text: "Getting this song…", tone: .busy) }
    if snapshot.session.stalled { return PlayerStatus(symbol: nil, text: "Still loading…", tone: .busy) }
    if let remote = app.remoteDevice {
      // A session restored at launch is not trusted about another device until the server answers.
      if !app.sessionConfirmed { return PlayerStatus(symbol: nil, text: "Connecting…", tone: .busy) }
      return PlayerStatus(symbol: deviceKindSymbol(remote.kind), text: remote.name, tone: .device, spoken: "\(app.playingNow ? "Playing" : "Paused") on \(remote.name)")
    }
    if app.isOffline && !app.playsHere { return PlayerStatus(symbol: "wifi.slash", text: "Offline", tone: .quiet) }
    if let sleep = app.sleepTimerText() {
      return PlayerStatus(symbol: "moon.zzz.fill", text: sleep, tone: .quiet, spoken: "Sleep timer, \(sleep)")
    }
    guard app.playsHere else { return nil }
    // Where this watch plays (its speaker or headphones), a tap from the devices; a lossless
    // stream's codec beside it where there is room.
    var text = output.name
    if !ScreenSize.isCompact, let delivery = snapshot.signal?.delivery, delivery.lossless,
      let codec = audioFormatLabel(snapshot.signal)?.split(separator: " ").first {
      text += " · \(codec)"
    }
    return PlayerStatus(symbol: output.symbol, text: text, tone: .device, spoken: "\(app.playingNow ? "Playing" : "Paused") on \(output.name)", identifier: "playerOutput")
  }

  // MARK: Idle, volume, scrubbing

  private func wake() {
    if idle { withAnimation(Motion.spring(reduceMotion)) { idle = false } }
    touches &+= 1
  }

  private func countDownToIdle() async {
    try? await Task.sleep(for: .seconds(8))
    guard !Task.isCancelled, app.playingNow, !voiceOver, navigator.sheet == nil, navigator.playerPage == .nowPlaying, scrub == nil else { return }
    withAnimation(Motion.spring(reduceMotion)) { idle = true }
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

  private func beginScrub(_ direction: Double) {
    guard let current = app.snapshot.session.current, current.durationMs > 0 else { return }
    Haptics.tap()
    let start = Date()
    scrub = Scrub(direction: direction, positionMs: app.positionMs(), durationMs: Double(current.durationMs))
    scrubTask?.cancel()
    scrubTask = Task {
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(100))
        guard !Task.isCancelled, var value = scrub else { return }
        let held = Date().timeIntervalSince(start)
        // 10×, then 25×, then 50× speed the longer it is held.
        let rate: Double = held < 1.5 ? 10 : held < 3.5 ? 25 : 50
        value.positionMs = min(value.durationMs - 1000, max(0, value.positionMs + direction * rate * 100))
        scrub = value
      }
    }
  }

  private func endScrub() {
    scrubTask?.cancel()
    if let scrub { app.seek(to: scrub.positionMs) }
    Haptics.tap()
    scrub = nil
    wake()
  }
}

extension AppModel {
  /// The colours of what plays (Now Playing and Up next); a quiet neutral with nothing.
  var playerPalette: ArtworkPalette {
    guard let current = snapshot.session.current else { return .neutral }
    return summary(of: current).map { ArtworkPalette.of($0.album?.artwork) } ?? .neutral
  }
}

/// The sizes Now Playing lays out with, from the room it has.
private struct Metrics {
  /// The whole screen.
  let size: CGSize
  /// The clock and toolbar's height.
  let inset: CGFloat
  let info: CGFloat
  /// The status chip's height.
  let chip: CGFloat
  let resting: Bool

  /// How much of the chip lies over the cover.
  static let chipOverlap: CGFloat = 0.68

  var small: Bool { size.width < 180 }
  /// The bottom bar's play button and the gap above it.
  var transport: CGFloat { small ? 44 + 6 : 52 + 8 }
  var gap: CGFloat { resting ? 6 : 2 }
  /// The cover's top: tucked up beside the toolbar's buttons, or under the clock at rest.
  var top: CGFloat { resting ? inset + 4 : max(0, inset - (small ? 8 : 10)) }

  /// The cover: nearly half the width (Apple's proportion), less when the text needs the room,
  /// larger when the controls are away. The same whether or not the chip shows.
  var cover: CGFloat {
    let chipBelow = chip * (1 - Self.chipOverlap)
    let room = size.height - info - gap - chipBelow - top - (resting ? 16 : transport)
    let widest = size.width * (resting ? 0.66 : 0.47)
    return max(36, min(widest, room))
  }
}

/// What the chip on the cover says: trouble, waiting, the device that plays, the sleep timer, or this watch's output.
struct PlayerStatus: Equatable {
  enum Tone { case error, busy, device, quiet }
  var symbol: String?
  var text: String
  var tone: Tone
  var spoken: String?
  /// `playerStatus`; `playerOutput` for this watch's own output, so tests can tell it from another device.
  var identifier = "playerStatus"
}

/// The chip on the cover's lower edge: dark, so it reads over any cover. The device's opens the devices.
private struct StatusChip: View {
  let status: PlayerStatus
  let palette: ArtworkPalette
  var opens = false
  let open: () -> Void

  var body: some View {
    if opens {
      Button(action: open) { label }
        .buttonStyle(PlainRowStyle())
        .accessibilityHint("Shows the playback devices")
    } else {
      label
    }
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
        Image(systemName: "chevron.right").font(.system(size: 8, weight: .heavy)).foregroundStyle(.white.opacity(0.55))
      }
    }
    .font(.caption2.weight(.semibold))
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .foregroundStyle(status.tone == .error ? Theme.danger : .white)
    .padding(.horizontal, ScreenSize.isCompact ? 6 : 8)
    .padding(.vertical, 3)
    .background(Capsule().fill(.black.opacity(0.62)))
    .overlay(Capsule().strokeBorder(.white.opacity(0.1), lineWidth: 0.5))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(status.spoken ?? status.text)
    .accessibilityAddTraits(opens ? .isButton : [])
    .accessibilityIdentifier(status.identifier)
  }
}

/// Now Playing's transport: soft translucent discs that take the backdrop's colour, as Apple's do,
/// without glass rims competing with the cover. Solid with Reduce Transparency.
struct PlayerDiscStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(.white)
      .background(Self.fill(pressed: configuration.isPressed), in: Circle())
      .scaleEffect(configuration.isPressed ? 0.92 : 1)
      .animation(.snappy(duration: 0.18), value: configuration.isPressed)
  }

  static func fill(pressed: Bool) -> Color { .white.opacity(pressed ? 0.26 : 0.15) }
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

  var body: some View {
    VStack(spacing: 4) {
      Image(systemName: level <= 0.001 ? "speaker.slash.fill" : "speaker.wave.2.fill")
        .font(.system(size: 10, weight: .semibold))
        .foregroundStyle(color)
      Capsule()
        .fill(.white.opacity(0.22))
        .frame(width: 4, height: 46)
        .overlay(alignment: .bottom) {
          Capsule().fill(color).frame(width: 4, height: max(4, 46 * level))
        }
    }
    .padding(.top, 2)
    .padding(.trailing, 1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Volume")
    .accessibilityValue("\(Int((level * 100).rounded())) percent")
  }
}

/// The crown turns the playing device's volume while another device plays.
private struct RemoteVolume: ViewModifier {
  let enabled: Bool
  @Binding var value: Double

  func body(content: Content) -> some View {
    if enabled {
      content
        .focusable()
        .digitalCrownRotation($value, from: 0, through: 1, by: 0.02, sensitivity: .medium, isContinuous: false, isHapticFeedbackEnabled: true)
    } else {
      content
    }
  }
}
