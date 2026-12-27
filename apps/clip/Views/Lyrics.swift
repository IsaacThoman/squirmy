import Observation
import SwiftUI

/// Keep the current song's answer above the three panels. An incidental visit
/// to Queue and back must not issue a second request or flash a spinner.
private final class JamLyricSource: ObservableObject {
  // Use the requested ID. A merged recording may answer with a different, canonical one.
  @Published var track: String?
  @Published var lyrics: Lyrics?
  @Published var failure: Error?
  @Published var retry = 0
}

extension View {
  func jamPrepareLyrics(entry: QueueEntry?, selected: Bool, shown: Bool) -> some View {
    modifier(JamLyricPreparation(track: entry?.trackId, selected: selected, shown: shown))
  }
}

private struct JamLyricPreparation: ViewModifier {
  let track: String?
  let selected: Bool
  let shown: Bool
  @EnvironmentObject private var client: JamClient
  @StateObject private var source = JamLyricSource()
  @State private var requested: String?

  private struct Preparation: Equatable {
    let track: String?
    let visible: Bool
  }

  private struct Request: Equatable {
    let track: String?
    let retry: Int
  }

  func body(content: Content) -> some View {
    // As in FollowingLyrics, a collapsed player keeps an already selected
    // Lyrics page ready. The mini-player alone never starts a lookup.
    let warm = selected || (shown && client.currentSummary?.hasLyrics != false)
    let plan = Preparation(track: warm ? track : nil, visible: selected && shown)
    let request = Request(track: plan.track == requested ? requested : nil, retry: source.retry)
    content
      .environmentObject(source)
      .task(id: plan) {
        guard let track = plan.track, requested != track else { return }
        // FollowingLyrics skips intermediate songs during a quick run of skips.
        if requested != nil && !plan.visible {
          try? await Task.sleep(for: .milliseconds(350))
        }
        if !Task.isCancelled { requested = track }
      }
      .task(id: request) {
        guard let track = request.track else { return }
        if source.track == track, let answer = source.lyrics, answer.pending != true { return }
        source.track = request.track
        source.failure = nil
        source.lyrics = nil
        do {
          // As in followPendingDetail: a server that answers pending at once
          // mustn't turn a hidden player into a tight polling loop.
          let deadline = ContinuousClock.now + .seconds(120)
          repeat {
            let started = ContinuousClock.now
            let waiting = source.lyrics != nil
            let result = try await client.api.lyrics(track, wait: waiting)
            try Task.checkCancellation()
            source.lyrics = result
            if result.pending != true { return }
            if waiting { try await Task.sleep(until: started + .seconds(1), clock: .continuous) }
          } while ContinuousClock.now < deadline
          throw URLError(.timedOut)
        } catch {
          if !Task.isCancelled { source.failure = error }
        }
      }
  }
}

struct JamLyricMenu: View {
  @Binding var options: JamLyricOptions

  var body: some View {
    Menu {
      ForEach(options.available, id: \.self) { field in
        Button {
          options.shown.formSymmetricDifference([field])
        } label: {
          if options.shown.contains(field) { Label(field.rawValue, systemImage: "checkmark") }
          else { Text(field.rawValue) }
        }
        .accessibilityAddTraits(options.shown.contains(field) ? [.isSelected] : [])
      }
    } label: {
      Image(systemName: "translate").font(.system(size: 20))
        .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .menuIndicator(.hidden)
    .menuOrder(.fixed)
    .accessibilityLabel("Translation and romanization")
  }
}

extension Animation {
  /// Easing.out(Easing.cubic) in Player.ios.tsx, once the transport has faded.
  static let jamLyricReach = Animation.timingCurve(1.0 / 3, 1, 2.0 / 3, 1, duration: 0.26)
}

struct JamLyrics: View {
  let entry: QueueEntry
  let running: Bool
  let shown: Bool
  let visible: Bool
  let docked: Bool
  @Binding var options: JamLyricOptions
  let interaction: Int
  @Binding var hidingControls: Bool
  let expanded: Bool
  var coverMiddle: CGFloat? = nil
  let windowHeight: CGFloat

  @EnvironmentObject private var source: JamLyricSource

