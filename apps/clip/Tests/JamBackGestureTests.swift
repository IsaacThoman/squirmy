import Foundation
import Testing
@testable import SquirmyRemote

@Suite("Back gestures on pushed pages")
struct JamBackGestureTests {
  @Test("choose one direction away from the screen edge, even when a slow drag starts at zero")
  func direction() {
    func begin(_ x: CGFloat, _ y: CGFloat, edge: CGFloat = 100) -> JamBackGesture? {
      JamBackGesture.begin(translation: CGPoint(x: x, y: y), velocity: CGPoint(x: 0, y: 5), fromEdge: edge)
    }
    #expect(begin(8, 2, edge: 23) == nil)
    #expect(begin(8, 2, edge: 24) == .across)
    #expect(begin(2, 8) == .down)
    #expect(begin(0, 0) == .down)
    #expect(begin(3, 3) == nil)
    #expect(begin(-10, 1) == nil)
    #expect(begin(0, -10) == nil)
  }

  @Test("rails, lists scrolled below the top and rebounding scrolls keep their gestures")
  func lists() {
    func allows(_ axis: JamBackGesture, _ x: CGFloat, _ y: CGFloat, bounce: Bool = false, refresh: Bool = false) -> Bool {
      axis.allowsScroll(offset: CGPoint(x: x, y: y), horizontal: true, vertical: true, bouncing: bounce, refreshable: refresh)
    }
    #expect(allows(.across, 0, 200))
    #expect(!allows(.across, 15, 0))
    #expect(allows(.down, 200, 0.5))
    #expect(!allows(.down, 0, 1))
    #expect(!allows(.down, 0, -12, bounce: true))
    #expect(!allows(.down, 0, 0, refresh: true))
    #expect(allows(.down, 0, 0))
  }

  @Test("a flick finishes a short drag, but reversing and letting go cancels it")
  func release() {
    let size = CGSize(width: 400, height: 800)
    let pull = JamBackGesture.down
    #expect(pull.progress(CGPoint(x: 0, y: -12), size: size) == 0)
    #expect(pull.progress(CGPoint(x: 0, y: 200), size: size) == 0.25)
    #expect(pull.progress(CGPoint(x: 0, y: 840), size: size) == 1)
    #expect(!pull.finishes(CGPoint(x: 0, y: 210), velocity: .zero, size: size))
    #expect(pull.finishes(CGPoint(x: 0, y: 100), velocity: CGPoint(x: 0, y: 650), size: size))
    #expect(!pull.finishes(CGPoint(x: 0, y: 344), velocity: CGPoint(x: 0, y: -400), size: size))
    #expect(JamBackGesture.across.finishes(CGPoint(x: 201, y: 0), velocity: .zero, size: size))
    #expect(!JamBackGesture.across.finishes(CGPoint(x: 199, y: 0), velocity: .zero, size: size))
  }
}
