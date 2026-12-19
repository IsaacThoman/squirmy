import CoreMedia
import Foundation

/// The `PlayerEngine` states of `packages/client-core/src/engine.ts`.
enum EngineState: String {
  case idle, loading, playing, paused, buffering, ended, error
}

struct EngineStatus: Equatable {
  var entryId: String?
  var state: EngineState
  var positionMs: Double
  /// Asked to play, and not paused since: true while loading or buffering to play.
  var playing: Bool
  var airPlay: Bool
  var rate: Double = 1
}

/**
 * What a status is made of, readable from any thread: the queue's side of it, fixed when it
 * was made, and the output's clock, read when the status is asked for.
 */
struct StatusSource {
  /// Where the loaded entry's own frames lie on the timeline, and the frame of it each starts at.
  struct Span {
    let start: Int64
    let end: Int64
    let itemStart: Int64
  }

  var entryId: String?
  var state: EngineState
  var playing: Bool
  var airPlay: Bool
  var rate: Double = 1
  var sampleRate: Double
  /// The entry's frame while it does not follow the clock (nothing loaded, loading, seeking,
  /// ended); otherwise nil, and the frame follows the clock through `spans`.
  var frame: Int64?
  var spans: [Span]
  /// The output's clock (`AudioOutput.clock`).
  var clock: () -> Double

  func status() -> EngineStatus {
    EngineStatus(entryId: entryId, state: state, positionMs: Double(position()) / sampleRate * 1000, playing: playing, airPlay: airPlay, rate: rate)
  }

  private func position() -> Int64 {
    if let frame { return frame }
    let playhead = Int64(clock())
    var last: Int64 = 0
    for span in spans {
      if playhead < span.start { return span.itemStart }
      if playhead < span.end { return span.itemStart + (playhead - span.start) }
      last = span.itemStart + (span.end - span.start)
    }
    return last
  }
}

enum EngineEvent {
  /// The state or entry changed, or a seek landed.
  case status(EngineStatus)
  /// The entry played to its natural end.
  case ended(entryId: String)
  case error(entryId: String, message: String)
  /// The system paused playback: a call, Siri, another app, or the output going away.
  case interrupted(entryId: String)
  /// The interruption of `entryId` is over and the system says to carry on.
  case resumed(entryId: String)
  case log(String)
  /// A stream with a cache key is whole, or was given up. From `StreamStore`, not the engine,
  /// on the same path to JavaScript.
  case cache(CacheReport)
}

/// Where the sound goes, as the audio session describes it.
struct OutputRoute: Equatable {
  enum Change {
    case refresh, outputsChanged, oldDeviceUnavailable
  }

  var airPlay: Bool
  var sampleRate: Double
  /// Seconds between the output taking a frame and the frame being heard: the route's latency
  /// and the hardware's I/O buffer. About 5 to 20 ms on the speaker and wired headphones,
  /// 0.1 to 0.3 s on Bluetooth, and a second or two on AirPlay.
  var latency: Double = 0
}

/// The audio session, on iOS and tvOS (`AudioSessionController`).
protocol EngineSession: AnyObject {
  var route: OutputRoute { get }
  /// Before sound: makes the session active. False when the system refuses.
  func activate() -> Bool
  /// With nothing to play.
  func deactivate()
}

struct EngineConfig {
  /// Rendered ahead of the playhead locally (wired, Bluetooth, the speaker) and on AirPlay,
  /// whose receivers buffer.
  var lead = 0.4
  var airPlayLead = 10.0
  /// Decoded beyond what is rendered.
  var decodeAhead = 3.0
  var airPlayDecodeAhead = 12.0
  /// Kept behind the playhead, to render again after an automatic flush.
  var history = 2.0
  var airPlayHistory = 12.0
  var airPlayEditLead = 1.5
  var airPlayStartTimeout = 3.0
  /// How often to retry activating the audio session after a refusal, and when to give up and pause.
  var activationRetryInterval = 0.2
  var activationTimeout = 3.0
  /// The clock stops below this lead when nothing more is decoded, and starts again with
  /// this much decoded ahead (or the stream's end).
  var underrun = 0.06
  var resumeAfter = 1.0
  /// Silence kept ahead while an entry loads, so the session stays active without delaying
  /// the first sample by more than this.
  var silenceLead = 0.06
  // The lead, the silence (not on AirPlay, see `fill`), the underrun and the resume above are
  // counted from the frame being heard, and each has the route's latency added: the output
  // takes frames that long before they are heard, and one it finds missing is lost.

  /// A start that is not gapless (a load, a seek) fades in over this, so it does not click.
  var fadeIn = 0.005
  /// A transport command fades the outgoing audio over this.
  var fadeOut = 0.01
  /// Gain changes ramp over this.
  var gainRamp = 0.01
  /// The fade over everything (the sleep timer's) moves over this from one level to the next,
  /// so steps a few times a second make one smooth fade.
  var fadeRamp = 0.25
  /// A crossfade shorter than this, as when the next entry arrives at the last moment, is
  /// not worth it: the entries meet gapless instead.
  var shortestCrossfade = 0.1
  var tick = 0.02
  /// Frames per buffer handed to the output.
  var chunkFrames = 2048
  /// Tests drive `tick` themselves.
  var manualTicks = false
}

/// One entry in the engine, the loaded one or the preloaded one.
private final class Slot {
  let pipeline: Pipeline
  var gain: Float
  /// The gain last applied, which a change ramps from.
  var heardGain: Float
  /// The item frame that goes to the output next.
  var nextFrame: Int64 = 0
  /// The item frame where the fade-in starts, so a renderer flush can replay it.
  var fadeStart: Int64 = 0
  var fadeLength = 0
  /// It continues the album of the entry before it: never crossfaded into.
  var albumRun: Bool

  init(pipeline: Pipeline, gain: Float) {
    self.pipeline = pipeline
    self.gain = gain
    heardGain = gain
    albumRun = pipeline.item.albumRun
  }

  var entryId: String { pipeline.item.entryId }
}

/// Where the chain's state was before a run of frames was queued, to carry on from when
/// rendering again part way.
private struct Mark {
  let frame: Int64
  let limiterGain: Float
  let equalizer: Equalizer
  let fade: Float
}

/// A run of queued output: timeline frames `start..<end` play `slot` from `itemStart`, or
/// silence without a slot. During a crossfade `slot` is the incoming entry and `mix` the
/// outgoing one, from its frame `mixStart`.
private struct Segment {
  let start: Int64
  var end: Int64
  let slot: Slot?
  let itemStart: Int64
  var mix: Slot? = nil
  var mixStart: Int64 = 0
}

/**
 * A crossfade: `to` starts at timeline frame `start`, under the last `length` frames of
 * `from` (its frames from `fromStart` to its end). Equal power: `from` goes down along a
 * cosine as `to` comes up along a sine, so two unrelated songs keep their loudness together.
 * It lasts until the playhead has passed its end, so it can be rendered again from anywhere
 * in it.
 */
private final class Crossfade {
  let from: Slot
  let to: Slot
  let start: Int64
  let fromStart: Int64
  let length: Int64

  init(from: Slot, to: Slot, start: Int64, fromStart: Int64, length: Int64) {
    self.from = from
    self.to = to
    self.start = start
    self.fromStart = fromStart
    self.length = length
  }

  var end: Int64 { start + length }
  /// The outgoing entry's frame where the fade ends, and it with it (past it is its trailing silence).
  var fromEnd: Int64 { fromStart + length }
  /// Frames of it still to queue.
  var left: Int64 { length - (from.nextFrame - fromStart) }
  var isQueued: Bool { left <= 0 }

  /// How loud each side is `frame` frames into it.
  func levels(at frame: Int64) -> (from: Float, to: Float) {
    let angle = (Double(frame) + 0.5) / Double(length) * Double.pi / 2
    return (Float(cos(angle)), Float(sin(angle)))
  }
}

/// What to queue next: frames of one entry, or of two in a crossfade.
private enum Run {
  case solo(Slot, count: Int)
  case mix(Crossfade, count: Int)
}

private enum RenderFormat: Equatable {
  case pcm
  case compressed(CMAudioFormatDescription)
}

/// Frames about to be queued, at their entries' gains, and whose they are.
private struct Chunk {
  var samples: [Float]
  let slot: Slot
  let itemStart: Int64
  var mix: Slot? = nil
  var mixStart: Int64 = 0
  /// It goes through the limiter whatever the equalizer does: a gain other than 1, or a crossfade.
  let limited: Bool
}

/**
 * The engine: at most two entries, the loaded one and the one that follows, on one sample
 * clock. Each entry's first real sample goes right after the previous one's last, so
 * consecutive tracks are gapless to the sample whenever their decoders trim exactly. With a
 * crossfade set, the next entry starts that long before the loaded one ends instead, the two
 * mixed into one stream, unless it continues the loaded one's album (`albumRun`). Where the
 * fade lies follows `TransitionPlan` from the items' timing: it ends where the outgoing entry
 * falls silent, which is not played past it, and the incoming one starts past its own silence.
 *
 * Everything runs on `queue`, the feed queue, which never waits for bytes: it takes decoded
 * PCM or compressed packets from each entry's `Pipeline` and keeps a lead ahead of the playhead
 * (`tick`, every 20 ms). Commands arrive on any thread and are queued there; `status()` reads
 * the clock at once. It follows the `PlayerEngine` contract in client-core: it never plays,
 * pauses or seeks on its own, apart from moving to the preloaded entry at a natural end, and
 * the system's pauses come out as `interrupted` for the app to turn into session commands.
 */