  var body: some View {
    let current = source.track == entry.trackId
    let lyrics = current ? source.lyrics : nil
    Group {
      if let lyrics, lyrics.jamTimed || !lyrics.jamPlainLines.isEmpty {
        JamLyricLines(lyrics: lyrics, entry: entry, running: running, shown: shown, docked: docked, options: options,
                      interaction: interaction, hidingControls: $hidingControls, expanded: expanded,
                      coverMiddle: coverMiddle, windowHeight: windowHeight)
          .overlay(alignment: .topTrailing) {
            if docked && visible && !options.available.isEmpty {
              JamLyricMenu(options: $options)
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .circle)
                .padding(.trailing, 24)
            }
          }
      } else if !visible {
        // Prepare real lines in advance, but keep the native spinner, empty
        // state and retry button out of the queue's accessibility tree.
        Color.clear
      } else if current, let failure = source.failure {
        let server = failure as? JamFailure
        let missing = server?.code == "track_not_found"
        RemoteEmpty(title: "Couldn’t Load Lyrics", symbol: server == nil ? "wifi.exclamationmark" : "exclamationmark.circle",
                    message: missing ? "It isn’t on the server any more." : (server?.localizedDescription ?? "Check your connection to the server.")) {
          if !missing {
            Button("Try Again") {
              UISelectionFeedbackGenerator().selectionChanged()
              source.retry += 1
            }
            .buttonStyle(.glass).controlSize(.large)
          }
        }
        .fixedSize(horizontal: false, vertical: true)
      } else if let lyrics, lyrics.pending != true {
        // The phone's Expo host includes the description slot even when it
        // is empty. Omitting it puts the icon and title lower in the pane.
        ContentUnavailableView {
          Label(lyrics.instrumental ? "Instrumental" : "No Lyrics Available",
                systemImage: lyrics.instrumental ? "music.note" : "quote.bubble")
        } description: {
          Text(verbatim: "")
        }
        .fixedSize(horizontal: false, vertical: true)
      } else {
        ProgressView().tint(.white.opacity(0.75)).accessibilityLabel("Loading lyrics")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .onChange(of: lyrics, initial: true) {
      options.available = JamLyricOptions.available(in: lyrics?.lines ?? [])
    }
    .onDisappear { hidingControls = false }
  }
}

private struct JamLyricClock: Equatable {
  let positionMs: Double
  let anchorAt: Double
  let rate: Double
  let durationMs: Int
  let running: Bool
  let active: Bool
  let lineCount: Int

  struct Reading {
    let clock: JamLyricClock
    let index: Int
  }
}

/// One transform for the lines and credits. Only the modifier below observes
/// it. Frames of a spring never rebuild the lines or change their measurements.
@MainActor @Observable private final class JamLyricRide: JamFrames {
  @ObservationIgnored var scroll = JamLyricScroll()
  @ObservationIgnored weak var viewport: UIScrollView?
  @ObservationIgnored private var value = JamMotionValue(0)
  private(set) var shift: CGFloat = 0

  func stop() {
    value.set(0)
    shift = 0
  }

  func start(_ distance: CGFloat) {
    shift = distance
    value.set(distance)
    value.animate(to: 0, JamLyricScroll.wave)
    run()
  }

  override func frame(_ now: Double, interval: Double) -> Bool {
    guard value.moving else { return false }
    value.step(to: now, frame: interval)
    shift = value.value
    return value.moving
  }
}

/// The phone's scrollTo uses UIScrollView.setContentOffset(animated:) for a
/// long seek. A reader can catch the deceleration at its exact current offset.
/// Keep SwiftUI's scroll position as a fallback if the view is still attaching.
private struct JamLyricViewport: UIViewRepresentable {
  let ride: JamLyricRide

  final class Marker: UIView {
    weak var ride: JamLyricRide?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard window != nil else { return }
      var parent = superview
      while let view = parent {
        if let scroll = view as? UIScrollView {
          scroll.scrollsToTop = false
          scroll.contentInsetAdjustmentBehavior = .never
          ride?.viewport = scroll
          return
        }
        parent = view.superview
      }
    }
  }

