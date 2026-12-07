import SwiftUI

/**
 * Lyrics for the song playing, over its colours. Synced lyrics follow the music: the line
 * sung is bright and kept in the middle, with its words filling in as they are sung when the
 * lyrics are word-timed; the others are dim, and blur a little with distance. A tap on a line
 * plays from it. Turning the crown lets the lines go; "Now" (or a few seconds' rest) brings the
 * line sung back. Translations show under their lines, and the button by the clock hides
 * them. Plain lyrics scroll as text; instrumental songs, lyrics still being looked up and
 * songs without any each say so. Shown in the sheet over Now Playing (`navigator.openPlayer(.lyrics)`).
 */
struct LyricsView: View {
  @Environment(AppModel.self) private var app
  @State private var lyrics = Loader<Lyrics>()
  @AppStorage("lyrics.translations") private var showsTranslations = true

  var body: some View {
    let current = app.snapshot.session.current
    let summary = current.flatMap { app.summary(of: $0) }
    content(current: current, summary: summary)
      .toolbar {
        if let value = lyrics.value, value.lines.contains(where: { $0.translation?.isEmpty == false }) {
          ToolbarItem(placement: .topBarTrailing) {
            Button {
              withAnimation(.easeInOut(duration: 0.25)) { showsTranslations.toggle() }
              Haptics.tap()
            } label: {
              Image(systemName: showsTranslations ? "character.bubble.fill" : "character.bubble")
            }
            .accessibilityLabel(showsTranslations ? "Hide Translations" : "Show Translations")
            .accessibilityIdentifier("lyrics-translations")
          }
        }
      }
      .task(id: current?.trackId) { await load(current?.trackId, summary: summary) }
      // A container, so the name does not pass down to the Now button.
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("lyrics")
  }

  @ViewBuilder
  private func content(current: QueueEntry?, summary: TrackSummary?) -> some View {
    let value = lyrics.value.flatMap { $0.trackId == current?.trackId ? $0 : nil }
    if current == nil {
      LyricsMessage(title: "Not Playing", message: "Play a song and its lyrics show here.", symbol: "quote.bubble")
    } else if let value, value.instrumental {
      LyricsMessage(title: "Instrumental", message: summary.map { "“\($0.title)” has no words. Enjoy the music." }, symbol: "music.note")
    } else if let value, value.isSynced {
      SyncedLyricsView(lyrics: value, showsTranslations: showsTranslations)
        .id(value.trackId)
    } else if let plain = value?.plain?.trimmingCharacters(in: .whitespacesAndNewlines), !plain.isEmpty {
      PlainLyricsView(text: plain, title: summary?.title)
    } else if value?.pending == true || (value == nil && lyrics.error == nil && summary?.hasLyrics != false) {
      LyricsLoading(pending: value?.pending == true)
    } else if let error = lyrics.error, error.status != 404 {
      LyricsMessage(
        title: "Couldn’t load lyrics", message: error == .offline || error.code == "offline" ? "You’re offline. Lyrics you’ve opened before still show." : error.userMessage,
        symbol: error == .offline || error.code == "offline" ? "wifi.slash" : "exclamationmark.circle",
        action: ("Try again", "arrow.clockwise", { Task { await load(current?.trackId, summary: summary, refresh: true) } })
      )
    } else {
      LyricsMessage(title: "No lyrics available", message: summary.map { "There are no lyrics for “\($0.title)” yet." }, symbol: "quote.bubble")
    }
  }

  /// Loads the song's lyrics, asking again while the server is still looking them up.
  private func load(_ trackId: String?, summary: TrackSummary?, refresh: Bool = false) async {
    guard let trackId else { return }
    if summary?.hasLyrics == false, !refresh { return }
    await lyrics.load(app, .lyrics(trackId), maxAge: 3600, refresh: refresh)
    var attempts = 0
    while lyrics.value?.pending == true, attempts < 20, !Task.isCancelled {
      attempts += 1
      try? await Task.sleep(for: .seconds(3))
      guard !Task.isCancelled else { return }
      await lyrics.load(app, .lyrics(trackId), maxAge: 0, refresh: true)
    }
  }
}

// MARK: Synced

