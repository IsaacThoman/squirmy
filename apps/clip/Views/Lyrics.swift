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
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.colorSchemeContrast) private var contrast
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
        timed(lyrics)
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

  private func timed(_ lyrics: Lyrics) -> some View {
    TimelineView(.animation(minimumInterval: 0.1, paused: !running)) { tick in
      let time = client.position(at: tick.date)
      let current = lyrics.lineIndex(at: time)
      GeometryReader { area in
        ScrollViewReader { proxy in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
              ForEach(lyrics.lines.indices, id: \.self) { index in
                line(lyrics.lines[index], distance: index - (current ?? -1), time: time)
                  .id(index)
              }
            }
            .frame(maxWidth: 530, alignment: .leading)
            .padding(.leading, 24).padding(.trailing, 16)
            .padding(.top, area.size.height * 0.32)
            .padding(.bottom, area.size.height * 0.68)
          }
          .scrollIndicators(.hidden)
          .onAppear { if let current { proxy.scrollTo(current, anchor: UnitPoint(x: 0.5, y: 0.32)) } }
          .onChange(of: browsing || voiceOver ? nil : current) { line in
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
    }
  }

  private func line(_ line: LyricLine, distance: Int, time: Double) -> some View {
    let strong = contrast == .increased
    let away = abs(distance)
    let steps = distance > 0
      ? (strong ? [0.82, 0.7, 0.62] : [0.66, 0.48, 0.38, 0.32, 0.28])
      : (strong ? [0.62] : [0.42, 0.32, 0.26])
    let opacity = browsing ? (strong ? 0.75 : 0.62) : steps[min(steps.count - 1, max(0, away - 1))]
    let blur: CGFloat = strong || browsing || distance == 0 || distance == 1
      ? 0 : min(2.75, CGFloat(away - (distance > 0 ? 1 : 0)) * 0.55 + 0.4)
    return Button {
      client.seek(Double(line.startMs), ifEntryId: entry.id)
    } label: {
      VStack(alignment: .leading, spacing: 4) {
        Text(words(line, at: distance == 0 ? time : nil)).font(.largeTitle.bold())
        if translation, let other = line.translation, !other.isEmpty {
          Text(other).font(.title3.weight(.semibold)).foregroundStyle(.white.opacity(0.85))
        }
      }
      .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .opacity(distance == 0 ? 1 : opacity)
    .blur(radius: blur)
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.42), value: distance)
    .accessibilityAddTraits(distance == 0 ? .isSelected : [])
  }

  /// Colour runs in the original line to preserve punctuation, spacing and wrapping.
  private func words(_ line: LyricLine, at time: Double?) -> AttributedString {
    var text = AttributedString(line.text.isEmpty ? "•••" : line.text)
    guard let time, let words = line.words else { return text }
    var start = text.startIndex
    for word in words where !word.text.isEmpty {
      guard let range = text[start...].range(of: word.text) else { continue }
      if Double(word.startMs) > time { text[range].foregroundColor = .white.opacity(0.45) }
      start = range.upperBound
    }
    return text
  }
}
