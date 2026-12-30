import AVFoundation
import MediaPlayer
import UIKit
import XCTest
@testable import SquirmyPlaybackControls

@MainActor
final class NowPlayingTests: XCTestCase {
  func testIdleAndActiveTargetsFollowListenersAndClear() {
    let center = MPRemoteCommandCenter.shared()
    var sent: [String] = []
    let commands = RemoteCommands { event, _ in sent.append(event) }
    commands.setCarPlayConnected(true)
    XCTAssertTrue(center.playCommand.isEnabled)
    XCTAssertTrue(center.togglePlayPauseCommand.isEnabled)
    XCTAssertEqual(commands.deliver("onIdlePlay", [:]), .commandFailed)
    commands.listening("onIdlePlay", true)
    XCTAssertEqual(commands.deliver("onIdlePlay", [:]), .success)
    commands.listening("onRemoteCommand", true)
    commands.setShowingItem(true)
    XCTAssertTrue(center.changeShuffleModeCommand.isEnabled)
    XCTAssertTrue(center.changeRepeatModeCommand.isEnabled)
    commands.setModes(shuffle: true, repeatMode: "one")
    XCTAssertEqual(center.changeShuffleModeCommand.currentShuffleType, .items)
    XCTAssertEqual(center.changeRepeatModeCommand.currentRepeatType, .one)
    commands.setModes(shuffle: false, repeatMode: "all")
    XCTAssertEqual(center.changeShuffleModeCommand.currentShuffleType, .off)
    XCTAssertEqual(center.changeRepeatModeCommand.currentRepeatType, .all)
    commands.listening("onRemoteCommand", false)
    XCTAssertEqual(commands.deliver("onRemoteCommand", ["command": "play"]), .commandFailed)
    commands.setShowingItem(false)
    XCTAssertFalse(center.changeShuffleModeCommand.isEnabled)
    XCTAssertFalse(center.changeRepeatModeCommand.isEnabled)
    XCTAssertTrue(center.playCommand.isEnabled)
    XCTAssertEqual(commands.deliver("onIdlePlay", [:]), .success)
    commands.setCarPlayConnected(false)
    commands.listening("onIdlePlay", false)
    XCTAssertFalse(center.playCommand.isEnabled)
    XCTAssertFalse(center.togglePlayPauseCommand.isEnabled)
    XCTAssertEqual(sent, ["onIdlePlay", "onIdlePlay"])
  }

