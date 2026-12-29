import XCTest
@testable import SquirmyAudioCore

/// The stream's bytes in one sparse file: what the decoders read while it downloads.
final class ByteCacheTests: XCTestCase {
  private var directory: URL!

  override func setUp() {
    directory = FileManager.default.temporaryDirectory.appendingPathComponent("squirmy-cache-tests-\(UUID().uuidString)")
  }

  override func tearDown() {
    try? FileManager.default.removeItem(at: directory)
  }

  /// A cache that asks for what it is missing sooner than the app's, since these files are small.
  private func cache(_ loader: FakeLoader, _ name: String) throws -> ByteCache {
    try ByteCache(url: URL(string: "https://music.example/stream/\(name)")!, loader: loader, file: directory.appendingPathComponent(name), nearWindow: 16 * 1024)
  }

  func testAnMP4WithItsIndexAtTheEndPlaysBeforeItHasDownloaded() throws {
    // ffmpeg writes the index (`moov`) after the audio, as many ALAC files have it.
    let url = Fixtures.pair("alac", "m4a").b
    let loader = FakeLoader(data: try Data(contentsOf: url))
    loader.chunk = 8 * 1024
    loader.delay = 0.02
    let bytes = try cache(loader, "b.m4a")
    let decoder = try FileDecoder(source: bytes)
    let first = try decoder.read(maxFrames: 4096)
    XCTAssertEqual(first.count, 8192)
    XCTAssertFalse(bytes.isComplete, "waited for the whole download")
    XCTAssertTrue(loader.requests.contains { $0.from > 0 }, "the end was not fetched with a Range request")
    let rest = try decodeAll(decoder)
    XCTAssertEqual(first + rest, decodeFile(url))
  }

  func testATranscodeWithoutALengthOrRangesStreamsToItsEnd() throws {
    let url = Fixtures.pair("aac_256", "aac").a
    let loader = FakeLoader(data: try Data(contentsOf: url))
    loader.ranges = false
    loader.sendsLength = false
    loader.chunk = 4 * 1024
    let bytes = try cache(loader, "a.aac")
    let decoded = try decodeAll(try StreamDecoder(source: bytes, gapless: nil))
    let direct = decodeFile(url, kind: .stream)
    XCTAssertEqual(decoded.count, direct.count)
    // Apple's AAC decoder rounds differently with how the packets arrive, by a few 1e-9.
    XCTAssertLessThan(maxDifference(decoded[0...], direct[0...]), 1e-7)
    XCTAssertEqual(loader.requests.count, 1)
    XCTAssertTrue(bytes.isComplete)
  }

  func testADownloadThatBreaksResumesWhereItStopped() throws {
    let url = Fixtures.pair("flac", "flac").b
    let data = try Data(contentsOf: url)
    let loader = FakeLoader(data: data)
    loader.failureOffsets = [Int64(data.count / 2)]
    let bytes = try cache(loader, "b.flac")
    let decoded = try decodeAll(try FileDecoder(source: bytes))
    XCTAssertEqual(decoded, decodeFile(url))
    XCTAssertTrue(loader.requests.contains { $0.from >= Int64(data.count / 2) && $0.to == nil }, "did not resume from where it broke")
    XCTAssertEqual(try Data(contentsOf: directory.appendingPathComponent("b.flac")), data)
  }

