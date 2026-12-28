import SwiftUI

/// One player over the browser, laid out once at its full size and moved by `motion`. On the phone
/// Queue and Lyrics replace the cover, leaving the transport in place. On iPad they dock beside it.
struct JamNowPlaying: View {
  let live: JamSnapshot
  let window: CGSize
  let insets: EdgeInsets
  let motion: JamPlayerMotion
  @Binding var page: JamPlayerPage
  let browse: (JamPage?) -> Void
  let session: () -> Void

  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var heartStore: JamHeartStore
  private var source = JamListSource()
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.layoutDirection) private var layoutDirection
  private var fontScale: CGFloat { LyricBreaks.fontScale(for: UIContentSizeCategory(textSize)) }
  @State private var strip = JamStrip()
  @State private var stillStrip = JamStrip()
  @State private var preparedLyrics = false
  @State private var queueWindows = JamQueueWindow.Cache()
  @State private var hidingControls = false
  @State private var activeSliders = 0
  @State private var interaction = 0
  @State private var lyricOptions = JamLyricOptions()
  @State private var sleepClock = JamSleepClock()

  private var player: JamPlayerMenu {
    JamPlayerMenu(source: source, live: live, browse: browse, session: session)
  }

  private var track: TrackSummary? { client.currentSummary }
  private var playing: Bool { live.state.playing && !live.state.stalled }

  /// The player's fixed measurements in this window.
  private struct Frame {
    let layout: JamPlayerLayout
    let stage: JamPlayerStage
    let bottom: CGFloat
    let transport: CGFloat
    var docked: Bool { stage.docked }
    var imageSize: Int { stage.artwork > 440 ? 1200 : 600 }
  }

  private var frame: Frame {
    let width = max(0, window.width - insets.leading - insets.trailing)
    let bottom = max(0, insets.bottom - 14)
    let pad = UIDevice.current.userInterfaceIdiom == .pad
    let sizing = JamPlayerLayout(width: width, height: window.height, tablet: pad, fontScale: fontScale)
    let transport = JamTransport.height(sizing)
    let deck = max(0, window.height - insets.top - bottom - JamPlayerStage.header - transport)
    let layout = JamPlayerLayout(width: width, height: window.height, tablet: pad, fontScale: fontScale, deckHeight: deck)
    let stage = JamPlayerStage(window: window, top: insets.top, leading: insets.leading, width: width, deck: deck,
                               layout: layout, corner: !pad && insets.bottom > 0 ? 40 : 0,
                               rtl: layoutDirection == .rightToLeft)
    return Frame(layout: layout, stage: stage, bottom: bottom, transport: transport)
  }

  var body: some View {
    let frame = frame
    let stage = frame.stage
    ZStack(alignment: .topLeading) {
      // Nothing under the player may take a touch meant for it.
      Color.clear.contentShape(Rectangle()).onTapGesture {}
      Rectangle().fill(.thinMaterial).posed(motion) { $0.opacity($1.glass) }
      ZStack(alignment: .topLeading) {
        JamBackdrop(artwork: track?.album?.artwork).posed(motion) { $0.opacity($1.backdrop) }
        content(frame).posed(motion) { $0.opacity($1.playerShown) }
      }
      .frame(width: window.width, height: window.height)
      .foregroundStyle(.white)
      .tint(.white)
      .environment(\.colorScheme, .dark)
      .posed(motion) { $0.offset(y: $1.page(stage)) }
      if !motion.covers { still(stage) }
      covers(frame)
    }
    .frame(width: window.width, height: window.height, alignment: .topLeading)
    .posed(motion) { content, pose in
      let panel = pose.panel(stage)
      content.clipShape(JamPanelShape(rect: panel.frame, radius: panel.radius)).opacity(pose.panelShown)
    }
    .opacity(motion.visible ? 1 : 0)
    .allowsHitTesting(motion.touchable)
    .accessibilityElement(children: motion.expanded ? .contain : .ignore)
    .accessibilityAction(.escape, motion.close)
    .accessibilityHidden(!motion.expanded)
    .jamPrepareLyrics(entry: live.state.current, selected: page == .lyrics, shown: motion.active)
    .modifier(JamSkipWarmth(live: live, imageSize: frame.imageSize))
    .task(id: live.waitingForAudio) { await motion.watchLoading(live.waitingForAudio) }
    .onChange(of: reduceMotion, initial: true) {
      motion.reduceMotion = reduceMotion
      strip.reduceMotion = reduceMotion
    }
    .onChange(of: stage.stripWidth(paneOpen: page != .cover), initial: true) { _, width in strip.width = width }
    .onChange(of: page, initial: true) { before, now in
      if now == .lyrics { preparedLyrics = true }
      motion.show(now, docked: frame.docked, animated: before != now)
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
      if page != .queue { queueWindows = JamQueueWindow.Cache() }
    }
    .onChange(of: frame.docked) { motion.show(page, docked: frame.docked, animated: false) }
    .onChange(of: live.state.playing, initial: true) { before, now in motion.play(now, animated: before != now) }
    .onChange(of: motion.settled, initial: true) {
      // Behind the cover from now on, so that they show at once and already in place.
      if motion.settled { preparedLyrics = true }
    }
    .onChange(of: live.state.current?.id) {
      strip.songChanged()
      touched()
    }
    .onChange(of: live.state.current?.trackId) {
      lyricOptions.available = []
    }
  }

  /// The mini-player's own content rides the panel's top edge until the player has taken shape.
  private func still(_ stage: JamPlayerStage) -> some View {
    JamStillMini(live: live, motion: motion, strip: stillStrip, stage: stage)
      .allowsHitTesting(false)
      .accessibilityElement(children: .ignore)
      .accessibilityHidden(true)
  }

  /// One cover flies between the mini-player, the artwork page and the compact header. It is laid
  /// out once at full size, so nothing is decoded or measured again on the way.
  private func covers(_ frame: Frame) -> some View {
    let stage = frame.stage
    let entries = JamSkipEntries(live)
    let width = stage.stripWidth(paneOpen: page != .cover)
    return ZStack(alignment: .topLeading) {
      ForEach(entries.pages(live.state.current)) { page in
        JamFlyingCover(entry: page.entry, imageSize: frame.imageSize, side: stage.artwork)
          .posed(motion) { cover, pose in
            let place = pose.cover(stage)
            let scale = place.size / stage.artwork
            cover.overlay {
              if page.entry == nil {
                // Keep the note legible in the compact lyrics header.
                Image(systemName: "music.note").font(.system(size: 48)).foregroundStyle(.white.opacity(0.6))
                  .scaleEffect(min(1, place.size / JamPlayerStage.compactSize) / scale)
              }
            }
              .clipShape(RoundedRectangle(cornerRadius: place.radius / scale, style: .continuous))
              .scaleEffect(scale, anchor: .topLeading)
              .offset(x: place.x, y: place.y)
              .opacity(pose.onQueue ? 0 : pose.handoff(stage).opacity)
          }
          .modifier(JamStripPage(strip: strip, slot: page.slot, width: width))
      }
    }
    .frame(width: window.width, height: window.height, alignment: .topLeading)
    .posed(motion) { covers, pose in
      // A neighbouring cover must never slide over the pane beside the artwork.
      let pane = frame.docked ? (stage.pane + insets.trailing) * pose.pane * (pose.bubble == nil ? 1 : pose.follow) : 0
      covers.clipShape(JamPanelShape(rect: CGRect(x: 0, y: 0, width: window.width - pane, height: window.height), radius: 0))
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  private func content(_ frame: Frame) -> some View {
    let stage = frame.stage
    let docked = frame.docked
    let hidden = !docked && page == .lyrics && hidingControls && !voiceOver && activeSliders == 0
    return VStack(spacing: 0) {
      grabber(stage).gesture(JamPan.dismiss(motion)).posed(motion) { $0.opacity($1.grabberShown) }.zIndex(1)
      ZStack(alignment: .topLeading) {
        VStack(spacing: 0) {
          deck(frame).frame(maxWidth: .infinity).frame(height: stage.deck).zIndex(hidden ? 1 : 0)
          // A transparent native slider can still take accessibility focus.
          // Keep its space, but retire the controls and clock after the fade.
          if hidden && !motion.transportVisible {
            Color.clear.frame(height: frame.transport).allowsHitTesting(false)
          } else {
            JamTransport(live: live, layout: frame.layout, page: page, show: toggle, session: session,
                         busy: motion.loading(live),
                         tabletWidth: frame.layout.tablet && stage.width >= 540 ? max(348, shownArtwork(frame) + 48) : nil,
                         ticking: motion.active, onTouch: touched,
                         onDraggingChange: { dragging in
                           activeSliders = max(0, activeSliders + (dragging ? 1 : -1))
                         })
              .gesture(JamPan.dismiss(motion))
              .allowsHitTesting(!hidden)
              .accessibilityElement(children: hidden ? .ignore : .contain)
              .accessibilityHidden(hidden)
              .posed(motion) { $0.offset(y: -stage.lift(pane: $1.pane) * (1 - $1.detail)).opacity($1.transportOpacity) }
          }
        }
        .posed(motion) { $0.frame(width: stage.width - stage.pane * $1.pane) }
        if docked { sidePane(frame) }
      }
      .frame(width: stage.width, alignment: .topLeading)
    }
    .padding(.leading, insets.leading)
    .padding(.top, insets.top)
    .frame(width: window.width, height: window.height, alignment: .topLeading)
    .onChange(of: hidden, initial: true) { motion.showTransport(!hidden) }
  }

  private var lyricsExpanded: Bool { page == .lyrics && hidingControls && !voiceOver && activeSliders == 0 && !motion.transportVisible }

  private func shownArtwork(_ frame: Frame) -> CGFloat {
    frame.docked && page != .cover ? frame.stage.besidePane : frame.stage.artwork
  }

  private func grabber(_ stage: JamPlayerStage) -> some View {
    // The whole header takes a downward pan. Only the centered button
    // should take focus as the collapse action, even with no timer.
    // Reserve the centered collapse button's 105 pt width so the badge never overlaps it.
    let badgeMaxWidth = max(0, (stage.width - 105) / 2 - 28)
    return Color.clear.frame(height: 32).contentShape(Rectangle())
      .overlay(alignment: .top) {
        Button(action: motion.close) {
          Capsule().fill(.white.opacity(0.4)).frame(width: 32, height: 4)
            .padding(.top, 14)
            .frame(width: 105, height: 44, alignment: .top).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Collapse player")
      }
      .overlay(alignment: .topTrailing) {
        if live.state.sleepTimer != nil && motion.active && badgeMaxWidth > 0 {
          JamSleepBadge(player: player, clock: sleepClock, maxWidth: badgeMaxWidth)
            .padding(.trailing, 24)
            .padding(.top, 2)
        }
      }
  }

  @ViewBuilder private func deck(_ frame: Frame) -> some View {
    let onCover = frame.docked || page == .cover
    ZStack(alignment: .top) {
      // The queue supplies its own song controls. Leave no duplicate native
      // buttons in the accessibility tree once the crossfade finishes.
      if motion.showArtworkDetails {
        coverPage(frame)
          .allowsHitTesting(onCover)
          .accessibilityElement(children: onCover ? .contain : .ignore)
          .accessibilityHidden(!onCover)
      }
      if !frame.docked {
        ZStack(alignment: .top) {
          VStack(spacing: 0) {
            compactHeader
              .contentShape(Rectangle())
              .gesture(JamPan.dismiss(motion, enabled: page == .lyrics))
              .posed(motion) {
                let handoff = $1.handoff(frame.stage)
                $0.offset(y: handoff.shift).opacity($1.onQueue ? 0 : handoff.opacity)
              }
              .accessibilityElement(children: page == .lyrics ? .contain : .ignore)
              .accessibilityHidden(page != .lyrics)
            panel(.lyrics) { lyrics(frame) }
              .padding(.bottom, lyricsExpanded ? -(frame.transport + frame.bottom) : 0)
              .animation(lyricsExpanded && !reduceMotion ? .jamLyricReach : nil, value: lyricsExpanded)
          }
          panel(.queue) { queue(frame) }
        }
        .posed(motion) { $0.opacity($1.compactDetails) }
        .allowsHitTesting(!onCover)
        .accessibilityElement(children: onCover ? .ignore : .contain)
        .accessibilityHidden(onCover)
      }
    }
  }

  private func sidePane(_ frame: Frame) -> some View {
    let stage = frame.stage
    let open = page != .cover
    let rtl = layoutDirection == .rightToLeft
    let sign: CGFloat = rtl ? -1 : 1
    return ZStack {
      panel(.lyrics) { lyrics(frame) }
      panel(.queue) { queue(frame) }
    }
    .frame(width: max(0, stage.pane - 12))
    .padding(.bottom, 12)
    .contentShape(Rectangle())
    .gesture(JamPan(limits: JamPanLimits.closePane.mirrored(rtl), enabled: open, yieldsToRowSwipe: true) {
      motion.grabPane()
    } moved: {
      motion.dragPane($0.x * sign, width: stage.pane)
    } ended: { _, velocity, cancelled in
      if motion.releasePane(velocity: velocity.x * sign, cancelled: cancelled) { toggle(page) }
    })
    .posed(motion) { $0.offset(x: stage.width - stage.pane * $1.pane) }
    .allowsHitTesting(open)
    .accessibilityHidden(!open)
  }

  /// Keep the previous page through the crossfade and the lyrics ready for a switch back.
  @ViewBuilder private func panel(_ target: JamPlayerPage, @ViewBuilder _ content: () -> some View) -> some View {
    let shown = page == target
    // Retain the row IDs across switches but retire the native cells after
    // the fade so they cannot take focus on the cover or lyrics.
    ZStack { if shown || (target == .queue ? motion.queueVisible : preparedLyrics) { content() } }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .posed(motion) { $0.opacity(target == .queue ? $1.queueOpacity : $1.lyricsOpacity) }
      .allowsHitTesting(shown)
      .accessibilityElement(children: shown ? .contain : .ignore)
      .accessibilityHidden(!shown)
  }

  private func queue(_ frame: Frame) -> some View {
    JamQueue(live: live, paneWidth: frame.stage.pane, motion: motion, selected: page == .queue,
             windows: queueWindows, browse: browse, session: session)
  }

  @ViewBuilder private func lyrics(_ frame: Frame) -> some View {
    let selected = page == .lyrics && motion.active
    let visible = selected || (motion.active && motion.lyricsVisible)
    if let entry = live.state.current {
      let stage = frame.stage
      JamLyrics(entry: entry, running: playing, shown: selected, visible: visible, docked: frame.docked,
                options: $lyricOptions, interaction: interaction, hidingControls: $hidingControls, expanded: !frame.docked && lyricsExpanded,
                coverMiddle: frame.docked ? stage.lift(pane: 1) + stage.besidePane / 2 : nil,
                windowHeight: stage.window.height)
        .id(entry.id)
    } else if visible {
      RemoteEmpty(title: "Not Playing", symbol: "quote.bubble", message: "Choose a song to see its lyrics.") {
        Button("Search Music") {
          UISelectionFeedbackGenerator().selectionChanged()
          browse(nil)
        }
        .buttonStyle(.glass).controlSize(.large)
      }
      .frame(maxHeight: .infinity)
    }
  }

  private func coverPage(_ frame: Frame) -> some View {
    let stage = frame.stage, layout = frame.layout
    return VStack(spacing: 0) {
      // The cover itself is drawn over the page, even before the first song.
      Color.clear.posed(motion) { $0.frame(height: stage.lift(pane: $1.pane) + stage.size(pane: $1.pane)) }
      metadata(compact: false, layout: layout)
        .frame(height: layout.metadata)
        .frame(maxWidth: layout.tablet ? max(300, shownArtwork(frame)) : 440)
        .padding(.horizontal, layout.tablet ? 24 : 32)
        .padding(.top, layout.artworkGap + (layout.tablet ? 0 : max(0, stage.deck - stage.artwork - stage.room) / 2))
        .posed(motion) { $0.opacity($1.artworkDetails) }
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .contentShape(Rectangle())
    .gesture(JamPan.skip(.skipCover, strip, client, enabled: client.connected && motion.expanded && live.state.current != nil))
    .gesture(JamPan.dismiss(motion))
  }

  @ViewBuilder private var compactHeader: some View {
    if motion.showCompactDetails {
      HStack(spacing: 12) {
        // The cover itself is drawn over the page (`covers`).
        Color.clear.frame(width: 54, height: 54)
        metadata(compact: true, layout: nil)
      }
      .frame(minHeight: 54)
      .padding(.horizontal, 24)
      .padding(.top, 7).padding(.bottom, 9)
    } else {
      Color.clear.frame(height: 70)
    }
  }

  private func metadata(compact: Bool, layout: JamPlayerLayout?) -> some View {
    let lines = layout?.titleLines ?? 1
    let large = layout?.large == true
    let copy = jamTitleAndCredit(track?.title ?? (live.state.current == nil ? "Not Playing" : ""), track?.artistCredit ?? "")
    let titleScale = min(fontScale, lines == 3 ? 2 : 1.3)
    let size: CGFloat = (large ? 28 : 20) * titleScale
    let titleFont = Font.system(size: compact ? 17 * titleScale : size, weight: .semibold)
    let subtitleFont = Font.system(size: compact ? 15 * min(fontScale, 1.6) : size)
    // The main player sets an explicit line height. Share the extra leading
    // across wrapped lines and the edges of the album and artist link.
    let leading = compact ? 0 : max(0, (layout?.metadataLineHeight ?? 0) - UIFont.systemFont(ofSize: size).lineHeight)
    let status = client.confirmation ?? motion.status(live)
    let spoken = client.spokenConfirmation ?? status ?? copy.credit
    let optionsKey = JamMenuKey(
      revision: player.optionsRevision,
      connected: client.connected,
      entryState: live.state.current?.state,
      liked: track.map { heartStore.liked(.track($0)) }
    )
    return HStack(spacing: 5) {
      if live.state.current == nil && status == nil {
        // Keep VoiceOver's frame on the title aligned with loaded songs.
        Color.clear.frame(height: 44)
          .overlay(alignment: .leading) {
            Button {
              UISelectionFeedbackGenerator().selectionChanged()
              browse(nil)
            } label: {
              Text(copy.title)
                .font(titleFont).lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Not Playing, Search Music")
            .accessibilityElement(children: .contain)
          }
      } else {
        VStack(alignment: .leading, spacing: 1 + leading) {
          if !compact && lines == 1 {
            JamMarquee(text: copy.title, font: titleFont,
                        shown: motion.active && (page == .cover || (layout?.paneWidth ?? 0) > 0))
          } else {
            Text(copy.title).font(titleFont).lineLimit(lines)
          }
          Group {
            if !compact, let status, let detail = client.confirmationDetail {
              Text("\(status)\n\(Text(detail).fontWeight(.medium).foregroundStyle(.white.opacity(0.75)))")
            } else {
              Text(status ?? copy.credit)
            }
          }
            .accessibilityLabel(spoken)
            .font(status == nil ? subtitleFont : subtitleFont.weight(.semibold))
            .foregroundStyle(.white.opacity(status == nil ? 0.75 : 1))
            .lineLimit(compact ? 1 : status == nil ? (layout?.creditLines ?? 1) : 2)
        }
        .lineSpacing(leading)
        .padding(.vertical, leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .frame(minHeight: 44)
        .accessibilityHidden(track?.album != nil || track?.artists.isEmpty == false)
        .overlay {
          if let track, track.album != nil || !track.artists.isEmpty {
            JamMenuButton(icon: nil, label: "\(copy.title), \(spoken)",
                          key: JamMenuKey(revision: .links(entry: live.state.current?.id, song: track)),
                          entries: { player.links }, select: player.perform)
              .accessibilityHint("Shows the album and artist")
          }
        }
      }
      if let action = client.confirmationAction {
        Button { player.perform("status") } label: {
          Text(action)
            .font(.system(size: 15 * min(fontScale, 1.6), weight: .semibold))
            .foregroundStyle(.white)
            .lineLimit(1).fixedSize().padding(.horizontal, 8)
            .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
      }
      if compact && page == .lyrics && !lyricOptions.available.isEmpty {
        JamLyricMenu(options: $lyricOptions)
      }
      if let track {
        JamHeart(item: .track(track), size: 20)
      }
      JamMenuButton(icon: "ellipsis", label: "More options", key: optionsKey, clock: sleepClock,
                    entries: { player.options }, select: player.perform)
        .frame(width: 44, height: 44)
    }
    .buttonStyle(.plain)
  }

  private func touched() {
    interaction += 1
    hidingControls = false
  }

  private func toggle(_ next: JamPlayerPage) {
    UISelectionFeedbackGenerator().selectionChanged()
    touched()
    page = page == next ? .cover : next
  }
}

/// The part of the window the growing player covers.
private struct JamPanelShape: Shape {
  let rect: CGRect
  let radius: CGFloat

  func path(in _: CGRect) -> Path {
    Path(roundedRect: rect, cornerRadius: radius, style: .continuous)
  }
}

private struct JamFlyingCover: View {
  let entry: QueueEntry?
  let imageSize: Int
  let side: CGFloat
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var tracks: JamTrackStore

  var body: some View {
    let artwork = tracks.summary(entry)?.album?.artwork
    // The mini-player's smaller picture stands in until the large one has loaded.
    let small = artwork.flatMap {
      JamArtworkLoader.shared.memoryImage(for: JamArtworkLoader.key(origin: client.artworkAPI.invitation.origin, artworkId: $0.id, size: 160))
    }
    if entry == nil {
      Color.white.opacity(0.14).frame(width: side, height: side)
    } else {
      JamCover(artwork: artwork, size: imageSize, radius: 0, preview: small, fadeDuration: 0.16)
        .frame(width: side, height: side)
    }
  }
}

private struct JamStillMini: View {
  let live: JamSnapshot
  let motion: JamPlayerMotion
  let strip: JamStrip
  let stage: JamPlayerStage

  var body: some View {
    MiniContent(live: live, compact: motion.compact, strip: strip, motion: motion, stage: stage, session: {})
      .posed(motion) { mini, pose in
        let place = pose.bubble?.frame(in: stage) ?? .zero
        mini.frame(width: place.width, height: place.height)
          .opacity(pose.bubbleShown)
          .offset(x: place.minX, y: pose.top)
      }
  }
}

/// Load what a swipe would bring in, and the cover after it for successive swipes.
private struct JamSkipWarmth: ViewModifier {
  let live: JamSnapshot
  let imageSize: Int
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var tracks: JamTrackStore

  func body(content: Content) -> some View {
    let entries = JamSkipEntries(live)
    let requests = client.connected ? [entries.previous, entries.next, entries.ahead].compactMap { $0 } : []
    let ahead = tracks.summary(entries.ahead)?.album?.artwork
    content
      .task(id: requests.map { client.summaryRequest($0) }) {
        for entry in requests { client.request(entry) }
      }
      .task(id: ahead?.id) {
        guard let ahead else { return }
        _ = await JamArtworkLoader.shared.image(artworkId: ahead.id, size: imageSize, api: client.artworkAPI)
      }
  }
}

extension JamSnapshot {
  var waitingForAudio: String? {
    state.playing && (state.stalled || state.current?.state == .preparing) ? state.current?.id : nil
  }
}

/// The badge already ticks once a second while the player is visible.
/// Share its ticks with the open menu without invalidating the whole player.
@MainActor
private final class JamSleepClock {
  weak var menu: JamMenuButton.Button?
}

private struct JamSleepBadge: View {
  let player: JamPlayerMenu
  let clock: JamSleepClock
  let maxWidth: CGFloat
  @Environment(\.colorSchemeContrast) private var contrast
  @State private var appActive = UIApplication.shared.applicationState == .active

  /// Only run the 1 Hz timeline while the countdown is actually changing on screen.
  /// Wall-clock timers continue while paused; track/queue timers freeze while paused.
  private var ticks: Bool {
    guard appActive, let timer = player.live.state.sleepTimer else { return false }
    switch timer {
    case .time:
      return true
    case .track, .queue:
      let state = player.live.state
      guard state.playing, !state.stalled, let current = state.current,
            current.durationMs > 0, current.state != .failed else { return false }
      return timer != .queue || state.repeat != .one
    }
  }

  var body: some View {
    Group {
      if ticks {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
          badge(player.timerStatus)
        }
      } else {
        badge(player.timerStatus)
      }
    }
    .jamObserveAppActive($appActive)
  }

  @ViewBuilder private func badge(_ time: (label: String, spoken: String)?) -> some View {
    if let time {
      HStack(spacing: 5) {
        Image(systemName: "moon.zzz.fill")
        Text(time.label).fontWeight(.semibold).monospacedDigit().lineLimit(1).minimumScaleFactor(0.75)
      }
      .font(.footnote)
      .foregroundStyle(.white.opacity(contrast == .increased ? 0.88 : 0.75))
      .padding(.horizontal, 10).padding(.vertical, 4)
      .frame(minHeight: 28)
      .background(.white.opacity(0.14), in: Capsule())
      .frame(maxWidth: maxWidth, alignment: .trailing)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(time.spoken)
      .onChange(of: time.label) { clock.menu?.refresh(tick: true) }
    }
  }
}

private struct JamMenuKey: Equatable {
  let revision: JamMenuRevision
  var connected = true
  var entryState: QueueEntryState? = nil
  var liked: Bool? = nil
}

private struct JamMenuButton: UIViewRepresentable {
  let icon: String?
  let label: String
  let key: JamMenuKey
  var clock: JamSleepClock?
  let entries: () -> [MenuEntry]
  let select: (String) -> Void

  final class Button: UIButton {
    var owner: JamMenuButton?

    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                         willDisplayMenuFor configuration: UIContextMenuConfiguration,
                                         animator: UIContextMenuInteractionAnimating?) {
      super.contextMenuInteraction(interaction, willDisplayMenuFor: configuration, animator: animator)
      owner?.clock?.menu = self
    }

    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                         willEndFor configuration: UIContextMenuConfiguration,
                                         animator: UIContextMenuInteractionAnimating?) {
      super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
      if owner?.clock?.menu === self { owner?.clock?.menu = nil }
    }

    func refresh(tick: Bool = false) {
      guard let owner else { return }
      // UIKit calls this once per visible menu, including inline groups (such as
      // Sleep Timer's "Turn Off Timer" section) whose title is also empty.
      // A timer tick updates the root's subtitle only; keep open submenus intact.
      lazy var current = owner.entries()
      contextMenuInteraction?.updateVisibleMenu { menu in
        if menu.options.contains(.displayInline) { return menu }
        if menu.title.isEmpty {
          return menu.replacingChildren(ListMenus.elements(current, select: owner.select))
        }
        if tick { return menu }
        guard let rows = current.first(where: { $0.inline != true && $0.title == menu.title })?.children else {
          return menu
        }
        return menu.replacingChildren(ListMenus.elements(rows, select: owner.select))
      }
    }
  }

  func makeUIView(context: Context) -> Button {
    let button = Button(type: .system)
    button.tintColor = .white
    if let icon {
      button.setImage(UIImage(systemName: icon, withConfiguration: UIImage.SymbolConfiguration(pointSize: icon == "ellipsis" ? 15 : 19)), for: .normal)
    }
    button.showsMenuAsPrimaryAction = true
    button.preferredMenuElementOrder = .fixed
    // Keep resolution lazy. Replacing UIButton.menu on a long-poll update
    // sends an open speed or sleep submenu back to its root.
    let actions = UIDeferredMenuElement.uncached { [weak button] complete in
      guard let menu = button?.owner else { complete([]); return }
      complete(ListMenus.elements(menu.entries(), select: menu.select))
    }
    button.menu = UIMenu(children: [actions])
    return button
  }

  func updateUIView(_ button: Button, context: Context) {
    let changed = button.owner?.key != key
    button.owner = self
    button.accessibilityLabel = label
    if changed { button.refresh() }
  }
}

/// Use the same menu for the player, the lyrics header and the current song
/// in the queue. Only offer actions the guest can perform on the host.
@MainActor
struct JamPlayerMenu {
  let source: JamListSource
  let live: JamSnapshot
  let browse: (JamPage?) -> Void
  let session: () -> Void
  private var client: JamClient { source.client }
  private var rates: [Double] { [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] }
  private var timerChoices: [SleepTimerChoice] { sleepTimerChoices(live.state.context) }
  private var chosen: String? { sleepTimerChoiceId(live.state.sleepTimer) }

  func library(_ song: TrackSummary?, playable: Bool = true) -> [MenuEntry] {
    guard let song, client.canEditLibrary else { return [] }
    let save = source.saveEntry(.track(song))
    return playable && song.playableInJam ? [save, .playlist] : [save]
  }

  var links: [MenuEntry] { links(client.currentSummary, current: true) }
  var queueLinks: [MenuEntry] { links(client.currentSummary, current: true, queue: true) }

  var optionsRevision: JamMenuRevision {
    .options(live, song: client.currentSummary, editableLibrary: client.canEditLibrary ? client.hostLibrary : nil,
             suggestions: client.canSuggest, library: client.libraryRevision, undo: client.undoID)
  }

  func links(_ song: TrackSummary?, current: Bool = false, queue: Bool = false) -> [MenuEntry] {
    guard let song else { return [] }
    var result = [MenuEntry]()
    if !current && client.canSuggest && song.canSeedSimilar { result.append(.similar) }
    if let album = song.album {
      result.append(.action("album", "Go to Album", "square.stack", subtitle: album.title))
    }
    for artist in song.artists {
      let named = !current && song.artists.count > 1
      let label = named ? "Go to \(artist.name)" : "Go to Artist"
      result.append(.action("artist:\(artist.id)", label, "music.mic", subtitle: named ? nil : artist.name))
    }
    if !current && !song.credits.isEmpty { result.append(.action("credits", "Credits", "person.2")) }
    return result
  }

  private func entry(_ id: String, _ title: String, _ icon: String? = nil,
                     subtitle: String? = nil, checked: Bool = false, children: [MenuEntry]? = nil, label: String? = nil) -> MenuEntry {
    MenuEntry(id: id, title: title, subtitle: subtitle, icon: icon, destructive: nil, checked: checked,
              children: children, inline: nil, row: nil, compact: nil, label: label)
  }

  var timerStatus: (label: String, spoken: String)? {
    guard let timer = live.state.sleepTimer else { return nil }
    let current = Session(state: live.state, queue: live.queue ?? SessionQueue())
    let now = client.serverNow
    guard let remaining = sleepRemainingMs(current, now: now) else {
      let label = timer == .track ? "End of song" : (timerChoices.last?.label ?? "End of queue")
      return (label, "Sleep timer, \(label.lowercased())")
    }
    let seconds = Int((remaining / 1000).rounded(.up))
    let label: String
    if seconds < 3600 {
      label = formatDuration(Double(seconds) * 1000)
    } else {
      let rest = formatDuration(Double(seconds % 3600) * 1000)
      label = "\(seconds / 3600):\(String(repeating: "0", count: max(0, 5 - rest.count)))\(rest)"
    }
    let time = Duration.seconds(Double(seconds))
      .formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide))
    return (label, "Sleep timer, \(time) left")
  }

  var timer: [MenuEntry] {
    var result = timerChoices.map {
      entry("sleep:\($0.id)", $0.label.capitalized.replacingOccurrences(of: " Of ", with: " of "), checked: chosen == $0.id)
    }
    if live.state.sleepTimer != nil { result.append(.group("off", [.action("sleep:off", "Turn Off Timer", "moon.zzz")])) }
    return result
  }

  var options: [MenuEntry] {
    let song = client.currentSummary
    let currentPlayable = live.state.current?.state != .failed
    // As in playerMenu.ts, one or two actions stay labelled in the list.
    var result = library(song, playable: currentPlayable)
    if let song {
      if song.album != nil { result.append(.action("album", "Go to Album", "square.stack")) }
      result += MenuEntry.artists(song.artists)
      if !song.credits.isEmpty { result.append(.action("credits", "Credits", "person.2")) }
      result.append(.action("info", "Track Info", "info.circle"))
      if client.canSuggest && song.canSeedSimilar { result.append(.similar) }
    }
    if client.connected && currentPlayable && song?.playableInJam == true { result.append(.last) }
    let guests = live.members.count - 1
    result.append(.action("session", "Listening Together", "person.2.fill",
                          subtitle: guests > 0 ? plural(guests, "Guest") : "Waiting for Guests"))
    if client.connected {
      let speed = live.state.rate
      result.append(entry("speed", "Playback Speed", "gauge.with.dots.needle.67percent",
                          subtitle: speed == 1 ? nil : "\(speed.formatted())×",
                          children: rates.map { entry("speed:\($0)", "\($0.formatted())×", checked: speed == $0) }))
      let sleep = timerStatus
      result.append(entry("timer", "Sleep Timer", "moon.zzz",
                          subtitle: sleep?.label, children: timer, label: sleep?.spoken))
      if let id = client.undoID { result.append(.action("undo:\(id)", "Undo Queue Edit", "arrow.uturn.backward")) }
    }
    result.append(.action("search", "Search", "magnifyingglass"))
    return result
  }

  func perform(_ id: String) {
    perform(id, song: live.state.current?.id == client.live?.state.current?.id ? client.currentSummary : nil)
  }

  func perform(_ id: String, song: TrackSummary?) {
    switch id {
    case "session": session()
    case "info": client.trackSheet = .info
    case "search": browse(nil)
    case "status":
      guard client.confirmationAction != nil else { return }
      if let playlist = client.confirmationPlaylistID { browse(.playlist(playlist)) }
      else { client.undoConfirmation() }
    case _ where id.hasPrefix("undo:"):
      // A menu can outlive the queue edit for which it was opened.
      if client.connected, let undo = client.undoID, id == "undo:\(undo)" { client.send(.undo(commandId: undo)) }
    case "sleep:off":
      if client.connected { client.send(.setSleepTimer(nil)) }
    default:
      if let rate = rates.first(where: { "speed:\($0)" == id }) {
        if client.connected { client.send(.setRate(rate)) }
      } else if let choice = timerChoices.first(where: { "sleep:\($0.id)" == id }) {
        if client.connected { client.send(.setSleepTimer(choice.request)) }
      } else if let song {
        if (id == "playlist" || id == "last") && live.state.current?.state == .failed { return }
        songAction(id, song)
      }
    }
  }

  func songAction(_ id: String, _ song: TrackSummary) {
    switch id {
    case "heart", "like", "unlike": source.save(.track(song), action: id)
    case "credits": client.trackSheet = .credits(song)
    case "similar":
      if client.canSuggest && song.canSeedSimilar { browse(.similar(.track(song.id))) }
    case "playlist":
      if client.canEditLibrary, song.playableInJam { client.playlistPicker = JamPlaylistPicker(tracks: [song]) }
    case "last":
      if song.playableInJam { client.enqueueWithFeedback([.init(track: song)], placement: .last, songs: [song]) }
    case "album":
      if let album = song.album { browse(.album(album.id)) }
    default:
      if let artist = song.artists.first(where: { "artist:\($0.id)" == id }) { browse(.artist(artist.id)) }
    }
  }
}