  func makeUIView(context: Context) -> Marker {
    let marker = Marker()
    marker.isUserInteractionEnabled = false
    marker.ride = ride
    return marker
  }

  func updateUIView(_ view: Marker, context: Context) {}
}

private struct JamLyricOffset: ViewModifier {
  let ride: JamLyricRide
  func body(content: Content) -> some View { content.offset(y: ride.shift) }
}

/// Measure once per page width and text size. A word boundary or a guest name
/// change never asks Core Text to remeasure an entire song.
private final class JamLyricLayout {
  private var width: CGFloat = 0
  private var scale: CGFloat = 0
  private var source: Lyrics?
  private var lines = [JamLyricText]()
  private var options: JamLyricOptions?
  private(set) var credits: String?
  private(set) var subtitles = [String]()

  func set(_ lyrics: Lyrics, width: CGFloat, scale: CGFloat, options: JamLyricOptions) -> [JamLyricText] {
    let changed = source != lyrics
    if changed { credits = lyrics.jamCredits }
    if changed || self.options != options {
      self.options = options
      subtitles = options.available.isEmpty || !lyrics.jamTimed ? [] : lyrics.lines.map(options.subtitle)
    }
    guard self.width != width || self.scale != scale || changed else { return lines }
    self.width = width
    self.scale = scale
    source = lyrics
    let font = LyricBreaks.lineFont(fontScale: Double(scale))
    func line(_ text: String, words: [LyricWord]? = nil) -> JamLyricText {
      let at = LyricBreaks.balanced(text, width: width, font: font).first
      return JamLyricText(text, words: words, breakAt: at)
    }
    lines = lyrics.jamTimed ? lyrics.lines.map { line($0.text, words: $0.words) } : lyrics.jamPlainLines.map { line($0) }
    return lines
  }
}

private struct JamLyricLines: View {
  let lyrics: Lyrics
  let entry: QueueEntry
  let running: Bool
  let shown: Bool
  let docked: Bool
  let options: JamLyricOptions
  let interaction: Int
  @Binding var hidingControls: Bool
  let expanded: Bool
  let coverMiddle: CGFloat?
  let windowHeight: CGFloat