final class Engine {
  let queue: DispatchQueue
  var listener: ((EngineEvent) -> Void)?
  var session: EngineSession?

  private let output: AudioOutput
  /// What the playing bars hear (`SpectrumMeter`), fed everything queued.
  private let spectrum: SpectrumMeter?
  private let factory: SourceFactory
  private let config: EngineConfig
  private let now: () -> TimeInterval
  private var timer: DispatchSourceTimer?

  private var current: Slot?
  private var next: Slot?
  private var state: EngineState = .idle
  private var wantsPlay = false
  private var holding = false
  private var interruptedEntryId: String?
  private var systemInterrupted = false
  private var airPlay = false
  private var playbackRate = 1.0
  private var effectiveRate: Double { airPlay ? 1 : playbackRate }
  private var startDeadline: TimeInterval?
  private var activationDeadline: TimeInterval?
  private var nextActivationAttempt: TimeInterval?
  private var editFlush: UUID?
  private var pcmHistory = PCMHistory()
  /// The renderer keeps its format across a flush.
  private var renderFormat: RenderFormat?
  /// After a system flush, the next frame of history to hand back to the renderer.
  private var replayFrame: Int64?
  /// A de-click tail belongs to the output clock, outside the new entry's position.
  private var outgoing: OutputChunk?

  /// The next timeline frame to queue, and what is queued.
  private var timelineStart: Int64 = 0
  private var enqueued: Int64 = 0
  private var segments: [Segment] = []
  /// Between the entries' gain and the limiter, for everything queued.
  private var equalizer: Equalizer
  /// The end of the chain: every entry not at unity gain, and everything the equalizer
  /// changes, plays through it.
  private var limiter: Limiter
  private var marks: [Mark] = []
  /// How long a crossfade between entries lasts; 0 for none.
  private var crossfadeSeconds = 0.0
  /// Crossfades follow the items' outro and intro (`TransitionPlan`'s Smart transitions).
  private var smartTransitions = false
  /// The crossfade queued or playing, from the loaded entry into the next or, once the next
  /// is heard, from the one before into the loaded one.
  private var crossfade: Crossfade?
  /// A level over everything queued, the sleep timer's fade, and the level last applied.
  private var fadeLevel: Float = 1
  private var heardFade: Float = 1
  /// The item frame shown while none of the loaded entry has played since a load or seek.
  private var anchor: Int64 = 0
  /// A seek waits for its first frames.
  private var seeking = false
  private var buffering = false
  private var rebuilds = 0
  /// The route's latency, in seconds (`OutputRoute.latency`).
  private var latency = 0.0
  /// For the log: when buffering began, when the feed loop last ran, and whether the output
  /// has been found with less queued than the route takes ahead.
  private var bufferingSince: TimeInterval?
  private var lastTick: TimeInterval?
  private var ranDry = false

  /// What `status()` reads without the feed queue, under `reading`: the status as the queue
  /// last published, the latest load or stop still pending, the count of such commands, and
  /// the number of commands queued that change the status, which `status()` waits for.
  private let reading = NSLock()
  private var published: StatusSource
  private var pendingEntry: StatusSource?
  private var replacements = 0
  private var ordered = 0
  /// A load or stop supersedes earlier ordered commands for status reads.
  private var epoch = 0

  init(output: AudioOutput, factory: SourceFactory, config: EngineConfig = EngineConfig(),
       queue: DispatchQueue = DispatchQueue(label: "squirmy.audio.feed", qos: .userInteractive),
       spectrum: SpectrumMeter? = nil,
       now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
    self.output = output
    self.spectrum = spectrum
    self.factory = factory
    self.config = config
    self.queue = queue
    self.now = now
    limiter = Limiter(sampleRate: output.sampleRate)
    equalizer = Equalizer(sampleRate: output.sampleRate)
    published = StatusSource(entryId: nil, state: .idle, playing: false, airPlay: false, sampleRate: output.sampleRate, frame: 0, spans: [], clock: output.clock)
    output.onEvent = { [weak self] event in self?.outputEvent(event) }
  }

  deinit {
    timer?.cancel()
  }

  // MARK: - Commands, from any thread

  func load(_ item: EngineItem, autoplay: Bool) {
    replaceEntry(item, autoplay: autoplay)
  }

  func stop() { replaceEntry(nil, autoplay: false) }

  /// Loading and stopping both replace the entire entry. Report the result immediately
  /// so a synchronous status read during account switching never waits for AVFoundation
  /// to tear down the previous output. The feed queue still runs every command in order.
  private func replaceEntry(_ item: EngineItem?, autoplay: Bool) {
    reading.lock()
    defer { reading.unlock() }
    let shown = shownSource
    replacements += 1
    epoch += 1
    ordered = 0
    pendingEntry = StatusSource(entryId: item?.entryId, state: item == nil ? .idle : .loading, playing: autoplay,
                                airPlay: shown.airPlay, rate: shown.rate, sampleRate: shown.sampleRate,
                                frame: Int64((max(0, item?.startMs ?? 0) / 1000 * shown.sampleRate).rounded()), spans: [], clock: shown.clock)
    queue.async {
      if let item { self.doLoad(item, autoplay: autoplay) }
      else { self.doStop() }
    }
  }

  func preload(_ item: EngineItem?) { perform { self.doPreload(item) } }
  func setRate(_ rate: Double) {
    guard rate.isFinite, (0.5...2).contains(rate) else { return }
    perform {
      guard self.playbackRate != rate else { return }
      let before = self.effectiveRate
      self.playbackRate = rate
      self.tick()
      if self.current != nil, self.effectiveRate != before { self.emitStatus() }
    }
  }

  func play() { perform(ordered: true) { self.doPlay() } }
  func pause() { perform(ordered: true) { self.doPause() } }
  func seek(toMs positionMs: Double) { perform(ordered: true) { self.doSeek(positionMs) } }
  func setGain(_ gain: Float) {
    perform {
      self.current?.gain = gain
      self.updateCompressedVolume()
    }
  }
  func holdAudioSession(_ hold: Bool) { perform { self.doHold(hold) } }
  /// The equalizer's curve, or `nil` for none, crossfaded over 10 ms.
  func setEqualizer(_ curve: EqualizerCurve?) {
    perform {
      guard self.equalizer.target != curve else { return }
      self.equalizer.set(curve)
      self.flushAheadForEdit()
    }
  }
  /// How long the next entry overlaps the loaded one's end, in seconds; 0 for none.
  func setCrossfade(seconds: Double) {
    perform {
      let length = max(0, seconds)
      guard self.crossfadeSeconds != length else { return }
      self.crossfadeSeconds = length
      if self.airPlay, self.queuedTransitionAffected() { self.flushAheadForEdit() }
      self.tick()
    }
  }
  /// Fits crossfades to the items' outro and intro.
  func setSmartTransitions(_ on: Bool) {
    perform {
      guard self.smartTransitions != on else { return }
      self.smartTransitions = on
      if self.airPlay, self.queuedTransitionAffected() { self.flushAheadForEdit() }
      self.tick()
    }
  }
  /// The sleep timer's fade, applied to PCM as it queues and to Dolby at the renderer.
  func setFade(_ level: Float) {
    perform {
      self.fadeLevel = min(1, max(0, level))
      self.updateCompressedVolume()
    }
  }

  /**
   * The status now, with the position read from the clock. It never waits for the feed queue's
   * work, which can take tens of milliseconds (a load sets up the output) while JavaScript
   * waits for the answer: it reads what the queue published when it last finished a step, and
   * the clock. A load or stop shows at once (`replaceEntry`); after a command that changes what it reports
   * (play, pause, seek, the system's) and no load or stop since, it waits for the queue as
   * before, so it never reports the status from before a command its caller gave.
   */
  func status() -> EngineStatus {
    reading.lock()
    let source = ordered == 0 ? shownSource : nil
    reading.unlock()
    return source?.status() ?? queue.sync { makeStatus() }
  }

  // MARK: - The system, from any thread

  func interruptionBegan() { perform(ordered: true) { self.doInterruptionBegan() } }
  func interruptionEnded(shouldResume: Bool) { perform(ordered: true) { self.doInterruptionEnded(shouldResume) } }
  /// The route changed. AirPlay receivers buffer, so the engine renders further ahead there,
  /// and every route's latency is added to how far ahead it keeps the output.
  func routeChanged(airPlay: Bool, sampleRate: Double, latency: Double = 0, change: OutputRoute.Change = .refresh) {
    perform(ordered: true) {
      let regrouping = self.airPlay && airPlay && change != .refresh
      if change == .oldDeviceUnavailable && !regrouping { self.doOutputLost() }
      let reset = self.updateRoute(OutputRoute(airPlay: airPlay, sampleRate: sampleRate, latency: latency))
      // The group can change without a renderer flush or a format change. Give the new
      // receivers the buffered audio starting at the frame being heard, not the end of the lead.
      let playhead = Int64(self.output.currentFrame())
      if regrouping, !reset, self.current != nil, self.enqueued > playhead {
        self.log("AirPlay group changed, requeuing from frame \(playhead)")
        self.recoverOutput(from: playhead)
      } else {
        self.tick()
      }
    }
  }
  /// The media services were reset: a new output, carrying on where it was.
  func mediaServicesReset() {
    perform(ordered: true) {
      self.log("media services reset")
      self.rebuildOutput()
    }
  }