/// Synced lyrics: the line sung kept in the middle, word by word where the timing allows.
private struct SyncedLyricsView: View {
  let lyrics: Lyrics
  let showsTranslations: Bool
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  /// The line sung; nil before the first.
  @State private var index: Int?
  /// The lines follow the music; off while the crown has them.
  @State private var following = true
  @State private var resume: Task<Void, Never>?
  @State private var viewport: CGFloat = 200
  /// The Now button's band at the foot, which the lines end above while it shows.
  @State private var nowBand: CGFloat = 36

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: ScreenSize.isCompact ? 11 : 14) {
          ForEach(Array(lyrics.lines.enumerated()), id: \.offset) { offset, line in
            LyricLineView(
              line: line, next: lyrics.lines.indices.contains(offset + 1) ? lyrics.lines[offset + 1].startMs : nil,
              state: state(of: offset), distance: index.map { abs($0 - offset) } ?? offset + 1,
              following: following, showsTranslation: showsTranslations
            ) {
              app.seek(to: Double(line.startMs))
              Haptics.tap()
              withAnimation(Motion.snappy(reduceMotion)) { index = offset }
              follow(proxy)
            }
            .id(offset)
            .accessibilityIdentifier("lyrics-line-\(offset)")
          }
        }
        // Room for the first and last lines to come to the middle.
        .padding(.vertical, viewport * 0.36)
        .padding(.horizontal, 6)
      }
      .scrollIndicators(.hidden)
      // While the Now button shows, the lines end above it (fading out) rather than under it.
      .modifier(ToastFadeMask(active: !following, band: nowBand, fade: 18))
      .animation(.easeOut(duration: 0.2), value: following)
      .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { viewport = $0 }
      .onScrollPhaseChange { _, phase, _ in
        // The wearer took the lines (the crown, a drag): stop following for a while.
        if phase == .interacting {
          if following { withAnimation(.easeOut(duration: 0.2)) { following = false } }
          scheduleResume(proxy)
        }
      }
      .overlay(alignment: .bottom) {
        if !following {
          // A small capsule at the screen's foot, under the lines rather than over the middle ones.
          Button {
            follow(proxy)
          } label: {
            Label("Now", systemImage: "arrow.down.to.line")
              .font(.footnote.weight(.semibold))
              .foregroundStyle(.white)
              .padding(.horizontal, 12)
              .frame(minHeight: 30)
              .glassEffect(.regular.tint(.black.opacity(0.25)).interactive(), in: Capsule())
              .contentShape(Capsule())
          }
          .buttonStyle(PlainRowStyle())
          .fixedSize()
          .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { nowBand = $0 + 6 }
          .padding(.bottom, 4)
          .ignoresSafeArea(.container, edges: .bottom)
          .transition(.opacity.combined(with: .scale(scale: 0.9)))
          .accessibilityLabel("Back to the line sung now")
          .accessibilityIdentifier("lyrics-now")
        }
      }
      .task(id: lyrics.trackId) { await track(proxy) }
    }
  }

  private func state(of offset: Int) -> LyricLineView.State {
    guard let index else { return .future }
    return offset == index ? .current : offset < index ? .past : .future
  }

  /// Follows the position: a new line lights up and comes to the middle.
  private func track(_ proxy: ScrollViewProxy) async {
    var first = true
    while !Task.isCancelled {
      let now = lyrics.lineIndex(at: app.positionMs() + 150)
      if now != index || first {
        withAnimation(first || reduceMotion ? nil : .spring(response: 0.55, dampingFraction: 0.9)) { index = now }
        if following && !voiceOver {
          withAnimation(first ? nil : reduceMotion ? .easeInOut(duration: 0.2) : .spring(response: 0.6, dampingFraction: 0.88)) {
            proxy.scrollTo(now ?? 0, anchor: .center)
          }
        }
        first = false
      }
      try? await Task.sleep(for: .milliseconds(dimmed ? 1000 : 120))
    }
  }

  private func follow(_ proxy: ScrollViewProxy) {
    resume?.cancel()
    withAnimation(.easeOut(duration: 0.2)) { following = true }
    withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(response: 0.5, dampingFraction: 0.9)) {
      proxy.scrollTo(index ?? 0, anchor: .center)
    }
  }

  private func scheduleResume(_ proxy: ScrollViewProxy) {
    resume?.cancel()
    resume = Task {
      try? await Task.sleep(for: .seconds(6))
      guard !Task.isCancelled else { return }
      follow(proxy)
    }
  }
}

/// One line of synced lyrics.
private struct LyricLineView: View {
  enum State { case past, current, future }

