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

  var body: some View {
    if let trackId = app.currentTrackId {
      TrackLyrics(trackId: trackId, summary: app.snapshot.session.current.flatMap { app.summary(of: $0) })
        .id(trackId)
    } else {
      LyricsMessage(title: "Not Playing", message: "Play a song and its lyrics show here.", symbol: "quote.bubble")
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("lyrics")
    }
  }
}

/// Changing songs replaces the loader, its retry task and the translation toolbar together.
private struct TrackLyrics: View {
  let trackId: String
  let summary: TrackSummary?
  @Environment(AppModel.self) private var app
  @State private var lyrics = Loader<Lyrics>()
  @State private var retry = 0
  @State private var exhausted = false
  @AppStorage("lyrics.translations") private var showsTranslations = true

  private struct Lookup: Equatable {
    let retry: Int
    let unavailable: Bool
    let offline: Bool
  }

  var body: some View {
    content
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
      .task(id: Lookup(retry: retry, unavailable: summary?.hasLyrics == false, offline: app.isOffline)) { await load() }
      // A container, so the name does not pass down to the Now button.
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("lyrics")
  }

  @ViewBuilder
  private var content: some View {
    let value = lyrics.value
    if let value, value.instrumental {
      LyricsMessage(title: "Instrumental", message: summary.map { "“\($0.title)” has no words. Enjoy the music." }, symbol: "music.note")
    } else if let value, value.isSynced {
      SyncedLyricsView(lyrics: value, updatedAt: lyrics.savedAt, showsTranslations: showsTranslations)
    } else if let plain = value?.plain?.trimmingCharacters(in: .whitespacesAndNewlines), !plain.isEmpty {
      PlainLyricsView(text: plain, title: summary?.title)
    } else if exhausted {
      LyricsMessage(title: "Still looking for lyrics", message: "Check again in a moment.", symbol: "quote.bubble",
                    action: ("Try again", "arrow.clockwise", { retry += 1 }))
    } else if let error = lyrics.error, error.status != 404 {
      LyricsMessage(
        title: "Couldn’t load lyrics", message: error == .offline || error.code == "offline" ? "You’re offline. Lyrics you’ve opened before still show." : error.userMessage,
        symbol: error == .offline || error.code == "offline" ? "wifi.slash" : "exclamationmark.circle",
        action: ("Try again", "arrow.clockwise", { retry += 1 })
      )
    } else if value?.pending == true || (value == nil && lyrics.error == nil && summary?.hasLyrics != false) {
      LyricsLoading(pending: value?.pending == true)
    } else {
      LyricsMessage(title: "No lyrics available", message: summary.map { "There are no lyrics for “\($0.title)” yet." }, symbol: "quote.bubble")
    }
  }

  /// Loads the song's lyrics, asking again while the server is still looking them up.
  private func load() async {
    exhausted = false
    let refresh = retry > 0
    if summary?.hasLyrics == false, !refresh { return }
    await lyrics.load(app, .lyrics(trackId), maxAge: 3600, refresh: refresh)
    if lyrics.value?.pending == true, !app.isOffline {
      // A cached `pending: true` may have finished on the server already: refresh immediately once.
      await lyrics.load(app, .lyrics(trackId), maxAge: 0, refresh: true)
    }
    var attempts = 0
    while lyrics.value?.pending == true, !app.isOffline, attempts < 20, !Task.isCancelled {
      attempts += 1
      do { try await Task.sleep(for: .seconds(3)) } catch { return }
      guard !Task.isCancelled, !app.isOffline else { return }
      await lyrics.load(app, .lyrics(trackId), maxAge: 0, refresh: true)
    }
    if !Task.isCancelled { exhausted = lyrics.value?.pending == true }
  }
}

// MARK: Synced

/// Synced lyrics: the line sung kept in the middle, word by word where the timing allows.
private struct SyncedLyricsView: View {
  let lyrics: Lyrics
  let updatedAt: Date?
  let showsTranslations: Bool
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  /// The line sung; nil before the first.
  @State private var index: Int?
  /// The lines follow the music; off while the crown has them.
  @State private var following = true
  @State private var resume: Task<Void, Never>?
  @State private var viewport: CGFloat = 200
  /// The Now button's band at the foot, which the lines end above while it shows.
  @State private var nowBand: CGFloat = 36
  /// Holds a tapped line's start time briefly while the local audio engine finishes seeking.
  @State private var pendingSeek: PendingSeek?