  /// Runs `work` on the feed queue and publishes the status after it. While an `ordered` one
  /// waits, `status()` waits for the queue too.
  private func perform(ordered: Bool = false, _ work: @escaping () -> Void) {
    reading.lock()
    defer { reading.unlock() }
    // A later load or stop supersedes this command for status reads.
    let counted = ordered ? epoch : nil
    if ordered { self.ordered += 1 }
    queue.async {
      work()
      self.publish(finishingOrdered: counted)
    }
  }

  /// For tests: runs one feed step now.
  func tickNow() { queue.sync { tick() } }

  /// For tests: waits for every decoder to catch up with what the feed loop wants.
  func settle() {
    let pipelines = queue.sync { [current, next, crossfade?.from].compactMap { $0?.pipeline } }
    pipelines.forEach { $0.settle() }
  }

  /// For tests: decoded past the loaded entry's render cursor.
  func decodedAhead() -> Int64 {
    queue.sync { current.map { $0.pipeline.decoded.end - $0.nextFrame } ?? 0 }
  }

  /// For tests: whether the periodic feed timer is currently running.
  var isTicking: Bool {
    queue.sync { timer != nil }
  }

  // MARK: - Command handling, on the queue

  private func doLoad(_ item: EngineItem, autoplay: Bool) {
    advance()
    let previous = current
    let slot: Slot
    if let next, next.entryId == item.entryId, next.pipeline.item.url == item.url, next.pipeline.error == nil {
      slot = next
      self.next = nil
    } else {
      if let next, next.entryId == item.entryId, next.pipeline.error != nil {
        next.pipeline.release()
        self.next = nil
      }
      slot = makeSlot(item)
    }
    slot.gain = item.gain
    slot.heardGain = item.gain
    rebuilds = 0
    resetActivationRetry()
    let outputFailed = output.failure != nil
    if outputFailed { resetRenderer() }
    restart(fadingOut: !outputFailed)
    if previous !== slot { previous?.pipeline.release() }
    current = slot
    interruptedEntryId = nil
    if autoplay { systemInterrupted = false }
    let start = frames(ms: max(0, item.startMs))
    startAt(start)
    wantsPlay = autoplay
    buffering = false
    seeking = false
    log("\(item.entryId) load at \(Int(item.startMs)) ms (\(item.decoder.rawValue))\(autoplay ? ", playing" : "")")
    state = .loading
    requestDecoding()
    emitStatus(finishingReplacement: true)
    tick()
  }

  private func doPreload(_ item: EngineItem?) {
    advance()
    if let item, let next, next.entryId == item.entryId, next.pipeline.item.url == item.url {
      next.gain = item.gain
      next.heardGain = item.gain
      if next.albumRun != item.albumRun {
        next.albumRun = item.albumRun
        if airPlay {
          if queuedTransitionAffected() { flushAheadForEdit() }
        } else if segments.contains(where: { $0.slot === next }) {
          flushAndRender(from: Int64(output.currentFrame()))
        }
      }
      return
    }
    guard next != nil || item != nil else { return }
    let old = next
    next = item.map(makeSlot)
    var flushed = false
    if let old {
      if crossfade?.to === old { crossfade = nil }
      old.pipeline.release()
      if (!airPlay || old.pipeline.compressedFormat != nil), segments.contains(where: { $0.slot === old }) {
        // Its start is queued already: what follows the loaded entry has to be rendered again.
        flushAndRender(from: Int64(output.currentFrame()))
        flushed = true
      }
    }
    if airPlay, !flushed, queuedTransitionAffected(replacing: old) { flushAheadForEdit() }
    tick()
  }

  private func doPlay() {
    advance()
    guard current != nil, state != .error else { return }
    resetActivationRetry()
    if output.failure != nil {
      rebuilds = 0
      rebuildOutput()
      guard state != .error else { return }
    }
    if state == .loading {
      interruptedEntryId = nil
      systemInterrupted = false
      let changed = !wantsPlay
      wantsPlay = true
      if changed { emitStatus() }
      tick()
      return
    }
    guard state != .playing, state != .buffering else { return }
    interruptedEntryId = nil
    // The system may never say an interruption ended (another app kept the audio); the
    // user's play is the end of it.
    systemInterrupted = false
    if state == .ended {
      // Playing an entry that ended starts it over, as a player's play button does.
      restart()
      startAt(0)
      seeking = true
      requestDecoding()
    }
    wantsPlay = true
    setState(airPlay && !output.hasSufficientMediaDataForReliablePlaybackStart ? .buffering : .playing)
    tick()
  }

  private func doPause() {
    advance()
    guard current != nil else { return }
    resetActivationRetry()
    cancelOutgoing()
    wantsPlay = false
    interruptedEntryId = nil
    buffering = false
    if state == .playing || state == .buffering || state == .ended { setState(.paused) }
    tick()
  }

  private func doSeek(_ positionMs: Double) {
    advance()
    guard let current, state != .error else { return }
    var target = max(0, frames(ms: positionMs))
    if let length = current.pipeline.lengthFrames.frames { target = min(target, length) }
    if state == .loading {
      // Still loading: start there instead. The status that ends loading reports it.
      restart(fadingOut: true)
      startAt(target)
      requestDecoding()
      tick()
      return
    }
    // Reported with the status of the seek landing: at once when the frames are decoded
    // already, otherwise when they arrive.
    if state == .ended {
      wantsPlay = false
      state = .paused
    } else if state == .buffering {
      state = .playing
    }
    buffering = false
    restart(fadingOut: true)
    startAt(target)
    seeking = true
    requestDecoding()
    tick()
  }

  private func doStop() {
    resetActivationRetry()
    restart(fadingOut: true)
    current?.pipeline.release()
    next?.pipeline.release()
    current = nil
    next = nil
    wantsPlay = false
    buffering = false
    seeking = false
    interruptedEntryId = nil
    state = .idle
    emitStatus(finishingReplacement: true)
    if !holding && outgoing == nil { session?.deactivate() }
    tick()
  }

  private func doHold(_ hold: Bool) {
    guard hold != holding else { return }
    holding = hold
    log(hold ? "holding the audio session" : "audio session released")
    if current == nil && outgoing == nil {
      restart()
      if !hold { session?.deactivate() }
    }
    tick()
  }

  private func doInterruptionBegan() {
    advance()
    resetActivationRetry()
    systemInterrupted = true
    log("interrupted")
    cancelOutgoing()
    guard let current, wantsPlay else { return tick() }
    interruptedEntryId = current.entryId
    systemPause(current)
  }

  private func doInterruptionEnded(_ shouldResume: Bool) {
    resetActivationRetry()
    systemInterrupted = false
    let entryId = interruptedEntryId
    interruptedEntryId = nil
    log("interruption ended\(shouldResume ? ", should resume" : "")")
    if let entryId, shouldResume, current?.entryId == entryId { emit(.resumed(entryId: entryId)) }
    tick()
  }

  private func doOutputLost() {
    advance()
    interruptedEntryId = nil
    log("output lost")
    cancelOutgoing()
    guard let current, wantsPlay else { return }
    systemPause(current)
  }

  private func systemPause(_ slot: Slot) {
    wantsPlay = false
    buffering = false
    if state == .playing || state == .buffering { setState(.paused) }
    tick()
    emit(.interrupted(entryId: slot.entryId))
  }

  // MARK: - The feed loop

  private func tick() {
    defer {
      updateTimer()
      publish()
    }
    if let failure = output.failure {
      log("output failed: \(failure); rebuilding it")
      rebuilds += 1
      if rebuilds > 3, let current {
        // A renderer that fails again at once will not be fixed by another.
        fail(current, EngineError.wrapping(failure))
        return
      }
      return rebuildOutput()
    }
    noteLateTick()
    finishOutgoing()
    advance()
    checkFailures()
    checkUnderrun()
    noteDryOutput()
    requestDecoding()
    let currentFrameBefore = current?.nextFrame
    let nextFrameBefore = next?.nextFrame
    let bufferingBefore = buffering
    let stateBefore = state
    fill()
    updateCompressedVolume()
    runClock()
    spectrum?.setClock(frame: output.currentFrame(), rate: Double(output.rate), sampleRate: output.sampleRate, at: now())
    if current?.nextFrame != currentFrameBefore || next?.nextFrame != nextFrameBefore || buffering != bufferingBefore || state != stateBefore {
      requestDecoding()
    }
    forgetHistory()
  }

  /// Crosses into the preloaded entry once its first frame plays, and ends an entry with
  /// nothing after it once its last frame has.
  private func advance() {
    let playhead = Int64(output.currentFrame())
    if let current, let next, let first = segments.first(where: { $0.slot === next }), playhead >= first.start {
      enter(next, after: current, at: first.itemStart)
    } else if let current, let next, wantsPlay, playhead >= enqueued, awaitingFormatChange(current, next) {
      // The old format drained. Establish the new queue at the same point on the timeline.
      output.setRate(0, at: enqueued)
      restart()
      let decoded = next.pipeline.decoded
      buffering = decoded.end == 0 && !decoded.ended
      seeking = false
      enter(next, after: current, at: 0)
    }
    if let fade = crossfade, fade.from !== self.current, fade.isQueued, playhead >= fade.end {
      crossfade = nil
      fade.from.pipeline.release()
    }
    guard editFlush == nil, replayFrame == nil, let current, wantsPlay, state == .playing, !seeking else { return }
    let decoded = current.pipeline.decoded
    if decoded.ended, current.nextFrame >= decoded.end, next == nil, Int64(output.currentFrame()) >= enqueued {
      wantsPlay = false
      output.setRate(0, at: enqueued)
      log("\(current.entryId) ended")
      state = .ended
      emit(.ended(entryId: current.entryId))
      emitStatus()
    }
  }

