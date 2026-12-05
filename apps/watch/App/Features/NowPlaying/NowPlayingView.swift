import SwiftUI

/// Now Playing as the root presents it: full screen, its own layer for the menu and toasts.
struct NowPlayingScreen: View {
  var body: some View {
    NavigationStack {
      NowPlayingView()
        .modifier(DebugAlwaysOn())
    }
    .presentationLayer()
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
 * with the song's progress round the play button. The crown is the volume: the system's when
 * the watch plays, the playing device's when another does. After eight seconds untouched
 * while playing (and in Always On) the controls fade and the cover grows; a tap or the crown
 * brings them back. Double Tap plays and pauses; holding a skip button scrubs.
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
  /// The title, artist and status lines' height: the cover takes the room they leave.
  @State private var infoHeight: CGFloat = 40
  /// The cover grows into place as the player opens.
  @State private var arrived = false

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
    let palette = current == nil ? ArtworkPalette.neutral : summary.map { ArtworkPalette.of($0.album?.artwork) } ?? .neutral
    let resting = (idle || dimmed) && current != nil && scrub == nil

    GeometryReader { outer in
      // Laid out on the whole screen, as Apple's: the cover rises between the toolbar's buttons,
      // over the transport in the bottom bar's corners and centre.
      let inset = outer.safeAreaInsets.top
      GeometryReader { proxy in
        let metrics = Metrics(size: proxy.size, inset: inset, info: infoHeight, resting: resting)
        VStack(spacing: 0) {
          cover(summary, current: current, size: metrics.cover)
            .scaleEffect(arrived || reduceMotion ? 1 : 0.78)
            .accessibilityHidden(true)
            .padding(.top, metrics.top)
          info(summary, current: current, palette: palette, resting: resting)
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
          SystemVolumeControl(focused: navigator.sheet == nil)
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
    .modifier(RemoteVolume(enabled: !app.playsHere && app.remoteDevice != nil, value: $remoteVolume))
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
    .containerBackground(for: .navigation) {
      ArtworkBackdrop(palette: palette, animated: app.playingNow)
    }
    .contentShape(Rectangle())
    .simultaneousGesture(TapGesture().onEnded { wake() })
    .task(id: touches) { await countDownToIdle() }
    .onChange(of: app.playingNow) { _, playing in if !playing { wake() } }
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
  private func info(_ summary: TrackSummary?, current: QueueEntry?, palette: ArtworkPalette, resting: Bool) -> some View {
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
        } else if sharesArtistLine && !resting {
          // On the small watches the status takes turns with the artist rather than taking a
          // line of its own, which would cost the cover a third of its size; trouble stays put.
          TimelineView(.periodic(from: .now, by: 1)) { context in
            let status = status(current)
            let turn = Int(context.date.timeIntervalSinceReferenceDate / 4) % 2 == 1
            let showsStatus = status.map { !$0.takesTurns || turn } ?? false
            ZStack {
              artistLine(summary, palette: palette).opacity(0)
              if showsStatus, let status {
                StatusLine(status: status, palette: palette, inline: true)
                  .transition(.blurReplace)
              } else {
                artistLine(summary, palette: palette)
                  .transition(.blurReplace)
              }
            }
            .animation(reduceMotion ? Motion.fade : .easeInOut(duration: 0.45), value: showsStatus)
          }
        } else {
          artistLine(summary, palette: palette)
        }
        if !resting && !sharesArtistLine {
          TimelineView(.periodic(from: .now, by: 1)) { _ in
            StatusLine(status: status(current), palette: palette)
          }
        }
      } else {
        Text(current == nil ? "Not Playing" : "Loading…")
          .font(.system(.headline, weight: .semibold))
          .foregroundStyle(.white)
          .accessibilityIdentifier("nowPlayingTitle")
        if current == nil {
          Text("Shuffle your Liked Songs or start a station.")
            .font(.footnote)
            .foregroundStyle(Theme.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    .padding(.horizontal, 6)
  }

  private func artistLine(_ summary: TrackSummary, palette: ArtworkPalette) -> some View {
    Text(summary.artistCredit)
      .font(.footnote.weight(.medium))
      .foregroundStyle(palette.tint.opacity(dimmed ? 0.7 : 1))
      .lineLimit(1)
  }

  /// 40 and 41 mm: the status line shares the artist's (not with VoiceOver, which reads both).
  private var sharesArtistLine: Bool { ScreenSize.isCompact && !voiceOver }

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
    .buttonStyle(GlassCircleStyle(tint: palette.glass.opacity(0.35)))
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
        .glassEffect(.regular.tint(palette.glass.opacity(0.35)).interactive(), in: Circle())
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
    if app.playsHere, let delivery = snapshot.signal?.delivery, delivery.lossless, let label = audioFormatLabel(snapshot.signal) {
      return PlayerStatus(symbol: nil, text: label, tone: .format)
    }
    return nil
  }

  // MARK: Idle, volume, scrubbing

  private func wake() {
    if idle { withAnimation(Motion.spring(reduceMotion)) { idle = false } }
    touches &+= 1
  }

  private func countDownToIdle() async {
    try? await Task.sleep(for: .seconds(8))
    guard !Task.isCancelled, app.playingNow, !voiceOver, navigator.sheet == nil, scrub == nil else { return }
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

/// The sizes Now Playing lays out with, from the room it has.
private struct Metrics {
  /// The whole screen.
  let size: CGSize
  /// The clock and toolbar's height.
  let inset: CGFloat
  let info: CGFloat
  let resting: Bool

  var small: Bool { size.width < 180 }
  /// The bottom bar's play button and the gap above it.
  var transport: CGFloat { small ? 44 + 6 : 52 + 8 }
  var gap: CGFloat { resting ? 8 : 5 }
  /// The cover's top: tucked up beside the toolbar's buttons, or under the clock at rest.
  var top: CGFloat { resting ? inset + 4 : max(0, inset - (small ? 8 : 10)) }

  /// The cover: nearly half the width (Apple's proportion), less when the text needs the room,
  /// larger when the controls are away.
  var cover: CGFloat {
    let room = size.height - info - gap - top - (resting ? 16 : transport)
    let widest = size.width * (resting ? 0.66 : 0.47)
    return max(36, min(widest, room))
  }
}

/// The line under the artist: trouble, where it plays, the sleep timer, or a lossless format.
struct PlayerStatus: Equatable {
  enum Tone { case error, busy, device, quiet, format }
  var symbol: String?
  var text: String
  var tone: Tone
  var spoken: String?

  /// Where it plays, the sleep timer and the format can take turns with the artist; trouble and waiting cannot.
  var takesTurns: Bool { tone == .device || tone == .format || tone == .quiet }
}

private struct StatusLine: View {
  let status: PlayerStatus?
  let palette: ArtworkPalette
  /// In the artist's line: its size, no capsule.
  var inline = false

  var body: some View {
    Group {
      if let status {
        HStack(spacing: 4) {
          if status.tone == .busy {
            ProgressView().controlSize(.mini).tint(.white)
          } else if let symbol = status.symbol {
            Image(systemName: symbol).imageScale(.small)
          }
          Text(status.text).lineLimit(1)
        }
        .font(inline ? .footnote.weight(.medium) : .caption2.weight(.semibold))
        .foregroundStyle(inline && status.tone == .device ? palette.tint : color(status.tone))
        .padding(.horizontal, !inline && (status.tone == .device || status.tone == .format) ? 7 : 0)
        .padding(.vertical, !inline && (status.tone == .device || status.tone == .format) ? 2 : 0)
        .background {
          if inline {
            EmptyView()
          } else if status.tone == .device {
            Capsule().fill(palette.tint.opacity(0.3))
          } else if status.tone == .format {
            Capsule().fill(.white.opacity(0.14))
          }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(status.spoken ?? status.text)
        .accessibilityIdentifier("playerStatus")
        .transition(.opacity)
      }
    }
    .padding(.top, inline ? 0 : 2)
    .animation(Motion.fade, value: status)
  }

  private func color(_ tone: PlayerStatus.Tone) -> Color {
    switch tone {
    case .error: Theme.danger
    case .busy, .quiet: .white.opacity(0.75)
    case .device: .white
    case .format: .white.opacity(0.85)
    }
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
