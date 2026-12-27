import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Guest lyrics interactions")
struct JamLyricTests {
  @Test("a hidden song prepares its place without animating the next reveal")
  func prepare() {
    var page = JamLyricScroll()
    _ = page.follow(index: 1, to: 80, height: 400, shift: 0, animate: true)
    #expect(page.follow(index: 2, to: 160, height: 400, shift: 30, animate: true, visible: false, at: 80) == .jump)
    #expect(page.follow(index: 3, to: 240, height: 400, shift: 0, animate: true, at: 160) == .jump)
    #expect(page.follow(index: 4, to: 320, height: 400, shift: 0, animate: true, at: 240) == .wave(80))
  }

  @Test("catch a distant seek at the current native offset and retry a clamped placement")
  func catchScroll() {
    var page = JamLyricScroll()
    _ = page.follow(index: 0, to: 0, height: 400, shift: 0, animate: true)
    #expect(page.follow(index: 12, to: 900, height: 400, shift: 0, animate: true) == .scroll)
    _ = page.moved(to: 300, limit: 1_600, reading: false)
    #expect(page.follow(index: 8, to: 600, height: 400, shift: 0, animate: true, at: 485) == .wave(115))
    #expect(page.follow(index: 8, to: 600, height: 400, shift: 50, animate: true, at: 530) == .jump)
    #expect(page.follow(index: 8, to: 600, height: 400, shift: 0, animate: true, at: 600) == .stay)
  }

  @Test("returning from Queue while reading ahead lands straight on the sung line")
  func reveal() {
    var page = JamLyricScroll()
    #expect(page.follow(index: 6, to: 700, height: 400, shift: 0, animate: true) == .jump)
    page.grab()
    _ = page.moved(to: 1_800, limit: 3_000, reading: true)
    page.hide()
    #expect(page.follow(index: 6, to: 700, height: 400, shift: 0, animate: true) == .jump)
    _ = page.moved(to: 700, limit: 3_000, reading: false)
    // A second reveal after the host has sought to a different line.
    page.hide()
    #expect(page.follow(index: 9, to: 980, height: 400, shift: 0, animate: true) == .jump)
  }

  @Test("nearby lines keep the spring's remaining displacement, capped at 60% of the viewport")
  func interrupt() {
    var page = JamLyricScroll()
    #expect(page.follow(index: 0, to: 0, height: 400, shift: 0, animate: true) == .stay)
    #expect(page.follow(index: 1, to: 120, height: 400, shift: 0, animate: true) == .wave(120))
    _ = page.moved(to: 120, limit: 1_200, reading: false)
    var spring = JamMotionValue(120)
    spring.animate(to: 0, JamLyricScroll.wave)
    spring.step(to: 0, frame: 0)
    spring.step(to: 0.12)
    #expect(spring.value > 54 && spring.value < 65)
    #expect(page.follow(index: 1, to: 120.4, height: 400, shift: spring.value, animate: true) == .stay)
    #expect(page.follow(index: 2, to: 210, height: 400, shift: spring.value, animate: true) == .wave(90 + spring.value))
    #expect(page.follow(index: 3, to: 360, height: 400, shift: spring.value, animate: true) == .wave(240))
    spring.step(to: 0.45)
    #expect(spring.value < 0 && spring.value > -2)
  }

  @Test("translation reflows and Reduce Motion jump, long seeks scroll and a short return springs")
  func follow() {
    var page = JamLyricScroll()
    _ = page.follow(index: 0, to: 0, height: 400, shift: 0, animate: true)
    #expect(page.follow(index: 3, to: 241, height: 400, shift: 10, animate: true) == .scroll)
    _ = page.moved(to: 241, limit: 1_200, reading: false)
    #expect(page.follow(index: 3, to: 320, height: 400, shift: 10, animate: true) == .jump)
    _ = page.moved(to: 320, limit: 1_200, reading: false)
    page.grab()
    _ = page.moved(to: 415, limit: 1_200, reading: true)
    #expect(page.follow(index: 3, to: 320, height: 400, shift: 0, animate: true) == .wave(-95))
    #expect(page.follow(index: 4, to: 485, height: 400, shift: 0, animate: false) == .jump)
    #expect(page.follow(index: 0, to: 0, height: 400, shift: 0, animate: false) == .jump)
  }

  @Test("only a deliberate turn while reading changes the transport, never the bounce at either edge")
  func transport() {
    var page = JamLyricScroll()
    #expect(page.moved(to: 90, limit: 200, reading: false) == nil)
    page.grab()
    #expect(page.moved(to: 100, limit: 200, reading: true) == nil)
    #expect(page.moved(to: 102, limit: 200, reading: true) == true)
    #expect(page.moved(to: 200, limit: 200, reading: true) == nil)
    #expect(page.moved(to: 260, limit: 200, reading: true) == nil)
    #expect(page.moved(to: 195, limit: 200, reading: true) == nil)
    #expect(page.moved(to: 184, limit: 200, reading: true) == nil)
    #expect(page.moved(to: 183, limit: 200, reading: true) == false)
    #expect(page.moved(to: -50, limit: 200, reading: true) == nil)
    #expect(page.moved(to: 0, limit: 200, reading: true) == nil)
  }

  @Test("word runs keep repeated words, blank words, punctuation and balanced breaks in place")
  func runs() throws {
    func words(_ parts: [String]) throws -> [LyricWord] {
      let rows: [[String: Any]] = parts.enumerated().map { ["text": $1, "startMs": $0, "endMs": $0 + 1] }
      return try JSONDecoder().decode([LyricWord].self, from: JSONSerialization.data(withJSONObject: rows))
    }
    let pair = JamLyricText("Écho, Écho!", words: try words(["Écho", "", "Écho"]))
    #expect(pair.runs.map(\.text) == ["Écho", ", ", "Écho", "!"])
    #expect(pair.runs.map(\.word) == [0, nil, 2, nil])
    let mixed = JamLyricText("🌿 青い空", words: try words(["🌿 ", "青い", "空"]), breakAt: 3)
    #expect(mixed.runs.map(\.text).joined() == "🌿\n青い空")
    #expect(mixed.runs.map(\.word) == [0, 1, 2])
  }
}
