import SwiftUI
import UIKit

enum JamPlayerPage { case cover, lyrics, queue }

struct JamTransport: View {
  let live: JamSnapshot
  let layout: JamPlayerLayout
  let page: JamPlayerPage
  let show: (JamPlayerPage) -> Void
  let session: () -> Void
  var tabletWidth: CGFloat? = nil
  var onTouch: () -> Void = {}
  @EnvironmentObject private var client: JamClient
  @Environment(\.colorSchemeContrast) private var contrast

  private static func playSize(_ layout: JamPlayerLayout) -> CGFloat {
    layout.large ? 80 : layout.compact ? 56 : 66
  }

  // Keep the same time row even though the guest receives no private stream format.
  // In the player its 44 pt button ends 14 pt below the format badge.
  private static let timeRow: CGFloat = 8 + 44
  static func height(_ layout: JamPlayerLayout) -> CGFloat {
    let buttons = max(0, layout.buttonsTop - 14) + playSize(layout) + layout.buttonsBottom
    return 28 + timeRow + buttons + 28 + layout.footerTop + 56 + (layout.compact ? 4 : 14)
  }

  var body: some View {
    let entry = live.state.current
    let now = Date()
    let clock = PlaybackClock(positionMs: client.position(at: now), at: now.timeIntervalSince1970 * 1000,
                              rate: live.state.playing && !live.state.stalled ? live.state.rate : 0,
                              durationMs: Double(entry?.durationMs ?? 0))
    let primary = Self.playSize(layout)
    let skip: CGFloat = layout.large ? 34 : 27
    VStack(spacing: 0) {
      JamSlider(clock: clock, large: layout.large, label: "Playback position", onTouch: onTouch) { time in
        if let entry { client.seek(time, ifEntryId: entry.id) }
      }
      .id(entry?.id)
      .frame(height: 36 + Self.timeRow)
      .padding(.top, -8)
      .disabled(!client.connected || clock.durationMs <= 0)
      HStack(spacing: 0) {
        Spacer(minLength: 0)
        skipButton("Previous track", "backward.fill", size: skip, action: .previous())
        Spacer(minLength: 0)
        JamPlayButton(live: live, size: layout.large ? 52 : 40, width: primary)
        Spacer(minLength: 0)
        skipButton("Next track", "forward.fill", size: skip, action: .next)
        Spacer(minLength: 0)
      }
      .padding(.top, max(0, layout.buttonsTop - 14))
      .padding(.bottom, layout.buttonsBottom)
      .disabled(!client.connected || (entry == nil && !live.canPlayQueue))
      HStack(spacing: 0) {
        Image(systemName: "speaker.fill").accessibilityHidden(true).font(.system(size: layout.large ? 16 : 13))
          .frame(width: layout.large ? 16 : 13).padding(.leading, -2).padding(.trailing, 10)
          .accessibilityHidden(true)
        JamSlider(volume: live.volume, label: "Volume, \(live.deviceName ?? "No playback device")", onTouch: onTouch) {
          client.volume($0, ifOutputId: live.outputId)
        }
        .id(live.outputId ?? live.deviceName)
        .frame(height: 44)
        .padding(.vertical, -8)
        .disabled(live.deviceName == nil || !client.connected)
        Image(systemName: "speaker.wave.3.fill").font(.system(size: layout.large ? 12 : 9))
          .frame(width: layout.large ? 19 : 15).padding(.leading, 11).padding(.trailing, -1)
          .accessibilityHidden(true)
      }
      .foregroundStyle(muted)
      GeometryReader { footerSize in
        // Centre the two page switches on Previous and Next, including on iPad.
        let side = max(44, (footerSize.size.width - primary - 88) / 4 + 44)
        HStack(alignment: .top, spacing: 0) {
          footer(.lyrics, symbol: "quote.bubble", name: "lyrics")
            .disabled(entry == nil)
            .frame(width: side, alignment: .trailing)
          VStack(spacing: 5) {
            Image(systemName: live.outputSymbol).font(.system(size: layout.large ? 25 : 21))
            Text(live.deviceName ?? "No playback device")
              .font(.caption2.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
          }
          .frame(maxWidth: .infinity, minHeight: 44)
          .contentShape(Rectangle())
          .onTapGesture {
            UISelectionFeedbackGenerator().selectionChanged()
            session()
          }
          .onLongPressGesture(minimumDuration: 0.4) {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            session()
          }
          .accessibilityElement(children: .ignore)
          .accessibilityAddTraits(.isButton)
          .accessibilityLabel("Playback device: \(live.deviceName ?? "None")")
          .accessibilityHint("Listening with \(live.hostName). Shows people and session options.")
          .accessibilityAction { session() }
          footer(.queue, symbol: "list.bullet", name: "queue")
            .frame(width: side, alignment: .leading)
        }
      }
      .frame(height: 56)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .padding(.top, layout.footerTop)
    }
    .buttonStyle(.plain)
    .foregroundStyle(.white)
    .padding(.horizontal, tabletWidth == nil ? 32 : 24)
    .padding(.top, layout.compact ? 2 : 8)
    .padding(.bottom, layout.compact ? 2 : 6)
    .frame(maxWidth: tabletWidth ?? 500)
  }

  private var muted: Color { .white.opacity(contrast == .increased ? 0.88 : 0.75) }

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
        .font(.system(size: (layout.large ? 26 : 22) * (active ? 0.82 : 1)))
        .foregroundStyle(active ? Color.black : muted)
        .frame(width: 36, height: 36)
        .background(active ? muted : .clear, in: Circle())
        .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .accessibilityLabel(active ? "Hide \(name)" : "Show \(name)")
    .accessibilityAddTraits(active ? .isSelected : [])
  }
}