  private func downloadWithoutRanges(
    size: Int = 2048,
    failingAt offsets: [Int64] = [],
    truncatingAt truncations: [Int64?] = [],
    onFinish: ((Result<Int64, EngineError>) -> Void)? = nil
  ) throws -> (ByteCache, FakeLoader) {
    let loader = FakeLoader(data: syntheticPayload(count: size))
    loader.ranges = false
    loader.sendsLength = false
    loader.chunk = 512
    loader.failureOffsets = offsets
    loader.truncationOffsets = truncations
    let finished = expectation(description: "download finishes")
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/live")!,
      loader: loader,
      file: directory.appendingPathComponent("live"),
      retryDelays: [0, 0],
      onFinish: { result in
        onFinish?(result)
        finished.fulfill()
      }
    )
    wait(for: [finished], timeout: 5)
    return (bytes, loader)
  }

  func testRepeatedPrefixesExhaustRetriesWithoutRanges() throws {
    // Both retries replay cached bytes. A fourth request would succeed.
    let (bytes, loader) = try downloadWithoutRanges(failingAt: [1024, 512, 1024])
    XCTAssertEqual(loader.requests.map(\.from), [0, 0, 0])
    XCTAssertTrue(bytes.hasFailed)
    XCTAssertEqual(bytes.received, [0..<1024])
    var byte: UInt8 = 0
    XCTAssertEqual(try bytes.read(at: 1023, count: 1, into: &byte), 1)
    XCTAssertThrowsError(try bytes.read(at: 1024, count: 1, into: &byte))
  }

  func testExtendingThePrefixRestoresRetriesWithoutRanges() throws {
    // The last retry reaches 1024, earning two more attempts.
    let (bytes, loader) = try downloadWithoutRanges(failingAt: [512, 512, 1024, 1024])
    XCTAssertEqual(loader.requests.map(\.from), [0, 0, 0, 0, 0])
    XCTAssertTrue(bytes.isComplete)
    XCTAssertEqual(try Data(contentsOf: bytes.file), loader.data)
  }

  func testCleanEarlyRetryWithoutRangesRecovers() throws {
    var outcome: Result<Int64, EngineError>?
    let (bytes, loader) = try downloadWithoutRanges(failingAt: [1024], truncatingAt: [nil, 512]) { outcome = $0 }
    XCTAssertEqual(loader.requests.map(\.from), [0, 0, 0])
    XCTAssertTrue(bytes.isComplete)
    XCTAssertFalse(bytes.hasFailed)
    guard case .success(let total) = outcome else { return XCTFail("expected recovery, got \(String(describing: outcome))") }
    XCTAssertEqual(total, 2048)
    XCTAssertEqual(try Data(contentsOf: bytes.file), loader.data)
  }

  func testCleanEarlyRetriesWithoutRangesExhaustAndPreserveCachedBytes() throws {
    var outcome: Result<Int64, EngineError>?
    let (bytes, loader) = try downloadWithoutRanges(failingAt: [1024], truncatingAt: [nil, 512, 0]) { outcome = $0 }
    XCTAssertEqual(loader.requests.map(\.from), [0, 0, 0])
    XCTAssertFalse(bytes.isComplete)
    XCTAssertTrue(bytes.hasFailed)
    XCTAssertEqual(bytes.received, [0..<1024])
    guard case .failure(let error) = outcome else { return XCTFail("expected failure, got \(String(describing: outcome))") }
    XCTAssertEqual(error.message, "The stream ended early")
    var cached = [UInt8](repeating: 0, count: 512)
    let read = try cached.withUnsafeMutableBytes { try bytes.read(at: 512, count: 512, into: $0.baseAddress!) }
    XCTAssertEqual(read, 512)
    XCTAssertEqual(Data(cached), loader.data.subdata(in: 512..<1024))
    var missing: UInt8 = 0
    XCTAssertThrowsError(try bytes.read(at: 1024, count: 1, into: &missing)) { readError in
      XCTAssertEqual((readError as? EngineError)?.message, "The stream ended early")
    }
  }

  func testRetryEndingAtExactFrontierWithoutRangesCompletes() throws {
    var outcome: Result<Int64, EngineError>?
    let (bytes, loader) = try downloadWithoutRanges(size: 1024, failingAt: [1024]) { outcome = $0 }
    XCTAssertEqual(loader.requests.map(\.from), [0, 0])
    XCTAssertTrue(bytes.isComplete)
    XCTAssertFalse(bytes.hasFailed)
    guard case .success(let total) = outcome else { return XCTFail("expected completion, got \(String(describing: outcome))") }
    XCTAssertEqual(total, 1024)
    XCTAssertEqual(try bytes.length(), 1024)
    var eof: UInt8 = 0
    XCTAssertEqual(try bytes.read(at: 1024, count: 1, into: &eof), 0)
  }

  func testATruncatedDownloadResumesInsteadOfDeadlocking() throws {
    let url = Fixtures.pair("flac", "flac").b
    let data = try Data(contentsOf: url)
    let loader = FakeLoader(data: data)
    loader.truncationOffsets = [Int64(data.count / 2)]
    let bytes = try cache(loader, "truncated.flac")
    let decoded = try decodeAll(try FileDecoder(source: bytes))
    XCTAssertEqual(decoded, decodeFile(url))
    XCTAssertTrue(loader.requests.contains { $0.from >= Int64(data.count / 2) && $0.to == nil }, "did not resume after clean truncation")
    XCTAssertTrue(bytes.isComplete)
    XCTAssertEqual(try Data(contentsOf: directory.appendingPathComponent("truncated.flac")), data)
  }

  func testATransientServerErrorRetriesInsteadOfFailingPermanently() throws {
    let url = Fixtures.pair("flac", "flac").b
    let data = try Data(contentsOf: url)
    let loader = FakeLoader(data: data)
    loader.transientStatuses = [503]
    let bytes = try cache(loader, "retry-503.flac")
    let decoded = try decodeAll(try FileDecoder(source: bytes))
    XCTAssertEqual(decoded, decodeFile(url))
    XCTAssertGreaterThanOrEqual(loader.requests.count, 2)
    XCTAssertTrue(bytes.isComplete)
  }

  func testARefusalFailsTheReadWithTheServersStatus() throws {
    let loader = FakeLoader(data: Data(count: 1000))
    loader.status = 404
    let bytes = try cache(loader, "gone")
    XCTAssertThrowsError(try bytes.info()) { error in
      XCTAssertEqual((error as? EngineError)?.message, "The server answered HTTP 404")
    }
  }

  func testCancellingWakesAWaitingRead() throws {
    let loader = FakeLoader(data: Data(count: 1_000_000))
    loader.chunk = 1024
    loader.delay = 0.05
    loader.ranges = false
    let bytes = try cache(loader, "slow")
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.1) { bytes.cancel() }
    var buffer = [UInt8](repeating: 0, count: 16)
    XCTAssertThrowsError(try buffer.withUnsafeMutableBytes { try bytes.read(at: 900_000, count: 16, into: $0.baseAddress!) })
  }

  func testRangesMerge() {
    var set = RangeSet()
    set.insert(0..<10)
    set.insert(20..<30)
    XCTAssertFalse(set.contains(5..<25))
    set.insert(10..<20)
    XCTAssertTrue(set.contains(5..<25))
    XCTAssertEqual(set.ranges, [0..<30])
    XCTAssertEqual(set.end(of: 12), 30)
    XCTAssertNil(set.end(of: 30))
  }

  func testWriteFailureDoesNotMarkBytesCachedOrComplete() throws {
    let payload = Data((0..<4096).map { UInt8($0 & 0xff) })
    let loader = FakeLoader(data: payload)
    loader.chunk = 1024
    let finished = expectation(description: "cache finishes with error")
    var outcomes: [Result<Int64, EngineError>] = []
    let outcomeLock = NSLock()

    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/enospc.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("enospc.flac"),
      nearWindow: 16 * 1024,
      writer: { fd, buf, count, offset in
        if offset >= 1024 {
          errno = ENOSPC
          return -1
        }
        return pwrite(fd, buf, count, offset)
      },
      onFinish: { result in
        outcomeLock.lock()
        outcomes.append(result)
        outcomeLock.unlock()
        finished.fulfill()
      }
    )

    wait(for: [finished], timeout: 5)
    XCTAssertEqual(outcomes.count, 1)
    if case .success = outcomes.first {
      XCTFail("expected failure on write error, got success")
    }
    XCTAssertFalse(bytes.isComplete)
    XCTAssertTrue(bytes.hasFailed)
    XCTAssertEqual(bytes.received, [0..<1024])
    XCTAssertEqual(bytes.available(from: 0), 1024)

    var firstChunk = [UInt8](repeating: 0, count: 1024)
    let readCount = try firstChunk.withUnsafeMutableBytes { try bytes.read(at: 0, count: 1024, into: $0.baseAddress!) }
    XCTAssertEqual(readCount, 1024)
    XCTAssertEqual(Data(firstChunk), payload.prefix(1024))

    var missing = [UInt8](repeating: 0, count: 16)
    XCTAssertThrowsError(try missing.withUnsafeMutableBytes { try bytes.read(at: 1024, count: 16, into: $0.baseAddress!) })
  }

  func testPartialWriteFailureRecordsOnlyWrittenBytes() throws {
    let payload = Data((0..<4096).map { UInt8(($0 * 7) & 0xff) })
    let loader = FakeLoader(data: payload)
    loader.chunk = 1024
    loader.ranges = false
    loader.sendsLength = false
    let finished = expectation(description: "cache finishes with partial write error")
    var outcome: Result<Int64, EngineError>?

    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/partial.aac")!,
      loader: loader,
      file: directory.appendingPathComponent("partial.aac"),
      nearWindow: 16 * 1024,
      writer: { fd, buf, count, offset in
        let limit: off_t = 1500
        if offset >= limit {
          errno = EIO
          return -1
        }
        let allowed = min(count, Int(limit - offset))
        return pwrite(fd, buf, allowed, offset)
      },
      onFinish: { result in
        outcome = result
        finished.fulfill()
      }
    )

    wait(for: [finished], timeout: 5)
    guard case .failure = outcome else { return XCTFail("expected failure, got \(String(describing: outcome))") }
    XCTAssertFalse(bytes.isComplete)
    XCTAssertTrue(bytes.hasFailed)
    XCTAssertEqual(bytes.received, [0..<1500])

    var written = [UInt8](repeating: 0, count: 1500)
    let n = try written.withUnsafeMutableBytes { try bytes.read(at: 0, count: 1500, into: $0.baseAddress!) }
    XCTAssertEqual(n, 1500)
    XCTAssertEqual(Data(written), payload.prefix(1500))

    var tail = [UInt8](repeating: 0, count: 64)
    XCTAssertThrowsError(try tail.withUnsafeMutableBytes { try bytes.read(at: 1500, count: 64, into: $0.baseAddress!) })
  }

  func testWriteReturningZeroFailsWithoutCachingBytes() throws {
    let payload = Data(repeating: 0xAB, count: 2048)
    let loader = FakeLoader(data: payload)
    loader.chunk = 1024
    let finished = expectation(description: "zero-byte write fails")
    var outcome: Result<Int64, EngineError>?

    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/zero.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("zero.flac"),
      nearWindow: 16 * 1024,
      writer: { _, _, _, _ in 0 },
      onFinish: { result in
        outcome = result
        finished.fulfill()
      }
    )

    wait(for: [finished], timeout: 5)
    guard case .failure = outcome else { return XCTFail("expected failure, got \(String(describing: outcome))") }
    XCTAssertFalse(bytes.isComplete)
    XCTAssertTrue(bytes.hasFailed)
    XCTAssertEqual(bytes.received, [])
    var buffer = [UInt8](repeating: 0, count: 16)
    XCTAssertThrowsError(try buffer.withUnsafeMutableBytes { try bytes.read(at: 0, count: 16, into: $0.baseAddress!) })
  }

  func testWriteRetriesOnEINTRAndCompletes() throws {
    let payload = Data((0..<8192).map { UInt8(($0 * 13) & 0xff) })
    let loader = FakeLoader(data: payload)
    loader.chunk = 1024
    let finished = expectation(description: "EINTR write retries and completes")
    var outcome: Result<Int64, EngineError>?
    var calls = 0

    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/eintr.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("eintr.flac"),
      nearWindow: 16 * 1024,
      writer: { fd, buf, count, offset in
        calls += 1
        if calls % 3 == 1 {
          errno = EINTR
          return -1
        }
        // Also exercise partial writes that must loop to completion.
        return pwrite(fd, buf, max(1, count / 2), offset)
      },
      onFinish: { result in
        outcome = result
        finished.fulfill()
      }
    )

    wait(for: [finished], timeout: 5)
    guard case .success(let total) = outcome else { return XCTFail("expected success, got \(String(describing: outcome))") }
    XCTAssertEqual(total, Int64(payload.count))
    XCTAssertTrue(bytes.isComplete)
    XCTAssertFalse(bytes.hasFailed)
    XCTAssertEqual(bytes.received, [0..<Int64(payload.count)])
    XCTAssertEqual(try Data(contentsOf: directory.appendingPathComponent("eintr.flac")), payload)
  }

  func testHoleWriteFailureFailsCacheWithoutCompleting() throws {
    let payload = Data((0..<128 * 1024).map { UInt8($0 & 0xff) })
    let loader = FakeLoader(data: payload)
    loader.chunk = 4096
    loader.delay = 0.02
    let finished = expectation(description: "hole write failure finishes cache")
    var outcome: Result<Int64, EngineError>?

    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/hole-enospc.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("hole-enospc.flac"),
      nearWindow: 16 * 1024,
      writer: { fd, buf, count, offset in
        if offset >= 64 * 1024 {
          errno = ENOSPC
          return -1
        }
        return pwrite(fd, buf, count, offset)
      },
      onFinish: { result in
        outcome = result
        finished.fulfill()
      }
    )

    // Force a Range request past nearWindow at 96 KiB.
    var tail = [UInt8](repeating: 0, count: 64)
    XCTAssertThrowsError(try tail.withUnsafeMutableBytes { try bytes.read(at: 96 * 1024, count: 64, into: $0.baseAddress!) })
    wait(for: [finished], timeout: 5)
    guard case .failure = outcome else { return XCTFail("expected failure, got \(String(describing: outcome))") }
    XCTAssertFalse(bytes.isComplete)
    XCTAssertTrue(bytes.hasFailed)
    XCTAssertFalse(bytes.received.contains { $0.upperBound > 64 * 1024 })
  }

  func testFailedRangeRetriesAreBoundedAndFallBackToSequential() throws {
    let total = 4 * 1024 * 1024
    let payload = syntheticPayload(count: total)
    let loader = ScriptedRangeLoader(data: payload)
    let fourthDone = expectation(description: "fourth Range attempt completes")
    let secondPauseReached = expectation(description: "sequential reaches second pause")
    let gate1 = DispatchSemaphore(value: 0)
    let gate2 = DispatchSemaphore(value: 0)
    loader.sequentialGates = [(64 * 1024, gate1, nil), (128 * 1024, gate2, secondPauseReached)]
    loader.rangeActions = Array(repeating: .fail(URLError(.networkConnectionLost)), count: 16)
    loader.onRangeComplete = { count in
      if count == 4 { fourthDone.fulfill() }
    }

    let finished = expectation(description: "cache finishes")
    var outcome: Result<Int64, EngineError>?
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/bounded-active.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("bounded-active.flac"),
      holeRetryDelays: [0, 0, 0],
      onFinish: { result in
        outcome = result
        finished.fulfill()
      }
    )
    _ = try bytes.info()

    let readDone = expectation(description: "blocked read finishes once sequential catches up")
    var readData: Data?
    var readError: Error?
    DispatchQueue.global().async {
      var buf = [UInt8](repeating: 0, count: 64)
      do {
        let n = try buf.withUnsafeMutableBytes { try bytes.read(at: 3 * 1024 * 1024, count: 64, into: $0.baseAddress!) }
        readData = Data(buf.prefix(n))
      } catch {
        readError = error
      }
      readDone.fulfill()
    }

    wait(for: [fourthDone], timeout: 5)
    // Wake the blocked read with a sequential write to confirm it does not restart the failed Range.
    gate1.signal()
    wait(for: [secondPauseReached], timeout: 5)
    Thread.sleep(forTimeInterval: 0.05)
    XCTAssertEqual(loader.rangeRequests.count, 4)

    gate2.signal()
    wait(for: [readDone, finished], timeout: 5)
    XCTAssertNil(readError)
    XCTAssertEqual(readData, payload.subdata(in: 3 * 1024 * 1024 ..< 3 * 1024 * 1024 + 64))
    XCTAssertTrue(bytes.isComplete)
    guard case .success(let delivered) = outcome else { return XCTFail("expected success, got \(String(describing: outcome))") }
    XCTAssertEqual(delivered, Int64(total))
    XCTAssertEqual(loader.rangeRequests.count, 4)
    XCTAssertEqual(loader.rangeRequests.map(\.from), [Int64](repeating: 3 * 1024 * 1024, count: 4))
    XCTAssertEqual(loader.rangeRequests.map(\.to), [Int64?](repeating: 3 * 1024 * 1024 + 256 * 1024, count: 4))
  }

  func testFailedRangeWhileSequentialIsBackingOffDoesNotSpinAndPreservesResume() throws {
    let total = 4 * 1024 * 1024
    let payload = syntheticPayload(count: total)
    let loader = ScriptedRangeLoader(data: payload)
    loader.sequentialFailures = [.failAt(64 * 1024, URLError(.networkConnectionLost))]
    loader.rangeActions = Array(repeating: .fail(URLError(.networkConnectionLost)), count: 16)

    let finished = expectation(description: "cache finishes")
    var outcome: Result<Int64, EngineError>?
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/bounded-backoff.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("bounded-backoff.flac"),
      holeRetryDelays: [0, 0, 0],
      onFinish: { result in
        outcome = result
        finished.fulfill()
      }
    )
    _ = try bytes.info()

    var buf = [UInt8](repeating: 0, count: 64)
    let n = try buf.withUnsafeMutableBytes { try bytes.read(at: 3 * 1024 * 1024, count: 64, into: $0.baseAddress!) }
    wait(for: [finished], timeout: 5)

    XCTAssertEqual(Data(buf.prefix(n)), payload.subdata(in: 3 * 1024 * 1024 ..< 3 * 1024 * 1024 + 64))
    XCTAssertTrue(bytes.isComplete)
    guard case .success(let delivered) = outcome else { return XCTFail("expected success, got \(String(describing: outcome))") }
    XCTAssertEqual(delivered, Int64(total))
    XCTAssertEqual(loader.rangeRequests.count, 4)
    XCTAssertEqual(loader.rangeRequests.map(\.from), [Int64](repeating: 3 * 1024 * 1024, count: 4))
    // Sequential download resumed from 64 KiB rather than losing Range support and restarting at 0.
    XCTAssertEqual(loader.sequentialRequests.map(\.from), [0, 64 * 1024])
  }

  func testHoleRetryPreservesPartialProgressAndRecoversSeek() throws {
    let total = 4 * 1024 * 1024
    let payload = syntheticPayload(count: total)
    let loader = ScriptedRangeLoader(data: payload)
    let gate = DispatchSemaphore(value: 0)
    loader.sequentialGates = [(64 * 1024, gate, nil)]
    loader.rangeActions = [
      .partialThenFail(64 * 1024, URLError(.networkConnectionLost)),
      .status(503),
      .succeed,
    ]

    let finished = expectation(description: "cache finishes")
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/seek-recovery.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("seek-recovery.flac"),
      holeRetryDelays: [0, 0, 0],
      onFinish: { _ in finished.fulfill() }
    )
    _ = try bytes.info()

    var buf = [UInt8](repeating: 0, count: 128 * 1024)
    let n = try buf.withUnsafeMutableBytes { try bytes.read(at: 3 * 1024 * 1024, count: 128 * 1024, into: $0.baseAddress!) }
    XCTAssertEqual(Data(buf.prefix(n)), payload.subdata(in: 3 * 1024 * 1024 ..< 3 * 1024 * 1024 + 128 * 1024))
    XCTAssertFalse(bytes.isComplete, "seek should recover via Range before sequential finishes")
    let seekOffset: Int64 = 3 * 1024 * 1024
    let resumedOffset: Int64 = seekOffset + 64 * 1024
    let holeEnd: Int64 = seekOffset + 256 * 1024
    XCTAssertEqual(loader.rangeRequests.count, 3)
    XCTAssertEqual(loader.rangeRequests.map(\.from), [seekOffset, resumedOffset, resumedOffset])
    XCTAssertEqual(loader.rangeRequests.map(\.to), [holeEnd, holeEnd, holeEnd])

    gate.signal()
    wait(for: [finished], timeout: 5)
    XCTAssertTrue(bytes.isComplete)
    XCTAssertEqual(try Data(contentsOf: bytes.file), payload)
  }

  func testExhaustedHolePreservesPartialProgressForReadablePrefix() throws {
    let total = 4 * 1024 * 1024
    let payload = syntheticPayload(count: total)
    let loader = ScriptedRangeLoader(data: payload)
    let fourthDone = expectation(description: "fourth Range attempt completes")
    let gate = DispatchSemaphore(value: 0)
    loader.sequentialGates = [(64 * 1024, gate, nil)]
    loader.rangeActions = [
      .partialThenFail(64 * 1024, URLError(.networkConnectionLost)),
      .fail(URLError(.networkConnectionLost)),
      .fail(URLError(.networkConnectionLost)),
      .fail(URLError(.networkConnectionLost)),
    ]
    loader.onRangeComplete = { count in
      if count == 4 { fourthDone.fulfill() }
    }

    let finished = expectation(description: "cache finishes")
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/partial-exhausted.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("partial-exhausted.flac"),
      holeRetryDelays: [0, 0, 0],
      onFinish: { _ in finished.fulfill() }
    )
    _ = try bytes.info()

    let readDone = expectation(description: "full seek read completes from sequential")
    var fullRead: Data?
    DispatchQueue.global().async {
      var buf = [UInt8](repeating: 0, count: 128 * 1024)
      if let n = try? buf.withUnsafeMutableBytes({ try bytes.read(at: 3 * 1024 * 1024, count: 128 * 1024, into: $0.baseAddress!) }) {
        fullRead = Data(buf.prefix(n))
      }
      readDone.fulfill()
    }

    wait(for: [fourthDone], timeout: 5)
    Thread.sleep(forTimeInterval: 0.05)

    // The 64 KiB written on attempt 0 is cached and immediately readable while sequential is still paused.
    var prefixBuf = [UInt8](repeating: 0, count: 64 * 1024)
    let prefixRead = try prefixBuf.withUnsafeMutableBytes { try bytes.read(at: 3 * 1024 * 1024, count: 64 * 1024, into: $0.baseAddress!) }
    XCTAssertEqual(Data(prefixBuf.prefix(prefixRead)), payload.subdata(in: 3 * 1024 * 1024 ..< 3 * 1024 * 1024 + 64 * 1024))
    let seekOffset: Int64 = 3 * 1024 * 1024
    let resumedOffset: Int64 = seekOffset + 64 * 1024
    XCTAssertEqual(loader.rangeRequests.count, 4)
    XCTAssertEqual(loader.rangeRequests.map(\.from), [seekOffset, resumedOffset, resumedOffset, resumedOffset])

    gate.signal()
    wait(for: [readDone, finished], timeout: 5)
    XCTAssertEqual(fullRead, payload.subdata(in: 3 * 1024 * 1024 ..< 3 * 1024 * 1024 + 128 * 1024))
    XCTAssertTrue(bytes.isComplete)
    XCTAssertEqual(loader.rangeRequests.count, 4)
  }

  func testHoleBackoffPreventsImmediateRetryAndCancellationWakesPromptly() throws {
    let total = 4 * 1024 * 1024
    let payload = syntheticPayload(count: total)
    let loader = ScriptedRangeLoader(data: payload)
    let firstFailed = expectation(description: "first Range attempt fails")
    let secondPauseReached = expectation(description: "sequential writes second chunk")
    let gate1 = DispatchSemaphore(value: 0)
    let gate2 = DispatchSemaphore(value: 0)
    loader.sequentialGates = [(64 * 1024, gate1, nil), (128 * 1024, gate2, secondPauseReached)]
    loader.rangeActions = Array(repeating: .fail(URLError(.networkConnectionLost)), count: 8)
    loader.onRangeComplete = { count in
      if count == 1 { firstFailed.fulfill() }
    }

    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/backoff-cancel.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("backoff-cancel.flac"),
      holeRetryDelays: [5, 5, 5]
    )
    _ = try bytes.info()

    let readDone = expectation(description: "blocked read wakes on cancel")
    var caught: Error?
    DispatchQueue.global().async {
      var buf = [UInt8](repeating: 0, count: 64)
      do {
        _ = try buf.withUnsafeMutableBytes { try bytes.read(at: 3 * 1024 * 1024, count: 64, into: $0.baseAddress!) }
      } catch {
        caught = error
      }
      readDone.fulfill()
    }

    wait(for: [firstFailed], timeout: 5)
    // Wake the blocked read during the 5 s hole backoff; it must not launch a duplicate Range request.
    gate1.signal()
    wait(for: [secondPauseReached], timeout: 5)
    Thread.sleep(forTimeInterval: 0.05)
    XCTAssertEqual(loader.rangeRequests.count, 1)

    bytes.cancel()
    gate2.signal()
    wait(for: [readDone], timeout: 1)
    XCTAssertEqual((caught as? EngineError)?.message, EngineError.cancelled.message)
    XCTAssertEqual(loader.rangeRequests.count, 1)
  }

  func testNonRetryableRangeErrorFallsBackToSequentialWithoutSpinning() throws {
    let total = 4 * 1024 * 1024
    let payload = syntheticPayload(count: total)
    let loader = ScriptedRangeLoader(data: payload)
    let firstDone = expectation(description: "first Range attempt gets 404")
    let gate = DispatchSemaphore(value: 0)
    loader.sequentialGates = [(64 * 1024, gate, nil)]
    loader.rangeActions = [.status(404)]
    loader.onRangeComplete = { count in
      if count == 1 { firstDone.fulfill() }
    }

    let finished = expectation(description: "cache finishes")
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/range-404.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("range-404.flac"),
      holeRetryDelays: [0, 0, 0],
      onFinish: { _ in finished.fulfill() }
    )
    _ = try bytes.info()

    let readDone = expectation(description: "read completes from sequential")
    var readData: Data?
    DispatchQueue.global().async {
      var buf = [UInt8](repeating: 0, count: 64)
      if let n = try? buf.withUnsafeMutableBytes({ try bytes.read(at: 3 * 1024 * 1024, count: 64, into: $0.baseAddress!) }) {
        readData = Data(buf.prefix(n))
      }
      readDone.fulfill()
    }

    wait(for: [firstDone], timeout: 5)
    Thread.sleep(forTimeInterval: 0.05)
    XCTAssertEqual(loader.rangeRequests.count, 1)

    gate.signal()
    wait(for: [readDone, finished], timeout: 5)
    XCTAssertEqual(readData, payload.subdata(in: 3 * 1024 * 1024 ..< 3 * 1024 * 1024 + 64))
    XCTAssertTrue(bytes.isComplete)
    XCTAssertEqual(loader.rangeRequests.count, 1)
  }

  func testPermanentSequentialFailureCancelsPendingHoleRetryAndWakesRead() throws {
    let total = 4 * 1024 * 1024
    let payload = syntheticPayload(count: total)
    let loader = ScriptedRangeLoader(data: payload)
    // First sequential attempt drops at 64 KiB; the 0.5 s retry gets HTTP 404 (permanent refusal).
    loader.sequentialFailures = [
      .failAt(64 * 1024, URLError(.networkConnectionLost)),
      .status(404),
    ]
    loader.rangeActions = Array(repeating: .fail(URLError(.networkConnectionLost)), count: 8)

    let finished = expectation(description: "cache fails permanently")
    var outcome: Result<Int64, EngineError>?
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/seq-fails-during-hole.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("seq-fails-during-hole.flac"),
      holeRetryDelays: [5, 5, 5],
      onFinish: { result in
        outcome = result
        finished.fulfill()
      }
    )
    _ = try bytes.info()

    let readDone = expectation(description: "blocked read wakes promptly with sequential failure")
    var caught: Error?
    DispatchQueue.global().async {
      var buf = [UInt8](repeating: 0, count: 64)
      do {
        _ = try buf.withUnsafeMutableBytes { try bytes.read(at: 3 * 1024 * 1024, count: 64, into: $0.baseAddress!) }
      } catch {
        caught = error
      }
      readDone.fulfill()
    }

    // Must wake well before the 5 s hole backoff expires.
    wait(for: [readDone, finished], timeout: 2)
    XCTAssertEqual((caught as? EngineError)?.message, "The server answered HTTP 404")
    guard case .failure(let finishError) = outcome else { return XCTFail("expected failure, got \(String(describing: outcome))") }
    XCTAssertEqual(finishError.message, "The server answered HTTP 404")
    XCTAssertTrue(bytes.hasFailed)
    XCTAssertEqual(loader.rangeRequests.count, 1)
  }

  func testCancellingSingleReaderDuringHoleFallbackKeepsSequentialDownloadAlive() throws {
    let total = 4 * 1024 * 1024
    let payload = syntheticPayload(count: total)
    let loader = ScriptedRangeLoader(data: payload)
    let fourthDone = expectation(description: "fourth Range attempt completes")
    let gate = DispatchSemaphore(value: 0)
    loader.sequentialGates = [(64 * 1024, gate, nil)]
    loader.rangeActions = Array(repeating: .fail(URLError(.networkConnectionLost)), count: 16)
    loader.onRangeComplete = { count in
      if count == 4 { fourthDone.fulfill() }
    }

    let finished = expectation(description: "sequential download finishes")
    var outcome: Result<Int64, EngineError>?
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/reader-cancel.flac")!,
      loader: loader,
      file: directory.appendingPathComponent("reader-cancel.flac"),
      holeRetryDelays: [0, 0, 0],
      onFinish: { result in
        outcome = result
        finished.fulfill()
      }
    )
    _ = try bytes.info()

    let reader = CacheReader(cache: bytes)
    let readDone = expectation(description: "cancelled reader wakes with cancellation error")
    var caught: Error?
    DispatchQueue.global().async {
      var buf = [UInt8](repeating: 0, count: 64)
      do {
        _ = try buf.withUnsafeMutableBytes { try reader.read(at: 3 * 1024 * 1024, count: 64, into: $0.baseAddress!) }
      } catch {
        caught = error
      }
      readDone.fulfill()
    }

    wait(for: [fourthDone], timeout: 5)
    reader.cancel()
    wait(for: [readDone], timeout: 1)
    XCTAssertEqual((caught as? EngineError)?.message, EngineError.cancelled.message)

    gate.signal()
    wait(for: [finished], timeout: 5)
    XCTAssertTrue(bytes.isComplete)
    guard case .success(let delivered) = outcome else { return XCTFail("expected success, got \(String(describing: outcome))") }
    XCTAssertEqual(delivered, Int64(total))
    XCTAssertEqual(loader.rangeRequests.count, 4)
  }

  private func syntheticPayload(count: Int) -> Data {
    var data = Data(count: count)
    data.withUnsafeMutableBytes { raw in
      let bytes = raw.bindMemory(to: UInt8.self)
      for i in 0..<count {
        bytes[i] = UInt8((i &* 31 &+ 7) & 0xff)
      }
    }
    return data
  }
}

