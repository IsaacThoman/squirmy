import SwiftUI
import UIKit

struct JamTransport: View {
  let live: JamSnapshot
  let layout: JamPlayerLayout
  let page: JamPlayerPage
  let show: (JamPlayerPage) -> Void
  let session: () -> Void
  let busy: Bool
  var tabletWidth: CGFloat? = nil
  /// The player keeps its place while collapsed, where the clock has no one to show.
  var ticking = true
  var onTouch: () -> Void = {}
  var onDraggingChange: (Bool) -> Void = { _ in }
  @EnvironmentObject private var client: JamClient
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.dynamicTypeSize) private var type

  private static func playSize(_ layout: JamPlayerLayout) -> CGFloat {
    layout.large ? 80 : layout.compact ? 56 : 66
  }

  // The 44 pt format button ends 14 pt below its badge.
  private static let timeRow: CGFloat = 8 + 44
  static func height(_ layout: JamPlayerLayout) -> CGFloat {
    let buttons = max(0, layout.buttonsTop - 14) + playSize(layout) + layout.buttonsBottom
    return 28 + timeRow + buttons + 28 + layout.footerTop + 56 + (layout.compact ? 4 : 14)
  }

  var body: some View {
    let entry = live.state.current
    let now = Date()
    let clock = PlaybackClock(positionMs: client.position(at: now), at: now.timeIntervalSince1970 * 1000,
                              rate: ticking && live.state.playing && !live.state.stalled ? live.state.rate : 0,
                              durationMs: Double(entry?.durationMs ?? 0))
    let primary = Self.playSize(layout)
    let skip: CGFloat = layout.large ? 34 : 27
    VStack(spacing: 0) {
      JamSlider(clock: clock, large: layout.large, label: "Playback position",
                onTouch: onTouch, onDraggingChange: onDraggingChange) { time in
        if let entry { client.seek(time, ifEntryId: entry.id) }
      }
      .id(entry?.id)
      .frame(height: 36 + Self.timeRow)
      .padding(.top, -8)
      .disabled(!client.connected || entry?.state != .ready || clock.durationMs <= 0)
      .overlay(alignment: .bottom) {
        if let format = live.streamFormat {
          let scale = min(1.6, LyricBreaks.fontScale(for: UIContentSizeCategory(type)))
          let timeWidth = (layout.large ? 15.0 : 12.0) * scale * (clock.durationMs >= 3_600_000 ? 4.4 : 3.5)
          Button {
            onTouch()
            UISelectionFeedbackGenerator().selectionChanged()
            client.trackSheet = .info
          } label: {
            Text(format.label).font(.system(size: 11 * scale, weight: .semibold)).tracking(0.2)
              .lineLimit(1).foregroundStyle(.white.opacity(0.85))
              .frame(minHeight: 14 * scale).padding(.horizontal, 6).padding(.vertical, 2)
              .background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 5))
              .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(format.accessibilityLabel)
          .accessibilityHint("Shows track info")
          .padding(.horizontal, ceil(timeWidth) + 6)
        }
      }
      HStack(spacing: 0) {
        Spacer(minLength: 0)
        skipButton("Previous track", "backward.fill", size: skip, action: .previous())
        Spacer(minLength: 0)
        JamPlayButton(live: live, size: layout.large ? 52 : 40, width: primary, busy: busy)
        Spacer(minLength: 0)
        skipButton("Next track", "forward.fill", size: skip, action: .next)
        Spacer(minLength: 0)
      }
      .padding(.top, max(0, layout.buttonsTop - 14))
      .padding(.bottom, layout.buttonsBottom)
      .disabled(!client.connected || (entry == nil && !live.canPlayQueue))
      HStack(spacing: 0) {
        Image(systemName: "speaker.fill").font(.system(size: layout.large ? 16 : 13))
          .frame(width: layout.large ? 16 : 13).padding(.leading, -2).padding(.trailing, 10)
          .accessibilityHidden(true)
        JamSlider(volume: live.volume, label: "Volume, \(live.deviceName ?? "No playback device")",
                  onTouch: onTouch, onDraggingChange: onDraggingChange) {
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
            .frame(width: side, alignment: .trailing)
          VStack(spacing: 5) {
            Image(systemName: live.outputSymbol).font(.system(size: layout.large ? 25 : 21))
            Text(live.deviceName ?? "No playback device")
              .font(.caption2.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
          }
          .frame(maxWidth: .infinity, minHeight: 44)
          .jamOutputButton(live, session: session)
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
    .gesture(TransportTouch(enabled: page == .lyrics, onTouch: onTouch))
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
    // As in IconButton, the new state has a fresh button. Otherwise
    // SwiftUI carries the old press highlight into the selected circle.
    .id(active)
  }
}

extension View {
  /// The guest controls the host's device. Both gestures open the shared session.
  func jamOutputButton(_ live: JamSnapshot, session: @escaping () -> Void, mini: Bool = false) -> some View {
    let device = live.deviceName.flatMap { $0.isEmpty ? nil : $0 }
    let label = device.map { mini ? "Playing on \($0)" : "Playback device: \($0)" } ?? "No playback device"
    return contentShape(Rectangle())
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
      .accessibilityLabel(label)
      .accessibilityHint("Listening with \(live.hostName). Shows people and session options.")
      .accessibilityAction { session() }
  }
}

/// Refresh the timed lyrics' controls on touch-down, even when the finger stays on a button.
/// Never recognize a gesture of our own or compete with the sliders and the dismissal pan.
private struct TransportTouch: UIGestureRecognizerRepresentable {
  let enabled: Bool
  let onTouch: () -> Void

  final class Observer: UIGestureRecognizer {
    var onTouch: (() -> Void)?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
      onTouch?()
      state = .failed
    }
  }

  func makeUIGestureRecognizer(context: Context) -> Observer { Observer() }
  func updateUIGestureRecognizer(_ gesture: Observer, context: Context) {
    gesture.isEnabled = enabled
    gesture.onTouch = onTouch
  }
}

struct JamPlayButton: View {
  let live: JamSnapshot
  let size: CGFloat
  let width: CGFloat
  let busy: Bool
  @EnvironmentObject private var client: JamClient

  var body: some View {
    let playing = live.state.playing
    Button {
      UISelectionFeedbackGenerator().selectionChanged()
      client.send(client.live?.state.playing == true ? .pause : .play())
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
      .animation(nil, value: playing)
    }
    .accessibilityLabel(busy ? "Loading. Pause" : playing ? "Pause" : "Play")
    .disabled(!client.connected)
  }
}

private struct JamSlider: UIViewRepresentable {
  var clock: PlaybackClock?
  var large = false
  var volume: Double?
  let label: String
  let onTouch: () -> Void
  let onDraggingChange: (Bool) -> Void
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
    view.onDraggingChange = onDraggingChange
    view.update(clock: clock, volume: volume, highContrast: high, fontSize: (large ? 15 : 12) * min(1.6, scale))
  }

  static func dismantleUIView(_ view: JamSliderControl, coordinator: ()) {
    view.cancelDrag(async: true)
  }
}

