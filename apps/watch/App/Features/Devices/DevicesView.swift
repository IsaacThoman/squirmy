import SwiftUI

struct DevicesView: View {
  @Environment(AppModel.self) private var app
  var body: some View {
    let snapshot = app.snapshot
    let activeId = snapshot.session.activeDeviceId
    let remote = app.remoteDevice ?? snapshot.away?.device
    DevicesPage(activeId: activeId, remote: remote, awayId: snapshot.away?.id,
                targetsKey: DeviceListInputs(revision: app.devicesRevision, local: app.deviceId,
                                             active: activeId ?? app.deviceId, detached: snapshot.detached, offline: app.isOffline, phone: wakeablePhone))
  }

  private var wakeablePhone: DeviceTarget? {
    guard !app.isOffline, app.phone.isReachable, let context = app.phone.context, context.signedIn,
          let id = context.deviceId, context.accountKey == nil || context.accountKey == app.account?.key
    else { return nil }
    return DeviceTarget(id: id, name: context.deviceName ?? "iPhone", kind: .ios, needsWaking: true)
  }
}

private struct DeviceListInputs: Equatable {
  let revision: Int
  let local: String
  let active: String
  let detached: Bool
  let offline: Bool
  let phone: DeviceTarget?
}

private struct DevicesPage: View {
  let activeId: String?
  let remote: DeviceInfo?
  let awayId: String?
  let targetsKey: DeviceListInputs
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @State private var devices: [DeviceTarget] = []
  @State private var output = AudioOutput.shared
  @State private var moving: DeviceTarget?
  @State private var moveTask: Task<Void, Never>?
  @State private var failure: (target: DeviceTarget, message: String, resume: Bool)?
  @State private var visible = false
  @AccessibilityFocusState private var failureFocused: Bool

