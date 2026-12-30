import CoreGraphics
import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Guest player controls")
struct GuestPlayerTests {
  @Test("an open menu follows a new queue entry and its controls without rebuilding on playback ticks")
  func menuUpdates() {
    let song = TrackSummary(id: "t", title: "Opening", artistCredit: "Band")
    let first = QueueEntry(id: "first", trackId: song.id, durationMs: 120_000)
    var live = JamSnapshot(version: 1, queueVersion: 1, serverTime: 0, hostName: "Host", members: [],
                           deviceName: "Room", volume: 1, state: SessionState(current: first))
    func menu(_ track: TrackSummary?, edit: Bool = true, undo: String? = nil) -> JamMenuRevision {
      .options(live, song: track, editableLibrary: edit ? live.hostName : nil, suggestions: true, library: 1, undo: undo)
    }
    let initial = menu(song)
    live.serverTime += 1_000
    live.state.positionMs += 1_000
    live.volume = 0.5
    #expect(initial == menu(song))
    #expect(initial != menu(nil))
    #expect(initial != menu(song, edit: false))
    #expect(initial != menu(song, undo: "remove"))
    live.state.current = QueueEntry(id: "again", trackId: song.id, durationMs: 120_000)
    let replay = menu(song)
    #expect(initial != replay)
    live.state.rate = 1.5
    let faster = menu(song)
    #expect(replay != faster)
    live.state.sleepTimer = .track
    #expect(faster != menu(song))
  }

  @Test("the queue attributes other participants by id, including a guest who shares my name")
  func attribution() {
    let members = [JamGuest(userId: "host", name: "Riley"), JamGuest(userId: "me", name: "Sky"),
                   JamGuest(userId: "other", name: "Sky")]
    let labels = jamQueueLabels(members, excluding: "me")
    #expect(labels == ["host": "Added by Riley", "other": "Added by Sky"])
    #expect(jamQueueLabels(Array(members.prefix(2)), excluding: "me")["other"] == nil)
  }

  @Test("a slider waits for a sideways drag, and leaves a downward one to the player")
  func activation() {
    #expect(JamPanLimits.slider.takes(CGSize(width: 8, height: 5)) == nil)
    #expect(JamPanLimits.slider.takes(CGSize(width: 9, height: 5)) == true)
    #expect(JamPanLimits.slider.takes(CGSize(width: -9, height: 5)) == true)
    #expect(JamPanLimits.slider.takes(CGSize(width: 26, height: 13)) == false)
    #expect(JamPanLimits.dismiss.takes(CGSize(width: 9, height: 5)) == nil)
  }

  @Test("a slider starts from the live position and taps its end once")
  func sliding() {
    var drag = JamSliderDrag(fraction: 0.25, maximum: 60_000, width: 36, rtl: false)
    #expect(drag.value == 15_000)
    drag.move(9)
    #expect(drag.point.fraction == 0.5)
    #expect(drag.value == 30_000)
    #expect(!drag.reachedEnd)
    drag.move(27)
    #expect(drag.point.fraction == 1 && drag.reachedEnd)
    drag.move(37)
    #expect(!drag.reachedEnd)
    #expect(drag.point.stretch > 0 && drag.point.stretch < 14)
  }

  @Test("a right-to-left slider stretches in screen coordinates and taps each edge once")
  func rtl() {
    var drag = JamSliderDrag(fraction: 0.5, width: 100, rtl: true)
    drag.move(80)
    #expect(drag.reachedEnd && drag.point.fraction == 0 && drag.point.stretch > 0)
    drag.move(-90)
    #expect(drag.reachedEnd && drag.point.fraction == 1 && drag.point.stretch < 0)
  }

  @Test("a touch or cancelled scrub never sends a seek or volume change")
  func releaseScrub() {
    var drag = JamSliderDrag(fraction: 0.25, maximum: 60_000, width: 100, rtl: false)
    #expect(drag.release() == nil)
    drag.move(0)
    #expect(drag.release() == nil)
    drag.move(50)
    #expect(drag.release(cancelled: true) == nil)
    #expect(drag.release() == 45_000)
    // The finger can return to its starting point after previewing another volume.
    drag.move(0)
    #expect(drag.release() == 15_000)
  }

