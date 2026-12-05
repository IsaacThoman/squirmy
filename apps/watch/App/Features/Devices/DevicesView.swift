import SwiftUI

/**
 * Where it plays, laid out as Apple's output page: the current output with its checkmark (and
 * the crown-friendly volume of a device playing elsewhere), Choose Headphones for this watch,
 * then a stack of large cards, one per Squirmy Connect device, that snaps a card at a time: its
 * glyph, the cover and song it plays, or "Tap to play here". The iPhone is offered even while
 * its app sleeps (picking it wakes it). Picking a card moves playback there, keeping play or
 * pause, and returns to Now Playing, which then controls that device. Shown in the sheet over
 * Now Playing (`navigator.openPlayer(.devices)`).
 */
struct DevicesView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var output = AudioOutput.shared
  /// The device being moved to, until it plays or gives up.
  @State private var moving: String?

  var body: some View {
    let snapshot = app.snapshot
    let cards = targets(snapshot)
    ScrollView {
      LazyVStack(spacing: 10) {
        VStack(spacing: 8) {
          CurrentOutputRow(output: output)
          if let remote = app.remoteDevice {
            DeviceVolume(device: remote)
          } else {
            ChooseHeadphonesButton(output: output)
          }
        }
        .padding(.bottom, 4)
        if app.isOffline {
          OfflineNote(text: "Offline · other devices show when you’re back")
            .padding(.horizontal, 6)
        }
        ForEach(cards) { card in
          DeviceCard(card: card, moving: moving == card.id) { pick(card) }
            .edgeScaling()
            .transition(.opacity.combined(with: .scale(scale: 0.94)))
        }
        if cards.isEmpty && !app.isOffline {
          Text("Squirmy on your phone, computer, TV or speaker shows up here to play on.")
            .font(.footnote)
            .foregroundStyle(.white.opacity(0.62))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 8)
            .padding(.top, 6)
        }
      }
      .scrollTargetLayout()
      .padding(.bottom, 6)
    }
    .scrollTargetBehavior(.viewAligned)
    .animation(Motion.snappy(reduceMotion), value: cards.map(\.id))
    .onChange(of: snapshot.session.activeDeviceId) { _, active in
      guard let moving, active == moving else { return }
      arrived(moving)
    }
    .accessibilityIdentifier("devices")
  }

  // MARK: Cards

  /// Every device playback can move to but the one it plays on: this watch, the others in the
  /// session, and the iPhone when its app is not connected but can be woken.
  private func targets(_ snapshot: SessionClientSnapshot) -> [DeviceTarget] {
    // The output the first row shows: the device playing elsewhere, else this watch.
    let active = app.remoteDevice?.id ?? app.deviceId
    var list: [DeviceTarget] = []
    if active != app.deviceId {
      list.append(DeviceTarget(id: app.deviceId, name: "This Apple Watch", kind: .watch, isThisWatch: true))
    }
    let others = snapshot.devices
      .filter { $0.id != app.deviceId && $0.id != active && ($0.canPlay || $0.detached != nil) }
      .sorted { (rank($0.kind), $0.name.localizedLowercase) < (rank($1.kind), $1.name.localizedLowercase) }
    for device in others {
      list.append(DeviceTarget(id: device.id, name: device.name, kind: device.kind, detached: device.detached))
    }
    if let phone = wakeablePhone(snapshot) { list.insert(phone, at: active == app.deviceId ? 0 : min(1, list.count)) }
    return list
  }

  /// The paired iPhone, signed in to this account, whose app is not in the session now.
  private func wakeablePhone(_ snapshot: SessionClientSnapshot) -> DeviceTarget? {
    guard !app.isOffline, app.phone.isReachable, let context = app.phone.context, context.signedIn,
          let id = context.deviceId, context.accountKey == nil || context.accountKey == app.account?.key,
          !snapshot.devices.contains(where: { $0.id == id }), snapshot.session.activeDeviceId != id
    else { return nil }
    return DeviceTarget(id: id, name: context.deviceName ?? "iPhone", kind: .ios, needsWaking: true)
  }

  private func rank(_ kind: DeviceKind) -> Int {
    switch kind {
    case .ios: 0
    case .ipad: 1
    case .tv: 2
    case .speaker, .other: 3
    case .desktop, .web: 4
    case .android: 5
    case .watch: 6
    }
  }

  // MARK: Moving

  private func pick(_ card: DeviceTarget) {
    guard moving == nil else { return }
    if card.detached != nil {
      Haptics.failure()
      app.notice = Notice("\(card.name) is playing its own music.", kind: .info, symbol: deviceKindSymbol(card.kind))
      return
    }
    Haptics.tap()
    withAnimation(Motion.snappy(reduceMotion)) { moving = card.id }
    if card.needsWaking {
      Task {
        await app.playOnPhone()
        if app.snapshot.session.activeDeviceId != card.id { withAnimation { moving = nil } }
      }
    } else {
      app.transfer(to: card.id)
      // The session applies a move at once; a device that never takes it gives up after a while.
      Task {
        try? await Task.sleep(for: .seconds(8))
        guard moving == card.id else { return }
        withAnimation { moving = nil }
        app.notice = Notice("\(card.name) didn’t answer. Try again.", kind: .error, symbol: deviceKindSymbol(card.kind))
        Haptics.failure()
      }
    }
  }

  private func arrived(_ id: String) {
    let name = id == app.deviceId ? "this watch" : app.snapshot.devices.first { $0.id == id }?.name ?? app.phone.context?.deviceName ?? "iPhone"
    let symbol = id == app.deviceId ? "applewatch" : app.snapshot.devices.first { $0.id == id }.map { deviceKindSymbol($0.kind) } ?? "iphone"
    Task {
      // Long enough to see the card answer.
      try? await Task.sleep(for: .milliseconds(450))
      moving = nil
      Haptics.success()
      // A move keeps play or pause: a paused song "moved", it is not playing there.
      let verb = app.snapshot.session.playing ? "Playing on" : "Moved to"
      app.notice = Notice("\(verb) \(name)", kind: .success, symbol: symbol)
      navigator.dismissSheet()
    }
  }
}

