import AVFoundation
import Foundation

/**
 * The watch's `PlayerEngine`: an `AVQueuePlayer` holding the loaded entry and, queued behind
 * it, the preloaded one, so the next song starts from its own buffer as the last one ends.
 *
 * It does what the protocol in `Engine.swift` says and nothing else: it plays, pauses and seeks
 * only when told, apart from moving on to the preload at a natural end. While nothing is
 * preloaded the player pauses on the finished item (`actionAtItemEnd = .pause`), so a seek after
 * the end still has something to seek in.
 *
 * Before it starts sound it asks `prepareToPlay` (the audio session's activation, which on a
 * watch may ask the user to pick headphones); when that fails it stays paused and says so
 * through `onActivationFailed`.
 */
@MainActor
final class AudioEngine: PlayerEngine {
  private struct Slot {
    let entryId: String
    let url: URL
    let item: AVPlayerItem
    var gain: Double
    let media: EngineMedia
    var statusObservation: NSKeyValueObservation?
  }

  /// Activates the audio session; false when the watch has no route to play to.
  var prepareToPlay: (@MainActor () async -> Bool)?
  var onActivationFailed: (@MainActor () -> Void)?

  private var player = AVQueuePlayer()
  private let listeners = Listeners<EngineEvent>()
  private var current: Slot?
  private var next: Slot?
  private var state: EngineState = .idle
  private var wantsPlay = false
  private var seekState = AudioSeekState()
  /// The loaded item finished preparing (status ready and any initial seek done).
  private var itemPrepared: Bool {
    get { seekState.isPrepared }
    set { seekState.reset(prepared: newValue) }
  }
  /// Whether remote streams may use cellular data.
  var allowsCellular: (@MainActor () -> Bool)?
  /// A seek asked for before the item could take it.
  private var pendingSeekMs: Double? {
    get { seekState.pendingSeekMs }
    set { seekState.setPendingSeek(newValue) }
  }
  private var endedAtMs: Double = 0
  private enum Activation {
    case idle
    case activating
    case ready
  }

  private var rate: Double = 1
  private var activation: Activation = .idle
  private var activationAttempt = 0
  private var observations: [NSKeyValueObservation] = []
  private var notificationTokens: [NSObjectProtocol] = []

  init() {
    configurePlayer()
  }

  isolated deinit {
    clearSlots()
    detachObservers()
    player.pause()
    player.removeAllItems()
  }

  /// Replaces the underlying `AVQueuePlayer` after `mediaServicesWereResetNotification`,
  /// tearing down all observers and item state on the orphaned player first.
  func resetPlayer() {
    invalidateActivation()
    wantsPlay = false
    seekState.reset(prepared: false)
    endedAtMs = 0
    clearSlots()
    detachObservers()
    player.pause()
    player.removeAllItems()
    player = AVQueuePlayer()
    configurePlayer()
    set(.idle)
  }

