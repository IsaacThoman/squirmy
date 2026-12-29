import CoreMedia
import Foundation

/// One queue entry as the engine gets it.
struct EngineItem {
  var entryId: String
  var url: URL
  var startMs: Double
  /// Linear; may exceed 1.
  var gain: Float
  /// For a preload: it continues the loaded item's album in album order, so it is never
  /// crossfaded into.
  var albumRun = false
  var decoder: DecoderKind
  /// For `DecoderKind.stream`; the file reader reads a file's own.
  var gapless: Gapless?
  /// Names the stream in the app's streaming cache: a load, the preload and a prefetch with
  /// the same key read one download, whose file the app keeps once it is whole.
  var cacheKey: String?
  /// Where its music starts and ends, for crossfades (`TransitionPlan`).
  var timing: ItemTiming? = nil
}

/// Where an item's bytes come from: a file on the device, or the network through a cache file.
protocol SourceFactory: AnyObject {
  func source(for item: EngineItem) throws -> ByteSource
  /// Called when the engine is done with an item's source.
  func discard(_ source: ByteSource)
}

/// Original packets and their range in item frames at the engine rate.
struct CompressedChunk {
  let packets: CompressedPackets
  let start: Int64
  let end: Int64
}

/// One contiguous decoded stereo PCM block at `[start, end)`.
private struct PCMBlock {
  let start: Int64
  let samples: [Float]
  var end: Int64 { start + Int64(samples.count / 2) }
}

/// Circular ring buffer of immutable PCM blocks: O(1) append and front-drop without shifting.
private struct PCMBlockRing {
  private var storage: [PCMBlock?] = []
  private var head = 0
  private(set) var count = 0

  var first: PCMBlock? { count > 0 ? storage[head] : nil }

  subscript(index: Int) -> PCMBlock {
    precondition(index >= 0 && index < count)
    return storage[(head + index) & (storage.count - 1)]!
  }

  mutating func append(_ block: PCMBlock) {
    if count == storage.count { grow() }
    storage[(head + count) & (storage.count - 1)] = block
    count += 1
  }

  mutating func removeFirst() {
    guard count > 0 else { return }
    storage[head] = nil
    head = (head + 1) & (storage.count - 1)
    count -= 1
    if count == 0 { head = 0 }
  }

  mutating func removeAll() {
    let mask = storage.count - 1
    for i in 0..<count {
      storage[(head + i) & mask] = nil
    }
    head = 0
    count = 0
  }

  func index(containing frame: Int64) -> Int {
    var low = 0
    var high = count
    while low < high {
      let mid = (low + high) / 2
      if self[mid].end <= frame {
        low = mid + 1
      } else {
        high = mid
      }
    }
    return low
  }

  private mutating func grow() {
    let newCapacity = max(16, storage.count * 2)
    var next = [PCMBlock?](repeating: nil, count: newCapacity)
    let mask = storage.count - 1
    for i in 0..<count {
      next[i] = storage[(head + i) & mask]
    }
    storage = next
    head = 0
  }
}

/**
 * One item's decoding: its bytes and its PCM or compressed packets, read on
 * the item's own serial queue so that a stream that is slow to arrive holds up nothing else
 * (the next item's server may still be encoding while the current one plays).
 *
 * The feed loop reads the decoded frames (`copy`) and says how far ahead it wants them
 * (`want`). Frames are numbered from the item's start at the engine rate; frames too far
 * behind what was read are dropped (`forget`). All of it is safe from any thread.
 */
final class Pipeline {
  let item: EngineItem
  private let factory: SourceFactory
  private let queue: DispatchQueue
  private let lock = NSLock()
  private let log: (String) -> Void
  private let onDecoded: ((Pipeline) -> Void)?
  private let chunkFrames = 4096

  // Owned by `queue`.
  private var source: ByteSource?
  private var decoder: AudioDecoder?
  private var compressedDecoder: CompressedDecoder?
  private var resampler: Resampler?
  private var engineRate: Double
  private var decodedTo: Int64 = 0

  // Shared, under `lock`.
  private var pcmBlocks = PCMBlockRing()
  private var compressedChunks: [CompressedChunk] = []
  private var format: CMAudioFormatDescription?
  private var base: Int64 = 0
  private var end: Int64 = 0
  private var ended = false
  private var failure: EngineError?
  private var wanted: Int64 = 0
  private var notifyOnDecode = false
  private var generation = 0
  /// A later seek replaces the position, but must still apply the route's rate.
  private var pendingRate: Double?
  private var pumping = false
  private var released = false
  private var estimated: Int64?
  private var opened = false
  /// The source, for `release` to cancel from another thread.
  private var cancellable: ByteSource?

