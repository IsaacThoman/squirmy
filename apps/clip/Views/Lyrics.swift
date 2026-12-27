import SwiftUI

/// Keep the current song's answer above the three panels. An incidental visit
/// to Queue and back must not issue a second request or flash a spinner.
private final class JamLyricSource: ObservableObject {
  // Use the requested ID. A merged recording may answer with a different, canonical one.
  @Published var track: String?
  @Published var lyrics: Lyrics?
  @Published var failed = false
  @Published var retry = 0
}

extension View {
  func jamPrepareLyrics(entry: QueueEntry?, selected: Bool) -> some View {
    modifier(JamLyricPreparation(track: entry?.trackId, selected: selected))
  }
}

private struct JamLyricPreparation: ViewModifier {
  let track: String?
  let selected: Bool
  @EnvironmentObject private var client: JamClient
  @StateObject private var source = JamLyricSource()
  @State private var requested: String?

  private struct Request: Equatable {
    let track: String?
    let retry: Int
  }

  func body(content: Content) -> some View {
    let request = Request(track: requested, retry: source.retry)
    content
      .environmentObject(source)
      .onChange(of: selected) {
        if selected { requested = track }
      }
      .task(id: track) {
        // FollowingLyrics skips intermediate songs during a quick run of skips.
        if requested != nil && !selected && track != nil {
          try? await Task.sleep(for: .milliseconds(350))
        }
        if !Task.isCancelled { requested = track }
      }
      .task(id: request) {
        source.track = request.track
        source.failed = false
        source.lyrics = nil
        guard let track = request.track else { return }
        do {
          repeat {
            let result = try await client.api.lyrics(track, wait: source.lyrics != nil)
            try Task.checkCancellation()
            source.lyrics = result
          } while source.lyrics?.pending == true
        } catch {
          if !Task.isCancelled { source.failed = true }
        }
      }
  }
}

struct JamLyricMenu: View {
  @Binding var options: JamLyricOptions