/// A device a card offers.
struct DeviceTarget: Identifiable, Hashable {
  let id: String
  var name: String
  var kind: DeviceKind
  var isThisWatch = false
  /// The iPhone, offered while its app sleeps: picking it wakes it first.
  var needsWaking = false
  /// The device plays a session of its own.
  var detached: DeviceInfo.Detached?
}

// MARK: The current output

/// The output now, as Apple's first row: its glyph, its name and a checkmark; a device playing
/// elsewhere also says whether it plays.
private struct CurrentOutputRow: View {
  let output: AudioOutput
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let remote = app.remoteDevice
    let session = app.snapshot.session
    // "Apple Watch", not "This Apple Watch": the row is this watch's own, and the shorter name fits a 40 mm screen.
    let name = remote?.name ?? output.name
    let symbol = remote.map { deviceKindSymbol($0.kind) } ?? output.symbol
    let detail: String? = remote != nil
      ? (session.current == nil ? nil : session.playing ? "Playing" : "Paused")
      : output.hasHeadphones ? "Apple Watch" : nil
    let compact = ScreenSize.isCompact
    HStack(spacing: compact ? 6 : 8) {
      Image(systemName: symbol)
        .font(.system(size: compact ? 14 : 16, weight: .medium))
        .frame(width: compact ? 18 : 22)
      VStack(alignment: .leading, spacing: 0) {
        Text(name)
          .font(compact ? .callout.weight(.medium) : .body.weight(.medium))
          .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
          .minimumScaleFactor(0.75)
        if let detail {
          Text(detail).font(.footnote).foregroundStyle(.white.opacity(0.62)).lineLimit(1)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Image(systemName: "checkmark")
        .font(.system(size: compact ? 12 : 14, weight: .semibold))
        .foregroundStyle(Theme.accent)
    }
    .foregroundStyle(.white)
    .padding(.horizontal, compact ? 9 : 11)
    .padding(.vertical, 6)
    .frame(maxWidth: .infinity, minHeight: detail == nil ? 42 : 50)
    .glassEffect(.regular.tint(.white.opacity(0.08)), in: RoundedRectangle(cornerRadius: Theme.rowRadius + 2, style: .continuous))
    .accessibilityElement(children: .combine)
    .accessibilityLabel(remote == nil && !output.hasHeadphones ? "Playing on this Apple Watch" : "Playing on \(name)")
    .accessibilityAddTraits(.isSelected)
    .accessibilityIdentifier("devices-current")
  }
}

/**
 * Lets watchOS offer headphones for this watch: activating the long-form audio session shows the
 * system's picker when none are connected. With headphones already connected, it says which.
 */
private struct ChooseHeadphonesButton: View {
  let output: AudioOutput
  @Environment(AppModel.self) private var app
  @State private var working = false

  var body: some View {
    Button {
      Task { await choose() }
    } label: {
      // A capsule sized to its words, as Apple's "Connect a Device".
      HStack(spacing: 6) {
        if working { ProgressView().controlSize(.mini) }
        Text(output.hasHeadphones ? "Other Headphones" : "Choose Headphones")
      }
      .font(.footnote.weight(.semibold))
      .multilineTextAlignment(.center)
      .padding(.horizontal, 10)
      .frame(minHeight: 34)
    }
    .buttonStyle(.glass)
    .buttonBorderShape(.capsule)
    .disabled(working)
    .accessibilityIdentifier("devices-headphones")
  }