  @EnvironmentObject private var client: JamClient
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityReduceTransparency) private var opaque
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.dynamicTypeSize) private var type
  // The installed app also presents this view from a UIKit hosting controller.
  @State private var active = UIApplication.shared.applicationState == .active
  @State private var layout = JamLyricLayout()
  @State private var currentLine: JamLyricClock.Reading?
  @State private var ride = JamLyricRide()
  @State private var position = ScrollPosition()
  @State private var target: Target?
  @State private var recheck = 0
  @State private var lingering = false
  @State private var prepared = 6
  @State private var browsing = false
  @State private var scrolling = false
  @State private var touch = 0

  private struct Target: Equatable {
    let index: Int
    let offset: CGFloat
  }

  private struct Goal: Equatable {
    let target: Target
    let visible: Bool
    let recheck: Int
  }

  private struct ScrollRange: Equatable {
    let position: CGFloat
    let limit: CGFloat
  }

  private struct Chrome: Equatable {
    let canHide: Bool
    let interaction: Int
    let touch: Int
    let scrolling: Bool
  }

  private var canHide: Bool { active && shown && !docked && running && !voiceOver && lyrics.jamTimed }

  var body: some View {
    let state = client.live?.state
    let clock = JamLyricClock(positionMs: state?.positionMs ?? 0, anchorAt: state?.anchorAt ?? 0,
                              rate: state?.rate ?? 1, durationMs: entry.durationMs, running: running, active: active && (shown || lingering),
                              lineCount: lyrics.lines.count)
    GeometryReader { area in
      let scale = LyricBreaks.fontScale(for: UIContentSizeCategory(type))
      let lines = layout.set(lyrics, width: min(530, area.size.width - 40), scale: scale, options: options)
      let subtitles = layout.subtitles
      let count = shown ? lines.count : min(prepared, lines.count)
      let anchor = min(40 + 26 * scale, area.size.height * 0.3).rounded()
      let timed = lyrics.jamTimed
      let middle = timed ? coverMiddle : nil
      let lead = max(anchor, middle ?? 0).rounded()
      // On reveal, lay out the live line immediately, even before the first task runs.
      let sung = currentLine?.clock != clock
        ? lyrics.lineIndex(at: client.position(at: Date())) ?? -1 : currentLine?.index ?? -1
      // Keep an outgoing frame still through its fade. Once all hidden rows
      // have mounted, put the live line in place before the next reveal.
      let ready = shown || (!lingering && count == lines.count)
      let goal = target.flatMap { line in
        ready && active && !browsing && line.index == max(0, sung)
          ? Goal(target: line, visible: shown, recheck: recheck) : nil
      }
      let reach = max(8, Int(ceil(area.size.height / 48)) + 1)
      ScrollView {
        // Use real line heights for seeking and following, including lines
        // off screen and multi-line translations at accessibility text sizes.
        VStack(alignment: .leading, spacing: 20) {
          ForEach(0..<count, id: \.self) { index in
            let distance = timed ? index - sung : 0
            let soft = !reduceMotion && !opaque && !voiceOver && abs(distance) <= reach
            JamLyricRow(
              line: lines[index], distance: distance, blur: soft, browsing: browsing,
              strong: contrast == .increased, docked: docked,
              subtitle: subtitles.isEmpty ? "" : subtitles[index],
              clock: distance == 0 && lines[index].words?.isEmpty == false ? clock : nil,
              seek: timed ? { seek(to: index) } : nil
            )
            .background {
              if timed && index == max(0, sung) {
                Color.clear.onGeometryChange(for: Target.self) { geometry in
                  let rect = geometry.frame(in: .named("JamLyrics"))
                  let top = max(anchor, ((middle ?? 0) - rect.height / 2).rounded())
                  return Target(index: index, offset: max(0, rect.minY + lead - top))
                } action: { target = $0 }
              }
            }
          }
          if count == lines.count, let credits = layout.credits {
            Text("Written By: \(credits)").font(.subheadline.weight(.semibold))
              .opacity(browsing ? 0.62 : 0.45).padding(.top, 8)
          }
        }
        .coordinateSpace(name: "JamLyrics")
        .modifier(JamLyricOffset(ride: ride))
        .frame(maxWidth: 530, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 24).padding(.trailing, 16)
        .padding(.top, lead)
        .padding(.bottom, 20 + max(windowHeight * 0.6, middle == nil ? 0 : area.size.height))
        .background(JamLyricViewport(ride: ride))
      }
      .accessibilityHidden(!shown)
      .scrollPosition($position)
      .onChange(of: goal) {
        guard let goal else { return }
        let line = goal.target
        let viewport = ride.viewport
        let move = ride.scroll.follow(index: line.index, to: line.offset, height: area.size.height,
                                      shift: ride.shift, animate: !reduceMotion, visible: goal.visible,
                                      at: viewport?.contentOffset.y)
        switch move {
        case .stay: return
        case .scroll, .jump: ride.stop()
        case .wave(let distance): ride.start(distance)
        }
        if let viewport {
          let limit = max(0, viewport.contentSize.height - viewport.bounds.height)
          viewport.setContentOffset(CGPoint(x: 0, y: min(line.offset, limit)), animated: move == .scroll)
        } else {
          withAnimation(move == .scroll ? .default : nil) { position.scrollTo(y: line.offset) }
        }
      }
      .onScrollPhaseChange { _, phase in
        if phase == .interacting {
          browsing = timed
          scrolling = true
          ride.scroll.grab()
        } else if phase == .idle && scrolling {
          scrolling = false
          touch += 1
        }
      }
      .onScrollGeometryChange(for: ScrollRange.self) { geometry in
        ScrollRange(position: geometry.contentOffset.y, limit: geometry.contentSize.height - geometry.containerSize.height)
      } action: { before, now in
        if let hide = ride.scroll.moved(to: now.position, limit: now.limit, reading: scrolling) {
          hidingControls = hide && canHide
        }
        // During reveal, text wrapping or translation the first scroll can
        // be clamped by the old content size. Retry once the line can fit.
        if let target, before.limit < target.offset && now.limit >= target.offset { recheck += 1 }
      }
      .contentShape(Rectangle())
      .simultaneousGesture(TapGesture().onEnded { follow() })
      .mask {
        VStack(spacing: 0) {
          LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 24)
          Color.black
          LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
            .frame(height: expanded ? 0 : 28)
            .animation(expanded && !reduceMotion ? .jamLyricReach : nil, value: expanded)
        }
      }
      // Prepare the hidden song a few rows at a time, without delaying a reveal.
      .task(id: shown ? 0 : lines.count) {
        if shown { prepared = lines.count; return }
        while prepared < lines.count {
          try? await Task.sleep(for: .milliseconds(34))
          if Task.isCancelled { return }
          prepared = min(prepared + 6, lines.count)
        }
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in active = true }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in active = false }
    .task(id: clock) { await track(clock) }
    // Let the outgoing panel finish its fade. A quick return, including one
    // during a fling, always follows the live line, never the old browse timer.
    .task(id: shown) {
      if !shown { ride.scroll.hide() }
      if !shown && lingering && !reduceMotion {
        try? await Task.sleep(for: .milliseconds(250))
        if Task.isCancelled { return }
      }
      lingering = shown
      scrolling = false
      browsing = false
      ride.stop()
    }
    // Start both timers at rest, after the end of a fling. Returning to the
    // sung line after three seconds must not restart the four-second fade.
    .task(id: Chrome(canHide: canHide, interaction: interaction, touch: touch, scrolling: scrolling)) {
      guard canHide else { hidingControls = false; return }
      guard !scrolling else { return }
      try? await Task.sleep(for: .seconds(4))
      if !Task.isCancelled { hidingControls = true }
    }
    .task(id: browsing && !scrolling && shown) {
      guard browsing && !scrolling && shown else { return }
      try? await Task.sleep(for: .seconds(3))
      if !Task.isCancelled { browsing = false }
    }
  }

  private func follow() {
    // A tap can catch a fling or the animated return. End manual reading
    // before the next offset arrives so it cannot hide the controls again.
    scrolling = false
    if let view = ride.viewport, view.isDecelerating || view.isScrollAnimating {
      view.stopScrollingAndZooming()
      recheck += 1
    }
    browsing = false
    hidingControls = false
    touch += 1
  }

  private func seek(to index: Int) {
    UISelectionFeedbackGenerator().selectionChanged()
    client.seek(Double(lyrics.lines[index].startMs), ifEntryId: entry.id)
    follow()
  }

  private func track(_ clock: JamLyricClock) async {
    guard active, lyrics.jamTimed else { return }
    while !Task.isCancelled {
      let time = client.position(at: Date())
      let now = lyrics.lineIndex(at: time) ?? -1
      if currentLine?.index != now || currentLine?.clock != clock {
        currentLine = .init(clock: clock, index: now)
      }
      let next = now + 1
      guard clock.active, clock.running, clock.rate > 0, lyrics.lines.indices.contains(next) else { return }
      let boundary = Double(lyrics.lines[next].startMs)
      guard clock.durationMs <= 0 || boundary <= Double(clock.durationMs) else { return }
      let delayMs = (boundary - time) / clock.rate
      do {
        try await Task.sleep(for: .milliseconds(max(20, delayMs)))
      } catch {
        return
      }
    }
  }
}

