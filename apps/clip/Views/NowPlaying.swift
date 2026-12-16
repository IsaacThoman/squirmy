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
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @ScaledMetric(relativeTo: .body) private var bodySize = 17.0
  @Namespace private var artwork
  @GestureState private var travel: CGFloat = 0
  @State private var hidingControls = false
  @State private var interaction = 0
  @State private var showTranslation = true
  @State private var hasTranslation = false

  private var track: TrackSummary? { client.summary(live.state.current) }
  private var playing: Bool { live.state.playing && !live.state.stalled }

  var body: some View {
    GeometryReader { screen in
      let height = screen.size.height
      let width = screen.size.width - insets.leading - insets.trailing
      let layout = JamPlayerLayout(width: width, height: height,
                                   tablet: UIDevice.current.userInterfaceIdiom == .pad,
                                   fontScale: bodySize / 17)
      let docked = layout.paneWidth > 0
      let sidebar = docked && page != .cover
      let hidden = !docked && page == .lyrics && hidingControls && !voiceOver
      let panelHeight = max(0, height - insets.top - max(0, insets.bottom - 14))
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
                details(docked: false)
                  .transition(.opacity)
              }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if !hidden {
              JamTransport(live: live, layout: layout, page: page, show: toggle, session: session)
                .transition(.opacity)
                .simultaneousGesture(TapGesture().onEnded { touched() })
            }
          }
          .frame(maxWidth: .infinity)
          if sidebar {
            details(docked: true)
              .frame(width: layout.paneWidth - 12)
              .padding(.trailing, 12)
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
    .onChange(of: live.state.current?.id) { _ in
      touched()
      hasTranslation = false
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
          timerMenu {
            Image(systemName: "moon.fill").font(.subheadline).frame(width: 44, height: 32)
          }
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
      VStack(spacing: 0) {
        if live.state.current != nil {
          albumArt(side, compact: false)
            .scaleEffect(playing ? 1 : JamPlayerLayout.pausedScale)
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
      .contentShape(Rectangle())
      .modifier(JamSkipGesture())
    }
  }

  @ViewBuilder private func details(docked: Bool) -> some View {
    if page == .queue {
      JamQueue(live: live, browse: browse) {
        if !docked { compactHeader }
      }
    } else if page == .lyrics, let entry = live.state.current {
      VStack(spacing: 0) {
        if !docked { compactHeader }
        JamLyrics(entry: entry, running: playing, docked: docked,
                  translation: showTranslation, hasTranslation: $hasTranslation,
                  interaction: interaction, hidingControls: $hidingControls)
          .id(JamTrackKey(entry))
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
    let titleFont: Font = compact ? .headline : (large ? Font.title : .title3).weight(.semibold)
    let subtitleFont: Font = compact ? .subheadline : large ? .title : .title3
    let status = client.confirmation ?? playbackStatus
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
          .lineLimit(compact ? 1 : status == nil ? min(2, lines) : 2)
      }
      .dynamicTypeSize(...(compact ? DynamicTypeSize.xxxLarge : .accessibility2))
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityHidden(track?.album != nil || track?.artists.isEmpty == false)
      .overlay {
        if let track, track.album != nil || !track.artists.isEmpty {
          Menu { links(track) } label: {
            Rectangle().fill(.clear).contentShape(Rectangle())
          }
          .menuOrder(.fixed)
          .accessibilityLabel("\(copy.title), \(status ?? copy.credit)")
          .accessibilityHint("Shows the album and artist")
        }
      }
      if client.confirmation != nil, let undo = client.undoID {
        Button("Undo") { client.send(.undo(commandId: undo)) }
          .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
      } else if compact && page == .lyrics && hasTranslation {
        Button { showTranslation.toggle() } label: {
          Image(systemName: "translate").font(.system(size: 20)).frame(width: 44, height: 44)
        }
        .accessibilityLabel(showTranslation ? "Hide translation" : "Show translation")
      } else if let track {
        JamHeart(item: .track(track), size: 20)
      }
      more(track)
    }
    .buttonStyle(.plain)
  }

  private var playbackStatus: String? {
    if live.deviceName == nil { return "No playback device" }
    if live.state.current?.state == .failed { return "Unavailable" }
    if live.state.current?.state == .preparing { return "Preparing song…" }
    if live.state.stalled { return "Buffering…" }
    return nil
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
        if drag.translation.height > abs(drag.translation.width),
           drag.translation.height > 105 || drag.predictedEndTranslation.height > 280 {
          collapse()
        }
      }
  }

  @ViewBuilder private func links(_ song: TrackSummary) -> some View {
    if let album = song.album {
      Button { browse(.album(album.id)) } label: {
        Text("Go to Album")
        Text(album.title)
        Image(systemName: "square.stack")
      }
    }
    ForEach(song.artists) { artist in
      Button { browse(.artist(artist.id)) } label: {
        Text("Go to Artist")
        Text(artist.name)
        Image(systemName: "music.mic")
      }
    }
  }

  private func more(_ song: TrackSummary?) -> some View {
    Menu {
      if let song {
        Section { JamSaveActions(item: .track(song), tracks: [song]) }
        links(song)
        if song.playableInJam {
          Button { client.send(.enqueue(tracks: [.init(track: song)], placement: .last)) } label: {
            Label("Add to Queue", systemImage: "text.append")
          }
        }
      }
      Section {
        Menu {
          Picker("Playback Speed", selection: Binding(get: { live.state.rate }, set: { client.send(.setRate($0)) })) {
            ForEach([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2], id: \.self) { rate in
              Text("\(rate.formatted())×").tag(rate)
            }
          }
        } label: {
          Label("Playback Speed · \(live.state.rate.formatted())×", systemImage: "speedometer")
        }
        timerMenu {
          Label("Sleep Timer", systemImage: live.state.sleepTimer == nil ? "moon" : "moon.fill")
        }
      }
      Section {
        Button { browse(nil) } label: { Label("Search", systemImage: "magnifyingglass") }
        Button(action: session) { Label("Listening Together", systemImage: "person.2") }
        if let undo = client.undoID {
          Button { client.send(.undo(commandId: undo)) } label: { Label("Undo Queue Edit", systemImage: "arrow.uturn.backward") }
        }
      }
    } label: {
      Image(systemName: "ellipsis").font(.system(size: 19))
        .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .menuOrder(.fixed)
    .accessibilityLabel("More options")
  }

  private func timerMenu<Content: View>(@ViewBuilder label: () -> Content) -> some View {
    let choices = sleepTimerChoices(live.state.context)
    return Menu {
      Picker("Sleep Timer", selection: Binding(
        get: { sleepTimerChoiceId(live.state.sleepTimer) ?? "off" },
        set: { key in client.send(.setSleepTimer(choices.first { $0.id == key }?.request)) }
      )) {
        Text("Off").tag("off")
        ForEach(choices) { choice in Text(choice.label).tag(choice.id) }
      }
    } label: { label() }
    .accessibilityLabel("Sleep Timer")
  }
}
