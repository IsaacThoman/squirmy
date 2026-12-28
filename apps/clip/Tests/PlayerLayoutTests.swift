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
    #expect(standard.metadataLineHeight == 25)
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
    #expect(largeText.metadataLineHeight == 50)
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

  @Test("a wide window can dock only when both columns and the transport fit")
  func wideWindow() {
    func layout(_ width: CGFloat, _ height: CGFloat, scale: CGFloat = 1) -> JamPlayerLayout {
      JamPlayerLayout(width: width, height: height, tablet: false, fontScale: scale)
    }
    #expect(layout(720, 480).paneWidth == 320)
    #expect(layout(720, 480).tablet)
    #expect(!layout(720, 480).large)
    #expect(!layout(719, 480).tablet)
    #expect(!layout(720, 479).tablet)
    #expect(layout(789, 480, scale: 2).paneWidth == 0)
    #expect(layout(790, 480, scale: 2).paneWidth == 390)
  }

  @Test("an extra credit line at accessibility sizes leaves room for the artwork")
  func largeCredits() {
    func layout(_ deck: CGFloat) -> JamPlayerLayout {
      JamPlayerLayout(width: 390, height: 844, tablet: false, fontScale: 2.6, deckHeight: deck)
    }
    #expect(layout(460).creditLines == 2)
    #expect(layout(461).creditLines == 3)
    #expect(layout(461).metadata == 301)
    #expect(JamPlayerLayout(width: 820, height: 1180, tablet: true, fontScale: 2.6, deckHeight: 800).creditLines == 2)
  }

  @Test("dismissing by drag or flick respects the phone's cancellation thresholds")
  func dismiss() {
    #expect(!JamPlayerLayout.dismisses(distance: 88, velocity: 760))
    #expect(JamPlayerLayout.dismisses(distance: 89, velocity: 0))
    #expect(JamPlayerLayout.dismisses(distance: 20, velocity: 761))
    #expect(!JamPlayerLayout.dismisses(distance: 140, velocity: -300))
    #expect(JamPlayerLayout.dismisses(distance: 140, velocity: -299))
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

  @Test("short phone decks with accessibility text sizes shrink the cover instead of overflowing")
  func shortDeckAX() {
    let shortAX = JamPlayerLayout(width: 320, height: 667, tablet: false, fontScale: 2.6, deckHeight: 300)
    let size = shortAX.artworkSize(in: CGSize(width: 320, height: 300))
    #expect(size == 41)
    #expect(size + shortAX.artworkGap + shortAX.metadata <= 300)
    #expect(shortAX.artworkSize(in: CGSize(width: 320, height: 200)) == 1)
  }

  @Test("artwork viewer pose stays finite when origin or frame has zero dimensions")
  func zeroOriginArtworkPose() {
    let frame = CGRect(x: 50, y: 200, width: 300, height: 300)
    let degenerateOrigins = [
      CGRect.zero,
      CGRect(x: 20, y: 40, width: 0, height: 120),
      CGRect(x: 20, y: 40, width: 120, height: 0),
      CGRect(x: 20, y: 40, width: -10, height: 120),
    ]
    for origin in degenerateOrigins {
      for progress: CGFloat in [0, 0.5, 1] {
        let pose = JamArtworkPose(progress: progress)
        let place = pose.picture(in: frame, from: origin, radius: 9)
        #expect(place.x.isFinite && place.y.isFinite && place.size.isFinite && place.radius.isFinite)
        #expect(place == pose.picture(in: frame, from: nil, radius: 9))
      }
    }
    let zeroFrame = JamArtworkPose(progress: 0.5)
      .picture(in: CGRect(x: 10, y: 20, width: 0, height: 0), from: CGRect(x: 10, y: 10, width: 50, height: 50), radius: 8)
    #expect(zeroFrame.x.isFinite && zeroFrame.y.isFinite && zeroFrame.size == 0 && zeroFrame.radius == 0)
  }

  @Test("queue handoff stays guarded when the deck is shorter than the compact cover")
  func shortDeckHandoff() {
    let layout = JamPlayerLayout(width: 390, height: 667, tablet: false, fontScale: 1, deckHeight: 40)
    let shortStage = JamPlayerStage(window: CGSize(width: 390, height: 667), top: 20, leading: 0, width: 390, deck: 60, layout: layout, corner: 0)
    var pose = JamPlayerPose()
    pose.open(lead: 1, follow: 1)
    pose.detail = 1
    pose.queue = 1
    pose.shift = -20
    #expect(pose.handoff(shortStage) == (0, 0))
    pose.queue = 0
    #expect(pose.handoff(shortStage) == (0, 1))
    pose.queue = 1
    pose.bubble = JamBubble(frame: CGRect(x: 15, y: 600, width: 360, height: 48), coverSize: 36, coverInset: 12, compact: false)
    pose.open(lead: 0.1, follow: 0.2)
    #expect(pose.handoff(shortStage) == (0, 1))

    let fittingStage = JamPlayerStage(window: CGSize(width: 390, height: 667), top: 20, leading: 0, width: 390, deck: 61, layout: layout, corner: 0)
    pose.open(lead: 1, follow: 1)
    pose.shift = 0
    #expect(pose.handoff(fittingStage) == (0, 1))
  }

  @Test("right-to-left flight mirrors the mini-player bubble and cover from physical coordinates")
  func rtlFlight() {
    let layout = JamPlayerLayout(width: 402, height: 874, tablet: false, fontScale: 1, deckHeight: 470)
    let stage = JamPlayerStage(window: CGSize(width: 402, height: 874), top: 62, leading: 0, width: 402,
                               deck: 470, layout: layout, corner: 40, rtl: true)
    let bubble = JamBubble(frame: CGRect(x: 20, y: 735, width: 260, height: 48), coverSize: 36, coverInset: 12, compact: false)
    var rest = JamPlayerPose()
    rest.bubble = bubble
    rest.open(lead: 0.008, follow: 0.025)
    #expect(rest.panel(stage).frame == CGRect(x: 122, y: 735, width: 260, height: 48))
    #expect(rest.cover(stage) == JamArtworkPlace(x: 134, y: 741, size: 36, radius: 5))
    #expect(rest.bubbleTitle(stage) == 0)

    var full = JamPlayerPose()
    full.bubble = bubble
    full.open(lead: 1, follow: 1)
    #expect(full.cover(stage) == stage.placed(detail: 0))

    for step in 1...20 {
      let t = CGFloat(step) / 20
      var now = JamPlayerPose()
      now.bubble = bubble
      now.open(lead: min(1, t * 1.15), follow: t)
      let panel = now.panel(stage).frame, cover = now.cover(stage)
      #expect(panel.contains(CGRect(x: cover.x, y: cover.y, width: cover.size, height: cover.size)))
    }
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

  @Test("the host's Liked Songs keeps its context and the same recording shares a heart across releases")
  func sharedLikes() throws {
    let first = TrackSummary(id: "first", title: "Sunrise", artistCredit: "Artist", durationMs: 5000, availability: .server)
    let second = TrackSummary(id: "second", title: "Sunset", artistCredit: "Artist", durationMs: 9000, availability: .server)
    let selection = JamSelection(tracks: [second, first], context: .liked)
    let play = try #require(selection.play(1))
    guard case .playTracks(let tracks, let index, _, _, let context, _, let here) = play else {
      Issue.record("Expected playTracks")
      return
    }
    #expect(tracks.count == 2 && index == 1 && context == .liked && !here)
    var otherEdition = first
    otherEdition.album = AlbumRef(id: "alternate", title: "Live")
    #expect(JamSave.track(first).key == JamSave.track(otherEdition).key)
    #expect(JamSave.track(first).key != JamSave.album(.init(id: "first", title: "Sunrise", artistCredit: "Artist")).key)
  }
}