  init(item: EngineItem, factory: SourceFactory, engineRate: Double,
       log: @escaping (String) -> Void, onDecoded: ((Pipeline) -> Void)? = nil) {
    self.item = item
    self.factory = factory
    self.engineRate = engineRate
    self.log = log
    self.onDecoded = onDecoded
    queue = DispatchQueue(label: "squirmy.audio.decode.\(item.entryId)", qos: .userInitiated)
  }

  // MARK: - Read by the feed loop

  /// The first frame not yet decoded, and whether that is the item's end.
  var decoded: (end: Int64, ended: Bool) {
    lock.lock()
    defer { lock.unlock() }
    return (end, ended)
  }

  var error: EngineError? {
    lock.lock()
    defer { lock.unlock() }
    // A completely trimmed stream has no first frame for a gapless transition.
    // Use the same recovery as a decode failure, including for a direct load.
    if ended && end == 0 { return EngineError(message: "This track has no audio frames") }
    return failure
  }

  /// The item's length at the engine rate once decoded to the end, else the decoder's estimate.
  var lengthFrames: (frames: Int64?, exact: Bool) {
    lock.lock()
    defer { lock.unlock() }
    return ended ? (end, true) : (estimated, false)
  }

  /// True once the decoder is open (the stream's format is known).
  var isOpen: Bool {
    lock.lock()
    defer { lock.unlock() }
    return opened
  }

  var compressedFormat: CMAudioFormatDescription? {
    lock.lock()
    defer { lock.unlock() }
    return format
  }

  func compressedChunk(at frame: Int64) -> CompressedChunk? {
    lock.lock()
    defer { lock.unlock() }
    return compressedChunks.first { $0.start <= frame && frame < $0.end }
  }

  /// Up to `count` frames from `frame`, if decoded and kept; empty otherwise.
  func copy(from frame: Int64, count: Int) -> [Float] {
    guard count > 0 else { return [] }
    lock.lock()
    guard format == nil, frame >= base, frame < end else {
      lock.unlock()
      return []
    }
    var remaining = min(count, Int(end - frame))
    var cursor = frame
    var index = pcmBlocks.index(containing: frame)
    if index < pcmBlocks.count {
      let block = pcmBlocks[index]
      let offset = Int(cursor - block.start)
      let take = min(remaining, Int(block.end - cursor))
      if take == remaining {
        lock.unlock()
        let lower = offset * 2
        return Array(block.samples[lower..<(lower + take * 2)])
      }
    }
    var slices: [(samples: [Float], lower: Int, upper: Int)] = []
    while remaining > 0, index < pcmBlocks.count {
      let block = pcmBlocks[index]
      let offset = Int(cursor - block.start)
      let take = min(remaining, Int(block.end - cursor))
      let lower = offset * 2
      slices.append((block.samples, lower, lower + take * 2))
      cursor += Int64(take)
      remaining -= take
      index += 1
    }
    lock.unlock()
    var result: [Float] = []
    result.reserveCapacity(slices.reduce(0) { $0 + ($1.upper - $1.lower) })
    for slice in slices {
      result.append(contentsOf: slice.samples[slice.lower..<slice.upper])
    }
    return result
  }

