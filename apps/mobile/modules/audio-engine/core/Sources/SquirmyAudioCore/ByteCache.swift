import Foundation

/// The head of an HTTP response, as the cache needs it.
struct ByteResponse {
  let status: Int
  /// Where the body starts in the stream: 0, or a range's start.
  let start: Int64
  /// The whole stream's length, from `Content-Length` or `Content-Range`.
  let total: Int64?
  let acceptsRanges: Bool
  let contentType: String?
  /// `X-Squirmy-Start-Frame`, for a stream asked for from a time.
  var startFrame: Int64? = nil
}

protocol ByteLoadTask: AnyObject {
  func cancel()
}

/// Receives one request's response, then its body in order, then the end. Calls may come
/// from any thread, but never two at once for one request, and never from inside `load`.
/// `response` returns false to cancel the request.
struct ByteLoadHandler {
  let response: (ByteResponse) -> Bool
  let data: (Data) -> Void
  let complete: (Error?) -> Void
}

/// Fetches bytes of a URL: from `offset` to the end of the stream, or to `end` (exclusive).
/// `URLSessionByteLoader` in the app; tests pass one that serves a fixture.
protocol ByteLoader: AnyObject {
  func load(_ url: URL, from offset: Int64, to end: Int64?, handler: ByteLoadHandler) -> ByteLoadTask
}

/**
 * One stream's bytes in one sparse file, written where they belong, with a map of what has
 * arrived. A sequential download fills it from the start. A read of bytes that are neither
 * there nor about to arrive (the index at the end of an MP4, a trailing tag, the last Ogg
 * page, a seek) fetches that part with a Range request of its own, and waits for it. What
 * plays is what is cached: nothing is fetched twice.
 *
 * Several readers can share one cache (`StreamStore` hands each a `CacheReader`): cancelling
 * a reader wakes only its own reads, and `cancel` stops the download for all of them.
 */
final class ByteCache: ByteSource {
  /// Ranges are fetched to the end of a block of this many bytes, at least `holeMinimum` at a time.
  static let block: Int64 = 64 * 1024
  static let holeMinimum: Int64 = 256 * 1024
  /// Waits between retries of a failed Range request, in seconds.
  static let holeRetryDelays: [Double] = [0.5, 1, 2]
  /// A read this close ahead of the sequential download waits for it instead of asking.
  private let nearWindow: Int64
  /// Waits between attempts to resume a download that failed, in seconds. A network that
  /// comes back within about a minute resumes where it stopped.
  private let retryDelays: [Double]

  private struct Hole {
    let id: Int
    var range: Range<Int64>
    var task: ByteLoadTask
    var attempts: Int
  }

  private let url: URL
  private let loader: ByteLoader
  /// Where the bytes are. Once the stream is whole the file may be moved: reads go on
  /// through the open descriptor.
  let file: URL
  private let descriptor: Int32
  private let writer: (Int32, UnsafeRawPointer, Int, off_t) -> Int
  private let holeRetryDelays: [Double]
  private let onFinish: (Result<Int64, EngineError>) -> Void
  private let condition = NSCondition()
  private let log: (String) -> Void
  private let retryQueue = DispatchQueue(label: "squirmy.audio.cache.retry")

  private var have = RangeSet()
  private var response: ByteResponse?
  private var total: Int64?
  private var acceptsRanges = false
  private var frontier: Int64 = 0
  private var complete = false
  private var finished = false
  private var failure: Error?
  private var cancelled = false
  private var sequential: ByteLoadTask?
  private var sequentialSerial = 0
  private var retries = 0
  private var holes: [Hole] = []
  private var holeSerial = 0
  /// Ranges whose bounded Range retries were exhausted while the sequential download is still
  /// running or retrying to deliver them.
  private var failedHoles = RangeSet()