  private func enter(_ next: Slot, after current: Slot, at start: Int64) {
    self.current = next
    self.next = nil
    // Past its leading silence, after a crossfade.
    anchor = start
    // Fading out under the next one, it plays on until its last frame.
    if crossfade?.from !== current { current.pipeline.release() }
    segments.removeAll { $0.slot === current }
    log("\(current.entryId) ended; \(next.entryId) \(wantsPlay ? "playing" : "paused")")
    state = !wantsPlay ? .paused : (buffering ? .buffering : .playing)
    emit(.ended(entryId: current.entryId))
    emitStatus()
  }

  private func checkFailures() {
    if let next, let error = next.pipeline.error, next.nextFrame == 0 {
      // A preload that fails is dropped without a word; the entry loads normally later.
      log("preload \(next.entryId) dropped: \(error.message)")
      next.pipeline.release()
      self.next = nil
    }
    guard let current, state != .error, let error = current.pipeline.error else { return }
    // What was decoded before the failure plays out first.
    let playhead = Int64(output.currentFrame())
    if let outgoing, playhead < outgoing.end { return }
    guard current.nextFrame >= current.pipeline.decoded.end, state != .playing || playhead >= enqueued else { return }
    fail(current, error)
  }

  private func fail(_ slot: Slot, _ error: EngineError) {
    wantsPlay = false
    buffering = false
    seeking = false
    restart()
    state = .error
    log("\(slot.entryId) failed: \(error.message)")
    emit(.error(entryId: slot.entryId, message: error.message))
    emitStatus()
  }

  private func checkUnderrun() {
    guard let current else { return }
    let playhead = Int64(output.currentFrame())
    if let outgoing, playhead < outgoing.end { return }
    if buffering {
      let feeding: Slot?
      if let fade = crossfade, !fade.isQueued {
        // The outgoing entry is decoded to its end: only the incoming one can hold a crossfade up.
        feeding = fade.to
      } else {
        feeding = current.nextFrame >= end(of: current) && current.pipeline.decoded.ended ? next : current
      }
      let queued = max(0, (replayFrame ?? enqueued) - playhead)
      let decoded = feeding.map { $0.pipeline.decoded.end - $0.nextFrame } ?? 0
      let ahead = queued + decoded
      let done = feeding == nil || feeding!.pipeline.decoded.ended || feeding!.pipeline.error != nil
      if ahead >= withLatency(config.resumeAfter) || done {
        buffering = false
        let waited = bufferingSince.map { " after \(Int((now() - $0) * 1000)) ms" } ?? ""
        bufferingSince = nil
        log("\(current.entryId) buffered\(waited), playing on at \(Int(makeStatus().positionMs)) ms")
        setState(airPlay && output.rate == 0 && !output.hasSufficientMediaDataForReliablePlaybackStart ? .buffering : .playing)
      }
      return
    }
    guard wantsPlay, state == .playing, !seeking, output.rate > 0, starving(current, playhead: playhead) else { return }
    // The renderer's clock runs on when it runs dry, which would skip what comes next.
    output.setRate(0, at: playhead)
    startBuffering(current, playhead: playhead)
  }

  /// Less is queued than the route takes ahead and the underrun margin, and nothing more is
  /// decoded to queue: the clock must not run on, or start.
  private func starving(_ current: Slot, playhead: Int64) -> Bool {
    let decoded = current.pipeline.decoded
    let atEnd = decoded.ended && current.nextFrame >= decoded.end &&
      (next.map { requiresFormatChange(current, $0) } ?? true)
    return (replayFrame ?? enqueued) - playhead < withLatency(config.underrun) && !atEnd && nextRun(planning: false) == nil
  }

  private func startBuffering(_ current: Slot, playhead: Int64) {
    buffering = true
    bufferingSince = now()
    log("\(current.entryId) buffering at \(Int(makeStatus().positionMs)) ms (\(Int(ms((replayFrame ?? enqueued) - playhead))) ms queued, "
      + "route latency \(Int(latency * 1000)) ms)")
    setState(.buffering)
  }

  /// Keeps the output `lead` ahead: the entries' frames, silence while one loads (so the
  /// session stays active and iOS keeps the app running), or silence alone while the app
  /// holds the session with nothing loaded.
  private func fill() {
    guard editFlush == nil else { return }
    let playhead = Int64(output.currentFrame())
    // On AirPlay the rate is always 1.
    let lead = withLatency(airPlay ? config.airPlayLead : config.lead)
    // Keep enough silence ahead while loading so a latent local route does not run dry while
    // waiting for bytes; `enqueue` flushes any pure-silence lead at the playhead once real PCM
    // arrives so music starts immediately instead of behind it.
    let silenceLead = airPlay ? frames(seconds: config.silenceLead) : withLatency(config.silenceLead)
    while let frame = replayFrame {
      guard frame < playhead + lead, output.isReadyForMoreMediaData else { return }
      guard let chunk = pcmHistory.chunk(at: frame) else {
        replayFrame = nil
        break
      }
      prepareRenderer(for: .pcm, at: frame)
      output.enqueue(chunk.slice(from: frame, to: chunk.end), at: frame)
      replayFrame = chunk.end < enqueued ? chunk.end : nil
    }
    if let outgoing, enqueued < outgoing.end {
      guard output.isReadyForMoreMediaData else { return }
      let start = max(enqueued, outgoing.start)
      enqueuePCM(outgoing.slice(from: start, to: outgoing.end), at: start)
      enqueued = outgoing.end
    }
    // A paused replacement must not be queued while the clock is still playing the tail.
    if outgoing != nil && !wantsPlay && current != nil { return }
    if let current, current.pipeline.decoded.ended, current.nextFrame >= current.pipeline.decoded.end,
       seeking || (state == .loading && current.pipeline.compressedFormat != nil) {
      // Sought to the very end.
      anchor = min(anchor, current.pipeline.decoded.end)
      if state == .loading {
        setState(wantsPlay ? .playing : .paused)
      } else {
        didEnqueue(current)
      }
    }
    while enqueued < playhead + lead, output.isReadyForMoreMediaData {
      if enqueueNext(maxFrames: Int(playhead + lead - enqueued)) { continue }
      let waitingToSound = current.map { slot in
        wantsPlay && slot.pipeline.error == nil && slot.pipeline.compressedFormat == nil &&
          (state == .loading || seeking) && (slot.pipeline.isOpen || renderFormat == nil || renderFormat == .pcm)
      } ?? false
      let holdingOnly = current == nil && holding
      guard (waitingToSound || holdingOnly) && !systemInterrupted && enqueued < playhead + silenceLead else { break }
      let count = config.chunkFrames / 4
      limiter.reset()
      equalizer.reset()
      marks.append(Mark(frame: enqueued, limiterGain: 1, equalizer: equalizer, fade: heardFade))
      enqueuePCM([Float](repeating: 0, count: count * 2)[...], at: enqueued)
      append(Segment(start: enqueued, end: enqueued + Int64(count), slot: nil, itemStart: 0))
      enqueued += Int64(count)
    }
  }

  /// For the log: a feed step that came much later than the timer's, which can leave the
  /// output with too little queued.
  private func noteLateTick() {
    let time = now()
    defer { lastTick = time }
    guard !config.manualTicks, let last = lastTick, output.rate > 0, time - last > max(0.1, config.tick * 5) else { return }
    log("feed loop late: \(Int((time - last) * 1000)) ms since its last step, \(Int(ms(enqueued - Int64(output.currentFrame())))) ms queued")
  }

  /// For the log: the output has less queued than the route takes ahead of what is heard, so
  /// it is playing silence, or about to, where there should be music.
  private func noteDryOutput() {
    let playhead = Int64(output.currentFrame())
    guard let current, wantsPlay, state == .playing, !buffering, !seeking, output.rate > 0, replayFrame == nil, editFlush == nil,
          outgoing.map({ playhead >= $0.end }) ?? true else {
      ranDry = false
      return
    }
    let decoded = current.pipeline.decoded
    let atEnd = decoded.ended && current.nextFrame >= decoded.end && next == nil
    let short = playhead + frames(seconds: latency * effectiveRate) - enqueued
    if short > 0, !atEnd {
      if !ranDry { log("\(current.entryId) output ran dry at \(Int(makeStatus().positionMs)) ms: \(Int(ms(short))) ms short of the route's \(Int(latency * 1000)) ms") }
      ranDry = true
    } else {
      ranDry = false
    }
  }

  /// What to queue next: the loaded entry's frames, then the preloaded one's once the loaded
  /// one is decoded to its end and queued, or the two mixed in a crossfade. `planning` starts
  /// the crossfade when its time has come; without it, this only looks.
  private func nextRun(planning: Bool, maxFrames: Int = .max) -> Run? {
    let most = min(config.chunkFrames, maxFrames)
    if let fade = crossfade, !fade.isQueued {
      let to = fade.to.pipeline.decoded
      let incoming = Int(to.end - fade.to.nextFrame)
      // An incoming entry shorter than the fade (or failing in it) is silent for the rest.
      let finished = (to.ended || fade.to.pipeline.error != nil) && incoming <= 0
      let count = min(most, Int(fade.left), finished ? most : incoming)
      return count > 0 ? .mix(fade, count: count) : nil
    }
    guard let current else { return nil }
    let decoded = current.pipeline.decoded
    if current.nextFrame < end(of: current) {
      guard let plan = crossfadePlan(current) else { return .solo(current, count: most) }
      if current.nextFrame < plan.start { return .solo(current, count: min(most, Int(plan.start - current.nextFrame))) }
      // Its time has come, or passed while the next entry was not decoded yet: a shorter one.
      // Until the next one has frames, the loaded one plays on alone.
      if planning, let next, let fade = beginCrossfade(from: current, into: next, plan: plan) {
        return .mix(fade, count: min(most, Int(fade.left), Int(next.pipeline.decoded.end - next.nextFrame)))
      }
      return .solo(current, count: most)
    }
    guard decoded.ended, !seeking, let next, next.pipeline.error == nil, next.nextFrame < next.pipeline.decoded.end,
          !requiresFormatChange(current, next) else { return nil }
    return .solo(next, count: most)
  }

