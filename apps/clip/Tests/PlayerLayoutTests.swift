import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("iOS player parity")
struct PlayerLayoutTests {
  @Test("the cover, metadata and transport keep the phone player's spacing")
  func phone() {
    let standard = JamPlayerLayout(width: 390, height: 844, tablet: false, fontScale: 1)
    #expect(standard.metadata == 76)
    #expect(standard.artworkGap == 16)
    #expect(standard.buttonsTop == 21)
    #expect(standard.buttonsBottom == 31)
    #expect(standard.footerTop == 12)
    #expect(standard.artworkSize(in: CGSize(width: 390, height: 476)) == 342)
    #expect(JamPlayerLayout.pausedScale == 0.8)
    let small = JamPlayerLayout(width: 320, height: 667, tablet: false, fontScale: 1.2)
    #expect(small.compact && small.titleLines == 2)
    #expect(small.metadata == 121)
    #expect(small.artworkGap == 8 && small.buttonsTop == 8 && small.buttonsBottom == 8)
    #expect(small.footerTop == 4)
    #expect(small.artworkSize(in: CGSize(width: 320, height: 350)) == 221)
    let largeText = JamPlayerLayout(width: 390, height: 844, tablet: false, fontScale: 2.6)
    #expect(largeText.titleLines == 3 && largeText.metadata == 251)
    #expect(largeText.artworkSize(in: CGSize(width: 390, height: 476)) == 209)
  }

  @Test("the tablet queue docks only with enough room for the player and the text")
  func tablet() {
    func pane(_ width: CGFloat, _ height: CGFloat, _ scale: CGFloat = 1) -> CGFloat {
      JamPlayerLayout(width: width, height: height, tablet: true, fontScale: scale).paneWidth
    }
    #expect(pane(720, 768) == 320)
    #expect(pane(719, 768) == 0)
    #expect(pane(768, 1024, 2) == 0)
    #expect(pane(1024, 768) == 471)
    #expect(pane(1024, 479) == 0)
    #expect(pane(1600, 960) == 680)
  }

  @Test("scrubbing tracks relative travel, reverses in right-to-left layouts and resists overshoot")
  func scrub() {
    let forward = JamScrub(start: 0.5, translation: 25, width: 100, rtl: false)
    #expect(forward.fraction == 0.75 && forward.stretch == 0)
    #expect(JamScrub(start: 0.5, translation: 25, width: 100, rtl: true).fraction == 0.25)
    let before = JamScrub(start: 0.2, translation: -200, width: 100, rtl: false)
    #expect(before.fraction == 0 && before.stretch > -14 && before.stretch < 0)
    let after = JamScrub(start: 0.8, translation: 200, width: 100, rtl: false)
    #expect(after.fraction == 1 && after.stretch > 0 && after.stretch < 14)
    #expect(JamScrub(start: 0.35, translation: 100, width: 0, rtl: false).fraction == 0.35)
  }

  @Test("like the phone, a swipe cancels when the finger reverses")
  func swipe() {
    #expect(!JamPlayerLayout.skips(distance: 60, velocity: 0))
    #expect(JamPlayerLayout.skips(distance: -61, velocity: 0))
    #expect(!JamPlayerLayout.skips(distance: 20, velocity: 900))
    #expect(JamPlayerLayout.skips(distance: 21, velocity: 721))
    #expect(!JamPlayerLayout.skips(distance: -180, velocity: 301))
  }

  @Test("only a trailing feature moves to the artist line")
  func credits() {
    let feature = jamTitleAndCredit("Night Drive (feat. Alex)", "June")
    #expect(feature.title == "Night Drive" && feature.credit == "June feat. Alex")
    let duplicate = jamTitleAndCredit("Fly [FT. Alex]", "June & Alex")
    #expect(duplicate.title == "Fly" && duplicate.credit == "June & Alex")
    #expect(jamTitleAndCredit("Home (Live)", "June").title == "Home (Live)")
    #expect(jamTitleAndCredit("Home (ft. Alex) [Edit]", "June").title == "Home (ft. Alex) [Edit]")
  }

  @Test("the phone uses the default dark artwork treatment and Watch keeps its vibrant one")
  func backdrop() {
    // Expected sRGB values from client-core/backdrop.ts.
    #expect(backdropPixel(RGB(62, 36, 21), .dark, vibrant: false) == RGB(53, 17, 1))
    #expect(backdropPixel(RGB(200, 192, 246), .dark, vibrant: false) == RGB(55, 50, 71))
    #expect(backdropPixel(RGB(200, 192, 246), .light, vibrant: false) == RGB(212, 199, 255))
    #expect(backdropPixel(RGB(200, 192, 246), .dark) == RGB(85, 78, 109))
  }
}