  /// Starts downloading `url` into `file`, which is replaced. `onFinish` is called once, from
  /// the network's queue, when the download has the whole stream (with its length) or has
  /// failed for good; never after `cancel`.
  init(url: URL, loader: ByteLoader, file: URL, nearWindow: Int64 = 256 * 1024,
       retryDelays: [Double] = [0.5, 1, 2, 4, 8, 8, 8, 8, 8, 8],
       writer: @escaping (Int32, UnsafeRawPointer, Int, off_t) -> Int = { pwrite($0, $1, $2, $3) },
       log: @escaping (String) -> Void = { _ in },
       holeRetryDelays: [Double] = ByteCache.holeRetryDelays,
       onFinish: @escaping (Result<Int64, EngineError>) -> Void = { _ in }) throws {
    self.url = url
    self.nearWindow = nearWindow
    self.retryDelays = retryDelays
    self.loader = loader
    self.file = file
    self.writer = writer
    self.log = log
    self.holeRetryDelays = holeRetryDelays
    self.onFinish = onFinish
    try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    descriptor = open(file.path, O_RDWR | O_CREAT | O_TRUNC, 0o644)
    guard descriptor >= 0 else { throw EngineError(message: "Couldn’t create the stream’s cache file (errno \(errno))") }
    condition.lock()
    startSequential(from: 0)
    condition.unlock()
  }

  deinit {
    close(descriptor)
  }

  var isComplete: Bool {
    condition.lock()
    defer { condition.unlock() }
    return complete
  }

  /// The bytes that have arrived, for tests and logs.
  var received: [Range<Int64>] {
    condition.lock()
    defer { condition.unlock() }
    return have.ranges
  }

  /// The download failed for good: reads of what has not arrived will fail.
  var hasFailed: Bool {
    condition.lock()
    defer { condition.unlock() }
    return failure != nil && sequential == nil
  }

  func info() throws -> SourceInfo { try info(for: nil) }
  func length() throws -> Int64 { try length(for: nil) }
  func read(at offset: Int64, count: Int, into buffer: UnsafeMutableRawPointer) throws -> Int {
    try read(at: offset, count: count, into: buffer, for: nil)
  }

  func info(for reader: CacheReader?) throws -> SourceInfo {
    condition.lock()
    defer { condition.unlock() }
    while response == nil {
      try checkUsable(reader)
      condition.wait()
    }
    return SourceInfo(length: total, contentType: response?.contentType, startFrame: response?.startFrame)
  }

  func available(from offset: Int64) -> Int64 {
    condition.lock()
    defer { condition.unlock() }
    return have.end(of: offset) ?? offset
  }

  func length(for reader: CacheReader?) throws -> Int64 {
    condition.lock()
    defer { condition.unlock() }
    while total == nil {
      try checkUsable(reader)
      condition.wait()
    }
    return total!
  }

  func read(at offset: Int64, count: Int, into buffer: UnsafeMutableRawPointer, for reader: CacheReader?) throws -> Int {
    condition.lock()
    defer { condition.unlock() }
    while true {
      if cancelled || reader?.cancelled == true { throw EngineError.cancelled }
      let end: Int64
      if let total {
        if offset >= total { return 0 }
        end = min(total, offset + Int64(count))
      } else {
        end = offset + Int64(count)
      }
      let wanted = offset..<end
      if have.contains(wanted) {
        return try readFile(wanted, into: buffer)
      }
      // Once the stream has completed, whatever is still missing will never arrive.
      if complete {
        let available = have.end(of: offset).map { min($0, end) } ?? offset
        return available > offset ? try readFile(offset..<available, into: buffer) : 0
      }
      if let failure, sequential == nil, holes.isEmpty { throw failure }
      requestHole(wanted)
      condition.wait()
    }
  }

  func cancel() {
    condition.lock()
    cancelled = true
    finished = true
    let tasks = [sequential].compactMap { $0 } + holes.map(\.task)
    sequential = nil
    holes.removeAll()
    condition.broadcast()
    condition.unlock()
    tasks.forEach { $0.cancel() }
  }

  /// Cancels and deletes the file.
  func discard() {
    cancel()
    try? FileManager.default.removeItem(at: file)
  }

  /// Wakes `reader`'s waiting reads with `EngineError.cancelled`, as its later reads fail too.
  /// The download goes on for the others.
  func cancel(reader: CacheReader) {
    condition.lock()
    reader.cancelled = true
    condition.broadcast()
    condition.unlock()
  }

  // MARK: - Private, with `condition` locked

