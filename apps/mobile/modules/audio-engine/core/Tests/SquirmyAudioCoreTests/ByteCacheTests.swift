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

  private func downloadWithoutRanges(failingAt offsets: [Int64]) throws -> (ByteCache, FakeLoader) {
    let loader = FakeLoader(data: Data(count: 2048))
    loader.ranges = false
    loader.sendsLength = false
    loader.chunk = 512
    loader.failureOffsets = offsets
    let finished = expectation(description: "download finishes")
    let bytes = try ByteCache(
      url: URL(string: "https://music.example/stream/live")!,
      loader: loader,
      file: directory.appendingPathComponent("live"),
      retryDelays: [0, 0],
      onFinish: { _ in finished.fulfill() }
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

  func testATruncatedDownloadResumesInsteadOfDeadlocking() throws {
    let url = Fixtures.pair("flac", "flac").b
    let data = try Data(contentsOf: url)
    let loader = FakeLoader(data: data)
    loader.truncateAt = Int64(data.count / 2)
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
}
