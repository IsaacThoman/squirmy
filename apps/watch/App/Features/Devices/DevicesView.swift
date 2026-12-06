import SwiftUI

struct DevicesView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var output = AudioOutput.shared
  @State private var moving: DeviceTarget?
  @State private var previousOutput: DeviceInfo?
  @State private var previousActiveId: String?
  @State private var failure: (target: DeviceTarget, message: String)?
  @State private var visible = false
  @AccessibilityFocusState private var failureFocused: Bool

  var body: some View {
    let activeId = moving == nil ? app.snapshot.session.activeDeviceId : previousActiveId
    let remote = moving == nil ? (app.remoteDevice ?? app.snapshot.away?.device) : previousOutput
    let devices = targets(excluding: activeId ?? app.deviceId)
    ScrollViewReader { scroll in
      ScrollView {
        VStack(alignment: .leading, spacing: ScreenSize.isCompact ? 3 : 5) {
          CurrentOutputRow(output: output, remote: remote, activeId: activeId, moving: moving != nil)
            .id("devices-top")
          if let failure {
            VStack(alignment: .leading, spacing: 5) {
              Text(failure.message)
                .font(.footnote)
                .foregroundStyle(Theme.text)
                .accessibilityFocused($failureFocused)
                .accessibilityIdentifier("devices-failure")
              Button("Try Again") { pick(failure.target) }
                .buttonStyle(.glass)
                .accessibilityHint("Tries moving playback to \(failure.target.name)")
                .accessibilityIdentifier("devices-retry")
            }
          }
          if let moving {
            Label(moving.needsWaking ? "Opening \(moving.name)…" : "Connecting to \(moving.name)…", systemImage: "arrow.trianglehead.swap")
              .font(.footnote)
              .foregroundStyle(Theme.secondary)
              .accessibilityIdentifier("devices-moving")
          }
          if !devices.isEmpty {
            section("Squirmy Connect")
            ForEach(devices) { device in
              targetRow(device)
            }
          } else {
            Text(app.isOffline ? "Connect devices appear when you’re back online." : "Open Squirmy on another device to see it here.")
              .font(.footnote)
              .foregroundStyle(Theme.secondary)
              .padding(.vertical, 3)
          }
          if let remote, app.snapshot.away?.id != remote.id {
            section("Connect Volume")
            DeviceVolume(device: remote).disabled(moving != nil)
          }
          section("Bluetooth")
          ChooseHeadphonesButton(output: output).disabled(moving != nil)
        }
        .padding(.horizontal, 3)
        .padding(.bottom, 8)
      }
      .onChange(of: failure?.message) { _, message in
        guard message != nil else { return }
        scroll.scrollTo("devices-top", anchor: .top)
        failureFocused = true
      }
    }
    .background { Color.black.opacity(0.23).ignoresSafeArea() }
    .onAppear {
      visible = true
      app.session?.prepareTakeover()
    }
    .onDisappear { visible = false }
    .accessibilityIdentifier("devices")
  }

  private func section(_ title: String) -> some View {
    Text(title)
      .font(.caption.weight(.semibold))
      .foregroundStyle(Theme.secondary)
      .padding(.top, 4)
      .padding(.leading, 8)
      .accessibilityAddTraits(.isHeader)
  }

  private func targets(excluding active: String) -> [DeviceTarget] {
    let snapshot = app.snapshot
    guard !snapshot.detached else { return [] }
    var targets: [DeviceTarget] = []
    if active != app.deviceId {
      targets.append(DeviceTarget(id: app.deviceId, name: "This Apple Watch", kind: .watch))
    }
    if let phone = wakeablePhone(snapshot), phone.id != active { targets.append(phone) }
    let others = snapshot.devices
      .filter { $0.id != app.deviceId && $0.id != active && ($0.canPlay || $0.detached != nil) }
      .sorted { ($0.detached != nil ? 1 : 0, $0.name.localizedLowercase, $0.id) < ($1.detached != nil ? 1 : 0, $1.name.localizedLowercase, $1.id) }
    targets += others.map { DeviceTarget(id: $0.id, name: $0.name, kind: $0.kind, detached: $0.detached) }
    return targets
  }

  private func wakeablePhone(_ snapshot: SessionClientSnapshot) -> DeviceTarget? {
    guard !app.isOffline, app.phone.isReachable, let context = app.phone.context, context.signedIn,
          let id = context.deviceId, context.accountKey == nil || context.accountKey == app.account?.key,
          !snapshot.devices.contains(where: { $0.id == id })
    else { return nil }
    return DeviceTarget(id: id, name: context.deviceName ?? "iPhone", kind: .ios, needsWaking: true)
  }

  @ViewBuilder private func targetRow(_ device: DeviceTarget) -> some View {
    if let detached = device.detached {
      row(device, detail: detached.playing ? "Separate playback · unavailable" : "Separate session · unavailable")
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("device-\(device.name)")
    } else {
      Button { pick(device) } label: {
        row(device, detail: nil)
      }
      .buttonStyle(PlainRowStyle())
      .disabled(moving != nil || app.isOffline)
      .accessibilityLabel(device.name)
      .accessibilityHint("Moves playback to this device")
      .accessibilityIdentifier("device-\(device.name)")
    }
  }

  private func row(_ device: DeviceTarget, detail: String?) -> some View {
    HStack(spacing: 7) {
      Image(systemName: deviceKindSymbol(device.kind))
        .font(.callout)
        .foregroundStyle(Theme.accent)
        .frame(width: 20)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 1) {
        Text(device.id == app.deviceId ? "This Watch" : device.name)
          .font(.footnote.weight(.semibold))
          .deviceNameFit(device.id == app.deviceId ? "This Watch" : device.name, typeSize)
          .fixedSize(horizontal: false, vertical: true)
        if let detail {
          Text(detail)
            .font(.caption2)
            .foregroundStyle(Theme.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if moving?.id == device.id {
        ProgressView().controlSize(.mini).accessibilityHidden(true)
      } else if detail == nil {
        Image(systemName: "chevron.right")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(Theme.secondary)
          .accessibilityHidden(true)
      }
    }
    .foregroundStyle(Theme.text)
    .padding(.horizontal, 9)
    .padding(.vertical, 4)
    .frame(minHeight: 40)
    .glassEffect(.regular, in: RoundedRectangle(cornerRadius: Theme.rowRadius))
    .contentShape(.rect(cornerRadius: Theme.rowRadius))
  }

  private func pick(_ target: DeviceTarget) {
    guard moving == nil else { return }
    failure = nil
    previousOutput = app.remoteDevice ?? app.snapshot.away?.device
    previousActiveId = app.snapshot.session.activeDeviceId
    moving = target
    Haptics.tap()
    Task {
      let wake = target.needsWaking && !app.snapshot.devices.contains { $0.id == target.id }
      let result = if wake { await app.playOnPhone() } else { await app.transfer(to: target.id) }
      moving = nil
      previousOutput = nil
      previousActiveId = nil
      guard visible else { return }
      switch result {
      case .ok:
        Haptics.success()
        let name = target.id == app.deviceId ? "this watch" : target.name
        let session = app.snapshot.session
        let verb = session.playing && !session.stalled ? "Playing on" : "Moved to"
        app.notice = Notice("\(verb) \(name)", kind: .success, symbol: deviceKindSymbol(target.kind))
        navigator.dismissSheet()
      case .failed(let reason):
        Haptics.failure()
        failure = (target, failureMessage(reason, target: target))
      }
    }
  }

  private func failureMessage(_ reason: String, target: DeviceTarget) -> String {
    switch reason {
    case "phone_unreachable": "Open Squirmy on your iPhone and try again."
    case "device_unavailable", "receiver_disconnected": "\(target.name) is unavailable. Open Squirmy there and try again."
    case "receiver_failed": "\(target.name) couldn’t start playback."
    case "receiver_timeout": "\(target.name) took too long to get ready."
    case "offline", "disconnected": "Connect to your server and try again."
    case "track_not_ready": "Wait for the song to finish loading and try again."
    case "handoff_busy": "Another transfer is in progress."
    case "already_selected": "\(target.name) is the current output."
    default: "Couldn’t confirm a move to \(target.name)."
    }
  }
}

private struct DeviceTarget: Identifiable {
  let id: String
  let name: String
  let kind: DeviceKind
  var needsWaking = false
  var detached: DeviceInfo.Detached?
}

private struct CurrentOutputRow: View {
  let output: AudioOutput
  let remote: DeviceInfo?
  let activeId: String?
  let moving: Bool
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let session = app.snapshot.session
    let remoteAway = activeId != nil && activeId != app.deviceId && remote == nil
    let name = remote?.name ?? (remoteAway ? "Connect device" : output.name)
    let symbol = remote.map { deviceKindSymbol($0.kind) } ?? (remoteAway ? "wifi.slash" : output.symbol)
    let state = moving || session.current == nil || activeId == nil ? "Current output" :
      app.snapshot.away?.id == activeId ? "Reconnecting" : !session.playing ? "Paused" : session.stalled ? "Loading" : "Playing"
    HStack(spacing: 7) {
      Image(systemName: symbol)
        .font(.callout)
        .frame(width: 20)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 0) {
        Text(name)
          .font(.footnote.weight(.semibold))
          .deviceNameFit(name, typeSize)
          .fixedSize(horizontal: false, vertical: true)
        Text(state).font(.caption2).foregroundStyle(Theme.secondary)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Image(systemName: "checkmark")
        .font(.caption.weight(.semibold))
        .foregroundStyle(Theme.accent)
        .accessibilityHidden(true)
    }
    .foregroundStyle(Theme.text)
    .padding(.horizontal, 9)
    .padding(.vertical, 4)
    .frame(minHeight: 42)
    .glassEffect(.regular.tint(.white.opacity(0.08)), in: RoundedRectangle(cornerRadius: Theme.rowRadius))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(state == "Current output" ? "Current output, \(name)" : "\(state) on \(name)")
    .accessibilityAddTraits(.isSelected)
    .accessibilityIdentifier("devices-current")
  }
}