  var body: some View {
    ScrollViewReader { scroll in
      ScrollView {
        // Not lazy: a handful of rows, and "Connecting…" with its Cancel, inserted at the top while
        // the page is scrolled down to the receiver, is laid out at once rather than as it scrolls in.
        VStack(alignment: .leading, spacing: ScreenSize.isCompact ? 4 : 6) {
          if let moving {
            VStack(alignment: .leading, spacing: 4) {
              Label(moving.needsWaking ? "Opening \(moving.name)…" : "Connecting to \(moving.name)…", systemImage: "arrow.trianglehead.swap")
                .font(.footnote)
                .foregroundStyle(Theme.secondary)
                .accessibilityIdentifier("devices-moving")
              Button("Cancel") { moveTask?.cancel() }
                .buttonStyle(.glass)
                .accessibilityIdentifier("devices-cancel")
            }
            .padding(.horizontal, 8)
            .id("devices-progress")
          }
          VStack(alignment: .leading, spacing: 0) {
            if let lost = app.disconnectedOutput, lost.reconnecting {
              // The server waits for it a little (its grace period): the choices come if it does not return.
              let track = app.snapshot.session.current.flatMap { app.summary(of: $0) }
              DeviceCard(name: lost.name, kind: lost.kind, detail: "Reconnecting…", artwork: track?.album?.artwork, selected: true, busy: true)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Reconnecting to \(lost.name)")
                .accessibilityValue(track?.title ?? "")
                .accessibilityIdentifier("devices-reconnecting")
            } else if let lost = app.disconnectedOutput {
              VStack(alignment: .leading, spacing: 4) {
                Text(DisconnectedWording.message(lost.name))
                  .font(.footnote.weight(.semibold))
                  .fixedSize(horizontal: false, vertical: true)
                  .accessibilityIdentifier("devices-disconnected")
                Button("Play here") {
                  pick(DeviceTarget(id: app.deviceId, name: DeviceIdentity.localName, kind: .watch), resume: true)
                }
                .buttonStyle(.glass)
                .accessibilityIdentifier("devices-play-here")
                Button("Try again") {
                  pick(DeviceTarget(id: lost.id, name: lost.name, kind: lost.kind), resume: true)
                }
                .buttonStyle(.glass)
                .accessibilityIdentifier("devices-reconnect")
              }
              .padding(.horizontal, 8)
              .disabled(moving != nil || app.isOffline)
            } else {
              CurrentOutputRow(remote: remote, activeId: activeId)
            }
          }
          .id("devices-top")
          if let failure {
            VStack(alignment: .leading, spacing: 5) {
              Text(failure.message)
                .font(.footnote)
                .foregroundStyle(Theme.text)
                .accessibilityIdentifier("devices-failure")
              Button("Try again") { pick(failure.target, resume: failure.resume) }
                .buttonStyle(.glass)
                .disabled(moving != nil || app.isOffline)
                .accessibilityValue(failure.message)
                .accessibilityFocused($failureFocused)
                .accessibilityHint("Tries moving playback to \(failure.target.name)")
                .accessibilityIdentifier("devices-retry")
            }
            .id("devices-failure-anchor")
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
          if let remote, awayId != remote.id, !app.isOffline {
            section("Connect volume")
            DeviceVolume(device: remote).disabled(moving != nil)
          }
          section("Bluetooth")
          ChooseHeadphonesButton(output: output).disabled(moving != nil)
        }
        .padding(.horizontal, 3)
        .padding(.bottom, 8)
      }
      .onChange(of: moving?.id) { _, id in
        guard failure == nil else { return }
        scroll.scrollTo(id == nil ? "devices-top" : "devices-progress", anchor: .top)
      }
      .onChange(of: failure?.message) { _, message in
        guard message != nil else { return }
        scroll.scrollTo("devices-failure-anchor", anchor: .bottom)
        failureFocused = true
      }
    }
    .onChange(of: targetsKey, initial: true) { _, key in
      devices = targets(key, available: app.snapshot.devices)
    }
    .background { Color.black.opacity(0.23).ignoresSafeArea() }
    .onAppear {
      visible = true
      app.session?.prepareTakeover()
    }
    .onDisappear {
      visible = false
      moveTask?.cancel()
    }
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

  private func targets(_ key: DeviceListInputs, available: [DeviceInfo]) -> [DeviceTarget] {
    guard !key.detached, !key.offline else { return [] }
    var targets: [DeviceTarget] = []
    if key.active != key.local {
      targets.append(DeviceTarget(id: key.local, name: DeviceIdentity.localName, kind: .watch))
    }
    if let phone = key.phone, phone.id != key.active, !available.contains(where: { $0.id == phone.id }) {
      targets.append(phone)
    }
    let others = available.filter { $0.id != key.local && $0.id != key.active }.sorted { lhs, rhs in
      if (lhs.detached == nil) != (rhs.detached == nil) { return lhs.detached == nil }
      let order = lhs.name.localizedCaseInsensitiveCompare(rhs.name)
      return order == .orderedSame ? lhs.id < rhs.id : order == .orderedAscending
    }
    targets.append(contentsOf: others.map { DeviceTarget(id: $0.id, name: $0.name, kind: $0.kind, canPlay: $0.canPlay, detached: $0.detached) })
    return targets
  }

  @ViewBuilder private func targetRow(_ device: DeviceTarget) -> some View {
    let detached = device.detached
    let track = detached?.trackId.flatMap { app.tracks?.summary($0, detached?.albumId) }
    let detail = if let track { track.title }
      else if detached?.playing == true { "Playing separately" }
      else if detached?.trackId != nil { "Paused" }
      else if device.needsWaking { "Open on iPhone" }
      else if device.canPlay || detached != nil { "Idle" }
      else { "Remote only" }
    if device.canPlay && detached == nil {
      Button { pick(device) } label: {
        DeviceCard(name: device.name, kind: device.kind, detail: detail, artwork: nil)
      }
      .buttonStyle(PlainRowStyle())
      .disabled(moving != nil || app.isOffline)
      .accessibilityLabel(device.name)
      .accessibilityValue(detail)
      .accessibilityHint("Moves playback to this device")
      .accessibilityIdentifier("device-\(device.name)")
    } else {
      DeviceCard(name: device.name, kind: device.kind, detail: detail, artwork: track?.album?.artwork)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("device-\(device.name)")
    }
  }

  private func pick(_ target: DeviceTarget, resume: Bool = false) {
    guard moving == nil else { return }
    failure = nil
    moving = target
    Haptics.tap()
    moveTask = Task {
      let wake = target.needsWaking && !app.snapshot.devices.contains { $0.id == target.id }
      let result: SessionMoveResult
      if resume {
        result = if target.id == app.deviceId { await app.playHereAfterDisconnect() } else { await app.retryDisconnectedOutput() }
      } else {
        result = if wake { await app.playOnPhone() } else { await app.transfer(to: target.id) }
      }
      moving = nil
      moveTask = nil
      guard visible, !Task.isCancelled else { return }
      switch result {
      case .ok:
        Haptics.success()
        let session = app.snapshot.session
        let verb = session.playing && !session.stalled ? "Playing on" : "Moved to"
        // Back on Now Playing, the chip, the line under the title or the output button says where it
        // plays: a toast there would only take the controls' place. VoiceOver still hears it.
        if navigator.isPlayerOpen && navigator.playerPage == .nowPlaying {
          AccessibilityNotification.Announcement("\(verb) \(target.name)").post()
        } else {
          app.notice = Notice("\(verb) \(target.name)", kind: .success, symbol: deviceKindSymbol(target.kind))
        }
        navigator.dismissSheet()
      case .failed("cancelled"):
        break
      case .failed(let reason):
        Haptics.failure()
        failure = (target, HandoffFailure(reason, device: target.name).message, resume)
      }
    }
  }
}

private struct DeviceTarget: Identifiable, Equatable {
  let id: String
  let name: String
  let kind: DeviceKind
  var needsWaking = false
  var canPlay = true
  var detached: DeviceInfo.Detached?
}

private struct CurrentOutputRow: View {
  let remote: DeviceInfo?
  let activeId: String?
  @Environment(AppModel.self) private var app

  var body: some View {
    let session = app.snapshot.session
    let name = remote?.name ?? DeviceIdentity.localName
    let kind = remote?.kind ?? .watch
    let state = activeId == nil ? "Current output" :
      app.isOffline && !app.playsHere ? "Offline" :
      app.snapshot.away != nil ? "Disconnected" : !app.playingNow ? "Paused" : session.stalled ? "Loading" : "Playing"
    let track = activeId == nil ? nil : session.current.flatMap { app.summary(of: $0) }
    DeviceCard(name: name, kind: kind, detail: track?.title ?? state, artwork: track?.album?.artwork, selected: true)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(state == "Current output" ? "Current output, \(name)" : "\(state) on \(name)")
      .accessibilityValue(track?.title ?? "")
      .accessibilityAddTraits(.isSelected)
      .accessibilityIdentifier("devices-current")
  }
}

private struct DeviceCard: View {
  let name: String
  let kind: DeviceKind
  let detail: String
  let artwork: Artwork?
  var selected = false
  /// Waiting on the device (reconnecting): a spinner in the checkmark's place.
  var busy = false
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let palette = artwork.map { ArtworkPalette.of($0) }
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .top) {
        // What it plays; an idle device shows what it is instead, on its kind's colour.
        if let artwork {
          CoverView(artwork: artwork, points: 31, cornerRadius: 5)
            .frame(width: 31, height: 31)
        } else {
          DeviceKindTile(kind: kind, side: 31)
        }
        Spacer(minLength: 4)
        if artwork != nil {
          Image(systemName: deviceKindSymbol(kind)).foregroundStyle(palette?.tint ?? Theme.accent)
        }
        if busy {
          ProgressView().controlSize(.mini)
        } else if selected {
          Image(systemName: "checkmark").foregroundStyle(Theme.accent)
        }
      }
      .font(.footnote.weight(.semibold))
      .accessibilityHidden(true)
      Text(name)
        .font(.footnote.weight(.semibold))
        .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
        .fixedSize(horizontal: false, vertical: true)
      Text(detail)
        .font(.caption2)
        .foregroundStyle(Theme.secondary)
        .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
    }
    .foregroundStyle(Theme.text)
    .padding(8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .glassEffect(.regular.tint((palette?.glass ?? DeviceKindTile.color(kind)).opacity(selected ? 0.2 : 0.1)), in: RoundedRectangle(cornerRadius: Theme.rowRadius))
    .contentShape(.rect(cornerRadius: Theme.rowRadius))
  }
}