struct JamPlayButton: View {
  let live: JamSnapshot
  let size: CGFloat
  let width: CGFloat
  @EnvironmentObject private var client: JamClient
  @State private var loading: String?

  var body: some View {
    let playing = live.state.playing
    let waiting = playing && (live.state.stalled || live.state.current?.state == .preparing)
      ? live.state.current?.id : nil
    let busy = waiting != nil && loading == waiting
    Button {
      UISelectionFeedbackGenerator().selectionChanged()
      client.send(playing ? .pause : .play())
    } label: {
      ZStack {
        if busy {
          ProgressView().controlSize(size >= 32 ? .large : .regular)
        } else {
          Image(systemName: playing ? "pause.fill" : "play.fill").font(.system(size: size))
        }
      }
      .frame(width: width, height: width)
      .contentShape(Rectangle())
    }
    .accessibilityLabel(busy ? "Loading. Pause" : playing ? "Pause" : "Play")
    .disabled(!client.connected)
    .task(id: waiting) {
      // Avoid flashing a spinner during a normal start or brief stall (loading.ts).
      loading = nil
      guard let waiting else { return }
      try? await Task.sleep(for: .seconds(6))
      if !Task.isCancelled { loading = waiting }
    }
  }
}

private struct JamSlider: UIViewRepresentable {
  var clock: PlaybackClock?
  var large = false
  var volume: Double?
  let label: String
  let onTouch: () -> Void
  let commit: (Double) -> Void
  @Environment(\.isEnabled) private var enabled
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.dynamicTypeSize) private var type

  func makeUIView(context: Context) -> JamSliderControl {
    JamSliderControl(scrubber: clock != nil)
  }

  func updateUIView(_ view: JamSliderControl, context: Context) {
    let high = contrast == .increased
    let scale = LyricBreaks.fontScale(for: UIContentSizeCategory(type))
    view.isEnabled = enabled
    view.accessibilityLabel = label
    view.commit = commit
    view.onTouch = onTouch
    view.update(clock: clock, volume: volume, highContrast: high, fontSize: (large ? 15 : 12) * min(1.6, scale))
  }
}

/// One 44 pt touch surface for either slider. UIKit keeps gestures and the
/// ticking clock off the SwiftUI render path. Only volume streams during a
/// drag. A seek is committed exactly once, on release.
private final class JamSliderControl: UIControl, UIGestureRecognizerDelegate {
  private let bar = SliderBarView()
  private let times: ScrubberTimesView?
  private var clock: PlaybackClock?
  private var volume = 0.0
  private var touchOrigin: CGPoint = .zero
  private var drag: JamSliderDrag?
  private var landing: Double?
  private var timeout: Task<Void, Never>?
  private var volumeWindow: Task<Void, Never>?
  private var lastVolume: Double?
  var commit: (Double) -> Void = { _ in }
  var onTouch: () -> Void = {}