  func testDuplicateSongStartsFreshButMetadataRefreshKeepsQueueAndClock() {
    let info = NowPlayingInfo()
    let center = MPNowPlayingInfoCenter.default()
    info.setItem(entryId: "a", title: "Tone", artist: nil, album: nil, durationMs: 90000, artworkUrl: nil)
    info.setPlayback(elapsed: 52, rate: 1)
    XCTAssertEqual(center.playbackState, .playing)
    info.setQueuePosition(1, 5)
    info.setItem(entryId: "a", title: "Tone", artist: "Group", album: nil, durationMs: 90000, artworkUrl: nil)
    XCTAssertGreaterThanOrEqual(center.nowPlayingInfo?[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? Double ?? 0, 52)
    XCTAssertEqual(center.nowPlayingInfo?[MPNowPlayingInfoPropertyPlaybackRate] as? Double, 1)
    XCTAssertEqual(center.nowPlayingInfo?[MPNowPlayingInfoPropertyPlaybackQueueIndex] as? Int, 1)
    XCTAssertEqual(center.nowPlayingInfo?[MPNowPlayingInfoPropertyPlaybackQueueCount] as? Int, 5)
    info.setItem(entryId: "b", title: "Tone", artist: "Group", album: nil, durationMs: 90000, artworkUrl: "broken")
    XCTAssertEqual(center.nowPlayingInfo?[MPMediaItemPropertyTitle] as? String, "Tone")
    XCTAssertEqual(center.nowPlayingInfo?[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? Double, 0)
    XCTAssertEqual(center.nowPlayingInfo?[MPNowPlayingInfoPropertyPlaybackRate] as? Double, 0)
    XCTAssertNil(center.nowPlayingInfo?[MPNowPlayingInfoPropertyPlaybackQueueIndex])
    XCTAssertNil(center.nowPlayingInfo?[MPNowPlayingInfoPropertyPlaybackQueueCount])
    info.setPlayback(elapsed: 12, rate: 0)
    XCTAssertEqual(center.nowPlayingInfo?[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? Double, 12)
    XCTAssertEqual(center.playbackState, .paused)
    info.clear()
    XCTAssertEqual(center.playbackState, .stopped)
    info.setPlayback(elapsed: 23, rate: 1)
    info.setQueuePosition(1, 5)
    XCTAssertNil(center.nowPlayingInfo)
  }

  func testArtworkAcceptsUnescapedURLsAndRetriesAfterOutage() async throws {
    XCTAssertNil(NowPlayingInfo.coverURL("not a URL"))
    XCTAssertNil(NowPlayingInfo.coverURL("javascript:invalid"))
    XCTAssertEqual(NowPlayingInfo.coverURL("file:///covers/my song.jpg")?.path, "/covers/my song.jpg")
    let url = "https://music.invalid/album cover.png?tag=a%2Bb"
    XCTAssertEqual(NowPlayingInfo.coverURL(url)?.absoluteString, "https://music.invalid/album%20cover.png?tag=a%2Bb")
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [CoverProtocol.self]
    let info = NowPlayingInfo(artworkSession: URLSession(configuration: config))
    defer { info.clear() }
    let image = UIGraphicsImageRenderer(size: CGSize(width: 5, height: 5)).pngData { _ in }
    CoverProtocol.responses = [nil, image]
    info.setItem(entryId: "a", title: "Tone", artist: nil, album: nil, durationMs: 90000, artworkUrl: url)
    let center = MPNowPlayingInfoCenter.default()
    for _ in 0..<70 {
      if center.nowPlayingInfo?[MPMediaItemPropertyArtwork] != nil { break }
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    XCTAssertNotNil(center.nowPlayingInfo?[MPMediaItemPropertyArtwork])
    XCTAssertTrue(CoverProtocol.responses.isEmpty)
  }

  func testBackgroundTimeExpiresSynchronouslyAndCanBeHeldAgain() {
    var expire: (() -> Void)?
    var calls: [String] = []
    let background = LoadingBackgroundTask(begin: { handler in
      expire = handler
      calls.append("begin")
      return UIBackgroundTaskIdentifier(rawValue: 17)
    }, end: { _ in calls.append("end") })
    background.hold("a") { calls.append($0) }
    background.hold("b") { calls.append($0) }
    expire?()
    XCTAssertEqual(calls, ["begin", "end", "b"])
    background.hold("b") { calls.append($0) }
    background.end()
    background.end()
    XCTAssertEqual(calls, ["begin", "end", "b", "begin", "end"])
  }

  func testHeadlessAndCarAudioRoutesUseEngineVolume() {
    XCTAssertFalse(VolumeRoute.canControl(hasPhoneWindow: false, outputs: [.builtInSpeaker]))
    XCTAssertFalse(VolumeRoute.canControl(hasPhoneWindow: true, outputs: [.carAudio]))
    XCTAssertTrue(VolumeRoute.canControl(hasPhoneWindow: true, outputs: [.bluetoothA2DP]))
    XCTAssertTrue(VolumeRoute.canControl(hasPhoneWindow: true, outputs: [.builtInSpeaker]))
  }

  func testPendingVolumeMoveWaitsOneExtraTurnForTheSlider() async {
    let route = VolumeRoute(windowID: ObjectIdentifier(self), outputIDs: ["speaker"])
    for missing in [true, false] {
      let slider = UISlider()
      var attempts = 0
      route.moveWhenReady(to: 0.25, read: {
        attempts += 1
        slider.isEnabled = attempts > 1
        return (route, missing && attempts == 1 ? nil : slider)
      }, reportLevel: { XCTFail("The second attempt should succeed") })
      await drainVolumeMoves()
      XCTAssertEqual(attempts, 2)
      XCTAssertEqual(slider.value, 0.25)
    }
  }

  func testPendingVolumeMoveNeverFollowsAnotherOutputOrWindow() async {
    let route = VolumeRoute(windowID: ObjectIdentifier(self), outputIDs: ["speaker"])
    let otherWindow = NSObject()
    for next in [VolumeRoute(windowID: route.windowID, outputIDs: ["headphones"]),
                 VolumeRoute(windowID: ObjectIdentifier(otherWindow), outputIDs: route.outputIDs), nil] {
      let slider = UISlider()
      slider.value = 0.5
      var attempts = 0
      var reports = 0
      route.moveWhenReady(to: 0.25, read: {
        attempts += 1
        return attempts == 1 ? (route, nil) : next.map { ($0, slider) }
      }, reportLevel: { reports += 1 })
      await drainVolumeMoves()
      XCTAssertEqual(attempts, 2)
      XCTAssertEqual(slider.value, 0.5)
      XCTAssertEqual(reports, next == nil ? 0 : 1)
    }
  }

  func testPendingVolumeMoveReportsTheRealLevelWhenTheSliderStaysUnavailable() async {
    let route = VolumeRoute(windowID: ObjectIdentifier(self), outputIDs: ["speaker"])
    var attempts = 0
    var reports = 0
    route.moveWhenReady(to: 0.75, read: {
      attempts += 1
      return (route, nil)
    }, reportLevel: { reports += 1 })
    await drainVolumeMoves()
    XCTAssertEqual(attempts, 2)
    XCTAssertEqual(reports, 1)
  }

  private func drainVolumeMoves() async {
    await withCheckedContinuation { continuation in
      DispatchQueue.main.async { DispatchQueue.main.async { continuation.resume() } }
    }
  }
}

private final class CoverProtocol: URLProtocol {
  static var responses: [Data?] = []

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    let data = Self.responses.isEmpty ? nil : Self.responses.removeFirst()
    let response = HTTPURLResponse(url: request.url!, statusCode: data == nil ? 503 : 200, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    if let data { client?.urlProtocol(self, didLoad: data) }
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}