  private func checkUsable(_ reader: CacheReader?) throws {
    if cancelled || reader?.cancelled == true { throw EngineError.cancelled }
    if let failure, sequential == nil { throw failure }
  }

  private func readFile(_ range: Range<Int64>, into buffer: UnsafeMutableRawPointer) throws -> Int {
    let count = Int(range.count)
    var done = 0
    while done < count {
      let n = pread(descriptor, buffer + done, count - done, off_t(range.lowerBound) + off_t(done))
      if n > 0 {
        done += n
      } else if n < 0 && errno == EINTR {
        continue
      } else {
        throw EngineError(message: "Couldn’t read the stream’s cache file (errno \(errno))")
      }
    }
    return done
  }

  private func write(_ data: Data, at offset: Int64) -> (written: Int, error: EngineError?) {
    guard !data.isEmpty else { return (0, nil) }
    let result: (written: Int, error: EngineError?) = data.withUnsafeBytes { raw in
      guard let base = raw.baseAddress else { return (0, nil) }
      var done = 0
      while done < raw.count {
        let n = writer(descriptor, base + done, raw.count - done, off_t(offset) + off_t(done))
        if n > 0 {
          done += n
        } else if n < 0 {
          let err = errno
          if err == EINTR { continue }
          return (done, EngineError(message: "Couldn’t write the stream’s cache file (errno \(err))"))
        } else {
          return (done, EngineError(message: "Couldn’t write the stream’s cache file (wrote 0 bytes)"))
        }
      }
      return (done, nil)
    }
    if result.written > 0 {
      have.insert(offset..<offset + Int64(result.written))
    }
    return result
  }

  private func failUnlocked(_ error: EngineError) -> (error: EngineError, tasks: [ByteLoadTask], notify: Bool) {
    if failure == nil { failure = error }
    let tasks = [sequential].compactMap { $0 } + holes.map(\.task)
    sequential = nil
    sequentialSerial += 1
    holes.removeAll()
    let notify = !finished && !cancelled
    finished = true
    log("cache write failed: \(error.message)")
    return (error, tasks, notify)
  }

  private static func isRetryableStatus(_ status: Int) -> Bool {
    status >= 500 || status == 408 || status == 429
  }

  private func startSequential(from offset: Int64) {
    sequentialSerial += 1
    let serial = sequentialSerial
    var position = offset
    var retryableError: EngineError?
    sequential = loader.load(url, from: offset, to: nil, handler: ByteLoadHandler(
      response: { [weak self] head in
        guard let self else { return false }
        self.condition.lock()
        defer { self.condition.unlock() }
        guard serial == self.sequentialSerial, !self.cancelled else { return false }
        if head.status >= 400 {
          let error = EngineError.http(head.status)
          if Self.isRetryableStatus(head.status) {
            retryableError = error
          } else {
            // An answer, not a network failure: asking again would get the same one.
            self.failure = error
          }
          self.condition.broadcast()
          return false
        }
        self.response = head
        if let total = head.total { self.total = total }
        self.acceptsRanges = head.acceptsRanges || head.status == 206
        // A server that ignored the Range of a resumed download starts again at 0.
        position = head.status == 206 ? head.start : 0
        self.condition.broadcast()
        return true
      },
      data: { [weak self] data in
        guard let self else { return }
        var failed: (error: EngineError, tasks: [ByteLoadTask], notify: Bool)?
        self.condition.lock()
        if serial == self.sequentialSerial, !self.cancelled {
          let result = self.write(data, at: position)
          position += Int64(result.written)
          if let error = result.error {
            failed = self.failUnlocked(error)
          } else if position > self.frontier {
            // A restart from zero can replay the same prefix on every attempt.
            self.frontier = position
            self.retries = 0
          }
          self.condition.broadcast()
        }
        self.condition.unlock()
        if let failed {
          failed.tasks.forEach { $0.cancel() }
          if failed.notify { self.onFinish(.failure(failed.error)) }
        }
      },
      complete: { [weak self] error in
        guard let self else { return }
        var outcome: Result<Int64, EngineError>?
        var extraTasks: [ByteLoadTask] = []
        self.condition.lock()
        if serial == self.sequentialSerial, !self.cancelled {
          self.sequential = nil
          if let failure = self.failure {
            // Refused by the server.
            outcome = .failure(EngineError.wrapping(failure))
          } else if let retryableError {
            self.sequentialFailed(retryableError)
            if let failure = self.failure { outcome = .failure(EngineError.wrapping(failure)) }
          } else if let error {
            self.sequentialFailed(EngineError.wrapping(error))
            if let failure = self.failure { outcome = .failure(EngineError.wrapping(failure)) }
          } else if self.total.map({ $0 > 0 && !self.have.contains(0..<$0) })
              ?? (position < self.frontier || !self.have.contains(0..<position)) {
            // Even without Content-Length, a retry must reach the end of the prefix we already read.
            self.sequentialFailed(EngineError(message: "The stream ended early"))
            if let failure = self.failure { outcome = .failure(EngineError.wrapping(failure)) }
          } else {
            self.complete = true
            if self.total == nil { self.total = position }
            self.log("downloaded \(position) bytes")
            outcome = .success(self.total!)
          }
          if outcome != nil {
            extraTasks = self.holes.map(\.task)
            self.holes.removeAll()
            if self.finished { outcome = nil } else { self.finished = true }
          }
          self.condition.broadcast()
        }
        self.condition.unlock()
        extraTasks.forEach { $0.cancel() }
        // Outside the lock: whoever hears it may read the cache's state.
        if let outcome { self.onFinish(outcome) }
      }))
  }