/// Deterministic simulated `ByteLoader` with independent control over sequential and Range requests.
private final class ScriptedRangeLoader: ByteLoader {
  enum RangeAction {
    case succeed
    case fail(Error)
    case status(Int)
    case partialThenFail(Int64, Error)
  }

  enum SequentialAction {
    case failAt(Int64, Error)
    case status(Int)
  }

  let data: Data
  var chunk = 64 * 1024
  var rangeActions: [RangeAction] = []
  var sequentialFailures: [SequentialAction] = []
  /// `(pauseOffset, semaphoreToWaitOn, optionalExpectationWhenReached)` for the sequential stream.
  var sequentialGates: [(Int64, DispatchSemaphore, XCTestExpectation?)] = []
  var onRangeComplete: ((Int) -> Void)?

  private let lock = NSLock()
  private var _requests: [(from: Int64, to: Int64?)] = []
  private var completedRanges = 0

  init(data: Data) { self.data = data }

  var requests: [(from: Int64, to: Int64?)] {
    lock.lock()
    defer { lock.unlock() }
    return _requests
  }

  var rangeRequests: [(from: Int64, to: Int64?)] {
    requests.filter { $0.to != nil }
  }

  var sequentialRequests: [(from: Int64, to: Int64?)] {
    requests.filter { $0.to == nil }
  }