private struct ChooseHeadphonesButton: View {
  let output: AudioOutput
  @Environment(AppModel.self) private var app
  @State private var working = false
  @State private var showSettingsHelp = false

  var body: some View {
    Button {
      Task { await choose() }
    } label: {
      HStack(spacing: 6) {
        if working { ProgressView().controlSize(.mini).accessibilityHidden(true) }
        Image(systemName: output.hasHeadphones ? output.symbol : "headphones").accessibilityHidden(true)
        Text(output.hasHeadphones ? "Change headphones" : "Choose headphones")
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
      }
      .font(.footnote.weight(.semibold))
      .frame(minHeight: 40)
    }
    .buttonStyle(.glass)
    // A capsule of its own width in the middle, as the system's "Connect a Device" is.
    .frame(maxWidth: .infinity)
    .disabled(working)
    .accessibilityValue(output.hasHeadphones ? output.name : "Apple Watch speaker")
    .accessibilityIdentifier("devices-headphones")
    if showSettingsHelp {
      Text("Choose an audio device in Bluetooth settings on this watch.")
        .font(.footnote)
        .foregroundStyle(Theme.secondary)
        .padding(.horizontal, 8)
    }
  }

  private func choose() async {
    if output.hasHeadphones {
      showSettingsHelp = true
      return
    }
    working = true
    _ = await app.playback.activate()
    output.refresh()
    showSettingsHelp = !output.hasHeadphones
    working = false
  }
}