  let line: LyricLine
  /// When the next line starts, for a gap's dots.
  let next: Int?
  let state: State
  /// Lines from the one sung.
  let distance: Int
  let following: Bool
  let showsTranslation: Bool
  let seek: () -> Void

  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    Button(action: seek) {
      VStack(alignment: .leading, spacing: 3) {
        if line.text.trimmingCharacters(in: .whitespaces).isEmpty {
          GapDots(start: line.startMs, end: next, current: state == .current)
        } else if state == .current, let words = line.words, !words.isEmpty, !dimmed {
          TimelineView(.animation(minimumInterval: 1 / 24, paused: !app.snapshot.session.playing)) { _ in
            sungWords(words, at: app.positionMs())
          }
        } else {
          Text(line.text)
        }
        if showsTranslation, let translation = line.translation, !translation.isEmpty {
          Text(translation)
            .font(.system(.footnote, weight: .semibold))
            .foregroundStyle(.white.opacity(state == .current ? 0.7 : 0.32))
        }
      }
      .font(.system(ScreenSize.isCompact ? .headline : .title3, weight: .bold))
      .foregroundStyle(.white.opacity(state == .current ? 1 : 0.34))
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      .scaleEffect(state == .current || reduceMotion ? 1 : 0.97, anchor: .leading)
      .blur(radius: blur)
      .contentShape(Rectangle())
    }
    .buttonStyle(PlainRowStyle())
    .animation(.easeInOut(duration: 0.35), value: state)
    .accessibilityLabel([line.text, showsTranslation ? line.translation : nil].compactMap { $0 }.joined(separator: ", "))
    .accessibilityHint("Plays from this line")
    .accessibilityAddTraits(state == .current ? .isSelected : [])
  }

  /// Lines away from the one sung soften, while the lyrics follow the music.
  private var blur: CGFloat {
    guard following, !reduceMotion, !dimmed, state != .current else { return 0 }
    return min(1.6, CGFloat(distance - 1) * 0.7)
  }

  /// The line with each word lit as it is sung: sung words bright, the word being sung
  /// brightening across its time, the rest dim.
  private func sungWords(_ words: [LyricWord], at position: Double) -> Text {
    words.reduce(Text("")) { text, word in
      let start = Double(word.startMs)
      let end = Double(max(word.endMs, word.startMs + 1))
      let progress = min(1, max(0, (position - start) / (end - start)))
      let opacity = 0.38 + 0.62 * progress
      return Text("\(text)\(Text(word.text).foregroundStyle(.white.opacity(opacity)))")
    }
  }
}

/// A gap between sung lines: three dots that breathe while it lasts.
private struct GapDots: View {
  let start: Int
  let end: Int?
  let current: Bool
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    TimelineView(.animation(minimumInterval: 1 / 20, paused: !current || reduceMotion)) { context in
      let progress = progressNow
      HStack(spacing: 6) {
        ForEach(0..<3, id: \.self) { dot in
          let lit = current && progress > Double(dot) / 3
          let breath = current && !reduceMotion ? 0.85 + 0.15 * sin(context.date.timeIntervalSinceReferenceDate * 3 + Double(dot)) : 1
          Circle()
            .fill(.white.opacity(lit ? 1 : 0.35))
            .frame(width: 8, height: 8)
            .scaleEffect(breath)
        }
      }
      .padding(.vertical, 6)
    }
    .accessibilityLabel("Instrumental break")
  }

  private var progressNow: Double {
    guard let end, end > start else { return 0 }
    return (app.positionMs() - Double(start)) / Double(end - start)
  }
}

// MARK: Other states

/// Lyrics without timing: the words to read along.
private struct PlainLyricsView: View {
  let text: String
  let title: String?

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 8) {
        Label("Not synced", systemImage: "text.alignleft")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.white.opacity(0.55))
        Text(text)
          .font(.system(.body, weight: .semibold))
          .foregroundStyle(.white.opacity(0.92))
          .lineSpacing(3)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(.horizontal, 6)
      .padding(.bottom, 12)
    }
    .accessibilityLabel(title.map { "Lyrics for \($0)" } ?? "Lyrics")
  }
}

private struct LyricsLoading: View {
  let pending: Bool

  var body: some View {
    VStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 12) {
        ForEach(0..<4, id: \.self) { row in
          Capsule().fill(.white.opacity(row == 1 ? 0.28 : 0.14)).frame(width: [118, 96, 132, 84][row], height: 13)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 8)
      .shimmering()
      if pending {
        Text("Looking for lyrics…").font(.footnote).foregroundStyle(.white.opacity(0.62))
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(pending ? "Looking for lyrics" : "Loading lyrics")
  }
}

/// A state with nothing to sing along to, centred on the page.
private struct LyricsMessage: View {
  let title: String
  var message: String?
  var symbol: String
  var action: (title: String, symbol: String, perform: () -> Void)?

  var body: some View {
    ScrollView {
      EmptyStateView(title: title, message: message, symbol: symbol, action: action)
        .frame(maxWidth: .infinity)
        .containerRelativeFrame(.vertical, alignment: .center) { length, _ in max(0, length - 8) }
    }
    .accessibilityIdentifier("lyrics-message")
  }
}