  private func choose() async {
    working = true
    defer { working = false }
    let active = await app.playback.activate()
    output.refresh()
    if !active {
      app.notice = Notice("Connect headphones in Bluetooth settings.", kind: .info, symbol: "headphones")
    } else if output.hasHeadphones {
      Haptics.success()
      app.notice = Notice("Playing to \(output.name)", kind: .success, symbol: output.symbol)
    }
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
  @State private var ready = false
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
    .digitalCrownRotation($level, from: 0, through: 1, by: 0.02, sensitivity: .medium, isContinuous: false, isHapticFeedbackEnabled: true)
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
      ready = false
      level = app.volume(of: id)
      Task { ready = true }
    }
    .onChange(of: app.volume(of: device.id)) { _, value in
      // Another device moved it.
      if abs(value - level) > 0.02 { level = value }
    }
    .onChange(of: level) { _, value in
      guard ready else { return }
      app.setVolume(value, of: device.id)
      if crown { hold() }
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
    withAnimation(Motion.snappy(reduceMotion)) { level = min(1, max(0, (value * 50).rounded() / 50)) }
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

// MARK: A device's card

/**
 * A large card, as Apple's "Control Other Speakers & TVs" stack: the cover of what the device
 * plays at the top left and its glyph at the top right; its name, then the song or "Tap to play
 * here" at the foot. While playback moves there, a spinner says so.
 */
private struct DeviceCard: View {
  let card: DeviceTarget
  let moving: Bool
  let action: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let playing = song
    Button(action: action) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top) {
          cover(playing?.summary)
          Spacer(minLength: 4)
          Image(systemName: deviceKindSymbol(card.kind))
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(.white.opacity(0.78))
            .padding(.top, 2)
        }
        Spacer(minLength: 8)
        Text(card.name)
          .font(.headline)
          .foregroundStyle(.white)
          .lineLimit(2)
          .truncationMode(.middle)
        HStack(spacing: 4) {
          if moving {
            ProgressView().controlSize(.mini).tint(.white)
            Text(card.needsWaking ? "Waking…" : "Connecting…")
          } else if let summary = playing?.summary {
            if playing?.playing == true { EqualizerBars(playing: true, color: .white.opacity(0.75)).frame(width: 11, height: 9) }
            Text(summary.title).lineLimit(1)
            if summary.explicit == true { ExplicitBadge(color: .white.opacity(0.55)) }
          } else {
            Text(card.detached != nil ? "Playing on its own" : "Tap to play here").lineLimit(1)
          }
        }
        .font(.footnote)
        .foregroundStyle(.white.opacity(0.62))
      }
      .padding(12)
      .frame(maxWidth: .infinity, minHeight: cardHeight, alignment: .topLeading)
      .background {
        if let artwork = playing?.summary?.album?.artwork {
          // Tinted by what it plays, as Home's cards are.
          LinearGradient(colors: [ArtworkPalette.of(artwork).average.opacity(0.55), .clear], startPoint: .topLeading, endPoint: .bottomTrailing)
        }
      }
      .glassEffect(.regular.tint(.white.opacity(0.06)).interactive(), in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
      .clipShape(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
      .opacity(card.detached != nil ? 0.7 : 1)
      .contentShape(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
    }
    .buttonStyle(PlainRowStyle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(spoken(playing?.summary))
    .accessibilityHint(card.detached != nil ? "" : "Plays here")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("device-\(card.name)")
  }

  private var cardHeight: CGFloat { ScreenSize.isCompact ? 104 : 118 }

  @ViewBuilder
  private func cover(_ summary: TrackSummary?) -> some View {
    let side: CGFloat = ScreenSize.isCompact ? 40 : 48
    if let summary {
      CoverView(artwork: summary.album?.artwork, points: side, cornerRadius: 7)
        .frame(width: side, height: side)
        .shadow(color: .black.opacity(0.3), radius: 4, y: 2)
    } else {
      Color.clear.frame(width: side, height: side)
    }
  }

  /// What the device plays: the session's song when it is the output, its own when it plays apart.
  private var song: (summary: TrackSummary?, playing: Bool)? {
    if let detached = card.detached, let trackId = detached.trackId {
      return (app.tracks?.summary(trackId, detached.albumId), detached.playing)
    }
    return nil
  }

  private func spoken(_ summary: TrackSummary?) -> String {
    var parts = [card.name, deviceKindLabel(card.kind)]
    if moving { parts.append(card.needsWaking ? "Waking" : "Connecting") }
    if let summary { parts.append("playing \(summary.title)") } else if card.detached == nil { parts.append("Tap to play here") }
    return parts.joined(separator: ", ")
  }
}