  private func sequentialFailed(_ error: EngineError) {
    guard retries < retryDelays.count else {
      failure = error
      log("download failed for good: \(error.message)")
      return
    }
    let delay = retryDelays[retries]
    retries += 1
    log("download stopped at \(frontier) bytes (\(error.message)); resuming in \(delay) s")
    let resumeAt = acceptsRanges ? frontier : 0
    // Readers keep waiting while a retry is due; `sequential` stands for it meanwhile.
    let pending = PendingTask()
    sequential = pending
    retryQueue.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self else { return }
      self.condition.lock()
      defer { self.condition.unlock() }
      guard !self.cancelled, self.sequential === pending else { return }
      self.startSequential(from: resumeAt)
    }
  }

  private func requestHole(_ wanted: Range<Int64>) {
    guard acceptsRanges, let total, !complete, !cancelled, failure == nil else { return }
    // From the first byte missing: the start of what was asked may be here already.
    let start = have.end(of: wanted.lowerBound) ?? wanted.lowerBound
    guard start < wanted.upperBound, start < total else { return }
    // Close ahead of the download, waiting is quicker than asking.
    if start >= frontier && start < frontier + nearWindow && sequential != nil { return }
    if holes.contains(where: { $0.range.contains(start) }) { return }
    if failedHoles.end(of: start) != nil { return }
    var end = min(total, max((wanted.upperBound + Self.block - 1) / Self.block * Self.block, start + Self.holeMinimum))
    if let nextHole = holes.map(\.range.lowerBound).filter({ $0 > start }).min() {
      end = min(end, nextHole)
    }
    if let nextFailed = failedHoles.ranges.first(where: { $0.lowerBound > start }) {
      end = min(end, nextFailed.lowerBound)
    }
    guard end > start else { return }
    holeSerial += 1
    let id = holeSerial
    holes.append(Hole(id: id, range: start..<end, task: PendingTask(), attempts: 0))
    launchHole(id: id, range: start..<end, attempts: 0)
  }

  private func launchHole(id: Int, range: Range<Int64>, attempts: Int) {
    var position = range.lowerBound
    var ignoredRange = false
    var retryableError: EngineError?
    var nonRetryableError: EngineError?
    log("fetching bytes \(range.lowerBound)-\(range.upperBound - 1)")
    let task = loader.load(url, from: range.lowerBound, to: range.upperBound, handler: ByteLoadHandler(
      response: { [weak self] head in
        guard let self else { return false }
        self.condition.lock()
        defer { self.condition.unlock() }
        guard !self.cancelled, !self.complete, self.failure == nil,
              self.holes.contains(where: { $0.id == id })
        else { return false }
        if head.status >= 400 {
          let error = EngineError.http(head.status)
          if Self.isRetryableStatus(head.status) {
            retryableError = error
          } else {
            nonRetryableError = error
          }
          return false
        }
        if head.status != 206 || head.start != range.lowerBound {
          // The server would send the whole stream instead: only the download can bring it.
          ignoredRange = true
          self.acceptsRanges = false
          return false
        }
        return true
      },
      data: { [weak self] data in
        guard let self else { return }
        var failed: (error: EngineError, tasks: [ByteLoadTask], notify: Bool)?
        self.condition.lock()
        if !ignoredRange, retryableError == nil, nonRetryableError == nil,
           !self.cancelled, !self.complete, self.failure == nil,
           self.holes.contains(where: { $0.id == id }) {
          let result = self.write(data, at: position)
          position += Int64(result.written)
          if let error = result.error {
            failed = self.failUnlocked(error)
          }
          self.condition.broadcast()
        }
        self.condition.unlock()
        if let failed {
          failed.tasks.forEach { $0.cancel() }
          if failed.notify { self.onFinish(.failure(failed.error)) }
        }
      },
      complete: { [weak self] error in
        guard let self else { return }
        self.condition.lock()
        defer { self.condition.unlock() }
        guard let index = self.holes.firstIndex(where: { $0.id == id }) else { return }
        if ignoredRange || self.cancelled || self.complete || self.failure != nil {
          self.holes.remove(at: index)
          self.condition.broadcast()
          return
        }
        let nextStart = self.have.end(of: position) ?? position
        let incomplete = retryableError != nil || nonRetryableError != nil || error != nil || nextStart < range.upperBound
        guard incomplete, nextStart < range.upperBound else {
          self.holes.remove(at: index)
          self.condition.broadcast()
          return
        }
        let remaining = nextStart..<range.upperBound
        let holeError = nonRetryableError ?? retryableError ?? error.map(EngineError.wrapping)
          ?? EngineError(message: "The server sent less than asked for")
        if nextStart >= self.frontier && nextStart < self.frontier + self.nearWindow && self.sequential != nil {
          self.holes.remove(at: index)
          self.condition.broadcast()
          return
        }
        if nonRetryableError == nil, attempts < self.holeRetryDelays.count {
          self.scheduleHoleRetry(at: index, id: id, range: remaining, attempts: attempts + 1, error: holeError)
        } else {
          self.holes.remove(at: index)
          if self.sequential == nil {
            if self.failure == nil { self.failure = holeError }
          } else {
            self.failedHoles.insert(remaining)
            self.log("range \(remaining.lowerBound)-\(remaining.upperBound - 1) failed (\(holeError.message)); waiting for sequential download")
          }
        }
        self.condition.broadcast()
      }))
    if let index = holes.firstIndex(where: { $0.id == id }) {
      holes[index].range = range
      holes[index].task = task
      holes[index].attempts = attempts
    }
  }

  private func scheduleHoleRetry(at index: Int, id: Int, range: Range<Int64>, attempts: Int, error: EngineError) {
    let delay = holeRetryDelays[attempts - 1]
    log("range \(range.lowerBound)-\(range.upperBound - 1) stopped (\(error.message)); retrying in \(delay) s")
    let pending = PendingTask()
    holes[index].range = range
    holes[index].task = pending
    holes[index].attempts = attempts
    let work = { [weak self] in
      guard let self else { return }
      self.condition.lock()
      defer { self.condition.unlock() }
      guard let currentIndex = self.holes.firstIndex(where: { $0.id == id && $0.task === pending }) else { return }
      guard !self.cancelled, !self.complete, self.failure == nil, self.acceptsRanges else {
        self.holes.remove(at: currentIndex)
        self.condition.broadcast()
        return
      }
      let start = self.have.end(of: range.lowerBound) ?? range.lowerBound
      guard start < range.upperBound else {
        self.holes.remove(at: currentIndex)
        self.condition.broadcast()
        return
      }
      if start >= self.frontier && start < self.frontier + self.nearWindow && self.sequential != nil {
        self.holes.remove(at: currentIndex)
        self.condition.broadcast()
        return
      }
      self.launchHole(id: id, range: start..<range.upperBound, attempts: attempts)
    }
    if delay > 0 {
      retryQueue.asyncAfter(deadline: .now() + delay, execute: work)
    } else {
      retryQueue.async(execute: work)
    }
  }
}