/// One 44 pt touch surface for either slider. UIKit keeps gestures and the
/// ticking clock off the SwiftUI render path. Only volume streams during a
/// drag. A seek is committed exactly once, on release.
private final class JamSliderControl: UIControl {
  private let bar = SliderBarView()
  private let times: ScrubberTimesView?
  private var clock: PlaybackClock?
  private var volume = 0.0
  private var drag: JamSliderDrag?
  private var isDragging = false
  private var lastTouch = Date.distantPast
  private var landing: Double?
  private var timeout: Task<Void, Never>?
  private var volumeWindow: Task<Void, Never>?
  private var lastVolume: Double?
  var commit: (Double) -> Void = { _ in }
  var onTouch: () -> Void = {}
  var onDraggingChange: (Bool) -> Void = { _ in }

  override var isEnabled: Bool {
    didSet { updateEnabledState() }
  }

  init(scrubber: Bool) {
    times = scrubber ? ScrubberTimesView() : nil
    super.init(frame: .zero)
    isAccessibilityElement = true
    updateEnabledState()
    // A sideways drag is the slider's alone, and a downward one the player's.
    let pan = JamPan.Recognizer(target: self, action: #selector(panned(_:)))
    pan.limits = .slider
    pan.maximumNumberOfTouches = 1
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

  private func updateEnabledState() {
    accessibilityTraits = isEnabled ? .adjustable : [.adjustable, .notEnabled]
    alpha = isEnabled ? 1 : 0.45
  }

  private func touch() {
    lastTouch = Date()
    onTouch()
  }

  private func setDragging(_ next: Bool, async: Bool = false) {
    guard isDragging != next else { return }
    isDragging = next
    if async {
      let notify = onDraggingChange
      DispatchQueue.main.async { notify(next) }
    } else {
      onDraggingChange(next)
    }
  }

  func cancelDrag(async: Bool = false) {
    drag = nil
    volumeWindow?.cancel()
    volumeWindow = nil
    setDragging(false, async: async)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    bar.frame = CGRect(x: 0, y: 0, width: bounds.width, height: 44)
    times?.frame = CGRect(x: 1, y: 36, width: max(0, bounds.width - 2), height: 52)
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    bar.frame.contains(point)
  }

  // The time labels share this control's clock but not its touch surface.
  // Leave the format button between them reachable by direct exploration.
  override var accessibilityFrame: CGRect {
    get { UIAccessibility.convertToScreenCoordinates(bar.frame, in: self) }
    set { super.accessibilityFrame = newValue }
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
      cancelDrag(async: true)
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
      let duration = drag?.maximum ?? maximum
      bar.held = point.map { Float($0.fraction) }
      if active, let previous = times?.clock, !previous.moving, previous.durationMs == duration,
         floor(previous.positionMs / 1000) == floor(shown / 1000),
         ceil((duration - previous.positionMs) / 1000) == ceil((duration - shown) / 1000) { return }
      let frozen = active || landing != nil
      let displayed = frozen ? PlaybackClock(positionMs: shown, at: 0, rate: 0, durationMs: duration) : clock
      bar.clock = displayed
      times?.clock = displayed
    } else {
      bar.value = Float(shown)
    }
  }

  @objc private func panned(_ pan: UIPanGestureRecognizer) {
    switch pan.state {
    case .began:
      guard isEnabled, maximum > 0, bounds.width > 0 else { return }
      drag = JamSliderDrag(fraction: shown / maximum, maximum: maximum, width: bounds.width,
                           rtl: effectiveUserInterfaceLayoutDirection == .rightToLeft)
      lastVolume = nil
      setDragging(true)
      touch()
      display()
    case .changed, .ended:
      guard drag != nil else { return }
      drag?.move(pan.translation(in: window).x)
      if drag?.reachedEnd == true { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
      display()
      if pan.state == .ended {
        finish(cancelled: false)
      } else {
        if Date().timeIntervalSince(lastTouch) >= 1.5 { touch() }
        if clock == nil { previewVolume() }
      }
    case .cancelled, .failed: finish(cancelled: true)
    default: break
    }
  }

  // Include the last movement when the finger stops moving but stays down.
  private func previewVolume() {
    guard volumeWindow == nil, let value = drag?.release(), lastVolume != value else { return }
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
    let value = drag?.release(cancelled: cancelled)
    cancelDrag()
    touch()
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
    guard isEnabled else { return }
    touch()
    submit(min(maximum, shown + (clock == nil ? 0.1 : 10_000)))
  }

  override func accessibilityDecrement() {
    guard isEnabled else { return }
    touch()
    submit(max(0, shown - (clock == nil ? 0.1 : 10_000)))
  }
}
