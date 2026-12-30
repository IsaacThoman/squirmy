import XCTest
@testable import SquirmyIntentBridge

final class IntentBridgeTests: XCTestCase {
  func testSuggestionIdentifiersKeepTypedIdsSeparateFromCarPlay() throws {
    for id in ["liked", "mix:daily:1", "album:123", "artist:456", "playlist:789", "track:xyz"] {
      let suggestion = try XCTUnwrap(MediaSuggestionID("squirmy:item:" + id))
      XCTAssertEqual(suggestion.id, id)
      XCTAssertEqual(suggestion.kind, String(id.prefix { $0 != ":" }))
    }
    for id in ["squirmy:123", "squirmy:liked", "squirmy:item:album:", "squirmy:item:unknown:x"] {
      XCTAssertNil(MediaSuggestionID(id))
    }
  }

  @MainActor
  func testReloadKeepsQueuedRequestsAndScopesListenerAndURLReadiness() async throws {
    let bridge = SquirmyIntentBridge()
    let old = UUID(), new = UUID()
    bridge.attach(old)
    let pending = Task { try await bridge.request("search", timeout: 5) }
    await Task.yield()
    bridge.attach(new)
    bridge.bufferURL(try XCTUnwrap(URL(string: "squirmy://downloads")))
    XCTAssertTrue(bridge.takePendingURLs(owner: old).isEmpty)
    XCTAssertEqual(bridge.takePendingURLs(owner: new), ["squirmy://downloads"])
    var actions: [String] = []
    bridge.listen(new, emit: { request in
      actions.append(request.action)
      bridge.respond(request.id, result: [:], error: nil)
    }, cancel: { _ in XCTFail("Completed request cancelled") })
    bridge.listen(old, emit: { _ in XCTFail("Stale listener") }, cancel: { _ in })
    bridge.stopListening(old)
    bridge.detach(old)
    XCTAssertTrue(bridge.isListening)
    XCTAssertTrue(bridge.isURLHandlerReady)
    _ = try await pending.value
    _ = try await bridge.request("play", timeout: 5)
    XCTAssertEqual(actions, ["search", "play"])
    bridge.detach(new)
    XCTAssertFalse(bridge.isListening)
    XCTAssertFalse(bridge.isURLHandlerReady)
  }

  @MainActor
  func testTimeoutCancelsOnceAndLateAnswersCannotReachAnotherRequest() async throws {
    let bridge = SquirmyIntentBridge()
    let owner = UUID()
    bridge.attach(owner)
    var sent: [String] = []
    var cancelled: [String] = []
    bridge.listen(owner, emit: { sent.append($0.id) }, cancel: { cancelled.append($0) })
    do {
      _ = try await bridge.request("playSuggestion", timeout: 0.02)
      XCTFail("Request never answered")
    } catch is SquirmyIntentFailure {}
    XCTAssertEqual(sent.count, 1)
    XCTAssertEqual(cancelled, sent)
    bridge.respond(try XCTUnwrap(sent.first), result: [:], error: nil)
    bridge.stopListening(owner)
    XCTAssertEqual(cancelled.count, 1)
    do {
      _ = try await bridge.request("play", timeout: 0.02)
      XCTFail("No listener")
    } catch is SquirmyIntentFailure {}
    bridge.listen(owner, emit: { _ in XCTFail("Replayed expired request") }, cancel: { _ in })
  }

  @MainActor
  func testTeardownCancelsInFlightPlaybackWithoutReplayingIt() async throws {
    let bridge = SquirmyIntentBridge()
    let owner = UUID()
    bridge.attach(owner)
    var cancelled = 0
    bridge.listen(owner, emit: { _ in bridge.detach(owner) }, cancel: { _ in cancelled += 1 })
    do {
      _ = try await bridge.request("play", timeout: 1)
      XCTFail("Detached listener answered")
    } catch is CancellationError {}
    XCTAssertEqual(cancelled, 1)
    let next = UUID()
    bridge.attach(next)
    bridge.listen(next, emit: { _ in XCTFail("Replayed playback") }, cancel: { _ in })
  }
}