  func load(_ url: URL, from offset: Int64, to end: Int64?, handler: ByteLoadHandler) -> ByteLoadTask {
    let task = FakeTask()
    let isHole = end != nil
    var rangeAction: RangeAction = .succeed
    var seqAction: SequentialAction?

    lock.lock()
    _requests.append((offset, end))
    if isHole {
      if !rangeActions.isEmpty { rangeAction = rangeActions.removeFirst() }
    } else if !sequentialFailures.isEmpty {
      seqAction = sequentialFailures.removeFirst()
    }
    lock.unlock()

    let total = Int64(data.count)
    DispatchQueue(label: "scripted.loader.\(isHole ? "range" : "seq").\(offset)").async { [self] in
      if isHole {
        handleRange(task: task, offset: offset, end: min(total, end ?? total), total: total, action: rangeAction, handler: handler)
      } else {
        handleSequential(task: task, offset: offset, total: total, action: seqAction, handler: handler)
      }
    }
    return task
  }

  private func finishRange(handler: ByteLoadHandler, error: Error?) {
    handler.complete(error)
    lock.lock()
    completedRanges += 1
    let count = completedRanges
    let callback = onRangeComplete
    lock.unlock()
    callback?(count)
  }

  private func handleRange(task: FakeTask, offset: Int64, end: Int64, total: Int64, action: RangeAction, handler: ByteLoadHandler) {
    if task.cancelled { return finishRange(handler: handler, error: EngineError.cancelled) }
    switch action {
    case .fail(let error):
      return finishRange(handler: handler, error: error)
    case .status(let code):
      let head = ByteResponse(status: code, start: offset, total: total, acceptsRanges: true, contentType: "audio/flac")
      _ = handler.response(head)
      return finishRange(handler: handler, error: EngineError.cancelled)
    case .partialThenFail(let bytesToSend, let error):
      let head = ByteResponse(status: 206, start: offset, total: total, acceptsRanges: true, contentType: "audio/flac")
      guard handler.response(head) else { return finishRange(handler: handler, error: EngineError.cancelled) }
      let limit = min(end, offset + bytesToSend)
      var pos = offset
      while pos < limit {
        if task.cancelled { return finishRange(handler: handler, error: EngineError.cancelled) }
        let next = min(limit, pos + Int64(chunk))
        handler.data(data.subdata(in: Int(pos)..<Int(next)))
        pos = next
      }
      return finishRange(handler: handler, error: error)
    case .succeed:
      let head = ByteResponse(status: 206, start: offset, total: total, acceptsRanges: true, contentType: "audio/flac")
      guard handler.response(head) else { return finishRange(handler: handler, error: EngineError.cancelled) }
      var pos = offset
      while pos < end {
        if task.cancelled { return finishRange(handler: handler, error: EngineError.cancelled) }
        let next = min(end, pos + Int64(chunk))
        handler.data(data.subdata(in: Int(pos)..<Int(next)))
        pos = next
      }
      return finishRange(handler: handler, error: nil)
    }
  }