  init(scrubber: Bool) {
    times = scrubber ? ScrubberTimesView() : nil
    super.init(frame: .zero)
    isAccessibilityElement = true
    accessibilityTraits = .adjustable
    // SwiftUI's simultaneous sheet drag cancels raw UIControl tracking as
    // soon as it recognises a pan. Participate as a recognizer too, so the
    // slider keeps the entire horizontal gesture, including its release.
    let pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
    pan.maximumNumberOfTouches = 1
    pan.delegate = self
    addGestureRecognizer(pan)
    bar.tint = .white
    addSubview(bar)
    if let times {
      times.activeColor = .white
      addSubview(times)
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func layoutSubviews() {
    super.layoutSubviews()
    bar.frame = CGRect(x: 0, y: 0, width: bounds.width, height: 44)
    times?.frame = CGRect(x: 1, y: 36, width: max(0, bounds.width - 2), height: 52)
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    bar.frame.contains(point)
  }

  func update(clock: PlaybackClock?, volume: Double?, highContrast: Bool, fontSize: CGFloat) {
    // Match clock.ts. Heart, queue and presence updates must not restart two
    // timers when they report the same clock with a little network jitter.
    if let clock, self.clock?.rate != clock.rate || self.clock?.durationMs != clock.durationMs
      || abs((self.clock?.position(at: clock.at) ?? 0) - clock.positionMs) > 100 {
      self.clock = clock
    }
    self.volume = volume ?? 0
    bar.trackTint = UIColor.white.withAlphaComponent(highContrast ? 0.50 : 0.36)
    times?.fontSize = fontSize
    times?.color = UIColor.white.withAlphaComponent(highContrast ? 0.76 : 0.58)
    if !isEnabled {
      drag = nil
      volumeWindow?.cancel()
      volumeWindow = nil
    }
    if let landing, landed(landing) || !isEnabled {
      timeout?.cancel()
      self.landing = nil
    }
    display()
  }

  private var current: Double { clock?.position() ?? volume }
  private var maximum: Double { clock?.durationMs ?? 1 }
  private var shown: Double { drag?.value ?? landing ?? current }

  private func landed(_ value: Double) -> Bool {
    abs(current - value) <= (clock == nil ? 0.01 : 1500)
  }

  private func display() {
    let point = drag?.point
    let active = point != nil
    bar.active = active
    times?.active = active
    bar.stretch = point?.stretch ?? 0
    if let clock {
      // The bar follows every movement. The two labels only need a new
      // clock when the elapsed or remaining second changes (scrubStep).
      bar.held = drag?.value.map { Float(min(1, $0 / maximum)) }
      if active, let previous = times?.clock, !previous.moving, previous.durationMs == maximum,
         floor(previous.positionMs / 1000) == floor(shown / 1000),
         ceil((maximum - previous.positionMs) / 1000) == ceil((maximum - shown) / 1000) { return }
      let frozen = active || landing != nil
      let displayed = frozen ? PlaybackClock(positionMs: shown, at: 0, rate: 0, durationMs: maximum) : clock
      bar.clock = displayed
      times?.clock = displayed
    } else {
      bar.value = Float(shown)
    }
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard isEnabled, maximum > 0 else { return false }
    touchOrigin = touch.location(in: nil)
    return true
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer,
                         shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

  @objc private func panned(_ pan: UIPanGestureRecognizer) {
    switch pan.state {
    case .began:
      drag = JamSliderDrag(at: touchOrigin)
      lastVolume = nil
      fallthrough
    case .changed, .ended:
      guard var drag, isEnabled, maximum > 0 else { return }
      let starting = drag.point == nil
      guard drag.move(to: pan.location(in: nil), fraction: shown / maximum, maximum: maximum, width: bounds.width,
                      rtl: effectiveUserInterfaceLayoutDirection == .rightToLeft) else {
        finish(cancelled: true)
        return
      }
      self.drag = drag
      if drag.point != nil {
        if starting { onTouch() }
        if drag.reachedEnd { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
        display()
        if clock == nil, pan.state != .ended { previewVolume() }
      }
      if pan.state == .ended { finish(cancelled: false) }
    case .cancelled, .failed: finish(cancelled: true)
    default: break
    }
  }

  // Include the last movement when the finger stops moving but stays down.
  private func previewVolume() {
    guard volumeWindow == nil, let value = drag?.value, lastVolume != value else { return }
    lastVolume = value
    commit(value)
    volumeWindow = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(150))
      guard let self, !Task.isCancelled else { return }
      self.volumeWindow = nil
      self.previewVolume()
    }
  }

  private func finish(cancelled: Bool) {
    let value = cancelled ? nil : drag?.value
    drag = nil
    volumeWindow?.cancel()
    volumeWindow = nil
    if let value, isEnabled {
      submit(value, sent: lastVolume == value)
    } else {
      display()
    }
  }

  private func submit(_ value: Double, sent: Bool = false) {
    guard isEnabled, maximum > 0 else { return }
    timeout?.cancel()
    if !sent { commit(value) }
    // Keep both labels and bar still until the host echoes the command. A
    // refused command always gives the controls back to the live session.
    landing = landed(value) ? nil : value
    display()
    guard landing != nil else { return }
    timeout = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(2500))
      guard let self, !Task.isCancelled else { return }
      self.landing = nil
      self.display()
    }
  }

  override var accessibilityValue: String? {
    get { clock != nil ? bar.accessibilityValue : shown.formatted(.percent.precision(.fractionLength(0))) }
    set { super.accessibilityValue = newValue }
  }

  override func accessibilityIncrement() {
    onTouch()
    submit(min(maximum, shown + (clock == nil ? 0.1 : 10_000)))
  }

  override func accessibilityDecrement() {
    onTouch()
    submit(max(0, shown - (clock == nil ? 0.1 : 10_000)))
  }
}