/// Stands for a download that is due to start again.
private final class PendingTask: ByteLoadTask {
  func cancel() {}
}

/// One reader of a shared `ByteCache`. Cancelling it wakes and fails only its own reads.
final class CacheReader: ByteSource {
  let cache: ByteCache
  /// Guarded by the cache's lock.
  fileprivate(set) var cancelled = false
  /// What the reader belongs to, for `StreamStore`.
  let owner: AnyObject?

  init(cache: ByteCache, owner: AnyObject? = nil) {
    self.cache = cache
    self.owner = owner
  }

  func info() throws -> SourceInfo { try cache.info(for: self) }
  func length() throws -> Int64 { try cache.length(for: self) }
  func read(at offset: Int64, count: Int, into buffer: UnsafeMutableRawPointer) throws -> Int {
    try cache.read(at: offset, count: count, into: buffer, for: self)
  }
  func cancel() { cache.cancel(reader: self) }
  var isComplete: Bool { cache.isComplete }
  func available(from offset: Int64) -> Int64 { cache.available(from: offset) }
}

/**
 * `ByteLoader` on one `URLSession`. Signed stream URLs need no headers. Responses come on
 * the session's own serial queue.
 */
final class URLSessionByteLoader: NSObject, ByteLoader, URLSessionDataDelegate {
  private lazy var session: URLSession = {
    let configuration = URLSessionConfiguration.default
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    configuration.timeoutIntervalForRequest = 30
    configuration.httpMaximumConnectionsPerHost = 6
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    queue.name = "squirmy.audio.network"
    return URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
  }()