private struct JamLyricRow: View {
  let line: JamLyricText
  let distance: Int
  let blur: Bool
  let browsing: Bool
  let strong: Bool
  let docked: Bool
  let subtitle: String
  let clock: JamLyricClock?
  let seek: (() -> Void)?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let isCurrent = distance == 0
    let away = abs(distance)
    let steps = distance > 0
      ? (strong ? [0.82, 0.7, 0.62] : [0.66, 0.48, 0.38, 0.32, 0.28])
      : (strong ? [0.62] : [0.42, 0.32, 0.26])
    let opacity = isCurrent ? 1 : (browsing ? (strong ? 0.75 : 0.62) : steps[min(steps.count - 1, max(0, away - 1))])
    let radius: CGFloat = !blur || strong || browsing || isCurrent || distance == 1
      ? 0 : min(2.75, CGFloat(away - (distance > 0 ? 1 : 0)) * 0.55 + 0.4)
    Group {
      if let seek, !docked {
        Button(action: seek) { label }
          .buttonStyle(.plain)
          .accessibilityHint("Seek to this line")
          .accessibilityAddTraits(isCurrent ? .isSelected : [])
      } else if let seek {
        // A horizontal drag can dismiss the whole pane on iPad. A button
        // would still fire if that moving pane stayed under the finger.
        label
          .onTapGesture(perform: seek)
          .accessibilityElement(children: .combine)
          .accessibilityAddTraits(.isButton)
          .accessibilityAction(.default) { seek() }
          .accessibilityHint("Seek to this line")
          .accessibilityAddTraits(isCurrent ? .isSelected : [])
      } else {
        label
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    // Keep the ease local to these effects. A transition on the label itself
    // leaves the old text behind while the new word-timed line is moving.
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.42)) { row in
      row.blur(radius: radius).opacity(opacity)
    }
  }

  private var label: some View {
    JamLyricLabel(line: line, subtitle: subtitle, clock: clock).equatable()
  }
}

