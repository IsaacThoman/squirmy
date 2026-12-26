import SwiftUI

/// One player above the browser. On the phone Queue and Lyrics replace the
/// cover, leaving the transport in place. On iPad they dock beside the cover.
struct JamNowPlaying: View {
  let live: JamSnapshot
  let insets: EdgeInsets
  @Binding var page: JamPlayerPage
  let collapse: () -> Void
  let browse: (JamPage?) -> Void
  let session: () -> Void

  @EnvironmentObject private var client: JamClient
  private var source = JamListSource()
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.dynamicTypeSize) private var textSize
  private var fontScale: CGFloat { LyricBreaks.fontScale(for: UIContentSizeCategory(textSize)) }
  @Namespace private var artwork
  @GestureState private var travel: CGFloat = 0
  @State private var hidingControls = false
  @State private var interaction = 0
  @State private var lyricOptions = JamLyricOptions()
  @GestureState private var paneTravel: CGFloat = 0

  private var player: JamPlayerMenu {
    JamPlayerMenu(source: source, live: live, browse: browse, session: session)
  }

  private var track: TrackSummary? { client.currentSummary }
  private var playing: Bool { live.state.playing && !live.state.stalled }

  var body: some View {
    GeometryReader { screen in
      let height = screen.size.height
      let width = screen.size.width - insets.leading - insets.trailing
      let panelHeight = max(0, height - insets.top - max(0, insets.bottom - 14))
      let pad = UIDevice.current.userInterfaceIdiom == .pad
      let sizing = JamPlayerLayout(width: width, height: height, tablet: pad, fontScale: fontScale)
      let deck = max(0, panelHeight - 32 - JamTransport.height(sizing))
      let layout = JamPlayerLayout(width: width, height: height, tablet: pad, fontScale: fontScale, deckHeight: deck)
      let docked = layout.paneWidth > 0
      let sidebar = docked && page != .cover
      let hidden = !docked && page == .lyrics && hidingControls && !voiceOver
      let pane = sidebar ? max(0, layout.paneWidth - paneTravel) : 0
      let side = layout.artworkSize(in: CGSize(width: width - pane, height: deck))
      let lift = layout.tablet ? max(0, deck - side - layout.artworkGap - layout.metadata) / 2 : 0
      VStack(spacing: 0) {
        grabber
          .simultaneousGesture(dismissGesture)
        HStack(spacing: 0) {
          VStack(spacing: 0) {
            ZStack {
              if page == .cover || docked {
                coverPage(layout)
                  .transition(.opacity)
                  .simultaneousGesture(dismissGesture)
              } else {
                details(pane: 0)
                  .transition(.opacity)
              }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if !hidden {
              JamTransport(live: live, layout: layout, page: page, show: toggle, session: session,
                           tabletWidth: layout.tablet && width >= 540 ? max(348, side + 48) : nil,
                           onTouch: touched)
                .offset(y: page == .cover || docked ? -lift : 0)
                .transition(.opacity)
                .simultaneousGesture(dismissGesture)
            }
          }
          .frame(maxWidth: .infinity)
          if sidebar {
            details(pane: layout.paneWidth, coverMiddle: lift + side / 2)
              .frame(width: layout.paneWidth - 12)
              .padding([.trailing, .bottom], 12)
              .frame(width: pane, alignment: .leading)
              .simultaneousGesture(dismissPane(width: layout.paneWidth))
              .transition(.move(edge: .trailing).combined(with: .opacity))
          }
        }
      }
      .frame(width: max(0, width), height: panelHeight)
      .padding(.leading, insets.leading)
      .padding(.trailing, insets.trailing)
      .padding(.top, insets.top)
      .padding(.bottom, max(0, insets.bottom - 14))
      .background { JamBackdrop(artwork: track?.album?.artwork) }
      .clipShape(RoundedRectangle(cornerRadius: min(38, travel * 0.38), style: .continuous))
      .scaleEffect(reduceMotion ? 1 : 1 - min(0.065, travel / max(height, 1) * 0.25), anchor: .top)
      .offset(y: reduceMotion ? 0 : travel)
      .animation(reduceMotion ? nil : .spring(response: 0.36, dampingFraction: 0.9), value: travel == 0)
      .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: hidden)
    }
    .foregroundStyle(.white)
    .tint(.white)
    .environment(\.colorScheme, .dark)
    .accessibilityAction(.escape, collapse)
    .jamPrepareLyrics(entry: live.state.current, selected: page == .lyrics)
    .onChange(of: live.state.current?.id) {
      touched()
      lyricOptions.available = []
    }
  }

  private var grabber: some View {
    ZStack {
      Button(action: collapse) {
        Capsule().fill(.white.opacity(0.4)).frame(width: 32, height: 4)
          .frame(width: 105, height: 32).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Collapse player")
      if live.state.sleepTimer != nil {
        HStack {
          Spacer()
          JamMenuButton(icon: "moon.fill", label: "Sleep Timer", entries: player.timer, select: player.perform)
            .frame(width: 44, height: 32)
        }
        .padding(.trailing, 24)
      }
    }
    .frame(maxWidth: .infinity)
    .contentShape(Rectangle())
  }

  private func coverPage(_ layout: JamPlayerLayout) -> some View {
    GeometryReader { deck in
      let side = layout.artworkSize(in: deck.size)
      let spare = max(0, deck.size.height - side - layout.artworkGap - layout.metadata)
      let imageSize = side > 440 ? 1200 : 600
      JamSkipSurface(live: live, imageSize: imageSize) { pages in
        VStack(spacing: 0) {
          if live.state.current != nil {
            let scale = playing ? 1 : JamPlayerLayout.pausedScale
            let current = albumArt(side, compact: false)
              .scaleEffect(scale)
              .frame(width: deck.size.width, height: side)
            pages.sliding(current) {
              JamCover(artwork: pages.next?.album?.artwork, size: imageSize, radius: 12)
                .frame(width: side, height: side)
                .scaleEffect(scale)
                .frame(maxWidth: .infinity)
            }
            .animation(reduceMotion ? nil : .interpolatingSpring(stiffness: 170, damping: 16), value: playing)
            .padding(.top, layout.tablet ? spare / 2 : 0)
            metadata(compact: false, layout: layout)
              .frame(height: layout.metadata)
              .frame(maxWidth: layout.tablet ? max(300, side) : 440)
              .padding(.horizontal, layout.tablet ? 24 : 32)
              .padding(.top, layout.artworkGap + (layout.tablet ? 0 : spare / 2))
          } else {
            RemoteEmpty(title: "Not Playing", symbol: "music.note",
                        message: "Choose a song to play on \(live.deviceName ?? "the host’s device").") {
              Button("Search Music") { browse(nil) }.buttonStyle(.bordered)
            }
            .frame(maxHeight: .infinity)
          }
        }
        .frame(width: deck.size.width, height: deck.size.height, alignment: .top)
      }
    }
  }

  @ViewBuilder private func details(pane: CGFloat, coverMiddle: CGFloat? = nil) -> some View {
    let docked = pane > 0
    if page == .queue {
      JamQueue(live: live, paneWidth: pane, browse: browse, session: session, showArtwork: { toggle(.queue) })
    } else if page == .lyrics, let entry = live.state.current {
      VStack(spacing: 0) {
        if !docked { compactHeader }
        JamLyrics(entry: entry, running: playing, docked: docked,
                  options: $lyricOptions, interaction: interaction, hidingControls: $hidingControls,
                  coverMiddle: coverMiddle)
          .id(entry.id)
      }
    }
  }

  @ViewBuilder private var compactHeader: some View {
    if live.state.current != nil {
      HStack(spacing: 12) {
        Button { toggle(page) } label: { albumArt(54, compact: true) }
          .buttonStyle(.plain)
          .accessibilityLabel("Show artwork")
        metadata(compact: true, layout: nil)
      }
      .frame(minHeight: 54)
      .padding(.horizontal, 24)
      .padding(.top, 7).padding(.bottom, 9)
    }
  }

  private func albumArt(_ side: CGFloat, compact: Bool) -> some View {
    JamCover(artwork: track?.album?.artwork, size: side > 440 ? 1200 : 600, radius: compact ? 9 : 12)
      .frame(width: side, height: side)
      .matchedGeometryEffect(id: "cover", in: artwork, properties: reduceMotion ? [] : .frame)
  }

  private func metadata(compact: Bool, layout: JamPlayerLayout?) -> some View {
    let lines = layout?.titleLines ?? 1
    let large = layout?.large == true
    let copy = jamTitleAndCredit(track?.title ?? "", track?.artistCredit ?? "")
    let titleScale = min(fontScale, lines == 3 ? 2 : 1.3)
    let size: CGFloat = (large ? 28 : 20) * titleScale
    let titleFont = Font.system(size: compact ? 17 * titleScale : size, weight: .semibold)
    let subtitleFont = Font.system(size: compact ? 15 * min(fontScale, 1.6) : size)
    let status = client.confirmation ?? live.playbackStatus
    return HStack(spacing: 5) {
      VStack(alignment: .leading, spacing: 1) {
        if !compact && lines == 1 {
          JamMarquee(text: copy.title, font: titleFont)
        } else {
          Text(copy.title).font(titleFont).lineLimit(lines)
        }
        Text(status ?? copy.credit)
          .font(status == nil ? subtitleFont : subtitleFont.weight(.semibold))
          .foregroundStyle(.white.opacity(status == nil ? 0.75 : 1))
          .lineLimit(compact ? 1 : status == nil ? (layout?.creditLines ?? 1) : 2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityHidden(track?.album != nil || track?.artists.isEmpty == false)
      .overlay {
        if let track, track.album != nil || !track.artists.isEmpty {
          JamMenuButton(icon: nil, label: "\(copy.title), \(status ?? copy.credit)",
                        entries: player.links, select: player.perform)
            .accessibilityHint("Shows the album and artist")
        }
      }
      if client.confirmation != nil, let undo = client.undoID {
        Button("Undo") { client.send(.undo(commandId: undo)) }
          .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
      }
      if compact && page == .lyrics && !lyricOptions.available.isEmpty {
        JamLyricMenu(options: $lyricOptions)
      }
      if let track {
        JamHeart(item: .track(track), size: 20)
      }
      JamMenuButton(icon: "ellipsis", label: "More options", entries: player.options, select: player.perform)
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
    withAnimation(reduceMotion ? .easeOut(duration: 0.16) : .easeInOut(duration: 0.36)) {
      page = page == next ? .cover : next
    }
  }

  private var dismissGesture: some Gesture {
    DragGesture(minimumDistance: 9, coordinateSpace: .global)
      .updating($travel) { drag, value, _ in
        let shift = drag.translation
        if shift.height > abs(shift.width) { value = shift.height }
      }
      .onEnded { drag in
        let y = drag.translation.height
        guard y > 8, y > abs(drag.translation.width) else { return }
        let velocity: CGFloat
        if #available(iOS 17, *) { velocity = drag.velocity.height }
        else { velocity = (drag.predictedEndTranslation.height - y) * 2 }
        if JamPlayerLayout.dismisses(distance: y, velocity: velocity) { collapse() }
      }
  }

  private func dismissPane(width: CGFloat) -> some Gesture {
    DragGesture(minimumDistance: 14, coordinateSpace: .global)
      .updating($paneTravel) { drag, value, _ in
        if !reduceMotion, drag.translation.width > abs(drag.translation.height) {
          value = min(width, max(0, drag.translation.width - 14))
        }
      }
      .onEnded { drag in
        let x = drag.translation.width
        guard x > 14, x > abs(drag.translation.height) else { return }
        let velocity: CGFloat
        if #available(iOS 17, *) { velocity = drag.velocity.width }
        else { velocity = (drag.predictedEndTranslation.width - x) * 2 }
        if x - 14 > width * 0.34 || velocity > 650 { toggle(page) }
      }
  }
}

extension JamSnapshot {
  var playbackStatus: String? {
    if deviceName == nil { return "No playback device" }
    if state.current?.state == .failed { return "Unavailable" }
    if state.current?.state == .preparing { return "Preparing song…" }
    if state.stalled { return "Buffering…" }
    return nil
  }
}

private struct JamMenuButton: UIViewRepresentable {
  let icon: String?
  let label: String
  let entries: [MenuEntry]
  let select: (String) -> Void

  final class Coordinator {
    var owner: JamMenuButton
    init(_ owner: JamMenuButton) { self.owner = owner }
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UIButton {
    let button = UIButton(type: .system)
    button.tintColor = .white
    if let icon {
      button.setImage(UIImage(systemName: icon, withConfiguration: UIImage.SymbolConfiguration(pointSize: icon == "ellipsis" ? 15 : 19)), for: .normal)
    }
    button.showsMenuAsPrimaryAction = true
    button.preferredMenuElementOrder = .fixed
    // Replacing UIButton.menu on a long-poll update sends an open speed
    // or sleep submenu back to its root. Resolve once per opening instead.
    let actions = UIDeferredMenuElement.uncached { [weak coordinator = context.coordinator] complete in
      guard let menu = coordinator?.owner else { complete([]); return }
      complete(ListMenus.elements(menu.entries, select: menu.select))
    }
    button.menu = UIMenu(children: [actions])
    return button
  }

  func updateUIView(_ button: UIButton, context: Context) {
    context.coordinator.owner = self
    button.accessibilityLabel = label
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

  func library(_ song: TrackSummary?) -> [MenuEntry] {
    guard let song, client.canEditLibrary else { return [] }
    let save = source.saveEntry(.track(song))
    return song.playableInJam ? [save, .playlist] : [save]
  }

  var links: [MenuEntry] { links(client.currentSummary) }

  func links(_ song: TrackSummary?) -> [MenuEntry] {
    guard let song else { return [] }
    var result = [MenuEntry]()
    if let album = song.album { result.append(.action("album", "Go to Album", "square.stack", subtitle: album.title)) }
    return result + MenuEntry.artists(song.artists)
  }

  private func entry(_ id: String, _ title: String, _ icon: String? = nil,
                     subtitle: String? = nil, checked: Bool = false, children: [MenuEntry]? = nil) -> MenuEntry {
    MenuEntry(id: id, title: title, subtitle: subtitle, icon: icon, destructive: nil, checked: checked,
              children: children, inline: nil, row: nil, compact: nil, label: nil)
  }

  var timer: [MenuEntry] {
    var result = timerChoices.map { entry("sleep:\($0.id)", $0.label.capitalized, checked: chosen == $0.id) }
    if live.state.sleepTimer != nil { result.append(.group("off", [.action("sleep:off", "Turn Off Timer", "moon.zzz")])) }
    return result
  }

  var options: [MenuEntry] {
    let song = client.currentSummary
    let quick = library(song)
    var result = [MenuEntry]()
    if !quick.isEmpty {
      result.append(MenuEntry(id: "quick", title: "", subtitle: nil, icon: nil, destructive: nil, checked: nil,
                              children: quick, inline: true, row: quick.count > 1, compact: true, label: nil))
    }
    if let song {
      if song.album != nil { result.append(.action("album", "Go to Album", "square.stack")) }
      result += MenuEntry.artists(song.artists)
    }
    if song?.playableInJam == true { result.append(.last) }
    result.append(.action("session", "Listening Together", "person.2.fill", subtitle: live.hostName))
    let speed = live.state.rate
    result.append(entry("speed", "Playback Speed", "gauge.with.dots.needle.67percent",
                        subtitle: speed == 1 ? nil : "\(speed.formatted())×",
                        children: rates.map { entry("speed:\($0)", "\($0.formatted())×", checked: speed == $0) }))
    result.append(entry("timer", "Sleep Timer", "moon.zzz",
                        subtitle: timerChoices.first { $0.id == chosen }?.label, children: timer))
    if client.undoID != nil { result.append(.action("undo", "Undo Queue Edit", "arrow.uturn.backward")) }
    result.append(.action("search", "Search", "magnifyingglass"))
    return result
  }

  func perform(_ id: String) {
    switch id {
    case "session": session()
    case "search": browse(nil)
    case "status", "undo":
      if let undo = client.undoID { client.send(.undo(commandId: undo)) }
    case "sleep:off": client.send(.setSleepTimer(nil))
    default:
      if let rate = rates.first(where: { "speed:\($0)" == id }) {
        client.send(.setRate(rate))
      } else if let choice = timerChoices.first(where: { "sleep:\($0.id)" == id }) {
        client.send(.setSleepTimer(choice.request))
      } else if live.state.current?.id == client.live?.state.current?.id, let song = client.currentSummary {
        songAction(id, song)
      }
    }
  }

  func songAction(_ id: String, _ song: TrackSummary) {
    switch id {
    case "heart", "like", "unlike": source.save(.track(song), action: id)
    case "playlist":
      if client.canEditLibrary, song.playableInJam { client.playlistPicker = JamPlaylistPicker(tracks: [song]) }
    case "last":
      if song.playableInJam { client.send(.enqueue(tracks: [.init(track: song)], placement: .last)) }
    case "album":
      if let album = song.album { browse(.album(album.id)) }
    default:
      if let artist = song.artists.first(where: { "artist:\($0.id)" == id }) { browse(.artist(artist.id)) }
    }
  }
}