  /// Whether `frame` can be read without a seek: kept, or about to be decoded.
  func holds(_ frame: Int64) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return frame >= base && frame <= end
  }

  /// Decodes up to `frame` (or the end), in the background. When `notify` is true, invokes
  /// `onDecoded` once the next decoded chunk, end-of-stream, or failure arrives.
  func want(_ frame: Int64, notify: Bool = false) {
    lock.lock()
    wanted = frame
    if notify { notifyOnDecode = true }
    let start = !pumping && !released && !ended && failure == nil && end < wanted
    let serial = generation
    if start { pumping = true }
    lock.unlock()
    if start { queue.async { self.pump(serial) } }
  }

  /// Drops decoded frames before `frame`, which will not be read again.
  func forget(before frame: Int64) {
    lock.lock()
    defer { lock.unlock() }
    if format != nil {
      if let last = compressedChunks.lastIndex(where: { $0.end <= frame }) {
        base = compressedChunks[last].end
        compressedChunks.removeFirst(last + 1)
      }
      return
    }
    while let first = pcmBlocks.first, first.end <= frame {
      base = first.end
      pcmBlocks.removeFirst()
    }
  }

  /// Starts decoding again from `frame`, dropping what is kept. Reads see nothing until
  /// frames from there arrive.
  func seek(to frame: Int64, rate: Double? = nil) {
    lock.lock()
    generation += 1
    let serial = generation
    pcmBlocks.removeAll()
    compressedChunks.removeAll()
    base = frame
    end = frame
    ended = false
    wanted = frame
    notifyOnDecode = false
    pumping = true
    if let rate {
      pendingRate = rate
      estimated = nil
    }
    lock.unlock()
    queue.async {
      self.lock.lock()
      // A later seek is queued behind this one and does the work.
      guard serial == self.generation else {
        self.lock.unlock()
        return
      }
      let rate = self.pendingRate
      self.pendingRate = nil
      self.lock.unlock()
      if let rate, rate != self.engineRate {
        self.engineRate = rate
        self.resampler = nil
        self.makeResampler()
      }
      self.decodedTo = frame
      if let compressed = self.compressedDecoder {
        self.seekCompressed(compressed, to: frame, serial: serial)
      }
      if let decoder = self.decoder {
        if rate != nil {
          let estimated = decoder.estimatedFrames.map { Int64((Double($0) * self.engineRate / decoder.sampleRate).rounded()) }
          self.lock.lock()
          if self.pendingRate == nil { self.estimated = estimated }
          self.lock.unlock()
        }
        do {
          try self.seekDecoder(decoder, to: self.sourceFrame(frame, decoder))
          self.resampler?.reset()
        } catch {
          self.fail(EngineError.wrapping(error), serial)
          return
        }
      }
      self.pump(serial)
    }
  }

  /// Stops decoding and lets the source go. Waiting reads wake and fail.
  func release() {
    lock.lock()
    released = true
    generation += 1
    let source = cancellable
    lock.unlock()
    source?.cancel()
    queue.async {
      if let source = self.source { self.factory.discard(source) }
      self.decoder = nil
      self.compressedDecoder = nil
      self.source = nil
    }
  }

  /// For tests: waits until decoding has caught up with what is wanted (or is stuck on bytes).
  func settle() {
    queue.sync {}
  }

  // MARK: - On the queue

  private func sourceFrame(_ frame: Int64, _ decoder: AudioDecoder) -> Int64 {
    Int64((Double(frame) * decoder.sampleRate / engineRate).rounded())
  }

  private func open(_ serial: Int) throws {
    if decoder != nil || compressedDecoder != nil { return }
    let source = try factory.source(for: item)
    self.source = source
    lock.lock()
    let stillWanted = !released
    cancellable = source
    lock.unlock()
    guard stillWanted else { throw EngineError.cancelled }
    let decoder: AudioDecoder
    switch item.decoder {
    case .file:
      let file = try OpenAudioFile(source: source)
      if let compressed = try CompressedDecoder(file: file) {
        compressedDecoder = compressed
        seekCompressed(compressed, to: decodedTo, serial: serial)
        lock.lock()
        format = compressed.format
        opened = true
        lock.unlock()
        log("\(item.entryId) reading compressed audio at \(Int(compressed.sampleRate)) Hz")
        return
      }
      decoder = try FileDecoder(file: file)
    case .stream:
      decoder = try StreamDecoder(source: source, gapless: item.gapless, canRestart: canRestart)
    }
    self.decoder = decoder
    makeResampler()
    let start = decodedTo
    if start > 0 { try seekDecoder(decoder, to: sourceFrame(start, decoder)) }
    lock.lock()
    opened = true
    if pendingRate == nil {
      estimated = decoder.estimatedFrames.map { Int64((Double($0) * engineRate / decoder.sampleRate).rounded()) }
    }
    lock.unlock()
    log("\(item.entryId) decoding at \(Int(decoder.sampleRate)) Hz\(resampler == nil ? "" : ", resampled to \(Int(engineRate)) Hz")")
  }

  private func seekCompressed(_ decoder: CompressedDecoder, to frame: Int64, serial: Int) {
    decoder.seek(to: Int64((Double(frame) * decoder.sampleRate / engineRate).rounded()))
    let length = engineFrame(decoder.lengthFrames, sourceRate: decoder.sampleRate)
    decodedTo = min(frame, length)
    lock.lock()
    if serial == generation {
      base = decodedTo
      end = decodedTo
      ended = decodedTo == length
      estimated = length
    }
    lock.unlock()
  }

  private func engineFrame(_ frame: Int64, sourceRate: Double) -> Int64 {
    Int64((Double(frame) * engineRate / sourceRate).rounded())
  }

  private func readCompressed(_ decoder: CompressedDecoder, serial: Int) throws {
    let packets = try decoder.readPackets(maxPackets: max(1, chunkFrames / Int(decoder.framesPerPacket)))
    let finished = decoder.position == decoder.lengthFrames
    var wake = false
    lock.lock()
    if serial == generation {
      if let packets {
        let endFrame = engineFrame(packets.end, sourceRate: decoder.sampleRate)
        compressedChunks.append(CompressedChunk(packets: packets, start: decodedTo, end: endFrame))
        decodedTo = endFrame
        end = endFrame
      }
      ended = finished
      if notifyOnDecode && (packets != nil || finished) {
        notifyOnDecode = false
        wake = true
      }
    }
    lock.unlock()
    if wake { onDecoded?(self) }
  }

  /// A transcode from the server, which can send it again from a time.
  private var canRestart: Bool { item.decoder == .stream && !item.url.isFileURL }

  /// Seeks the decoder; past what has arrived of a transcode, asks the server for the stream
  /// from that time instead of waiting for it (`start`). That stream is never kept, and the
  /// one it replaces is let go, so a transcode sought through is not cached.
  private func seekDecoder(_ decoder: AudioDecoder, to frame: Int64) throws {
    do {
      try decoder.seek(to: frame)
    } catch is SeekOutsideStream {
      try restart(at: frame, rate: decoder.sampleRate)
    }
  }

  private func restart(at frame: Int64, rate: Double) throws {
    // Milliseconds, to the thousandth: the server rounds them back to exactly this frame. Added
    // to the URL as it is, since `start` is outside the signature and the rest must stay as signed.
    let ms = String(format: "%.3f", Double(frame) / rate * 1000)
    let signed = item.url.absoluteString
    guard let url = URL(string: "\(signed)\(signed.contains("?") ? "&" : "?")start=\(ms)") else { throw EngineError(message: "Couldn’t seek in this stream") }
    var from = item
    from.url = url
    from.cacheKey = nil
    let fresh = try factory.source(for: from)
    let old = source
    source = fresh
    lock.lock()
    let released = self.released
    cancellable = fresh
    lock.unlock()
    if let old { factory.discard(old) }
    guard !released else { throw EngineError.cancelled }
    let decoder = try StreamDecoder(source: fresh, gapless: item.gapless, canRestart: true)
    self.decoder = decoder
    log("\(item.entryId) streaming from \(ms) ms (frame \(decoder.startFrame)), past what had arrived")
    // A stream that begins a frame late (rounding) starts where it begins.
    try decoder.seek(to: max(frame, decoder.startFrame))
  }

  private func makeResampler() {
    guard let decoder else { return }
    resampler = Resampler(from: decoder.sampleRate, to: engineRate)
  }

  private func fail(_ error: EngineError, _ serial: Int) {
    var wake = false
    lock.lock()
    if serial == generation, !released {
      failure = error
      pumping = false
      if notifyOnDecode {
        notifyOnDecode = false
        wake = true
      }
      log("\(item.entryId) failed: \(error.message)")
    }
    lock.unlock()
    if wake { onDecoded?(self) }
  }

  private func pump(_ serial: Int) {
    do {
      try open(serial)
      while true {
        var stop = false
        var notify = false
        lock.lock()
        stop = serial != generation || released || ended || end >= wanted
        if stop, serial == generation {
          pumping = false
          if ended && notifyOnDecode {
            notifyOnDecode = false
            notify = true
          }
        }
        lock.unlock()
        if notify { onDecoded?(self) }
        if stop { return }
        if let compressedDecoder {
          try readCompressed(compressedDecoder, serial: serial)
          continue
        }
        guard let decoder else { return }
        var chunk = try decoder.read(maxFrames: chunkFrames)
        let atEnd = chunk.isEmpty
        if let resampler { chunk = atEnd ? resampler.finish() : resampler.process(chunk) }
        var wake = false
        lock.lock()
        if serial == generation {
          if !chunk.isEmpty {
            pcmBlocks.append(PCMBlock(start: end, samples: chunk))
            end += Int64(chunk.count / 2)
            decodedTo = end
          }
          if atEnd { ended = true }
          if notifyOnDecode && (!chunk.isEmpty || atEnd) {
            notifyOnDecode = false
            wake = true
          }
        }
        lock.unlock()
        if wake { onDecoded?(self) }
      }
    } catch {
      fail(EngineError.wrapping(error), serial)
    }
  }
}