/// A line can brighten, blur or move without rebuilding its text and timed
/// word runs. Only the current row receives a playback clock.
private struct JamLyricLabel: View, Equatable {
  let line: JamLyricText
  let subtitle: String
  let clock: JamLyricClock?

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let clock, let words = line.words {
        JamActiveLyricWords(line: line, words: words, clock: clock)
      } else {
        Text(line.text).font(.largeTitle.bold())
      }
      if !subtitle.isEmpty {
        Text(subtitle).font(.title3.weight(.semibold)).foregroundStyle(.white.opacity(0.85))
      }
    }
    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
    .contentShape(Rectangle())
  }
}

/// The text and its wrapping stay fixed for a line. Only the ink of the
/// incoming word changes during the 240ms ease, without measuring it again.
private struct JamLyricWord: TextAttribute {
  let index: Int
}

private struct JamLyricInk: TextRenderer {
  var sung: Double
  var animatableData: Double {
    get { sung }
    set { sung = newValue }
  }

  func draw(layout: Text.Layout, in context: inout GraphicsContext) {
    for line in layout {
      for run in line {
        var ink = context
        if let word = run[JamLyricWord.self] {
          ink.opacity *= 0.45 + 0.55 * min(1, max(0, sung - Double(word.index)))
        }
        ink.draw(run)
      }
    }
  }
}

/// Only the active word-timed line follows word boundaries, sleeping directly to each word start.
private struct JamActiveLyricWords: View {
  let text: Text
  let words: [LyricWord]
  let clock: JamLyricClock
  @EnvironmentObject private var client: JamClient
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var reading: JamLyricClock.Reading?

  init(line: JamLyricText, words: [LyricWord], clock: JamLyricClock) {
    self.words = words
    self.clock = clock
    text = line.runs.reduce(Text(verbatim: "")) { text, run in
      let part = Text(verbatim: run.text)
      let tagged = run.word.map { part.customAttribute(JamLyricWord(index: $0)) } ?? part
      return Text("\(text)\(tagged)")
    }
  }

  private func count(at time: Double) -> Int {
    words.prefix { Double($0.startMs) <= time }.count
  }

  var body: some View {
    let sung = reading?.clock == clock || !clock.active
      ? reading?.index ?? 0 : count(at: client.position(at: Date()))
    text.font(.largeTitle.bold())
      .textRenderer(JamLyricInk(sung: Double(sung)))
      .task(id: clock) {
        guard clock.active else { return }
        while !Task.isCancelled {
          let now = client.position(at: Date())
          let index = count(at: now)
          // Reveals, seeks and clock corrections should be right on their first frame.
          let fade = !reduceMotion && clock.running && reading?.clock == clock && reading?.index == index - 1
          withAnimation(fade ? .easeOut(duration: 0.24) : nil) { reading = .init(clock: clock, index: index) }
          guard clock.running, clock.rate > 0, words.indices.contains(index),
                clock.durationMs <= 0 || words[index].startMs <= clock.durationMs else { return }
          let delayMs = (Double(words[index].startMs) - now) / clock.rate
          do {
            try await Task.sleep(for: .milliseconds(max(16, delayMs)))
          } catch {
            return
          }
        }
      }
  }
}