/**
 * A device's kind where it has no cover to show: its glyph in white on a tile of its kind's
 * colour (a TV blue, a speaker amber, a browser teal, a phone violet, a watch lavender), so a
 * list of idle devices reads at a glance rather than as identical grey tiles.
 */
struct DeviceKindTile: View {
  let kind: DeviceKind
  var side: CGFloat = 31

  static func color(_ kind: DeviceKind) -> Color {
    switch kind {
    case .tv: Color(hex: 0x4F_7B_E8)
    case .speaker, .other: Color(hex: 0xE0_8A_4C)
    case .web, .desktop: Color(hex: 0x2F_A8_A0)
    case .ios, .ipad, .android: Theme.violet
    case .watch: Color(hex: 0xB0_7C_E8)
    }
  }

  var body: some View {
    let color = Self.color(kind)
    RoundedRectangle(cornerRadius: side * 0.17, style: .continuous)
      .fill(LinearGradient(colors: [color, color.mix(with: .black, by: 0.28)], startPoint: .top, endPoint: .bottom))
      .overlay {
        Image(systemName: deviceKindSymbol(kind))
          .font(.system(size: side * 0.46, weight: .semibold))
          .foregroundStyle(.white)
      }
      .frame(width: side, height: side)
      .accessibilityHidden(true)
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
    .accessibilityValue(output.hasHeadphones ? output.name : DeviceIdentity.localName + " speaker")
    .accessibilityIdentifier("devices-headphones")
    if showSettingsHelp {
      Text("Choose an audio device in Bluetooth settings on this watch.")
        .font(.footnote)
        .foregroundStyle(Theme.secondary)
        .padding(.horizontal, 8)
    }
  }

  private func choose() async {
    guard !working else { return }
    if output.hasHeadphones {
      showSettingsHelp = true
      return
    }
    working = true
    _ = await app.playback.chooseRoute()
    output.refresh()
    showSettingsHelp = !output.hasHeadphones
    working = false
  }
}

/**
 * The volume of the device playing elsewhere: a glass capsule with a speaker at each end that
 * steps it down or up, and a bar between that takes a tap where the level should be. A tap on
 * either also hands it the crown, which turns the volume until the crown rests a moment and
 * scrolls again.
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
    .digitalCrownRotation(Binding(get: { level }, set: set), from: 0, through: 1, by: AppModel.remoteCrownVolumeStep, sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: true)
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
      if abs(value - level) > 0.005 { level = value }
    }
    .onDisappear { release?.cancel() }
  }

  private func step(by delta: Double, symbol: String) -> some View {
    Button {
      set(level + delta)
      hold()
      Haptics.tap()
    } label: {
      Image(systemName: symbol)
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(.white.opacity(0.8))
        .frame(width: 40, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(PlainRowStyle())
    .accessibilityHidden(true)
  }

  private func set(_ value: Double) {
    let next = min(1, max(0, value))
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