  private func requiresFormatChange(_ current: Slot, _ next: Slot) -> Bool {
    next.pipeline.isOpen && current.pipeline.compressedFormat != next.pipeline.compressedFormat
  }

  private func awaitingFormatChange(_ current: Slot, _ next: Slot) -> Bool {
    let decoded = current.pipeline.decoded
    return editFlush == nil && replayFrame == nil && decoded.ended && current.nextFrame >= decoded.end &&
      next.pipeline.error == nil && requiresFormatChange(current, next)
  }

  /// The loaded entry's frames where a crossfade into the preloaded one begins and ends, and
  /// the preloaded one's where it starts (`TransitionPlan`), or nil when they meet gapless: no
  /// crossfade set, the next one continuing the album, or the loaded one's end not known yet
  /// (decoding runs further ahead while a crossfade is set).
  private func crossfadePlan(_ slot: Slot) -> (start: Int64, end: Int64, incomingStart: Int64)? {
    guard crossfadeSeconds > 0, crossfade == nil, let next, !next.albumRun, next.nextFrame == 0, next.pipeline.error == nil else { return nil }
    guard slot.pipeline.compressedFormat == nil, next.pipeline.isOpen, next.pipeline.compressedFormat == nil else { return nil }
    let decoded = slot.pipeline.decoded
    guard decoded.ended else { return nil }
    let plan = TransitionPlan.make(
      outgoingMs: ms(decoded.end), outgoing: slot.pipeline.item.timing,
      incomingMs: next.pipeline.lengthFrames.frames.map(ms), incoming: next.pipeline.item.timing,
      seconds: crossfadeSeconds * effectiveRate, smart: smartTransitions)
    let end = min(decoded.end, frames(ms: plan.outgoingEndMs))
    let length = min(frames(ms: plan.fadeMs), end)
    guard length >= frames(seconds: config.shortestCrossfade * effectiveRate) else { return nil }
    return (end - length, end, frames(ms: plan.incomingStartMs))
  }

  /// Starts a crossfade from `current`'s next frame to the plan's end, if that is long enough
  /// and `next` has frames to mix in from where it starts.
  private func beginCrossfade(from current: Slot, into next: Slot, plan: (start: Int64, end: Int64, incomingStart: Int64)) -> Crossfade? {
    let length = plan.end - current.nextFrame
    guard length >= frames(seconds: config.shortestCrossfade * effectiveRate), plan.incomingStart < next.pipeline.decoded.end else { return nil }
    next.nextFrame = plan.incomingStart
    let fade = Crossfade(from: current, to: next, start: enqueued, fromStart: current.nextFrame, length: length)
    log("crossfading \(current.entryId) into \(next.entryId) at \(Int(ms(plan.incomingStart))) ms over \(Int(ms(length))) ms")
    crossfade = fade
    return fade
  }

  private func enqueueNext(maxFrames: Int) -> Bool {
    switch nextRun(planning: true, maxFrames: maxFrames) {
    case nil:
      return false
    case .solo(let slot, let count):
      if let format = slot.pipeline.compressedFormat {
        guard outgoing == nil, let chunk = slot.pipeline.compressedChunk(at: slot.nextFrame) else { return false }
        return enqueueCompressed(chunk, format: format, slot: slot)
      }
      let samples = slot.pipeline.copy(from: slot.nextFrame, count: count)
      guard !samples.isEmpty else { return false }
      // At unity gain (normalization off) and with no equalizer, an entry plays as the file
      // is; any other gain, a boost above all, goes through the limiter.
      var chunk = Chunk(samples: samples, slot: slot, itemStart: slot.nextFrame, limited: slot.gain != 1 || slot.heardGain != 1)
      shape(&chunk.samples, slot)
      slot.nextFrame += Int64(samples.count / 2)
      enqueue(chunk)
    case .mix(let fade, let count):
      enqueue(mix(fade, count: count))
    }
    return true
  }

  /// `count` frames of a crossfade, each entry at its own gain along its curve. The sum of
  /// two songs can go over where neither does, so it always goes through the limiter.
  private func mix(_ fade: Crossfade, count: Int) -> Chunk {
    let offset = fade.from.nextFrame - fade.fromStart
    var outgoing = fade.from.pipeline.copy(from: fade.from.nextFrame, count: count)
    var incoming = fade.to.pipeline.copy(from: fade.to.nextFrame, count: count)
    let heard = incoming.count / 2
    shape(&outgoing, fade.from)
    if heard > 0 { shape(&incoming, fade.to) }
    var samples = [Float](repeating: 0, count: count * 2)
    for frame in 0..<count {
      let (down, up) = fade.levels(at: offset + Int64(frame))
      for side in 0..<2 {
        let index = frame * 2 + side
        let a = index < outgoing.count ? outgoing[index] * down : 0
        let b = index < incoming.count ? incoming[index] * up : 0
        samples[index] = a + b
      }
    }
    let chunk = Chunk(samples: samples, slot: fade.to, itemStart: fade.to.nextFrame, mix: fade.from, mixStart: fade.from.nextFrame, limited: true)
    fade.from.nextFrame += Int64(count)
    fade.to.nextFrame += Int64(heard)
    return chunk
  }

  private func enqueue(_ chunk: Chunk) {
    if state == .loading || seeking {
      // The clock may already be playing (or have queued inside this tick) silence to keep the
      // session active. Drop pure silence queued ahead of the playhead (or past any in-flight
      // fade-out tail) so the music starts right away instead of waiting behind the loading
      // silence lead, and on AirPlay pause a running clock so the renderer prerolls real audio
      // before starting.
      let playhead = Int64(output.currentFrame())
      let silenceStart = outgoing.map { max(playhead, $0.end) } ?? playhead
      let onlySilenceAhead = !segments.contains(where: { $0.slot != nil && $0.end > playhead })
      let flushSilence = onlySilenceAhead && enqueued > silenceStart
      if flushSilence || (airPlay && wantsPlay && output.rate > 0) {
        if output.rate > 0 { output.setRate(0, at: playhead) }
        if flushSilence {
          flushOutput()
          enqueued = playhead
          pcmHistory.discard(from: playhead)
          segments.removeAll { $0.start >= playhead }
          if let last = segments.last, last.end > playhead { segments[segments.count - 1].end = playhead }
          marks.removeAll { $0.frame > playhead }
          if let outgoing, playhead < outgoing.end {
            enqueuePCM(outgoing.slice(from: playhead, to: outgoing.end), at: playhead)
            enqueued = outgoing.end
          }
        }
      }
    }
    var samples = chunk.samples
    let count = samples.count / 2
    // Frames that would pass still go through it while it lets go of a reduction, so the gain
    // eases back to 1 rather than jumping there between two buffers.
    let limited = chunk.limited || equalizer.isActive || !limiter.isAtRest
    marks.append(Mark(frame: enqueued, limiterGain: limiter.gain, equalizer: equalizer, fade: heardFade))
    applyFade(&samples)
    equalizer.process(&samples)
    if limited {
      limiter.process(&samples, ahead: upcoming(limiter.aheadFrames)[...])
    } else {
      limiter.pass(samples[...])
    }
    enqueuePCM(samples[...], at: enqueued)
    append(Segment(start: enqueued, end: enqueued + Int64(count), slot: chunk.slot, itemStart: chunk.itemStart, mix: chunk.mix, mixStart: chunk.mixStart))
    enqueued += Int64(count)
    // The loaded entry's first frames since a load or seek, alone or fading out.
    if let current, chunk.slot === current || chunk.mix === current { didEnqueue(current) }
  }

  private func enqueueCompressed(_ chunk: CompressedChunk, format: CMAudioFormatDescription, slot: Slot) -> Bool {
    if renderFormat == .pcm, slot === current, state == .loading || seeking,
       !segments.contains(where: { $0.slot != nil }) {
      // The load started with PCM silence before the file's format was known.
      enqueued = Int64(output.currentFrame())
      timelineStart = enqueued
      segments.removeAll()
      pcmHistory.reset()
      marks.removeAll()
      spectrum?.reset()
    }
    prepareRenderer(for: .compressed(format), at: enqueued)
    updateCompressedVolume()
    let itemStart = slot.nextFrame
    let timeScale = CMTimeScale(output.sampleRate)
    let packets = chunk.packets
    let nativeFrame = CMTimeConvertScale(CMTime(value: itemStart, timescale: timeScale),
                                         timescale: packets.timescale, method: .roundHalfAwayFromZero).value
    let start = max(packets.start, min(nativeFrame, packets.end - 1))
    // Use the source timestamps for consecutive packets, to avoid accumulating rounding at
    // routes with a different rate. The offset converts item time to the renderer timeline.
    let time = CMTime(value: enqueued - itemStart, timescale: timeScale) + CMTime(value: start, timescale: packets.timescale)
    do {
      try output.enqueueCompressed(packets, format: format, at: time, from: start)
    } catch {
      fail(slot, EngineError.wrapping(error))
      return false
    }
    slot.nextFrame = chunk.end
    let end = enqueued + chunk.end - itemStart
    append(Segment(start: enqueued, end: end, slot: slot, itemStart: itemStart))
    enqueued = end
    if slot === current { didEnqueue(slot) }
    return true
  }

