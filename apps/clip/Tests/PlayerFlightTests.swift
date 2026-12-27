import CoreGraphics
import Foundation
import Testing
@testable import SquirmyRemote

@Suite("The player growing out of the mini-player")
struct PlayerFlightTests {
  private func run(_ value: inout JamMotionValue, from start: Double = 0, seconds: Double, each: (Double) -> Void = { _ in }) {
    var time = start
    while time <= start + seconds && value.moving {
      value.step(to: time)
      each(value.value)
      time += 1.0 / 120
    }
  }

  @Test("a critical spring arrives without passing its target, even thrown at it")
  func clamped() {
    for speed in [0.0, 4, 20, -6] {
      var value = JamMotionValue(0)
      value.animate(to: 1, .critical(330), velocity: speed)
      var highest = 0.0
      run(&value, seconds: 2) { highest = max(highest, $0) }
      #expect(highest <= 1 && value.value == 1 && !value.moving)
    }
  }

  @Test("reversing starts toward the new target immediately and catching stops the spring")
  func interrupted() {
    var value = JamMotionValue(0)
    value.animate(to: 1, .critical(290))
    run(&value, seconds: 0.08)
    let place = value.value, speed = value.velocity
    #expect(place > 0.1 && place < 0.9 && speed > 3)
    value.animate(to: 0, .critical(240))
    value.step(to: 5)
    #expect(value.value < place && value.value > place - 0.01)
    #expect(value.velocity < 0)
    value.set(place)
    #expect(!value.moving && value.velocity == 0)
  }

  @Test("a flick helps only when it points toward the chosen stop")
  func releaseDirection() {
    func firstStep(_ speed: Double) -> Double {
      var value = JamMotionValue(0.25)
      value.animate(to: 1, .critical(330), velocity: speed)
      value.step(to: 2, frame: 1.0 / 60)
      return value.value
    }
    #expect(firstStep(-5) == firstStep(0))
    #expect(firstStep(5) > firstStep(0) + 0.05)
  }