  private func handleSequential(task: FakeTask, offset: Int64, total: Int64, action: SequentialAction?, handler: ByteLoadHandler) {
    if task.cancelled { return handler.complete(EngineError.cancelled) }
    if case .status(let code) = action {
      let head = ByteResponse(status: code, start: offset, total: total, acceptsRanges: true, contentType: "audio/flac")
      _ = handler.response(head)
      return handler.complete(EngineError.cancelled)
    }
    let head = ByteResponse(status: offset > 0 ? 206 : 200, start: offset, total: total, acceptsRanges: true, contentType: "audio/flac")
    guard handler.response(head) else { return handler.complete(EngineError.cancelled) }
    var pos = offset
    while pos < total {
      if task.cancelled { return handler.complete(EngineError.cancelled) }
      if case .failAt(let failOffset, let error) = action, pos >= failOffset {
        return handler.complete(error)
      }
      var matchedGate: (DispatchSemaphore, XCTestExpectation?)?
      lock.lock()
      if let idx = sequentialGates.firstIndex(where: { pos >= $0.0 }) {
        let entry = sequentialGates.remove(at: idx)
        matchedGate = (entry.1, entry.2)
      }
      lock.unlock()
      if let (sem, reached) = matchedGate {
        reached?.fulfill()
        sem.wait()
        if task.cancelled { return handler.complete(EngineError.cancelled) }
      }
      let next = min(total, pos + Int64(chunk))
      handler.data(data.subdata(in: Int(pos)..<Int(next)))
      pos = next
    }
    handler.complete(nil)
  }
}