@Suite("Guest queue and library")
struct GuestQueueTests {
  private func snapshot(autoplay: Bool = true) -> JamSnapshot {
    func entry(_ id: String) -> QueueEntry { QueueEntry(id: id, trackId: "same-song", durationMs: 14_000) }
    return JamSnapshot(version: 2, queueVersion: 1, serverTime: 0, hostName: "Host", members: [],
                       deviceName: "Room", volume: 1, state: SessionState(autoplay: autoplay),
                       queue: SessionQueue(manual: [entry("one"), entry("two"), entry("three")],
                                           queue: [entry("album")], autoplayQueue: [entry("suggestion")]))
  }

  @Test("reordering uses stable neighbours even if another guest moved duplicate songs")
  func reorder() {
    var live = snapshot()
    func drop(_ row: String, _ section: UpcomingList, _ after: String?) -> JamQueueDestination? {
      JamQueueDestination.place(entryID: row, into: section, after: after, in: live)
    }
    #expect(drop("one", .manual, "three") == .init(list: .manual, index: 2))
    #expect(drop("two", .manual, nil) == .init(list: .manual, index: 0))
    #expect(drop("two", .manual, "one") == nil)
    #expect(drop("two", .manual, "two") == nil)
    #expect(drop("two", .manual, "gone") == nil)
    #expect(drop("gone", .manual, nil) == nil)
    #expect(drop("two", .queue, "album") == .init(list: .queue, index: 1))
    #expect(drop("album", .manual, "three") == .init(list: .manual, index: 3))
    live.queue?.manual.removeFirst()
    #expect(drop("album", .manual, "three") == .init(list: .manual, index: 2))
  }

  @Test("menu and accessibility moves cross sections only when visible")
  func step() {
    let live = snapshot()
    let off = snapshot(autoplay: false)
    #expect(JamQueueDestination.step(entryID: "one", from: .manual, down: false, in: live) == nil)
    #expect(JamQueueDestination.step(entryID: "three", from: .manual, down: true, in: live) == .init(list: .queue, index: 0))
    #expect(JamQueueDestination.step(entryID: "album", from: .queue, down: false, in: live) == .init(list: .manual, index: 3))
    #expect(JamQueueDestination.step(entryID: "album", from: .queue, down: true, in: live) == .init(list: .autoplayQueue, index: 0))
    #expect(JamQueueDestination.step(entryID: "album", from: .queue, down: true, in: off) == nil)
    #expect(JamQueueDestination.place(entryID: "album", into: .autoplayQueue, after: nil, in: off) == nil)
    #expect(JamQueueDestination.place(entryID: "suggestion", into: .queue, after: nil, in: off) == nil)
  }

  @Test("device artwork follows the active output, including servers without a kind")
  func output() {
    var live = snapshot()
    #expect(live.outputSymbol == "hifispeaker.fill")
    for (kind, symbol) in ["web": "laptopcomputer", "ios": "iphone", "tv": "appletv.fill", "ipad": "ipad", "watch": "applewatch"] {
      live.deviceKind = kind
      #expect(live.outputSymbol == symbol)
    }
  }

  @Test("guest likes stay private, newest first, with the same recording across releases counted once")
  func guestLikes() throws {
    var library = JamLikes()
    let first = TrackSummary(id: "first", title: "Sunrise", artistCredit: "Artist", durationMs: 5000, availability: .server)
    let second = TrackSummary(id: "second", title: "Sunset", artistCredit: "Artist", durationMs: 9000, availability: .server)
    library.toggle(.track(first))
    library.toggle(.album(.init(id: "first", title: "Sunrise", artistCredit: "Artist")))
    library.toggle(.track(second))
    #expect(library.songs.map(\.id) == ["second", "first"])
    let selection = JamSelection(tracks: library.songs, context: .liked)
    let play = try #require(selection.play(1))
    guard case .playTracks(let tracks, let index, _, _, let context, _, let here) = play else {
      Issue.record("Expected playTracks")
      return
    }
    #expect(tracks.count == 2 && index == 1 && context == nil && !here)
    var otherEdition = first
    otherEdition.album = AlbumRef(id: "alternate", title: "Live")
    library.toggle(.track(otherEdition))
    #expect(!library.contains(.track(first)))
    #expect(library.songs.map(\.id) == ["second"])
    #expect(JamLikes().items.isEmpty)
  }
}