  private func didEnqueue(_ current: Slot) {
    if state == .loading {
      log("\(current.entryId) \(wantsPlay ? "playing" : "ready") at \(Int(Double(anchor) / output.sampleRate * 1000)) ms")
      setState(wantsPlay ? (airPlay && output.rate == 0 && !output.hasSufficientMediaDataForReliablePlaybackStart ? .buffering : .playing) : .paused)
    } else if seeking {
      seeking = false
      emitStatus()
    }
  }

  private func enqueuePCM(_ samples: ArraySlice<Float>, at frame: Int64) {
    prepareRenderer(for: .pcm, at: frame)
    pcmHistory.append(samples, at: frame)
    spectrum?.analyze(samples, at: frame, sampleRate: output.sampleRate)
    output.enqueue(samples, at: frame)
  }

  private func prepareRenderer(for format: RenderFormat, at frame: Int64) {
    guard renderFormat != format else { return }
    if renderFormat != nil {
      output.setRate(0, at: frame)
      resetRenderer()
      output.setRate(0, at: frame)
      startDeadline = nil
    }
    renderFormat = format
    if format == .pcm { output.volume = 1 }
  }

  private func updateCompressedVolume() {
    guard case .compressed = renderFormat, let current, current.pipeline.compressedFormat != nil else { return }
    let volume = min(1, max(0, current.gain)) * fadeLevel
    if output.volume != volume { output.volume = volume }
    heardFade = fadeLevel
  }

  /// The fade over everything, moving to a new level over `fadeRamp`.
  private func applyFade(_ samples: inout [Float]) {
    guard fadeLevel != 1 || heardFade != 1 else { return }
    let count = samples.count / 2
    let step = 1 / Float(max(1, frames(seconds: config.fadeRamp)))
    var level = heardFade
    for frame in 0..<count {
      if level != fadeLevel { level = level < fadeLevel ? min(fadeLevel, level + step) : max(fadeLevel, level - step) }
      samples[frame * 2] *= level
      samples[frame * 2 + 1] *= level
    }
    heardFade = level
  }

  /// The entry's gain, ramped from the last one, and a start's fade-in.
  private func shape(_ samples: inout [Float], _ slot: Slot) {
    let count = samples.count / 2
    if slot.heardGain != slot.gain {
      let ramp = max(1, min(count, Int(frames(seconds: config.gainRamp))))
      let from = slot.heardGain
      let step = (slot.gain - from) / Float(ramp)
      for frame in 0..<count {
        let gain = frame < ramp ? from + step * Float(frame + 1) : slot.gain
        samples[frame * 2] *= gain
        samples[frame * 2 + 1] *= gain
      }
      slot.heardGain = slot.gain
    } else if slot.gain != 1 {
      for index in samples.indices { samples[index] *= slot.gain }
    }
    let offset = Int(slot.nextFrame - slot.fadeStart)
    if offset >= 0, offset < slot.fadeLength {
      let count = min(count, slot.fadeLength - offset)
      for frame in 0..<count {
        let level = Float(offset + frame) / Float(slot.fadeLength)
        samples[frame * 2] *= level
        samples[frame * 2 + 1] *= level
      }
    }
  }

  /// Up to `count` frames that are queued after what was just taken, at their entries' gains
  /// and through the equalizer: what the limiter looks ahead into. Short where decoding has
  /// not got that far.
  private func upcoming(_ count: Int) -> [Float] {
    var frames: [Float]
    if let fade = crossfade, !fade.isQueued {
      // The rest of a crossfade, mixed along its curves.
      let outgoing = scaled(fade.from.pipeline.copy(from: fade.from.nextFrame, count: count), fade.from)
      let incoming = scaled(fade.to.pipeline.copy(from: fade.to.nextFrame, count: count), fade.to)
      let offset = fade.from.nextFrame - fade.fromStart
      frames = (0..<min(count, Int(fade.left))).flatMap { frame -> [Float] in
        let (down, up) = fade.levels(at: offset + Int64(frame))
        return (0..<2).map { side in
          let index = frame * 2 + side
          return (index < outgoing.count ? outgoing[index] * down : 0) + (index < incoming.count ? incoming[index] * up : 0)
        }
      }
    } else {
      guard let current else { return [] }
      // Not past where a crossfade out of it ends: that is never heard.
      let left = Int(max(0, min(Int64(count), end(of: current) - current.nextFrame)))
      frames = scaled(current.pipeline.copy(from: current.nextFrame, count: left), current)
      let decoded = current.pipeline.decoded
      let short = count - frames.count / 2
      if short > 0, decoded.ended, current.nextFrame + Int64(frames.count / 2) >= end(of: current), !seeking, let next, next.pipeline.error == nil {
        frames += scaled(next.pipeline.copy(from: next.nextFrame, count: short), next)
      }
    }
    // At the louder of the fade's two levels, as `scaled` does for gains.
    let fade = max(fadeLevel, heardFade)
    if fade != 1 { frames = frames.map { $0 * fade } }
    // Through a copy, which leaves the equalizer where the frames just taken left it.
    var ahead = equalizer
    ahead.process(&frames)
    return frames
  }

  /// `samples` at the slot's gain, or at the one it ramps from when that is larger, so the
  /// limiter turns down at least as far as it will have to.
  private func scaled(_ samples: [Float], _ slot: Slot) -> [Float] {
    let gain = max(slot.gain, slot.heardGain)
    return gain == 1 ? samples : samples.map { $0 * gain }
  }

  private func append(_ segment: Segment) {
    if var last = segments.last, last.slot === segment.slot, last.end == segment.start, last.mix === segment.mix,
       segment.slot == nil || last.itemStart + (last.end - last.start) == segment.itemStart,
       segment.mix == nil || last.mixStart + (last.end - last.start) == segment.mixStart {
      last.end = segment.end
      segments[segments.count - 1] = last
    } else {
      segments.append(segment)
    }
  }

  /// Runs the clock while there is something to hear (or the silence of a held session),
  /// and stops it otherwise.
  private func runClock() {
    let playhead = Int64(output.currentFrame())
    let sounding = current != nil && wantsPlay && !buffering &&
      (state == .playing || state == .buffering || state == .loading)
    let fading = outgoing.map { playhead < $0.end } ?? false
    let shouldRun = !systemInterrupted && (sounding || fading || (current == nil && holding))
    let rate = sounding || fading ? Float(effectiveRate) : 1
    if shouldRun, output.rate == 0, (replayFrame ?? enqueued) > playhead {
      if let current, sounding, state != .loading, !seeking, starving(current, playhead: playhead) {
        // Started now, it would run dry within the route's latency (AirPlay's renderer gives up
        // waiting for its preroll after `airPlayStartTimeout`): wait for more instead.
        return startBuffering(current, playhead: playhead)
      }
      if startDeadline == nil {
        if let session {
          let time = now()
          if let nextAttempt = nextActivationAttempt, time < nextAttempt {
            if sounding && state == .playing { setState(.buffering) }
            return
          }
          if !session.activate() {
            let deadline = activationDeadline ?? time + config.activationTimeout
            activationDeadline = deadline
            if time >= deadline {
              if let current, sounding {
                resetActivationRetry()
                log("audio session could not be activated; pausing")
                systemPause(current)
                return
              }
              nextActivationAttempt = time + config.activationRetryInterval
              return
            }
            nextActivationAttempt = time + config.activationRetryInterval
            if sounding && state == .playing { setState(.buffering) }
            return
          }
          resetActivationRetry()
          if updateRoute(session.route) { return }
        }
      }
      if airPlay && !output.hasSufficientMediaDataForReliablePlaybackStart {
        let time = now()
        let deadline = startDeadline ?? time + config.airPlayStartTimeout
        startDeadline = deadline
        if time < deadline {
          if sounding && state != .loading { setState(.buffering) }
          return
        }
        log("AirPlay playback start timed out, starting with available data")
      }
      startDeadline = nil
      output.setRate(rate, at: playhead)
      if sounding, state == .buffering { setState(.playing) }
      rebuilds = 0
    } else if shouldRun, output.rate > 0, output.rate != rate {
      output.setRate(rate, at: playhead)
    } else if !shouldRun {
      startDeadline = nil
      resetActivationRetry()
      if output.rate != 0 { output.setRate(0, at: playhead) }
    }
  }

  private func requestDecoding() {
    let ahead = frames(seconds: airPlay ? config.airPlayDecodeAhead : config.decodeAhead * effectiveRate)
    // A crossfade starts that long before the loaded entry's end, which has to be known by then.
    let fade = crossfadeSeconds > 0 ? frames(seconds: crossfadeSeconds * effectiveRate) : 0
    if let current {
      let mayCrossfade = current.pipeline.compressedFormat == nil && next?.pipeline.compressedFormat == nil
      let urgent = state == .loading || seeking || buffering
      current.pipeline.want(current.nextFrame + ahead + (mayCrossfade ? fade : 0), notify: urgent)
    }
    if let next { next.pipeline.want(max(next.nextFrame, plannedStart(next)) + ahead) }
  }