  var body: some View {
    Menu {
      ForEach(options.available, id: \.self) { field in
        Toggle(field.rawValue, isOn: Binding(
          get: { options.shown.contains(field) },
          set: { shown in
            if shown { options.shown.insert(field) } else { options.shown.remove(field) }
          }
        ))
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

struct JamLyrics: View {
  let entry: QueueEntry
  let running: Bool
  let shown: Bool
  let docked: Bool
  @Binding var options: JamLyricOptions
  let interaction: Int
  @Binding var hidingControls: Bool
  var coverMiddle: CGFloat? = nil

  @EnvironmentObject private var source: JamLyricSource

  var body: some View {
    let current = source.track == entry.trackId
    let lyrics = current ? source.lyrics : nil
    Group {
      if let lyrics, lyrics.jamTimed || !lyrics.jamPlainLines.isEmpty {
        JamLyricLines(lyrics: lyrics, entry: entry, running: running, shown: shown, docked: docked, options: options,
                      interaction: interaction, hidingControls: $hidingControls, coverMiddle: coverMiddle)
          .overlay(alignment: .topTrailing) {
            if docked && !options.available.isEmpty {
              JamLyricMenu(options: $options).buttonStyle(.plain).padding(.trailing, 24)
            }
          }
      } else if current && source.failed {
        RemoteEmpty(title: "Couldn’t Load Lyrics", symbol: "exclamationmark.circle", message: "Please try again.") {
          Button("Try Again") {
            UISelectionFeedbackGenerator().selectionChanged()
            source.retry += 1
          }
          .buttonStyle(.glass).controlSize(.large)
        }
      } else if let lyrics, lyrics.pending != true {
        RemoteEmpty(title: lyrics.instrumental ? "Instrumental" : "No Lyrics Available",
                    symbol: lyrics.instrumental ? "music.note" : "quote.bubble", message: "")
      } else {
        ProgressView().accessibilityLabel("Loading lyrics")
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
}

/// Measure once per page width and text size. A word boundary or a guest name
/// change never asks Core Text to remeasure an entire song.
private final class JamLyricLayout {
  private var width: CGFloat = 0
  private var scale: CGFloat = 0
  private var source: Lyrics?
  private var lines = [JamLyricText]()

  func set(_ lyrics: Lyrics, width: CGFloat, scale: CGFloat) -> [JamLyricText] {
    guard self.width != width || self.scale != scale || source != lyrics else { return lines }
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
  let coverMiddle: CGFloat?

  @EnvironmentObject private var client: JamClient
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityReduceTransparency) private var opaque
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.dynamicTypeSize) private var type
  // The installed app also presents this view from a UIKit hosting controller.
  @State private var active = UIApplication.shared.applicationState == .active
  @State private var layout = JamLyricLayout()
  @State private var currentLine: Int?
  @State private var position = ScrollPosition()
  @State private var target: Target?
  @State private var placed = false
  @State private var browsing = false
  @State private var scrolling = false
  @State private var scrollRun: CGFloat = 0
  @State private var touch = 0

  private struct Target: Equatable {
    let index: Int
    let offset: CGFloat
  }

  private struct Chrome: Equatable {
    let canHide: Bool
    let interaction: Int
    let touch: Int
    let scrolling: Bool
  }

  private var canHide: Bool { shown && !docked && running && !voiceOver && lyrics.jamTimed }

  var body: some View {
    let state = client.live?.state
    let clock = JamLyricClock(positionMs: state?.positionMs ?? 0, anchorAt: state?.anchorAt ?? 0,
                              rate: state?.rate ?? 1, durationMs: entry.durationMs, running: running, active: active && shown,
                              lineCount: lyrics.lines.count)
    GeometryReader { area in
      let scale = LyricBreaks.fontScale(for: UIContentSizeCategory(type))
      let lines = layout.set(lyrics, width: min(530, area.size.width - 40), scale: scale)
      let anchor = min(40 + 26 * scale, area.size.height * 0.3).rounded()
      let timed = lyrics.jamTimed
      let middle = timed ? coverMiddle : nil
      let lead = max(anchor, middle ?? 0).rounded()
      // On reveal, lay out the live line immediately, even before the first task runs.
      let sung = currentLine ?? lyrics.lineIndex(at: client.position(at: Date())) ?? -1
      let reach = max(8, Int(ceil(area.size.height / 48)) + 1)
      ScrollView {
        // Use real line heights for seeking and following, including lines
        // off screen and multi-line translations at accessibility text sizes.
        VStack(alignment: .leading, spacing: 20) {
          ForEach(lines.indices, id: \.self) { index in
            let distance = timed ? index - sung : 0
            let soft = !reduceMotion && !opaque && !voiceOver && abs(distance) <= reach
            JamLyricRow(
              line: lines[index], distance: distance, blur: soft, browsing: browsing,
              strong: contrast == .increased,
              subtitle: timed ? options.subtitle(for: lyrics.lines[index]) : "",
              clock: clock, position: { client.position(at: $0) },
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
          if let credits = lyrics.jamCredits {
            Text("Written By: \(credits)").font(.subheadline.weight(.semibold))
              .opacity(browsing ? 0.62 : 0.45).padding(.top, 8)
          }
        }
        .coordinateSpace(name: "JamLyrics")
        .frame(maxWidth: 530, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 24).padding(.trailing, 16)
        .padding(.top, lead)
        .padding(.bottom, area.size.height)
      }
      .scrollPosition($position)
      .onChange(of: browsing ? nil : target) { before, after in
        guard let after else { return }
        let animate = placed && !reduceMotion && before?.index != after.index
        placed = true
        let far = before.map { abs($0.offset - after.offset) > area.size.height * 0.6 } ?? true
        let motion: Animation = far ? .easeInOut(duration: 0.35) : .spring(response: 0.5, dampingFraction: 0.82)
        withAnimation(animate ? motion : nil) { position.scrollTo(y: after.offset) }
      }
      .onScrollPhaseChange { _, phase in
        if phase == .interacting {
          browsing = timed
          scrolling = true
          scrollRun = 0
        } else if phase == .idle && scrolling {
          scrolling = false
          touch += 1
        }
      }
      .onScrollGeometryChange(for: CGFloat?.self) { geometry in
        let y = geometry.contentOffset.y
        return y >= 0 && y <= geometry.contentSize.height - geometry.containerSize.height ? y : nil
      } action: { before, now in
        guard scrolling, canHide, let before, let now, before != now else { return }
        let step = now - before
        scrollRun = step.sign == scrollRun.sign ? scrollRun + step : step
        if abs(scrollRun) >= 12 { hidingControls = scrollRun > 0 }
      }
      .contentShape(Rectangle())
      .simultaneousGesture(TapGesture().onEnded { follow() })
      .mask {
        VStack(spacing: 0) {
          LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 24)
          Color.black
          LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
            .frame(height: hidingControls ? 0 : 28)
        }
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in active = true }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in active = false }
    .task(id: clock) { await track(clock) }
    // Start both timers at rest, after the end of a fling. Returning to the
    // sung line after three seconds must not restart the four-second fade.
    .task(id: Chrome(canHide: canHide, interaction: interaction, touch: touch, scrolling: scrolling)) {
      guard canHide else { hidingControls = false; return }
      guard !scrolling else { return }
      try? await Task.sleep(for: .seconds(4))
      if !Task.isCancelled { hidingControls = true }
    }
    .task(id: scrolling) {
      guard browsing && !scrolling else { return }
      try? await Task.sleep(for: .seconds(3))
      if !Task.isCancelled { browsing = false }
    }
  }

  private func follow() {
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
    guard clock.active, lyrics.jamTimed else { return }
    while !Task.isCancelled {
      let time = client.position(at: Date())
      let now = lyrics.lineIndex(at: time) ?? -1
      if currentLine != now { currentLine = now }
      let next = now + 1
      guard clock.running, clock.rate > 0, lyrics.lines.indices.contains(next) else { return }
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
  let subtitle: String
  let clock: JamLyricClock
  let position: (Date) -> Double
  let seek: (() -> Void)?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private struct Appearance: Equatable {
    let opacity: Double
    let blur: CGFloat
  }

  var body: some View {
    let isCurrent = distance == 0
    let away = abs(distance)
    let steps = distance > 0
      ? (strong ? [0.82, 0.7, 0.62] : [0.66, 0.48, 0.38, 0.32, 0.28])
      : (strong ? [0.62] : [0.42, 0.32, 0.26])
    let opacity = isCurrent ? 1 : (browsing ? (strong ? 0.75 : 0.62) : steps[min(steps.count - 1, max(0, away - 1))])
    let radius: CGFloat = !blur || strong || browsing || isCurrent || distance == 1
      ? 0 : min(2.75, CGFloat(away - (distance > 0 ? 1 : 0)) * 0.55 + 0.4)
    let appearance = Appearance(opacity: opacity, blur: radius)
    Group {
      if let seek {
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
    .opacity(appearance.opacity)
    .blur(radius: appearance.blur)
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.42), value: appearance)
  }

  private var label: some View {
    VStack(alignment: .leading, spacing: 6) {
      if distance == 0, let words = line.words, !words.isEmpty {
        JamActiveLyricWords(line: line, words: words, clock: clock, position: position)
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

/// Only the active word-timed line follows word boundaries, sleeping directly to each word start.
private struct JamActiveLyricWords: View {
  let line: JamLyricText
  let words: [LyricWord]
  let clock: JamLyricClock
  let position: (Date) -> Double
  @State private var time: Double?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Text(attributedWords(at: time ?? position(Date())))
      .font(.largeTitle.bold())
      .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: time)
      .task(id: clock) {
        guard clock.active else { return }
        while !Task.isCancelled {
          let now = position(Date())
          time = now
          guard clock.running, clock.rate > 0,
                let next = words.first(where: { Double($0.startMs) > now }),
                clock.durationMs <= 0 || next.startMs <= clock.durationMs else { return }
          let delayMs = (Double(next.startMs) - now) / clock.rate
          do {
            try await Task.sleep(for: .milliseconds(max(16, delayMs)))
          } catch {
            return
          }
        }
      }
  }

  /// Colour runs in the original line to preserve punctuation, spacing and wrapping.
  private func attributedWords(at time: Double) -> AttributedString {
    var text = AttributedString(line.text)
    var start = text.startIndex
    for word in words where !word.text.isEmpty {
      guard let range = text[start...].range(of: word.text) else { continue }
      if Double(word.startMs) > time { text[range].foregroundColor = .white.opacity(0.45) }
      start = range.upperBound
    }
    return text
  }
}