  var body: some View {
    let session = app.snapshot.session
    let playing = app.playingNow && !session.stalled
    let clock = LineClock(updatedAt: updatedAt, entryId: session.current?.id, positionMs: session.positionMs, anchorAt: session.anchorAt,
                          rate: playing ? session.rate : 0, active: scenePhase == .active)
    let animateWords = playing && !reduceMotion && !dimmed && scenePhase == .active
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: ScreenSize.isCompact ? 11 : 14) {
          ForEach(lyrics.lines.indices, id: \.self) { offset in
            let line = lyrics.lines[offset]
            LyricLineView(
              line: line, next: lyrics.lines.indices.contains(offset + 1) ? lyrics.lines[offset + 1].startMs : nil,
              state: state(of: offset), distance: index.map { abs($0 - offset) } ?? offset + 1,
              following: following, showsTranslation: showsTranslations, animateWords: animateWords,
              positionMs: { positionMs() }
            ) {
              let target = Double(line.startMs)
              let now = Date()
              pendingSeek = PendingSeek(
                entryId: session.current?.id, targetMs: target, fromMs: app.positionMs(),
                expiresAt: now.addingTimeInterval(1.5)
              )
              app.seek(to: target)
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
        if phase == .tracking || phase == .interacting {
          resume?.cancel()
          if phase == .interacting, following { withAnimation(Motion.fade) { following = false } }
        } else if phase == .idle, !following, !voiceOver {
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
      .task(id: clock) { await track(clock) }
      .onChange(of: index, initial: true) { before, now in
        guard following && !voiceOver else { return }
        withAnimation(before == nil ? nil : Motion.spring(reduceMotion)) { proxy.scrollTo(now ?? 0, anchor: .center) }
      }
      .onChange(of: voiceOver) { _, enabled in if enabled { resume?.cancel() } }
      .onDisappear {
        resume?.cancel()
        pendingSeek = nil
      }
    }
  }

  private func state(of offset: Int) -> LyricLineView.State {
    guard let index else { return .future }
    return offset == index ? .current : offset < index ? .past : .future
  }

  /// A seek, rate change, new entry, pause or stall cancels the outstanding boundary sleep.
  private struct LineClock: Equatable {
    let updatedAt: Date?
    let entryId: String?
    let positionMs: Double
    let anchorAt: Double
    let rate: Double
    let active: Bool
  }

  private struct PendingSeek: Equatable {
    let entryId: String?
    let targetMs: Double
    let fromMs: Double
    let expiresAt: Date

    func active(at now: Date, actualMs: Double, entryId: String?, sessionPositionMs: Double) -> Bool {
      guard now < expiresAt, entryId == self.entryId, abs(sessionPositionMs - targetMs) <= 500 else { return false }
      if targetMs > fromMs {
        return actualMs < targetMs
      }
      if targetMs < fromMs {
        return actualMs < targetMs || actualMs >= fromMs || actualMs > targetMs + 1500
      }
      return false
    }
  }

  private func positionMs() -> Double {
    let actual = app.positionMs()
    let session = app.snapshot.session
    if let seek = pendingSeek, seek.active(at: Date(), actualMs: actual, entryId: session.current?.id, sessionPositionMs: session.positionMs) {
      return seek.targetMs
    }
    return actual
  }

  private func track(_ clock: LineClock) async {
    guard clock.active, let client = app.session else { return }
    let duration = client.snapshot.session.current?.durationMs ?? 0
    while !Task.isCancelled {
      let session = client.snapshot.session
      let actual = app.positionMs()
      let position: Double
      if let seek = pendingSeek {
        if seek.active(at: Date(), actualMs: actual, entryId: session.current?.id, sessionPositionMs: session.positionMs) {
          position = seek.targetMs
        } else {
          pendingSeek = nil
          position = actual
        }
      } else {
        position = actual
      }
      let now = lyrics.lineIndex(at: position)
      if index != now { index = now }
      let next = (now ?? -1) + 1
      guard clock.rate > 0, lyrics.lines.indices.contains(next) else { return }
      let boundary = lyrics.lines[next].startMs
      guard duration <= 0 || boundary <= duration else { return }
      let delayMs = (Double(boundary) - position) / clock.rate
      let sleepMs = pendingSeek != nil ? min(delayMs, 100) : delayMs
      do { try await Task.sleep(for: .milliseconds(max(20, sleepMs))) } catch { return }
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
      guard !Task.isCancelled, !voiceOver else { return }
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
  let animateWords: Bool
  let positionMs: () -> Double
  let seek: () -> Void

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    Button(action: seek) {
      VStack(alignment: .leading, spacing: 3) {
        if line.text.trimmingCharacters(in: .whitespaces).isEmpty {
          GapDots(start: line.startMs, end: next, current: state == .current, animated: animateWords, positionMs: positionMs)
        } else if state == .current, let words = line.words, !words.isEmpty, !dimmed && !reduceMotion {
          if animateWords {
            TimelineView(.animation(minimumInterval: 1 / 24)) { _ in
              sungWords(words, at: positionMs())
            }
          } else {
            sungWords(words, at: positionMs())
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
  let animated: Bool
  let positionMs: () -> Double

  var body: some View {
    Group {
      if current && animated {
        TimelineView(.animation(minimumInterval: 1 / 20)) { context in
          dots(progress: progressNow, time: context.date.timeIntervalSinceReferenceDate)
        }
      } else {
        dots(progress: current ? progressNow : 0, time: nil)
      }
    }
    .padding(.vertical, 6)
    .accessibilityLabel("Instrumental break")
  }

  private func dots(progress: Double, time: TimeInterval?) -> some View {
    HStack(spacing: 6) {
      ForEach(0..<3, id: \.self) { dot in
        let lit = current && progress > Double(dot) / 3
        let breath = time.map { 0.85 + 0.15 * sin($0 * 3 + Double(dot)) } ?? 1
        Circle()
          .fill(.white.opacity(lit ? 1 : 0.35))
          .frame(width: 8, height: 8)
          .scaleEffect(breath)
      }
    }
  }

  private var progressNow: Double {
    guard let end, end > start else { return 0 }
    return (positionMs() - Double(start)) / Double(end - start)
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