  /// Where a crossfade would start the preloaded entry, past its leading silence: decoded by the time it does.
  private func plannedStart(_ next: Slot) -> Int64 {
    guard crossfadeSeconds > 0, !next.albumRun, next.nextFrame == 0,
          current?.pipeline.compressedFormat == nil, next.pipeline.compressedFormat == nil else { return 0 }
    return frames(ms: TransitionPlan.incomingStart(incomingMs: next.pipeline.lengthFrames.frames.map(ms), incoming: next.pipeline.item.timing))
  }

  /// Where the slot's frames end: its decoded end, or where a crossfade out of it does.
  private func end(of slot: Slot) -> Int64 {
    if let fade = crossfade, fade.from === slot { return min(fade.fromEnd, slot.pipeline.decoded.end) }
    return slot.pipeline.decoded.end
  }

  private func forgetHistory() {
    let playhead = Int64(output.currentFrame())
    let floor = playhead - frames(seconds: airPlay ? config.airPlayHistory : config.history * effectiveRate)
    pcmHistory.forget(before: floor)
    segments.removeAll { $0.end <= floor }
    if let index = marks.lastIndex(where: { $0.frame <= floor }) {
      marks.removeFirst(index)
    }
    for slot in [current, next, crossfade?.from].compactMap({ $0 }) {
      let segment = segments.first { $0.slot === slot || $0.mix === slot }
      let from = segment.map { ($0.slot === slot ? $0.itemStart : $0.mixStart) + max(0, floor - $0.start) }
      if let from { slot.pipeline.forget(before: from) }
    }
  }

  private func finishOutgoing() {
    guard let outgoing, Int64(output.currentFrame()) >= outgoing.end else { return }
    self.outgoing = nil
    if !wantsPlay && !(current == nil && holding) {
      // The feed tick can land past the end of the tail. A paused load starts right there.
      output.setRate(0, at: outgoing.end)
    }
    if current == nil && !holding { session?.deactivate() }
  }

  /// A pause or loss of the output must take effect even during the short tail.
  private func cancelOutgoing() {
    guard let outgoing, Int64(output.currentFrame()) < outgoing.end else { return }
    restart()
    startAt(anchor)
    if current == nil && !holding { session?.deactivate() }
  }

  // MARK: - Rendering again

  /// Flushes the whole lead, even on AirPlay. The only outgoing audio re-queued is the
  /// de-click tail at the playhead, so a ready replacement can start right after it.
  private func restart(fadingOut: Bool = false) {
    let playhead = Int64(output.currentFrame())
    let wasRunning = output.rate > 0
    // Setting the same stopped rate can still acquire the system audio queue lock.
    if wasRunning { output.setRate(0, at: playhead) }
    if fadingOut && wasRunning {
      // Rapid commands can replace the destination during a fade. Finish that same tail.
      if outgoing.map({ playhead >= $0.end }) ?? true {
        let fadeEnd = playhead + frames(seconds: config.fadeOut)
        let segment = segments.first { $0.slot != nil && $0.start <= playhead && playhead < $0.end }
        outgoing = segment.flatMap { pcmHistory.fadeOut(from: playhead, to: min(fadeEnd, $0.end)) }
      }
    } else {
      outgoing = nil
    }
    flushOutput()
    timelineStart = playhead
    enqueued = playhead
    segments.removeAll()
    pcmHistory.reset()
    spectrum?.reset()
    limiter.reset()
    equalizer.reset()
    marks.removeAll()
    dropCrossfade()
    next?.nextFrame = 0
  }

  /// Forgets the crossfade, letting go of an outgoing entry that is no longer loaded.
  private func dropCrossfade() {
    guard let fade = crossfade else { return }
    crossfade = nil
    if fade.from !== current && fade.from !== next { fade.from.pipeline.release() }
  }

  /// The loaded entry starts at `frame`, from a fade-in.
  private func startAt(_ frame: Int64) {
    guard let current else { return }
    anchor = frame
    current.nextFrame = frame
    current.fadeStart = frame
    current.fadeLength = Int(frames(seconds: config.fadeIn))
    if !current.pipeline.holds(frame) { current.pipeline.seek(to: frame) }
  }

  /// A new output after the media services were reset or the renderer failed, carrying on
  /// from what was heard.
  private func rebuildOutput() {
    let playhead = Int64(output.currentFrame())
    resetRenderer()
    recoverOutput(from: playhead)
  }

  private func resetRenderer() {
    output.rebuild()
    renderFormat = nil
  }

  private func flushOutput() {
    editFlush = nil
    replayFrame = nil
    startDeadline = nil
    output.flush()
  }

  /// Whether what is already queued in the output depends on the upcoming transition: frames of
  /// the replaced or current preload, an active crossfade out of `current`, or frames of `current`
  /// past where a crossfade into `next` would start.
  private func queuedTransitionAffected(replacing old: Slot? = nil) -> Bool {
    if let old, segments.contains(where: { $0.slot === old }) { return true }
    if let next, segments.contains(where: { $0.slot === next }) { return true }
    if let fade = crossfade, fade.from === current { return true }
    if let current, let start = earliestCrossfadeStart(current), current.nextFrame > start { return true }
    return false
  }

  /// The earliest frame of `current` where a crossfade into `next` could begin once `current` is
  /// decoded to its end, or nil when no crossfade into `next` is possible.
  private func earliestCrossfadeStart(_ current: Slot) -> Int64? {
    guard crossfadeSeconds > 0, let next, !next.albumRun, next.pipeline.error == nil,
          current.pipeline.compressedFormat == nil, next.pipeline.compressedFormat == nil else { return nil }
    let decoded = current.pipeline.decoded
    guard decoded.ended else { return nil }
    let outgoingMs = ms(decoded.end)
    let outgoingEndMs = TransitionPlan.make(
      outgoingMs: outgoingMs, outgoing: current.pipeline.item.timing,
      incomingMs: nil, incoming: nil,
      seconds: crossfadeSeconds * effectiveRate, smart: false).outgoingEndMs
    let end = min(decoded.end, frames(ms: outgoingEndMs))
    let beatSlackMs: Double
    if smartTransitions, let bpm = current.pipeline.item.timing?.bpm, bpm.isFinite, bpm > 0 {
      beatSlackMs = 30_000 / bpm
    } else {
      beatSlackMs = 0
    }
    let maxFadeMs = min(outgoingMs / 2, crossfadeSeconds * effectiveRate * 1000 + beatSlackMs)
    return max(0, end - frames(ms: maxFadeMs))
  }

  /// Replace the AirPlay lead using the latest edits. While flushing, the clock can still
  /// play the prefix, but nothing new is enqueued until the renderer confirms the cut.
  private func flushAheadForEdit() {
    let playhead = Int64(output.currentFrame())
    guard airPlay, current != nil, enqueued > playhead, editFlush == nil else { return }
    if case .compressed = renderFormat { return }
    if output.rate == 0 {
      flushAndRender(from: playhead)
      tick()
      return
    }
    let source = playhead + withLatency(config.airPlayEditLead)
    let boundary = min(enqueued, pcmHistory.boundary(at: source))
    guard boundary < enqueued else { return }
    let id = UUID()
    editFlush = id
    resumeTicking()
    output.flush(from: source) { [weak self] succeeded in
      guard let self else { return }
      defer { self.publish() }
      guard self.editFlush == id else {
        // A seek or route change may have reset the timeline while the renderer was
        // flushing. A late successful flush may also have removed buffers on that timeline.
        if succeeded { self.recoverOutput(from: Int64(self.output.currentFrame())) }
        return
      }
      self.editFlush = nil
      let playhead = Int64(self.output.currentFrame())
      if succeeded, playhead <= boundary {
        if boundary < self.enqueued { self.renderAgain(from: boundary) }
      } else {
        self.log("AirPlay lead flush unavailable, rendering again from the playhead")
        self.flushAndRender(from: playhead)
      }
      self.tick()
    }
  }

  private func flushAndRender(from frame: Int64) {
    output.setRate(0, at: frame)
    flushOutput()
    renderAgain(from: frame)
  }

  /// The output has discarded its queue. Restore rendered PCM or rewind to the Dolby
  /// packets spanning that frame, which can be enqueued with a leading trim.
  private func recoverOutput(from frame: Int64) {
    let hadEdit = editFlush != nil
    let frame = max(timelineStart, min(frame, enqueued))
    output.setRate(0, at: frame)
    // A buffer submitted before delivery of the notification can still be in the renderer.
    flushOutput()
    if !hadEdit, current?.pipeline.compressedFormat == nil, pcmHistory.chunk(at: frame) != nil {
      replayFrame = frame
    } else {
      renderAgain(from: frame)
    }
    tick()
  }

  /// Replaces the suffix from the item positions at the cut.
  private func renderAgain(from frame: Int64) {
    let position = itemFrame(at: frame)
    if let replayFrame, replayFrame >= frame { self.replayFrame = nil }
    pcmHistory.discard(from: frame)
    enqueued = frame
    segments.removeAll { $0.start >= frame }
    if let last = segments.last, last.end > frame { segments[segments.count - 1].end = frame }
    // From about where the limiter and the equalizer were there: what the limiter had looked
    // ahead into is gone. The equalizer keeps its curve, which may have changed since.
    marks.removeAll { $0.frame > frame }
    limiter.reset(gain: marks.last?.limiterGain ?? 1)
    if let mark = marks.last {
      let curve = equalizer.target
      equalizer = mark.equalizer
      equalizer.set(curve)
      // The fade's ramp goes on from where it was there, towards the level set now.
      heardFade = mark.fade
    } else {
      equalizer.reset()
    }
    // From before a crossfade, it is begun again when its time comes.
    let replanningFade = crossfade.map { $0.from === current && frame <= $0.start } ?? false
    if replanningFade { crossfade = nil }
    let nextFrame = position.flatMap { $0.slot === next && !replanningFade ? $0.frame : nil }
    next?.nextFrame = 0
    if let position, position.slot === current {
      rewind(position.slot, to: position.frame)
    } else if let next, let nextFrame {
      rewind(next, to: nextFrame)
    } else if position == nil, let current {
      rewind(current, to: anchor)
    }
    if let mix = position?.mix, mix.slot === current || mix.slot === crossfade?.from {
      rewind(mix.slot, to: mix.frame)
    }
  }