  private func configurePlayer() {
    player.actionAtItemEnd = .pause
    player.automaticallyWaitsToMinimizeStalling = true
    player.defaultRate = Float(rate)
    // KVO calls these on whatever thread changed the value; they only hop to the main actor.
    observations.append(player.observe(\.timeControlStatus, options: [.new]) { @Sendable [weak self] _, _ in
      Task { @MainActor [weak self] in self?.followPlayer() }
    })
    let center = NotificationCenter.default
    notificationTokens.append(center.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: nil, queue: .main) { [weak self] note in
      let item = note.object as? AVPlayerItem
      let id = item.map(ObjectIdentifier.init)
      MainActor.assumeIsolated { self?.itemEnded(id) }
    })
    notificationTokens.append(center.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: nil, queue: .main) { [weak self] note in
      let id = (note.object as? AVPlayerItem).map(ObjectIdentifier.init)
      let message = (note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)?.localizedDescription ?? "Playback failed"
      MainActor.assumeIsolated { self?.itemFailed(id, message: message) }
    })
  }

  private func detachObservers() {
    for observation in observations { observation.invalidate() }
    observations.removeAll()
    let center = NotificationCenter.default
    for token in notificationTokens { center.removeObserver(token) }
    notificationTokens.removeAll()
  }

  private func clearSlots() {
    current?.statusObservation?.invalidate()
    next?.statusObservation?.invalidate()
    current = nil
    next = nil
  }

  // MARK: PlayerEngine

  var status: EngineStatus {
    EngineStatus(entryId: current?.entryId, state: state, positionMs: positionMs(), airPlay: false)
  }

  func subscribe(_ listener: @escaping @MainActor (EngineEvent) -> Void) -> Cancellable { listeners.add(listener) }

  var canSetRate: Bool { true }

  func setRate(_ rate: Double) {
    self.rate = rate
    player.defaultRate = Float(rate)
    if player.rate != 0 { player.rate = Float(rate) }
  }

  func load(_ request: EngineLoad) {
    invalidateActivation()
    wantsPlay = request.autoplay
    seekState.beginLoad(startMs: request.startMs)
    if let next, next.entryId == request.entryId, next.url == request.url, next.item.status != .failed, player.items().contains(next.item) {
      // The preloaded item (a takeover, or a song chosen just as it was preloaded): its buffer is ready.
      current?.statusObservation?.invalidate()
      if let current, player.currentItem === current.item { player.advanceToNextItem() }
      self.current = next
      self.current?.gain = request.gain
      self.next = nil
    } else {
      clearSlots()
      player.removeAllItems()
      let item = makeItem(request.url, request.media)
      current = Slot(entryId: request.entryId, url: request.url, item: item, gain: request.gain, media: request.media)
      observe(item, isCurrent: true)
      player.insert(item, after: nil)
    }
    player.actionAtItemEnd = .pause
    applyGain()
    set(.loading)
    if wantsPlay { activateSession() }
    switch current?.item.status {
    case .readyToPlay: itemReady()
    case .failed:
      if let current { fail(current.entryId, message: current.item.error?.localizedDescription ?? "This song can’t play.") }
    default: break
    }
  }

  func preload(_ request: EnginePreload?) {
    guard let request else { return dropNext() }
    if let next, next.entryId == request.entryId, next.url == request.url {
      self.next?.gain = request.gain
      return
    }
    dropNext()
    let item = makeItem(request.url, request.media)
    next = Slot(entryId: request.entryId, url: request.url, item: item, gain: request.gain, media: request.media)
    observe(item, isCurrent: false)
    if let current, player.items().contains(current.item), state != .ended {
      player.insert(item, after: current.item)
      player.actionAtItemEnd = .advance
    } else if current == nil {
      // Nothing plays here: buffer it as the player's item, silent, for a takeover.
      player.insert(item, after: nil)
    }
  }

  func play() {
    guard current != nil, state != .error else { return }
    wantsPlay = true
    guard state != .playing else { return }
    if state == .loading, !itemPrepared {
      activateSession()
      return
    }
    start()
  }

  func pause() {
    // An activation can be in flight while the prepared item still reports paused.
    wantsPlay = false
    seekState.pause()
    if activation != .idle { invalidateActivation() }
    guard current != nil, state != .paused || player.timeControlStatus != .paused else { return }
    player.pause()
    if state != .error && (state != .loading || itemPrepared) { set(.paused) }
  }

  func seek(_ positionMs: Double) {
    guard let current, state != .error else { return }
    if current.item.status == .failed {
      fail(current.entryId, message: current.item.error?.localizedDescription ?? "This song can’t play.")
      return
    }
    let target = max(0, positionMs)
    let action = seekState.seek(to: target, itemReady: current.item.status == .readyToPlay, wantsPlay: wantsPlay)
    if state == .ended {
      endedAtMs = target
      set(.paused)
    }
    if case .startSeek(let token, let targetMs) = action {
      performSeek(to: targetMs, token: token, itemId: ObjectIdentifier(current.item))
    }
  }

  func setGain(_ gain: Double) {
    current?.gain = gain
    applyGain()
  }

  func stop() {
    invalidateActivation()
    wantsPlay = false
    seekState.reset(prepared: false)
    endedAtMs = 0
    player.pause()
    player.removeAllItems()
    clearSlots()
    set(.idle)
  }

  // MARK: Items

  private func makeItem(_ url: URL, _ media: EngineMedia) -> AVPlayerItem {
    var options: [String: Any] = [AVURLAssetPreferPreciseDurationAndTimingKey: !media.transcoded]
    if !url.isFileURL {
      let cellular = allowsCellular?() ?? true
      options[AVURLAssetAllowsCellularAccessKey] = cellular
      options[AVURLAssetAllowsExpensiveNetworkAccessKey] = cellular
    }
    let asset = AVURLAsset(url: url, options: options)
    let item = AVPlayerItem(asset: asset)
    item.audioTimePitchAlgorithm = .timeDomain
    // The song's own end, not the encoder's padding after it, where the server knows its frames.
    if let gapless = media.gapless, gapless.sampleRate > 0, gapless.frames > 0 {
      item.forwardPlaybackEndTime = CMTime(value: CMTimeValue(gapless.frames), timescale: CMTimeScale(gapless.sampleRate))
    }
    return item
  }

  private func observe(_ item: AVPlayerItem, isCurrent: Bool) {
    let observation = item.observe(\.status, options: [.new]) { @Sendable [weak self] item, _ in
      let id = ObjectIdentifier(item)
      Task { @MainActor [weak self] in self?.itemStatusChanged(id) }
    }
    if isCurrent { current?.statusObservation = observation } else { next?.statusObservation = observation }
  }

  private func itemStatusChanged(_ id: ObjectIdentifier) {
    if let current, ObjectIdentifier(current.item) == id {
      switch current.item.status {
      case .readyToPlay:
        if state == .loading || (state != .error && !seekState.isPrepared) { itemReady() }
      case .failed:
        fail(current.entryId, message: current.item.error?.localizedDescription ?? "This song can’t play.")
      default: break
      }
    } else if let next, ObjectIdentifier(next.item) == id, next.item.status == .failed {
      // A preload that cannot play: the session loads the entry itself when it comes.
      dropNext()
    }
  }

  private func itemReady() {
    guard let current, state != .error else { return }
    let itemId = ObjectIdentifier(current.item)
    switch seekState.itemBecameReady() {
    case .ignore:
      return
    case .startInitialSeek(let token, let targetMs):
      performSeek(to: targetMs, token: token, itemId: itemId)
    case .finishPreparation:
      if state == .loading { ready() }
    }
  }

  private func ready() {
    if wantsPlay { start() } else { set(.paused) }
  }

  private func performSeek(to targetMs: Double, token: Int, itemId: ObjectIdentifier) {
    player.seek(to: time(targetMs), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.seekCompleted(token: token, itemId: itemId)
      }
    }
  }

  private func seekCompleted(token: Int, itemId: ObjectIdentifier) {
    guard let current, ObjectIdentifier(current.item) == itemId, state != .error else { return }
    guard seekState.matchesActiveSeek(token: token) else { return }
    if current.item.status == .failed {
      fail(current.entryId, message: current.item.error?.localizedDescription ?? "This song can’t play.")
      return
    }
    switch seekState.completeSeek(token: token) {
    case .ignore:
      return
    case .finishPreparation:
      guard state == .loading else { return }
      ready()
    case .resumePlayback:
      guard wantsPlay, activation == .idle else {
        if !wantsPlay, state == .buffering { set(.paused) }
        return
      }
      player.defaultRate = Float(rate)
      player.play()
      set(player.timeControlStatus == .playing ? .playing : .buffering)
    case .settle:
      break
    }
  }

  private func invalidateActivation() {
    activationAttempt += 1
    activation = .idle
  }

  private func activateSession() {
    guard activation == .idle, let prepareToPlay else { return }
    activation = .activating
    activationAttempt += 1
    let attempt = activationAttempt
    Task { @MainActor [weak self] in
      guard self?.activationAttempt == attempt else { return }
      let activated = await prepareToPlay()
      guard let self, self.activationAttempt == attempt else { return }
      guard self.current != nil, self.state != .error else {
        self.activation = .idle
        return
      }
      guard self.wantsPlay else {
        self.activation = .idle
        if self.itemPrepared, self.state == .loading || self.state == .buffering { self.set(.paused) }
        return
      }
      if activated {
        if self.itemPrepared {
          self.activation = .idle
          self.beginPlaying()
        } else {
          self.activation = .ready
        }
      } else {
        self.activation = .idle
        self.wantsPlay = false
        self.seekState.pause()
        self.player.pause()
        if self.itemPrepared, self.state == .loading || self.state == .buffering { self.set(.paused) }
        self.onActivationFailed?()
      }
    }
  }

  private func start() {
    switch activation {
    case .activating:
      return
    case .ready:
      activation = .idle
      beginPlaying()
    case .idle:
      guard prepareToPlay != nil else { return beginPlaying() }
      activateSession()
    }
  }

  private func beginPlaying() {
    guard let current, state != .error else { return }
    if current.item.status == .failed {
      fail(current.entryId, message: current.item.error?.localizedDescription ?? "This song can’t play.")
      return
    }
    player.defaultRate = Float(rate)
    switch seekState.beginPlayback(fromEnded: state == .ended) {
    case .startReplaySeek(let token):
      set(.buffering)
      performSeek(to: 0, token: token, itemId: ObjectIdentifier(current.item))
    case .waitForActiveSeek:
      set(.buffering)
    case .playNow:
      // Use `play()` with `defaultRate` so `automaticallyWaitsToMinimizeStalling` buffers before rendering.
      player.play()
      // `followPlayer` moves to playing once sound starts; until then it buffers.
      set(player.timeControlStatus == .playing ? .playing : .buffering)
    }
  }

  private func followPlayer() {
    guard current != nil, wantsPlay, state != .loading, state != .error, state != .ended,
          activation != .activating, !seekState.awaitingPlaybackStart else { return }
    switch player.timeControlStatus {
    case .playing: set(.playing)
    case .waitingToPlayAtSpecifiedRate: set(.buffering)
    case .paused: break
    @unknown default: break
    }
  }

  private func itemEnded(_ id: ObjectIdentifier?) {
    guard let current, ObjectIdentifier(current.item) == id else { return }
    let endedId = current.entryId
    if let next, player.items().contains(next.item) {
      // AVQueuePlayer moves on to the queued item by itself.
      current.statusObservation?.invalidate()
      self.current = next
      self.next = nil
      seekState.reset(prepared: next.item.status == .readyToPlay)
      player.actionAtItemEnd = .pause
      applyGain()
      if next.item.status == .failed {
        listeners.emit(.ended(entryId: endedId))
        fail(next.entryId, message: next.item.error?.localizedDescription ?? "This song can’t play.")
        return
      }
      state = wantsPlay ? (player.timeControlStatus == .playing ? .playing : .buffering) : .paused
      listeners.emit(.ended(entryId: endedId))
      listeners.emit(.status(status))
    } else {
      seekState.reset(prepared: true)
      wantsPlay = false
      endedAtMs = Double(current.media.durationMs > 0 ? current.media.durationMs : Int(positionMs()))
      state = .ended
      listeners.emit(.ended(entryId: endedId))
      listeners.emit(.status(status))
    }
  }

  private func itemFailed(_ id: ObjectIdentifier?, message: String) {
    if let current, ObjectIdentifier(current.item) == id { fail(current.entryId, message: message) }
  }

  private func fail(_ entryId: String, message: String) {
    guard state != .error else { return }
    invalidateActivation()
    seekState.reset(prepared: false)
    player.pause()
    state = .error
    listeners.emit(.error(entryId: entryId, message: message))
    listeners.emit(.status(status))
  }

  private func dropNext() {
    guard let next else { return }
    next.statusObservation?.invalidate()
    if player.items().contains(next.item) { player.remove(next.item) }
    self.next = nil
    player.actionAtItemEnd = .pause
  }

  private func applyGain() {
    // AVPlayer cannot boost: gain above 1 plays at 1 (the session client is told `canBoost: false`).
    player.volume = Float(min(1, max(0, current?.gain ?? 1)))
  }

  private func set(_ state: EngineState) {
    guard state != self.state else { return }
    self.state = state
    listeners.emit(.status(status))
  }

  private func positionMs() -> Double {
    guard let current else { return 0 }
    if state == .ended { return endedAtMs }
    if let targetMs = seekState.activeTargetMs { return targetMs }
    let seconds = current.item.currentTime().seconds
    return seconds.isFinite ? max(0, seconds * 1000) : 0
  }

  private func time(_ ms: Double) -> CMTime { CMTime(value: CMTimeValue(ms), timescale: 1000) }
}
