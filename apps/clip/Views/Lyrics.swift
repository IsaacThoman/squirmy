import SwiftUI

struct JamLyrics: View {
  let entry: QueueEntry
  let running: Bool
  let docked: Bool
  let translation: Bool
  @Binding var hasTranslation: Bool
  let interaction: Int
  @Binding var hidingControls: Bool

  @EnvironmentObject private var client: JamClient
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @State private var lyrics: Lyrics?
  @State private var failed = false
  @State private var retry = 0
  @State private var browsing = false
  @State private var touch = 0

  private struct Chrome: Equatable {
    let canHide: Bool
    let interaction: Int
    let touch: Int
    let browsing: Bool
  }

  var body: some View {
    let canHide = !docked && running && !voiceOver && lyrics?.isSynced == true
    Group {
      if let lyrics, lyrics.isSynced {
        JamTimedLyrics(
          lyrics: lyrics,
          entry: entry,
          running: running,
          docked: docked,
          translation: translation,
          initialLine: lyrics.lineIndex(at: client.position(at: Date())),
          browsing: $browsing,
          hidingControls: $hidingControls,
          touch: $touch
        )
      } else if let plain = lyrics?.plain, !plain.isEmpty {
        ScrollView {
          Text(plain).font(.largeTitle.bold())
            .frame(maxWidth: 530, alignment: .leading).padding(.vertical, 24)
            .padding(.leading, 24).padding(.trailing, 16)
        }
      } else if failed {
        RemoteEmpty(title: "Couldn’t Load Lyrics", symbol: "exclamationmark.circle", message: "Please try again.") {
          Button("Try Again") { retry += 1 }
        }
      } else if let lyrics, lyrics.pending != true {
        RemoteEmpty(title: lyrics.instrumental ? "Instrumental" : "No Lyrics Available",
                    symbol: lyrics.instrumental ? "music.note" : "quote.bubble", message: "")
          .padding(.bottom, docked ? 0 : 44)
      } else {
        ProgressView().accessibilityLabel("Loading lyrics")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .contentShape(Rectangle())
    .simultaneousGesture(TapGesture().onEnded {
      browsing = false
      hidingControls = false
      touch += 1
    })
    .task(id: Chrome(canHide: canHide, interaction: interaction, touch: touch, browsing: browsing)) {
      guard canHide else { hidingControls = false; return }
      guard !browsing else { return }
      try? await Task.sleep(for: .seconds(4))
      if !Task.isCancelled { hidingControls = true }
    }
    .task(id: touch) {
      guard browsing else { return }
      try? await Task.sleep(for: .seconds(3))
      if !Task.isCancelled { browsing = false }
    }
    .task(id: retry) {
      failed = false
      do {
        repeat {
          let result = try await client.api.lyrics(entry.trackId, wait: lyrics != nil)
          try Task.checkCancellation()
          lyrics = result
          hasTranslation = result.lines.contains { $0.translation?.isEmpty == false }
        } while lyrics?.pending == true
      } catch { if !Task.isCancelled { failed = true } }
    }
    .onDisappear { hidingControls = false }
  }
}

private struct JamLyricClock: Equatable {
  let entryId: String
  let positionMs: Double
  let anchorAt: Double
  let rate: Double
  let running: Bool
  let active: Bool
  let lineCount: Int
}

private struct JamTimedLyrics: View {
  let lyrics: Lyrics
  let entry: QueueEntry
  let running: Bool
  let docked: Bool
  let translation: Bool
  @Binding var browsing: Bool
  @Binding var hidingControls: Bool
  @Binding var touch: Int

  @EnvironmentObject private var client: JamClient
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.scenePhase) private var scenePhase
  @State private var currentLine: Int?

  init(lyrics: Lyrics, entry: QueueEntry, running: Bool, docked: Bool, translation: Bool,
       initialLine: Int?, browsing: Binding<Bool>, hidingControls: Binding<Bool>, touch: Binding<Int>) {
    self.lyrics = lyrics
    self.entry = entry
    self.running = running
    self.docked = docked
    self.translation = translation
    _currentLine = State(initialValue: initialLine)
    _browsing = browsing
    _hidingControls = hidingControls
    _touch = touch
  }

  var body: some View {
    let state = client.live?.state
    let clock = JamLyricClock(
      entryId: entry.id,
      positionMs: state?.positionMs ?? 0,
      anchorAt: state?.anchorAt ?? 0,
      rate: state?.rate ?? 1,
      running: running,
      active: scenePhase == .active,
      lineCount: lyrics.lines.count
    )
    let strong = contrast == .increased
    GeometryReader { area in
      // Limit Gaussian blur to lines that can actually sit inside the viewport while following.
      let maxAbove = max(3, Int(ceil(area.size.height * 0.32 / 60)))
      let maxBelow = max(5, Int(ceil(area.size.height * 0.68 / 60)))
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 20) {
            ForEach(lyrics.lines.indices, id: \.self) { index in
              let distance = index - (currentLine ?? -1)
              let nearby = distance >= -maxAbove && distance <= maxBelow
              JamLyricRow(
                line: lyrics.lines[index],
                distance: distance,
                nearby: nearby,
                browsing: browsing,
                strong: strong,
                translation: translation,
                reduceMotion: reduceMotion,
                clock: clock,
                position: { client.position(at: $0) },
                seek: { client.seek(Double(lyrics.lines[index].startMs), ifEntryId: entry.id) }
              )
              .id(index)
            }
          }
          .frame(maxWidth: 530, alignment: .leading)
          .padding(.leading, 24).padding(.trailing, 16)
          .padding(.top, area.size.height * 0.32)
          .padding(.bottom, area.size.height * 0.68)
        }
        .scrollIndicators(.hidden)
        .onAppear { if let currentLine { proxy.scrollTo(currentLine, anchor: UnitPoint(x: 0.5, y: 0.32)) } }
        .onChange(of: browsing || voiceOver ? nil : currentLine) { line in
          guard let line else { return }
          withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.42)) {
            proxy.scrollTo(line, anchor: UnitPoint(x: 0.5, y: 0.32))
          }
        }
        .simultaneousGesture(DragGesture(minimumDistance: 8)
          .onChanged { drag in
            browsing = true
            touch += 1
            if running && !docked && !voiceOver { hidingControls = drag.translation.height < 0 }
          }
          .onEnded { _ in touch += 1 })
        .mask {
          VStack(spacing: 0) {
            LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 24)
            Color.black
            LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 24)
          }
        }
      }
    }
    .task(id: clock) { await track(clock) }
  }

  private func track(_ clock: JamLyricClock) async {
    guard clock.active else { return }
    let duration = Double(entry.durationMs)
    while !Task.isCancelled {
      let time = client.position(at: Date())
      let now = lyrics.lineIndex(at: time)
      if currentLine != now { currentLine = now }
      let next = (now ?? -1) + 1
      guard clock.running, clock.rate > 0, lyrics.lines.indices.contains(next) else { return }
      let boundary = Double(lyrics.lines[next].startMs)
      guard duration <= 0 || boundary <= duration else { return }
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
  let line: LyricLine
  let distance: Int
  let nearby: Bool
  let browsing: Bool
  let strong: Bool
  let translation: Bool
  let reduceMotion: Bool
  let clock: JamLyricClock
  let position: (Date) -> Double
  let seek: () -> Void

  private struct Appearance: Equatable {
    let isCurrent: Bool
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
    let blur: CGFloat = !nearby || strong || browsing || isCurrent || distance == 1
      ? 0 : min(2.75, CGFloat(away - (distance > 0 ? 1 : 0)) * 0.55 + 0.4)
    let appearance = Appearance(isCurrent: isCurrent, opacity: opacity, blur: blur)
    Button(action: seek) {
      VStack(alignment: .leading, spacing: 4) {
        if isCurrent, let words = line.words, !words.isEmpty {
          JamActiveLyricWords(line: line, words: words, clock: clock, position: position)
        } else {
          Text(line.text.isEmpty ? "•••" : line.text).font(.largeTitle.bold())
        }
        if translation, let other = line.translation, !other.isEmpty {
          Text(other).font(.title3.weight(.semibold)).foregroundStyle(.white.opacity(0.85))
        }
      }
      .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .opacity(appearance.opacity)
    .blur(radius: appearance.blur)
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.42), value: appearance)
    .accessibilityAddTraits(isCurrent ? .isSelected : [])
  }
}