/**
 * The volume of the device playing elsewhere: a glass capsule with a speaker at each end that
 * steps it down or up, and a bar between that takes a tap where the level should be. A tap also
 * hands it the crown, which turns the volume until the crown rests a moment and scrolls again.
 */
private struct DeviceVolume: View {
  let device: DeviceInfo
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var level = 1.0
  @State private var release: Task<Void, Never>?
  @FocusState private var crown: Bool

  var body: some View {
    HStack(spacing: 2) {
      step(by: -0.1, symbol: "speaker.fill")
      GeometryReader { geometry in
        let width = geometry.size.width
        ZStack(alignment: .leading) {
          Capsule().fill(.white.opacity(0.22))
          Capsule().fill(crown ? Theme.accent : .white).frame(width: max(7, width * level))
        }
        .frame(height: 7)
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
        .onTapGesture { location in
          set(min(1, max(0, location.x / max(width, 1))))
          hold()
        }
      }
      step(by: 0.1, symbol: "speaker.wave.3.fill")
    }
    .padding(.horizontal, 4)
    .frame(maxWidth: .infinity, minHeight: 40)
    .glassEffect(.regular.tint(.white.opacity(crown ? 0.14 : 0.06)), in: Capsule())
    .overlay { Capsule().strokeBorder(Theme.accent.opacity(crown ? 0.9 : 0), lineWidth: 1.5) }
    .animation(Motion.fade, value: crown)
    .focusable()
    .focused($crown)
    .digitalCrownRotation(Binding(get: { level }, set: set), from: 0, through: 1, by: 0.02, sensitivity: .medium, isContinuous: false, isHapticFeedbackEnabled: true)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Volume of \(device.name)")
    .accessibilityValue("\(Int((level * 100).rounded())) percent")
    .accessibilityAdjustableAction { direction in
      switch direction {
      case .increment: set(level + 0.1)
      case .decrement: set(level - 0.1)
      @unknown default: break
      }
    }
    .accessibilityIdentifier("devices-volume")
    .onChange(of: device.id, initial: true) { _, id in
      level = app.volume(of: id)
    }
    .onChange(of: app.volume(of: device.id)) { _, value in
      // Another device moved it.
      if abs(value - level) > 0.02 { level = value }
    }
    .onDisappear { release?.cancel() }
  }