  @Test("the artwork and mini-player rebound at the same time at 60 and 120 Hz", arguments: [60, 120])
  func stripReturn(hz: Int) {
    // SwipeStrip's springBack from a 40-point pull, sampled every 100 ms.
    let expected = [-28.12831, -7.70790, 5.99707, 9.31273, 5.97477, 1.25166, -1.63851, -2.14088]
    for scale in [1.0, -0.2] {
      var value = JamMotionValue(-40 * scale)
      value.animate(to: 0, .stripReturn)
      let interval = 1.0 / Double(hz)
      var peak = 0.0
      for frame in 1...(3 * hz) where value.moving {
        value.step(to: 10 + Double(frame) * interval, frame: interval)
        peak = max(peak, value.value / scale)
        if frame.isMultiple(of: hz / 10) {
          let index = frame / (hz / 10) - 1
          if index < expected.count { #expect(abs(value.value / scale - expected[index]) < 0.0001) }
        }
      }
      #expect(abs(peak - 9.375) < 0.01)
      #expect(!value.moving && value.value == 0 && value.velocity == 0)
    }
  }

  @Test("a delayed frame advances a spring by at most 64 ms")
  func droppedFrame() {
    var spring = JamMotionValue(-40)
    spring.animate(to: 0, .stripReturn)
    spring.step(to: 0, frame: 0)
    var normal = spring
    normal.step(to: 0.064)
    spring.step(to: 0.32)
    #expect(spring.value == normal.value && spring.velocity == normal.velocity)
    spring.step(to: 0.356)
    #expect(abs(spring.value + 28.12831) < 0.0001)
  }

  @Test("the paused artwork springs past its size and settles, with an exact velocity")
  func bouncy() {
    var value = JamMotionValue(0.8)
    value.animate(to: 1, .playback)
    var highest = 0.0
    run(&value, seconds: 3) { highest = max(highest, $0) }
    #expect(highest > 1.005 && highest < 1.04 && value.value == 1)
    var slope = JamMotionValue(0.8)
    slope.animate(to: 1, .playback)
    slope.step(to: 0, frame: 0)
    slope.step(to: 0.05)
    let first = slope.value, speed = slope.velocity
    slope.step(to: 0.0501)
    #expect(abs((slope.value - first) / 0.0001 - speed) < 0.01)
  }

  @Test("time starts with the first frame, so a slow first layout skips nothing")
  func firstFrame() {
    var value = JamMotionValue(0)
    value.animate(to: 1, .timing(duration: 0.36, ease: JamMotionValue.easeInOutCubic))
    value.step(to: 900)
    #expect(value.value < 0.01)
    value.step(to: 900.18)
    #expect(abs(value.value - 0.5) < 0.1)
    value.step(to: 901)
    #expect(value.value == 1 && !value.moving)
  }

  @Test("the queue fades in before the artwork hands off to its row")
  func panelTiming() {
    var panels = JamPlayerPanels()
    panels.show(.queue, docked: false, animated: true)
    panels.step(to: 0, frame: 0)
    panels.step(to: 0.105, frame: 0)
    #expect(abs(panels.queueOpacity.value - 0.5) < 1e-6)
    #expect(panels.queue.value < 0.1 && panels.detail.value == panels.queue.value)
    panels.step(to: 0.21, frame: 0)
    #expect(panels.queueOpacity.value == 1 && panels.moving)
    panels.step(to: 0.36, frame: 0)
    #expect(panels.queue.value == 1 && panels.detail.value == 1 && !panels.moving)
  }

  @Test("a fast lyric and queue switch reverses the fade without delaying the cover")
  func reversePanels() {
    var panels = JamPlayerPanels()
    panels.show(.queue, docked: false, animated: true)
    panels.step(to: 0, frame: 0)
    panels.step(to: 0.105, frame: 0)
    panels.show(.lyrics, docked: false, animated: true)
    panels.step(to: 0.105, frame: 0)
    #expect(abs(panels.queueOpacity.value - 0.5) < 1e-6)
    panels.step(to: 0.21, frame: 0)
    #expect(abs(panels.queueOpacity.value - 0.25) < 1e-6)
    #expect(abs(panels.lyricsOpacity.value - 0.5) < 1e-6)
    panels.show(.queue, docked: false, animated: true)
    panels.step(to: 0.21, frame: 0)
    panels.step(to: 0.36, frame: 0)
    #expect(panels.detail.value == 1 && panels.queue.value < 1)
    #expect(panels.queueOpacity.value > 0.8 && panels.lyricsOpacity.value > 0)
    panels.step(to: 0.6, frame: 0)
    #expect(panels.queueOpacity.value == 1 && panels.lyricsOpacity.value == 0 && !panels.moving)
  }

  @Test("docked panels keep the full-size cover, and Reduce Motion cancels a fade immediately")
  func dockedAndReduced() {
    var panels = JamPlayerPanels()
    panels.show(.queue, docked: true, animated: true)
    panels.step(to: 0, frame: 0.04)
    #expect(panels.queueOpacity.value > 0 && panels.detail.value == 0 && panels.queue.value == 0)
    panels.show(.lyrics, docked: true, animated: false)
    #expect(panels.queueOpacity.value == 0 && panels.lyricsOpacity.value == 1 && !panels.moving)
    panels.show(.cover, docked: false, animated: false)
    #expect(panels.lyricsOpacity.value == 0 && panels.detail.value == 0 && !panels.moving)
  }

  @Test("lyrics wait for the last frame of the controls and a tap can reverse their fade")
  func transportFade() {
    var panels = JamPlayerPanels()
    panels.showTransport(false, animated: true)
    panels.step(to: 0, frame: 0)
    panels.step(to: 0.125, frame: 0)
    #expect(panels.transportOpacity.value == 0.5)
    var hidden = panels
    hidden.step(to: 0.249, frame: 0)
    #expect(hidden.transportOpacity.value > 0)
    hidden.step(to: 0.25, frame: 0)
    #expect(hidden.transportOpacity.value == 0 && !hidden.moving)
    panels.showTransport(true, animated: true)
    panels.step(to: 0.125, frame: 0)
    panels.step(to: 0.25, frame: 0)
    #expect(panels.transportOpacity.value == 0.75)
    panels.showTransport(true, animated: false)
    #expect(panels.transportOpacity.value == 1 && !panels.moving)
  }

  private let bubble = JamBubble(frame: CGRect(x: 21, y: 735, width: 360, height: 48), coverSize: 36, coverInset: 12, compact: false)
  private var stage: JamPlayerStage {
    let layout = JamPlayerLayout(width: 402, height: 874, tablet: false, fontScale: 1, deckHeight: 470)
    return JamPlayerStage(window: CGSize(width: 402, height: 874), top: 62, leading: 0, width: 402, deck: 470, layout: layout, corner: 40)
  }

  private func pose(_ lead: CGFloat, _ follow: CGFloat) -> JamPlayerPose {
    var pose = JamPlayerPose()
    pose.bubble = bubble
    pose.open(lead: lead, follow: follow)
    return pose
  }

  @Test("a swipe moves one screen, or just to the edge of the docked pane")
  func coverStrip() {
    #expect(stage.stripWidth(paneOpen: true) == 402)
    let layout = JamPlayerLayout(width: 1180, height: 820, tablet: true, fontScale: 1, deckHeight: 460)
    let landscape = JamPlayerStage(window: CGSize(width: 1200, height: 820), top: 24, leading: 8,
                                   width: 1180, deck: 460, layout: layout, corner: 0)
    #expect(landscape.docked)
    #expect(landscape.stripWidth(paneOpen: false) == 1200)
    #expect(landscape.stripWidth(paneOpen: true) == 1188 - layout.paneWidth)
  }

  @Test("collapsed, the panel, cover and mini-player line up exactly, and nothing covers its glass")
  func collapsed() {
    let rest = pose(0.008, 0.025)
    #expect(rest.panel(stage).frame == bubble.frame && rest.panel(stage).radius == 24)
    #expect(rest.cover(stage) == JamArtworkPlace(x: 33, y: 741, size: 36, radius: 5))
    #expect(rest.glass == 0 && rest.backdrop == 0 && rest.playerShown == 0 && rest.bubbleShown == 1)
    #expect(rest.bubbleTitle(stage) == 0)
  }

  @Test("open, it fills the window and the cover is where the page leaves room for it")
  func open() {
    let full = pose(1, 1)
    #expect(full.panel(stage).frame == CGRect(x: 0, y: 0, width: 402, height: 874) && full.panel(stage).radius == 0)
    #expect(full.page(stage) == 0 && full.glass == 0 && full.backdrop == 1 && full.playerShown == 1)
    let cover = full.cover(stage)
    #expect(cover == stage.placed(detail: 0))
    #expect(cover.x == 24 && cover.y == 94 && cover.size == 354)
  }

  @Test("on the way the cover stays inside the panel, with the page's title under it")
  func between() {
    var last = pose(0.008, 0.025).cover(stage)
    for step in 1...50 {
      let t = CGFloat(step) / 50
      // The lead spring is ahead of the one behind it.
      let now = pose(min(1, t * 1.15), t)
      let panel = now.panel(stage).frame, cover = now.cover(stage)
      #expect(panel.contains(CGRect(x: cover.x, y: cover.y, width: cover.size, height: cover.size)))
      #expect(cover.size >= last.size)
      let placed = stage.placed(detail: 0)
      #expect(now.page(stage) + placed.y + placed.size <= cover.y + cover.size + 0.001)
      last = cover
    }
  }

  @Test("the compact header and a paused cover keep their centre and corner")
  func detail() {
    let compact = stage.placed(detail: 1, pause: 0.8)
    #expect(compact == JamArtworkPlace(x: 24, y: 101, size: 54, radius: 9))
    let paused = stage.placed(detail: 0, pause: 0.8), playing = stage.placed(detail: 0)
    #expect(abs(paused.size - playing.size * 0.8) < 0.001)
    #expect(abs(paused.x + paused.size / 2 - playing.x - playing.size / 2) < 0.001)
    #expect(abs(paused.y + paused.size / 2 - playing.y - playing.size / 2) < 0.001)
  }

  @Test("a scrolled queue gives the cover back from where its row is, or fades it in at the header")
  func handoff() {
    var now = pose(1, 1)
    now.detail = 1
    now.queue = 1
    #expect(now.onQueue)
    now.shift = 100
    #expect(now.handoff(stage) == (100, 1))
    now.shift = -7 - 27
    #expect(now.handoff(stage).shift == -7 && now.handoff(stage).opacity == 0.5)
    now.shift = -400
    #expect(now.handoff(stage) == (0, 0))
    now.queue = 0
    #expect(!now.onQueue && now.handoff(stage).opacity == 1)
    // Closing with the queue open still brings the cover to the mini-player.
    now.queue = 1
    now.open(lead: 0.1, follow: 0.2)
    #expect(now.handoff(stage).opacity == 1)
  }

  @Test("without a mini-player to grow from, it only fades")
  func faded() {
    var now = JamPlayerPose()
    now.open(lead: 0.4, follow: 0.4)
    #expect(now.panel(stage).frame.size == stage.window && now.cover(stage) == stage.placed(detail: 0))
    #expect(now.playerShown == 1 && now.bubbleShown == 0 && now.page(stage) == 0)
  }
}