/// Only the active word-timed line tracks word boundaries, sleeping directly to each word start.
private struct JamActiveLyricWords: View {
  let line: LyricLine
  let words: [LyricWord]
  let clock: JamLyricClock
  let position: (Date) -> Double
  @State private var time: Double?

  var body: some View {
    Text(attributedWords(at: time ?? position(Date())))
      .font(.largeTitle.bold())
      .task(id: clock) {
        guard clock.active else { return }
        var lastLitCount = -1
        while !Task.isCancelled {
          let now = position(Date())
          var litCount = 0
          var nextStartMs: Double?
          for word in words {
            if Double(word.startMs) <= now {
              litCount += 1
            } else if nextStartMs == nil || Double(word.startMs) < nextStartMs! {
              nextStartMs = Double(word.startMs)
            }
          }
          if litCount != lastLitCount {
            lastLitCount = litCount
            time = now
          }
          guard clock.running, clock.rate > 0, let nextStartMs else { return }
          let delayMs = (nextStartMs - now) / clock.rate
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
    var text = AttributedString(line.text.isEmpty ? "•••" : line.text)
    var start = text.startIndex
    for word in words where !word.text.isEmpty {
      guard let range = text[start...].range(of: word.text) else { continue }
      if Double(word.startMs) > time { text[range].foregroundColor = .white.opacity(0.45) }
      start = range.upperBound
    }
    return text
  }
}
