import SwiftUI

enum JamPlayerPage { case cover, lyrics, queue }

struct JamTransport: View {
  let live: JamSnapshot
  let layout: JamPlayerLayout
  let page: JamPlayerPage
  let show: (JamPlayerPage) -> Void
  let session: () -> Void
  @EnvironmentObject private var client: JamClient

  var body: some View {
    let entry = live.state.current
    let running = live.state.playing && !live.state.stalled
    let primary: CGFloat = layout.large ? 80 : layout.compact ? 56 : 66
    let skip: CGFloat = layout.large ? 34 : 27
    VStack(spacing: 0) {
      JamProgressSlider(
        version: live.version,
        running: running,
        rate: live.state.rate,
        maximum: Double(entry?.durationMs ?? 0),
        large: layout.large,
        position: { client.position(at: $0) }
      ) { time in
        if let entry { client.seek(time, ifEntryId: entry.id) }
      }
      .id(entry?.id)
      .disabled(!client.connected || entry == nil)
      HStack(spacing: 0) {
        Spacer(minLength: 0)
        skipButton("Previous track", "backward.fill", size: skip, action: .previous())
        Spacer(minLength: 0)
        JamPlayButton(live: live, size: layout.large ? 52 : 40, width: primary)
        Spacer(minLength: 0)
        skipButton("Next track", "forward.fill", size: skip, action: .next)
        Spacer(minLength: 0)
      }
      .padding(.top, layout.buttonsTop)
      .padding(.bottom, layout.buttonsBottom)
      .disabled(!client.connected || (entry == nil && !live.canPlayQueue))
      HStack(spacing: 0) {
        Image(systemName: "speaker.fill").font(.system(size: layout.large ? 16 : 13))
          .frame(width: layout.large ? 16 : 13).padding(.leading, -2).padding(.trailing, 10)
          .accessibilityHidden(true)
        JamSlider(value: live.volume, maximum: 1, label: "Volume, \(live.deviceName ?? "No playback device")") {
          client.volume($0, ifOutputId: live.outputId)
        }
        .id(live.outputId)
        .disabled(live.deviceName == nil || !client.connected)
        Image(systemName: "speaker.wave.3.fill").font(.system(size: layout.large ? 16 : 12))
          .frame(width: layout.large ? 19 : 15).padding(.leading, 11).padding(.trailing, -1)
          .accessibilityHidden(true)
      }
      .foregroundStyle(.white.opacity(0.75))
      GeometryReader { footerSize in
        let side = footerSize.size.width / 3.4
        HStack(alignment: .top, spacing: 0) {
          footer(.lyrics, symbol: "quote.bubble", name: "lyrics")
            .disabled(entry == nil)
            .frame(width: side)
          Button(action: session) {
            VStack(spacing: 4) {
              Image(systemName: live.outputSymbol).font(.system(size: 21))
              Text(live.deviceName ?? "No playback device")
                .font(.caption2.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
          }
          .frame(height: 44)
          .accessibilityLabel("Playback device: \(live.deviceName ?? "None")")
          .accessibilityHint("Listening with \(live.hostName). Shows people and session options.")
          footer(.queue, symbol: "list.bullet", name: "queue")
            .frame(width: side)
        }
      }
      .frame(height: 56)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .padding(.top, layout.footerTop)
    }
    .buttonStyle(.plain)
    .foregroundStyle(.white)
    .padding(.horizontal, layout.tablet ? 24 : 32)
    .padding(.top, layout.compact ? 2 : 8)
    .padding(.bottom, layout.compact ? 2 : 6)
    .frame(maxWidth: layout.tablet ? .infinity : 500)
  }

  private func skipButton(_ name: String, _ icon: String, size: CGFloat, action: SessionCommand) -> some View {
    Button {
      UISelectionFeedbackGenerator().selectionChanged()
      client.send(action)
    } label: {
      Image(systemName: icon).font(.system(size: size))
        .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .accessibilityLabel(name)
  }

  private func footer(_ target: JamPlayerPage, symbol: String, name: String) -> some View {
    let active = page == target
    return Button { show(target) } label: {
      Image(systemName: symbol)
        .font(.system(size: layout.large ? 26 : 22))
        .foregroundStyle(active ? Color.black : .white.opacity(0.75))
        .frame(width: 36, height: 36)
        .background(active ? Color.white.opacity(0.75) : .clear, in: Circle())
        .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .accessibilityLabel(active ? "Hide \(name)" : "Show \(name)")
    .accessibilityAddTraits(active ? .isSelected : [])
    .frame(maxWidth: .infinity)
  }
}

struct JamPlayButton: View {
  let live: JamSnapshot
  let size: CGFloat
  let width: CGFloat
  @EnvironmentObject private var client: JamClient

  var body: some View {
    let playing = live.state.playing
    let busy = live.state.stalled || live.state.current?.state == .preparing
    Button {
      UISelectionFeedbackGenerator().selectionChanged()
      client.send(playing ? .pause : .play())
    } label: {
      ZStack {
        if busy {
          ProgressView().controlSize(size > 30 ? .large : .regular)
        } else {
          Image(systemName: playing ? "pause.fill" : "play.fill").font(.system(size: size))
        }
      }
      .frame(width: width, height: width)
      .contentShape(Rectangle())
    }
    .accessibilityLabel(playing ? "Pause" : "Play")
    .accessibilityValue(busy ? "Loading" : "")
    .disabled(!client.connected)
  }
}

/// Isolates the 8 Hz progress fill from the 1 Hz time labels so elapsed/remaining
/// text does not format and re-layout at the bar's animation cadence.
private struct JamProgressSlider: View {
  let version: Int
  let running: Bool
  let rate: Double
  let maximum: Double
  let large: Bool
  let position: (Date) -> Double
  let commit: (Double) -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.layoutDirection) private var direction
  @GestureState private var active = false
  @State private var start: Double?
  @State private var point: JamScrub?
  @State private var landing: Double?

  private var overrideMs: Double? {
    point.map { $0.fraction * maximum } ?? landing
  }

  private func clamped(_ ms: Double) -> Double {
    min(max(0, ms), max(0, maximum))
  }

  private func liveFraction(at date: Date) -> Double {
    guard maximum > 0 else { return 0 }
    return clamped(overrideMs ?? position(date)) / maximum
  }

  var body: some View {
    let rtl = direction == .rightToLeft
    let stretch = (point?.stretch ?? 0) * (rtl ? -1 : 1)
    let tickRunning = running && overrideMs == nil
    let labelInterval = 1.0 / max(0.5, rate)
    VStack(spacing: -1) {
      GeometryReader { geometry in
        let width = geometry.size.width
        let length = width + abs(stretch)
        Group {
          if tickRunning {
            TimelineView(.animation(minimumInterval: 1 / 8)) { tick in
              track(length: length, fraction: liveFraction(at: tick.date))
            }
          } else {
            track(length: length, fraction: liveFraction(at: Date()))
          }
        }
        .frame(width: length, height: active ? 10 : 6)
        .offset(x: rtl ? max(0, -stretch) : min(0, stretch))
        .frame(width: width, height: 44, alignment: .leading)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
          .updating($active) { _, state, _ in state = true }
          .onChanged { gesture in
            guard maximum > 0 else { return }
            let current = liveFraction(at: Date())
            let origin = start ?? current
            start = origin
            let next = JamScrub(start: origin, translation: gesture.translation.width, width: width, rtl: rtl)
            if (next.fraction == 0 && current > 0) || (next.fraction == 1 && current < 1) {
              UISelectionFeedbackGenerator().selectionChanged()
            }
            point = next
          }
          .onEnded { _ in
            if let point { submit(point.fraction * maximum) }
            release()
          })
      }
      .frame(height: 44)
      .padding(.vertical, -8)
      Group {
        if tickRunning {
          TimelineView(.periodic(from: .now, by: labelInterval)) { tick in
            timeLabels(shown: clamped(position(tick.date)))
          }
        } else {
          timeLabels(shown: clamped(overrideMs ?? position(Date())))
        }
      }
      .font((large ? Font.subheadline : .caption).monospacedDigit().weight(.semibold))
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .lineLimit(1)
      .foregroundStyle(.white.opacity(active ? 1 : 0.58))
      .padding(.horizontal, 1)
      .allowsHitTesting(false)
    }
    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: active)
    .onChange(of: active) { dragging in if !dragging { release() } }
    .onChange(of: version) { _ in
      if let landing, abs(position(Date()) - landing) < 1_500 { self.landing = nil }
    }
    .task(id: landing) {
      guard landing != nil else { return }
      try? await Task.sleep(for: .milliseconds(2500))
      if !Task.isCancelled { landing = nil }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Playback Position")
    .modifier(JamAccessibilityTime(active: voiceOver && tickRunning, interval: labelInterval) { date in
      formatDuration(clamped(overrideMs ?? position(date)))
    })
    .accessibilityAdjustableAction { adjustment in
      let current = clamped(overrideMs ?? position(Date()))
      submit(min(max(0, current + (adjustment == .increment ? 10_000 : -10_000)), maximum))
    }
    .disabled(maximum <= 0)
  }

  private func track(length: CGFloat, fraction: Double) -> some View {
    Capsule()
      .fill(Color.white.opacity(0.36))
      .overlay(alignment: .leading) {
        Rectangle().fill(Color.white).frame(width: length * fraction)
      }
      .clipShape(Capsule())
  }

  private func timeLabels(shown: Double) -> some View {
    HStack {
      Text(formatDuration(shown))
        .scaleEffect(active && !reduceMotion ? 1.12 : 1, anchor: .topLeading)
      Spacer()
      if maximum > 0 {
        Text(formatRemaining(positionMs: shown, durationMs: maximum))
          .scaleEffect(active && !reduceMotion ? 1.12 : 1, anchor: .topTrailing)
      }
    }
  }

  private func submit(_ next: Double) {
    landing = next
    commit(next)
  }

  private func release() {
    start = nil
    point = nil
  }
}

private struct JamAccessibilityTime: ViewModifier {
  let active: Bool
  let interval: Double
  let text: (Date) -> String

  func body(content: Content) -> some View {
    if active {
      TimelineView(.periodic(from: .now, by: interval)) { tick in
        content.accessibilityValue(text(tick.date))
      }
    } else {
      content.accessibilityValue(text(Date()))
    }
  }
}

/// The 44pt interaction target takes 28pt in the layout, like TransportSlider.
/// A drag sends one command on release, with a short optimistic hold until
/// the host acknowledges the new volume.
private struct JamSlider: View {
  let value: Double
  let maximum: Double
  let label: String
  let commit: (Double) -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.layoutDirection) private var direction
  @GestureState private var active = false
  @State private var start: Double?
  @State private var point: JamScrub?
  @State private var landing: Double?

  var body: some View {
    let held = point.map { $0.fraction * maximum } ?? landing ?? value
    let shown = min(max(0, held), max(0, maximum))
    let fraction = maximum > 0 ? shown / maximum : 0
    let rtl = direction == .rightToLeft
    let stretch = (point?.stretch ?? 0) * (rtl ? -1 : 1)
    GeometryReader { geometry in
      let width = geometry.size.width
      let length = width + abs(stretch)
      Capsule()
        .fill(Color.white.opacity(0.36))
        .overlay(alignment: .leading) {
          Rectangle().fill(Color.white).frame(width: length * fraction)
        }
        .clipShape(Capsule())
        .frame(width: length, height: active ? 10 : 6)
        .offset(x: rtl ? max(0, -stretch) : min(0, stretch))
        .frame(width: width, height: 44, alignment: .leading)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
          .updating($active) { _, state, _ in state = true }
          .onChanged { gesture in
            guard maximum > 0 else { return }
            let origin = start ?? fraction
            start = origin
            let next = JamScrub(start: origin, translation: gesture.translation.width, width: width, rtl: rtl)
            if (next.fraction == 0 && fraction > 0) || (next.fraction == 1 && fraction < 1) {
              UISelectionFeedbackGenerator().selectionChanged()
            }
            point = next
          }
          .onEnded { _ in
            if let point { submit(point.fraction * maximum) }
            release()
          })
    }
    .frame(height: 44)
    .padding(.vertical, -8)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: active)
    .onChange(of: active) { dragging in if !dragging { release() } }
    .onChange(of: value) { next in
      if let landing, abs(next - landing) < 0.01 { self.landing = nil }
    }
    .task(id: landing) {
      guard landing != nil else { return }
      try? await Task.sleep(for: .milliseconds(2500))
      if !Task.isCancelled { landing = nil }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label)
    .accessibilityValue(shown.formatted(.percent.precision(.fractionLength(0))))
    .accessibilityAdjustableAction { adjustment in
      submit(min(max(0, shown + (adjustment == .increment ? 0.1 : -0.1)), maximum))
    }
    .disabled(maximum <= 0)
  }

  private func submit(_ next: Double) {
    landing = next
    commit(next)
  }

  private func release() {
    start = nil
    point = nil
  }
}