  private func rewind(_ slot: Slot, to frame: Int64) {
    slot.nextFrame = frame
    if !slot.pipeline.holds(frame) {
      let history = slot.pipeline.compressedFormat == nil ? "PCM history" : "packet history"
      log("\(slot.entryId) frame \(frame) outside \(history), seeking the decoder")
      slot.pipeline.seek(to: frame)
    }
  }

  /// What plays at timeline `frame`: whose frame, and in a crossfade, the outgoing entry's too.
  private func itemFrame(at frame: Int64) -> (slot: Slot, frame: Int64, mix: (slot: Slot, frame: Int64)?)? {
    for segment in segments where frame >= segment.start && frame < segment.end {
      guard let slot = segment.slot else { return nil }
      let offset = frame - segment.start
      return (slot, segment.itemStart + offset, segment.mix.map { ($0, segment.mixStart + offset) })
    }
    guard let current else { return nil }
    if frame < enqueued {
      // An unusually late system flush can reach before the history. Use the current
      // item's timeline mapping to locate the decoder seek.
      guard let first = segments.first(where: { $0.slot === current }) else { return nil }
      return (current, max(anchor, first.itemStart - (first.start - frame)), nil)
    }
    // Past everything queued: where what is being queued would go on.
    if let fade = crossfade, !fade.isQueued { return (fade.to, fade.to.nextFrame, (fade.from, fade.from.nextFrame)) }
    if let next, next.nextFrame > 0 { return (next, next.nextFrame, nil) }
    return (current, current.nextFrame, nil)
  }

  /// Returns whether the queued lead was reset and must be filled before the clock runs.
  @discardableResult
  private func updateRoute(_ route: OutputRoute) -> Bool {
    let airPlay = route.airPlay
    let sampleRate = route.sampleRate
    let latency = route.latency.isFinite ? min(5, max(0, route.latency)) : 0
    if abs(latency - self.latency) >= 0.001 {
      // Only more is queued for it: what is queued already stays.
      log("route latency \(Int(latency * 1000)) ms")
      self.latency = latency
    }
    let leavingAirPlay = self.airPlay && !airPlay
    if self.airPlay != airPlay {
      self.airPlay = airPlay
      setState(state, always: true)
      startDeadline = nil
      log("lead \(airPlay ? config.airPlayLead : config.lead) s (\(airPlay ? "AirPlay" : "local"))")
    }
    if sampleRate > 0, sampleRate != output.sampleRate {
      changeRate(to: sampleRate)
      return true
    }
    if leavingAirPlay, enqueued > Int64(output.currentFrame()) {
      flushAndRender(from: Int64(output.currentFrame()))
      return true
    }
    return false
  }

  /// A new output rate: everything is rendered again at it, from where it is.
  private func changeRate(to rate: Double) {
    guard rate > 0, rate != output.sampleRate else { return }
    log("output rate \(Int(output.sampleRate)) → \(Int(rate)) Hz")
    let seconds = makeStatus().positionMs / 1000
    let wasLoading = state == .loading
    // Rendered again from the loaded entry's position, which a crossfade into it would cut.
    dropCrossfade()
    output.setRate(0, at: Int64(output.currentFrame()))
    flushOutput()
    output.sampleRate = rate
    output.setRate(0, at: 0)
    enqueued = 0
    timelineStart = 0
    segments.removeAll()
    pcmHistory.reset()
    spectrum?.reset()
    if outgoing != nil && current == nil && !holding { session?.deactivate() }
    outgoing = nil
    limiter = Limiter(sampleRate: rate)
    let curve = equalizer.target
    equalizer = Equalizer(sampleRate: rate)
    equalizer.set(curve)
    marks.removeAll()
    guard let current else { return }
    let frame = Int64((seconds * rate).rounded())
    anchor = frame
    current.nextFrame = frame
    current.fadeStart = frame
    current.fadeLength = Int(frames(seconds: config.fadeIn))
    current.pipeline.seek(to: frame, rate: rate)
    next?.nextFrame = 0
    next?.pipeline.seek(to: 0, rate: rate)
    if !wasLoading && state != .ended && state != .error { seeking = true }
  }

  private func outputEvent(_ event: OutputEvent) {
    defer { publish() }
    switch event {
    case .flushedAutomatically(let frame):
      log("output flushed itself at frame \(frame)")
      recoverOutput(from: frame)
    case .configurationChanged:
      log("output configuration changed")
      if let route = session?.route, updateRoute(route) {
        tick()
      } else {
        recoverOutput(from: Int64(output.currentFrame()))
      }
    }
  }

  // MARK: - Status

  private func makeStatus() -> EngineStatus {
    statusSource().status()
  }

  /// What the status is made of now. On the queue.
  private func statusSource() -> StatusSource {
    var frame: Int64?
    var spans: [StatusSource.Span] = []
    if let current {
      if state == .ended {
        frame = current.pipeline.decoded.end
      } else if seeking || state == .loading {
        frame = anchor
      } else {
        // Its own frames, alone or in a crossfade, coming in or fading out.
        for segment in segments where segment.slot === current || segment.mix === current {
          spans.append(StatusSource.Span(start: segment.start, end: segment.end, itemStart: segment.slot === current ? segment.itemStart : segment.mixStart))
        }
        if spans.isEmpty { frame = anchor }
      }
    } else {
      frame = 0
    }
    return StatusSource(entryId: current?.entryId, state: state, playing: wantsPlay, airPlay: airPlay, rate: effectiveRate, sampleRate: output.sampleRate,
                        frame: frame, spans: spans, clock: output.clock)
  }

  /// Hands `status()` what the queue has made of its last step. On the queue, at the end of each
  /// step and before emitting an event so listeners reading `status()` never see stale state.
  private func publish(_ source: StatusSource? = nil, finishingReplacement: Bool = false, finishingOrdered counted: Int? = nil) {
    let source = source ?? statusSource()
    reading.lock()
    published = source
    if finishingReplacement {
      replacements -= 1
      if replacements == 0 { pendingEntry = nil }
    }
    if counted == epoch { ordered -= 1 }
    reading.unlock()
  }

  /// Under `reading`, show the newest replacement until the queue catches up.
  private var shownSource: StatusSource { pendingEntry ?? published }

  private func setState(_ state: EngineState, always: Bool = false) {
    guard state != self.state || always else { return }
    self.state = state
    emitStatus()
  }

  private func emitStatus(finishingReplacement: Bool = false) {
    let source = statusSource()
    publish(source, finishingReplacement: finishingReplacement)
    listener?(.status(source.status()))
  }

  // MARK: - Helpers

  private func makeSlot(_ item: EngineItem) -> Slot {
    let onDecoded: ((Pipeline) -> Void)? = config.manualTicks ? nil : { [weak self] decoded in
      self?.queue.async { [weak self, weak decoded] in
        guard let self, let decoded, self.current?.pipeline === decoded,
              self.state == .loading || self.seeking || self.buffering else { return }
        self.tick()
      }
    }
    return Slot(pipeline: Pipeline(item: item, factory: factory, engineRate: output.sampleRate, log: { [weak self] message in
      self?.log(message)
    }, onDecoded: onDecoded), gain: item.gain)
  }

  private func resetActivationRetry() {
    activationDeadline = nil
    nextActivationAttempt = nil
  }

  private func frames(ms: Double) -> Int64 { Int64((ms / 1000 * output.sampleRate).rounded()) }
  /// `seconds` of the timeline at the playback rate, and the route's latency on top.
  private func withLatency(_ seconds: Double) -> Int64 { frames(seconds: (seconds + latency) * effectiveRate) }
  private func frames(seconds: Double) -> Int64 { Int64((seconds * output.sampleRate).rounded()) }
  private func ms(_ frames: Int64) -> Double { Double(frames) / output.sampleRate * 1000 }

  private func emit(_ event: EngineEvent) {
    publish()
    listener?(event)
  }
  private func log(_ message: String) { listener?(.log(message)) }

  private var shouldTick: Bool {
    if !wantsPlay && outgoing == nil && !holding && output.rate == 0 && editFlush == nil && replayFrame == nil && !seeking &&
       (state == .idle || state == .paused || state == .ended || state == .error) {
      return false
    }
    return true
  }

  private func updateTimer() {
    if shouldTick {
      resumeTicking()
    } else {
      stopTicking()
    }
  }

  private func resumeTicking() {
    guard timer == nil, !config.manualTicks else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + config.tick, repeating: config.tick, leeway: .milliseconds(2))
    timer.setEventHandler { [weak self] in self?.tick() }
    timer.resume()
    self.timer = timer
  }

  private func stopTicking() {
    guard let timer else { return }
    timer.cancel()
    self.timer = nil
    lastTick = nil
    spectrum?.setClock(frame: output.currentFrame(), rate: 0, sampleRate: output.sampleRate, at: now())
  }
}