  private func step(by delta: Double, symbol: String) -> some View {
    Button {
      set(level + delta)
      Haptics.tap()
    } label: {
      Image(systemName: symbol)
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(.white.opacity(0.8))
        .frame(width: 30, height: 36)
        .contentShape(Rectangle())
    }
    .buttonStyle(PlainRowStyle())
    .accessibilityHidden(true)
  }

  private func set(_ value: Double) {
    let next = min(1, max(0, (value * 50).rounded() / 50))
    guard next != level else { return }
    withAnimation(Motion.snappy(reduceMotion)) { level = next }
    app.setVolume(next, of: device.id)
    if crown { hold() }
  }

  /// The crown turns the volume, then gives the page its scrolling back once it rests.
  private func hold() {
    crown = true
    release?.cancel()
    release = Task {
      try? await Task.sleep(for: .seconds(2.5))
      guard !Task.isCancelled else { return }
      crown = false
    }
  }
}

extension View {
  /**
   * A device's name in its row: a short one ("Living Room TV") stays on one line, a little
   * smaller where the small watches need it; a long one wraps to a second line rather than
   * losing its middle; at accessibility sizes it takes the lines it needs.
   */
  func deviceNameFit(_ name: String, _ typeSize: DynamicTypeSize) -> some View {
    let short = name.count <= 16
    return lineLimit(typeSize.isAccessibilitySize ? nil : short ? 1 : 2)
      .minimumScaleFactor(short && !typeSize.isAccessibilitySize ? 0.82 : 1)
  }
}