  private let lock = NSLock()
  private var handlers: [Int: ByteLoadHandler] = [:]

  func load(_ url: URL, from offset: Int64, to end: Int64?, handler: ByteLoadHandler) -> ByteLoadTask {
    var request = URLRequest(url: url)
    if offset > 0 || end != nil {
      request.setValue("bytes=\(offset)-\(end.map { String($0 - 1) } ?? "")", forHTTPHeaderField: "Range")
    }
    let task = session.dataTask(with: request)
    lock.lock()
    handlers[task.taskIdentifier] = handler
    lock.unlock()
    task.resume()
    return URLSessionLoadTask(task: task)
  }

  private func handler(_ task: URLSessionTask) -> ByteLoadHandler? {
    lock.lock()
    defer { lock.unlock() }
    return handlers[task.taskIdentifier]
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    let http = response as? HTTPURLResponse
    let status = http?.statusCode ?? 200
    var start: Int64 = 0
    var total: Int64? = response.expectedContentLength > 0 ? response.expectedContentLength : nil
    if status == 206, let range = http?.value(forHTTPHeaderField: "Content-Range") {
      // "bytes 100-199/1234"
      let parts = range.replacingOccurrences(of: "bytes ", with: "").split(separator: "/")
      start = Int64(parts.first?.split(separator: "-").first ?? "") ?? 0
      total = parts.count > 1 ? Int64(parts[1]) : nil
    }
    let accepts = http?.value(forHTTPHeaderField: "Accept-Ranges")?.lowercased().contains("bytes") ?? false
    let startFrame = http?.value(forHTTPHeaderField: "X-Squirmy-Start-Frame").flatMap { Int64($0) }
    let head = ByteResponse(status: status, start: start, total: total, acceptsRanges: accepts, contentType: http?.mimeType, startFrame: startFrame)
    let keep = handler(dataTask)?.response(head) ?? false
    completionHandler(keep ? .allow : .cancel)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    handler(dataTask)?.data(data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let handler = handlers.removeValue(forKey: task.taskIdentifier)
    lock.unlock()
    if let error = error as? URLError, error.code == .cancelled {
      handler?.complete(EngineError.cancelled)
    } else {
      handler?.complete(error)
    }
  }
}

private final class URLSessionLoadTask: ByteLoadTask {
  let task: URLSessionTask
  init(task: URLSessionTask) { self.task = task }
  func cancel() { task.cancel() }
}