  @Test("songs behind the current one show once, the latest 30 of this list apart from older history")
  func behind() {
    func entries(_ range: ClosedRange<Int>) -> [QueueEntry] {
      range.map { QueueEntry(id: "\($0)", trackId: "song-\($0)", durationMs: 1000) }
    }
    let live = JamSnapshot(version: 1, queueVersion: 1, libraryVersion: 1, serverTime: 0, hostName: "Host", members: [],
                           deviceName: "Room", volume: 1, state: SessionState(),
                           queue: SessionQueue(history: entries(1...40), playedInCycle: entries(5...40)))
    #expect(live.behind.previous.map(\.id) == (11...40).map(String.init))
    #expect(live.behind.history.map(\.id) == (1...10).map(String.init))
    #expect(live.queue?.queue.isEmpty == true)
  }

  @Test("translation and romanization are independent and appear in the phone's order")
  func alternates() throws {
    let payload = #"""
    {"trackId":"v","lines":[
      {"text":"ABC","startMs":0,"translation":"Letters","romanized":"A B C"},
      {"text":"XYZ","startMs":20,"translation":"","romanized":"X Y Z"}
    ]}
    """#
    let lyrics = try JSONDecoder().decode(Lyrics.self, from: Data(payload.utf8))
    #expect(lyrics.jamTimed)
    var options = JamLyricOptions()
    options.available = JamLyricOptions.available(in: lyrics.lines)
    #expect(options.available == [.translation, .romanized])
    #expect(options.subtitle(for: lyrics.lines[0]) == "Letters")
    #expect(options.subtitle(for: lyrics.lines[1]).isEmpty)
    options.shown.insert(.romanized)
    #expect(options.subtitle(for: lyrics.lines[0]) == "Letters\nA B C")
    #expect(options.subtitle(for: lyrics.lines[1]) == "X Y Z")
    options.shown.remove(.translation)
    #expect(options.subtitle(for: lyrics.lines[0]) == "A B C")
  }

  @Test("balanced timed lines keep all UTF-16 characters and word timings across breaks and adjacent spaces")
  func balanced() throws {
    let parts = ["🌐AB", " ", "", " CD", "EF"]
    let words = try timedWords(parts)
    let original = parts.joined()
    let line = JamLyricText(original, words: words, breakAt: 5)
    #expect(line.text == "🌐AB\nCDEF")
    #expect(line.words?.map(\.text).joined() == line.text)
    #expect(line.words?.map(\.startMs) == words.map(\.startMs))
    #expect(line.words?.map(\.endMs) == words.map(\.endMs))
    let inside = JamLyricText(original, words: words, breakAt: 3)
    #expect(inside.words?.first?.text == "🌐A\nB")
    #expect(inside.words?.map(\.text).joined() == inside.text)
    for invalid in [-1, 0, 1, original.utf16.count] {
      #expect(JamLyricText(original, words: words, breakAt: invalid).text == original)
    }
    let mismatch = JamLyricText("Other", words: words, breakAt: 2)
    #expect(mismatch.text == "Other" && mismatch.words == words)
  }

  @Test("plain lyrics discard blank rows, a gap is a note and the author tag wins over the lyricist")
  func plain() throws {
    let payload = #"""
    {"trackId":"v","synced":"[lr:alt]\n[AU: Author ]","plain":" A \r\n\n B ","lines":[{"text":"","startMs":0}]}
    """#
    let lyrics = try JSONDecoder().decode(Lyrics.self, from: Data(payload.utf8))
    #expect(!lyrics.jamTimed)
    #expect(lyrics.jamPlainLines == ["A", "B"])
    #expect(lyrics.jamCredits == "Author")
    #expect(JamLyricText("").text == "♪")
  }

  private func timedWords(_ parts: [String]) throws -> [LyricWord] {
    let items: [[String: Any]] = parts.enumerated().map { ["text": $1, "startMs": $0, "endMs": $0 + 1] }
    return try JSONDecoder().decode([LyricWord].self, from: JSONSerialization.data(withJSONObject: items))
  }
}

@Suite("Guest artwork viewer")
struct GuestArtworkTests {
  let frame = CGRect(x: 50, y: 200, width: 300, height: 300)

  @Test("the collection page's insets center the cover and caption, with room for close on short screens")
  func layout() {
    let phone = JamArtworkLayout(size: CGSize(width: 402, height: 874), top: 62, bottom: 139)
    #expect(phone.frame == CGRect(x: 20, y: 185.5, width: 362, height: 362))
    let tablet = JamArtworkLayout(size: CGSize(width: 1366, height: 1024), top: 24, bottom: 20)
    #expect(tablet.frame == CGRect(x: 303, y: 102, width: 760, height: 760))
    let landscape = JamArtworkLayout(size: CGSize(width: 852, height: 393), top: 0, bottom: 21)
    #expect(landscape.frame.width == 180)
    #expect(landscape.frame.minY == 64)
  }

  @Test("a mosaic needs four distinct pictures, with the first picture filling a smaller set")
  func mosaic() {
    let a = Artwork(id: "A"), b = Artwork(id: "B"), c = Artwork(id: "C"), d = Artwork(id: "D")
    #expect(JamArtworkLayout.covers(nil, alternatives: []).isEmpty)
    #expect(JamArtworkLayout.covers(a, alternatives: []) == [a])
    #expect(JamArtworkLayout.covers(d, alternatives: [a, b, a, c]) == [a])
    #expect(JamArtworkLayout.covers(nil, alternatives: [b, b, a, c, d, Artwork(id: "E")]) == [b, a, c, d])
  }

  @Test("the viewer travels from the thumbnail without moving the whole page")
  func openAndClose() {
    let thumbnail = CGRect(x: 22, y: 124, width: 150, height: 150)
    var pose = JamArtworkPose()
    #expect(pose.picture(in: frame, from: thumbnail, radius: 9) == JamArtworkPlace(x: 22, y: 124, size: 150, radius: 9))
    #expect(pose.backdrop == 0 && pose.chrome == 0)
    pose.progress = 0.5
    let halfway = pose.picture(in: frame, from: thumbnail, radius: 9)
    #expect(halfway == JamArtworkPlace(x: 36, y: 162, size: 225, radius: 11.25))
    #expect(pose.chrome == 0 && pose.backdrop == 0.5)
    pose.progress = 1
    #expect(pose.picture(in: frame, from: thumbnail, radius: 9) == JamArtworkPlace(x: 50, y: 200, size: 300, radius: 12))
    #expect(pose.chrome == 1 && pose.aside == 1 && pose.backdrop == 1)
    pose.pull = 160
    #expect(pose.chrome == 0 && abs(pose.backdrop - 0.675) < 1e-6)
    #expect(pose.picture(in: frame, from: thumbnail, radius: 9).y == 360)
  }

  @Test("an artist banner starts at its centered square and a reduced-motion viewer stays in place")
  func bannerAndFade() {
    let banner = CGRect(x: 0, y: 20, width: 500, height: 300)
    let pose = JamArtworkPose()
    #expect(pose.picture(in: frame, from: banner, radius: 0) == JamArtworkPlace(x: 100, y: 20, size: 300, radius: 0))
    #expect(pose.picture(in: frame, from: nil, radius: 0) == JamArtworkPlace(x: 50, y: 200, size: 300, radius: 12))
  }

  @Test("a drag catches a double tap where it is drawn, retaining the detail under the finger")
  func caughtZoom() throws {
    let point = CGPoint(x: 120, y: 420)
    let zoom = JamArtworkTransform.fit.doubleTap(at: point, in: frame)
    let caught = JamArtworkTransform.fit.interpolated(to: zoom, progress: 0.4)
    let from = try #require(JamArtworkContact([point]))
    let to = try #require(JamArtworkContact([CGPoint(x: point.x + 10, y: point.y - 8)]))
    let drag = caught.moving(from: from, to: to, in: frame)
    #expect(caught == JamArtworkTransform(scale: 1.6, x: 48, y: -42))
    #expect(drag == JamArtworkTransform(scale: 1.6, x: 58, y: -50))
    let pose = JamArtworkPose(progress: 1, transform: drag)
    #expect(pose.aside == 0 && pose.picture(in: frame, from: nil, radius: 0).radius == 12)
  }

  @Test("double tap holds the tapped detail in place and a second returns to fit")
  func doubleTap() {
    let location = CGPoint(x: 120, y: 420)
    let zoom = JamArtworkTransform.fit.doubleTap(at: location, in: frame)
    #expect(zoom == JamArtworkTransform(scale: 2.5, x: 120, y: -105))
    #expect(zoom.doubleTap(at: .zero, in: frame) == .fit)
  }

  @Test("double taps on the backdrop keep zoomed artwork within reach in narrow windows")
  func backdropDoubleTap() {
    for (size, point) in [
      (CGSize(width: 320, height: 1366), CGPoint(x: 160, y: 1300)),
      (CGSize(width: 1024, height: 386), CGPoint(x: 960, y: 180)),
    ] {
      let frame = JamArtworkLayout(size: size, top: 24, bottom: 139).frame
      let zoom = JamArtworkTransform.fit.doubleTap(at: point, in: frame)
      let art = JamArtworkPose(progress: 1, transform: zoom).picture(in: frame, from: nil, radius: 0)
      let picture = CGRect(x: art.x, y: art.y, width: art.size, height: art.size)
      #expect(picture.intersects(CGRect(origin: .zero, size: size)))
      #expect(zoom == zoom.resting(in: frame))
      #expect(zoom.doubleTap(at: point, in: frame) == .fit)
    }
  }

  @Test("moving midpoint preserves the detail underneath and one remaining finger can pan it")
  func handoff() throws {
    let start = JamArtworkTransform(scale: 3, x: 30, y: 60)
    let pinch = try pair(260, 440, 120)
    let wider = try pair(275, 430, 160)
    let zoom = start.moving(from: pinch, to: wider, in: frame)
    #expect(zoom.scale == 4)
    #expect(frame.midX + zoom.x + 10 * zoom.scale == 275)
    #expect(frame.midY + zoom.y + 10 * zoom.scale == 430)
    for x: CGFloat in [195, 355] {
      let panned = try zoom.moving(from: finger(x, 430), to: finger(x - 8, 435), in: frame)
      #expect(panned == JamArtworkTransform(scale: 4, x: zoom.x - 8, y: zoom.y + 5))
      #expect(panned.moving(from: wider, to: wider, in: frame) == panned)
    }
    #expect(JamArtworkContact([]) == nil)
    #expect(JamArtworkContact([.zero, .zero, .zero]) == nil)
    #expect(JamArtworkContact([.zero, .zero])?.span == 16)
  }

  @Test("a pinch reverses immediately at maximum zoom and returns to center only on release at 1x")
  func limits() throws {
    let from = try pair(200, 350, 40)
    let wide = try pair(200, 350, 240)
    let close = try pair(200, 350, 216)
    let zoom = JamArtworkTransform.fit.moving(from: from, to: wide, in: frame)
    #expect(zoom.scale == 5)
    #expect(zoom.moving(from: wide, to: close, in: frame).scale == 4.5)
    let offset = JamArtworkTransform(scale: 2, x: 160, y: -100)
    let last = try offset.moving(from: pair(160, 450, 160), to: pair(160, 450, 80), in: frame)
    #expect(last == JamArtworkTransform(scale: 1, x: 60, y: 0))
    #expect(last.resting(in: frame) == .fit)
  }

  @Test("a zoomed corner moves freely but cannot be pushed away from outside")
  func boundaries() throws {
    let start = JamArtworkTransform(scale: 2.5, x: -180, y: 40)
    let dragged = try start.moving(from: finger(360, 350), to: finger(30, 350), in: frame)
    #expect(dragged.x == -510)
    #expect(dragged.resting(in: frame) == JamArtworkTransform(scale: 2.5, x: -375, y: 40))
    let corner = JamArtworkTransform(scale: 2, x: -300, y: 300)
    let outside = try finger(360, 100)
    let farther = try finger(20, 700)
    let nearer = try finger(382, 80)
    #expect(corner.moving(from: outside, to: farther, in: frame) == corner)
    #expect(corner.moving(from: outside, to: nearer, in: frame) == JamArtworkTransform(scale: 2, x: -278, y: 280))
  }

  @Test("only a fresh downward drag at fit dismisses with an 88pt pull or a quick flick of at least 28pt")
  func dismissal() throws {
    let start = try finger(120, 240), down = try finger(122, 251), side = try finger(160, 251)
    let pinch = try pair(120, 240, 70)
    #expect(JamArtworkTransform.fit.startsDismissal(from: start, to: down))
    #expect(!JamArtworkTransform.fit.startsDismissal(from: down, to: start))
    #expect(!JamArtworkTransform.fit.startsDismissal(from: start, to: side))
    #expect(!JamArtworkTransform.fit.startsDismissal(from: pinch, to: down))
    #expect(!JamArtworkTransform(scale: 2).startsDismissal(from: start, to: down))
    #expect(JamArtworkTransform.dismisses(distance: 88, elapsed: 0.6))
    #expect(JamArtworkTransform.dismisses(distance: 50, elapsed: 0.055))
    #expect(!JamArtworkTransform.dismisses(distance: 50, elapsed: 0.2))
    #expect(!JamArtworkTransform.dismisses(distance: 27, elapsed: 0.005))
  }

  private func pair(_ x: CGFloat, _ y: CGFloat, _ span: CGFloat) throws -> JamArtworkContact {
    try #require(JamArtworkContact([CGPoint(x: x - span / 2, y: y), CGPoint(x: x + span / 2, y: y)]))
  }

  private func finger(_ x: CGFloat, _ y: CGFloat) throws -> JamArtworkContact {
    try #require(JamArtworkContact([CGPoint(x: x, y: y)]))
  }
}

@Suite("Guest skip gestures")
struct GuestSkipTests {
  private func song(_ id: String, _ state: QueueEntryState = .ready, blocked: Bool = false) -> QueueEntry {
    QueueEntry(id: id, trackId: "same-song", durationMs: 30_000, state: state, blocked: blocked)
  }

  private func preview(_ queue: SessionQueue, current: String? = "now",
                       repeat mode: RepeatMode = .off, autoplay: Bool = true) -> JamSkipEntries {
    let state = SessionState(current: current.map { song($0) }, shuffle: true, repeat: mode, autoplay: autoplay)
    return JamSkipEntries(JamSnapshot(version: 1, queueVersion: 1, serverTime: 0, hostName: "Host", members: [],
                                      deviceName: "Room", volume: 1, state: state, queue: queue))
  }

  @Test("a manual addition precedes shuffled context, skipping failed and blocked entries")
  func upcoming() {
    let queue = SessionQueue(manual: [song("unavailable", .failed), song("request", .preparing)],
                             queue: [song("restricted", blocked: true), song("second"), song("third")],
                             autoplayQueue: [song("suggestion")])
    let entries = preview(queue, repeat: .one)
    #expect(entries.next?.id == "request")
    #expect(entries.ahead?.id == "second")
    #expect(entries.target.canAdvance)
    #expect(preview(queue, current: nil).next == nil)
    #expect(!preview(queue, current: nil).target.canAdvance)
  }

  @Test("the host's private repeat cycle takes precedence over suggestions")
  func repeatCycle() {
    let queue = SessionQueue(autoplayQueue: [song("suggestion")])
    #expect(preview(queue).next?.id == "suggestion")
    #expect(!preview(queue, autoplay: false).target.canAdvance)
    let rollover = preview(queue, repeat: .all)
    #expect(rollover.next == nil && rollover.ahead == nil)
    #expect(rollover.target.canAdvance)
    let drag = JamSkipDrag(target: rollover.target)
    #expect(drag.offset(-200, width: 440) > -36)
    #expect(drag.release(-200, velocity: 0) == .next)
  }

  @Test("another guest changing either endpoint invalidates a slide even for duplicate tracks")
  func stale() {
    let queue = SessionQueue(queue: [song("next"), song("after")])
    let initial = preview(queue).target
    #expect(preview(queue, current: "new").target != initial)
    #expect(preview(SessionQueue(queue: queue.queue.reversed())).target != initial)
    #expect(preview(SessionQueue(queue: [song("next")])).target == initial)
  }

  @Test("a swipe follows the finger within one page, resisting where there is no song")
  func travel() {
    let drag = JamSkipDrag(target: preview(SessionQueue(queue: [song("next")])).target)
    #expect(drag.offset(-120, width: 400) == -120)
    #expect(drag.offset(-600, width: 400) == -400)
    #expect(drag.offset(125, width: 400) > 0 && drag.offset(125, width: 400) < 36)
    #expect(drag.release(125, velocity: 0) == nil)
    #expect(drag.release(-80, velocity: 350) == nil)
    #expect(drag.release(-21, velocity: -721) == .next)
    #expect(JamSkipDrag.duration(remaining: 300, velocity: 0) == 0.26)
    #expect(JamSkipDrag.duration(remaining: 120, velocity: -900) == 0.2)
    #expect(JamSkipDrag.duration(remaining: 45, velocity: -1900) == 0.14)
  }

  @Test("the song before is the last playable one the session shared")
  func back() {
    let entries = preview(SessionQueue(playedInCycle: [song("first"), song("second"), song("gone", .failed)]))
    #expect(entries.previous?.id == "second" && entries.target.previous == "second")
    #expect(preview(SessionQueue(playedInCycle: [song("first")]), current: nil).previous == nil)
    let drag = JamSkipDrag(target: entries.target)
    #expect(drag.offset(125, width: 400) == 125 && drag.release(125, velocity: 0) == .previous)
    #expect(drag.release(125, velocity: -400) == nil)
  }

  @Test("a strip caught while it moves carries on from where it is")
  func caught() {
    let both = preview(SessionQueue(queue: [song("next")], playedInCycle: [song("before")])).target
    #expect(JamSkipDrag(target: both, start: 250).offset(-30, width: 400) == 220)
    #expect(JamSkipDrag(target: both, start: 250).offset(300, width: 400) == 400)
    let alone = preview(SessionQueue()).target
    let drag = JamSkipDrag(target: alone, start: 20)
    #expect(drag.offset(-12, width: 400) == 8 && drag.offset(0, width: 400) == 20)
    #expect(drag.offset(400, width: 400) < 36)
  }

  @Test("releasing a caught mid-flight strip accounts for start when completing, cancelling, or reversing")
  func caughtRelease() {
    let both = preview(SessionQueue(queue: [song("next")], playedInCycle: [song("before")])).target
    let alone = preview(SessionQueue()).target

    // Completing in start's direction.
    #expect(JamSkipDrag(target: both, start: -50).release(-20, velocity: 0) == .next)
    #expect(JamSkipDrag(target: both, start: -15).release(-10, velocity: -800) == .next)
    #expect(JamSkipDrag(target: both, start: 250).release(10, velocity: 0) == .previous)
    #expect(JamSkipDrag(target: both, start: 250).release(-20, velocity: 0) == .previous)

    // Cancelling back toward center without falsely skipping forward or backward.
    #expect(JamSkipDrag(target: both, start: 250).release(-30, velocity: -400) == nil)
    #expect(JamSkipDrag(target: both, start: 250).release(-200, velocity: 0) == nil)
    #expect(JamSkipDrag(target: both, start: -80).release(90, velocity: 200) == nil)
    #expect(JamSkipDrag(target: both, start: 250).release(-100, velocity: -900) == nil)

    // Reversing across center or double-skipping with a fast flick.
    #expect(JamSkipDrag(target: both, start: 250).release(-320, velocity: -100) == .next)
    #expect(JamSkipDrag(target: both, start: 100).release(-130, velocity: -800) == .next)
    #expect(JamSkipDrag(target: both, start: 100).release(-80, velocity: -900) == .next)
    #expect(JamSkipDrag(target: both, start: -250).release(320, velocity: 100) == .previous)
    #expect(JamSkipDrag(target: both, start: -100).release(80, velocity: 900) == .previous)

    // Missing endpoints still refuse to skip.
    #expect(JamSkipDrag(target: alone, start: 250).release(10, velocity: 0) == nil)
    #expect(JamSkipDrag(target: alone, start: -250).release(-10, velocity: 0) == nil)
  }

  @Test("each pan takes only its own direction")
  func axes() {
    #expect(JamPanLimits.skipCover.takes(CGSize(width: -14, height: 0)) == nil)
    #expect(JamPanLimits.skipCover.takes(CGSize(width: -15, height: 0)) == true)
    #expect(JamPanLimits.skipCover.takes(CGSize(width: 30, height: 14)) == false)
    #expect(JamPanLimits.dismiss.takes(CGSize(width: 3, height: 9)) == true)
    #expect(JamPanLimits.dismiss.takes(CGSize(width: 15, height: 9)) == false)
    #expect(JamPanLimits.dismiss.takes(CGSize(width: 0, height: -11)) == false)
    #expect(JamPanLimits.pullUp.takes(CGSize(width: 3, height: -9)) == true)
    #expect(JamPanLimits.pullUp.takes(CGSize(width: 3, height: 11)) == false)
    #expect(JamPanLimits.skipTitle.takes(CGSize(width: -13, height: 2)) == true)
    #expect(JamPanLimits.closePane.takes(CGSize(width: -15, height: 0)) == false)
    #expect(JamPanLimits.closePane.takes(CGSize(width: 15, height: 0)) == true)
    let rtlClose = JamPanLimits.closePane.mirrored(true)
    #expect(JamPanLimits.closePane.mirrored(false) == .closePane)
    #expect(rtlClose.takes(CGSize(width: -15, height: 0)) == true)
    #expect(rtlClose.takes(CGSize(width: 15, height: 0)) == false)
    #expect(rtlClose.takes(CGSize(width: -10, height: 13)) == false)
    #expect(JamPlayerLayout.opens(distance: 65, velocity: 0) && JamPlayerLayout.opens(distance: 20, velocity: -510))
    #expect(!JamPlayerLayout.opens(distance: 20, velocity: 0) && !JamPlayerLayout.opens(distance: 200, velocity: 400))
  }
}
