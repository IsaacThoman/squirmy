import CoreGraphics
import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Guest lyrics edge cases")
struct JamLyricEdgeTests {
  private func timedWords(_ entries: [(text: String, startMs: Int)]) throws -> [LyricWord] {
    let rows: [[String: Any]] = entries.map { ["text": $0.text, "startMs": $0.startMs, "endMs": $0.startMs + 200] }
    return try JSONDecoder().decode([LyricWord].self, from: JSONSerialization.data(withJSONObject: rows))
  }

  @Test("word matching normalizes curly and straight quotes while preserving line text")
  func quoteNormalization() throws {
    let words = try timedWords([
      ("Don't", 0), ("say", 300), ("\"never\"", 600), ("'again'", 900),
    ])
    let line = JamLyricText("Don’t say “never” ‘again’!", words: words)
    #expect(line.runs == [
      .init(text: "Don’t", word: 0),
      .init(text: " ", word: nil),
      .init(text: "say", word: 1),
      .init(text: " ", word: nil),
      .init(text: "“never”", word: 2),
      .init(text: " ", word: nil),
      .init(text: "‘again’", word: 3),
      .init(text: "!", word: nil),
    ])

    let reverseWords = try timedWords([("It’s", 0), ("“fine”", 300)])
    let reverse = JamLyricText("It's \"fine\"", words: reverseWords)
    #expect(reverse.runs == [
      .init(text: "It's", word: 0),
      .init(text: " ", word: nil),
      .init(text: "\"fine\"", word: 1),
    ])

    // Do not slice through a decomposed grapheme cluster.
    let accentWords = try timedWords([("cafe", 0)])
    let accented = JamLyricText("cafe\u{0301}", words: accentWords)
    #expect(accented.runs == [.init(text: "cafe\u{0301}", word: nil)])
  }

  @Test("whitespace-only timed lines are treated as gaps and never produce broken ranges")
  func whitespaceTimedLines() throws {
    let payload = #"""
    {
      "trackId": "t1",
      "plain": "First line\nSecond line",
      "lines": [
        {"text": "   ", "startMs": 0},
        {"text": "\t \n", "startMs": 1000}
      ]
    }
    """#
    let whitespaceOnly = try JSONDecoder().decode(Lyrics.self, from: Data(payload.utf8))
    #expect(!whitespaceOnly.jamTimed)
    #expect(whitespaceOnly.jamPlainLines == ["First line", "Second line"])

    let blankWords = try timedWords([("   ", 0)])
    let blankLine = JamLyricText("   ", words: blankWords, breakAt: 1)
    #expect(blankLine.text == "♪")
    #expect(blankLine.words == nil)
    #expect(blankLine.runs == [.init(text: "♪", word: nil)])

    let degenerateBreak = JamLyricText("   Hello", breakAt: 1)
    #expect(degenerateBreak.text == "   Hello")

    let mixedWords = try timedWords([("Hello", 0), ("   ", 200), ("world", 400)])
    let mixed = JamLyricText("Hello world", words: mixedWords)
    #expect(mixed.runs == [
      .init(text: "Hello", word: 0),
      .init(text: " ", word: nil),
      .init(text: "world", word: 2),
    ])
  }

  @Test("credits strip UTF-8 BOM and leading horizontal whitespace")
  func creditsWithBomAndIndentation() throws {
    let bom = Lyrics(trackId: "a", synced: "\u{FEFF}[au: Maya Lin]\n[00:01.00]Hello")
    #expect(bom.jamCredits == "Maya Lin")

    let indented = Lyrics(trackId: "b", synced: "  \t [lr: Jordan]\n\u{FEFF}  [AU: Alex Rivera ]")
    #expect(indented.jamCredits == "Alex Rivera")

    let fallback = Lyrics(trackId: "c", synced: "\u{FEFF}[au:   ]\n\t [lr: Samira ]")
    #expect(fallback.jamCredits == "Samira")

    let lyricBody = Lyrics(trackId: "d", synced: "[00:01.00] [au: Not a header]")
    #expect(lyricBody.jamCredits == nil)
  }

  @Test("simultaneous words share one timing step and keep their fade animation")
  func simultaneousWordTiming() throws {
    let words = try timedWords([
      ("One", 1000),
      ("Two", 2000),
      ("Three", 2000),
      ("Four", 3000),
    ])
    let timing = JamLyricTiming(words)
    #expect(timing.wordSteps == [0, 1, 1, 2])
    #expect(timing.stepStartsMs == [1000, 2000, 3000])
    #expect(timing.stepsStarted(at: 999) == 0)
    #expect(timing.stepsStarted(at: 1000) == 1)
    #expect(timing.stepsStarted(at: 2000) == 2)
    #expect(timing.nextStartMs(after: 1) == 2000)
    #expect(timing.nextStartMs(after: 2) == 3000)
    #expect(timing.nextStartMs(after: 3) == nil)

    // Advancing across two words with identical startMs increments step by 1 and fades.
    #expect(JamLyricTiming.shouldFade(from: 1, to: 2, sameClock: true, running: true, reduceMotion: false))
    #expect(!JamLyricTiming.shouldFade(from: nil, to: 2, sameClock: true, running: true, reduceMotion: false))
    #expect(!JamLyricTiming.shouldFade(from: 1, to: 2, sameClock: false, running: true, reduceMotion: false))
    #expect(!JamLyricTiming.shouldFade(from: 1, to: 2, sameClock: true, running: false, reduceMotion: false))
    #expect(!JamLyricTiming.shouldFade(from: 1, to: 2, sameClock: true, running: true, reduceMotion: true))
    #expect(!JamLyricTiming.shouldFade(from: 2, to: 2, sameClock: true, running: true, reduceMotion: false))

    // Out-of-order word timestamps group with the preceding start time.
    let unordered = JamLyricTiming(try timedWords([("A", 2000), ("B", 1500), ("C", 3000)]))
    #expect(unordered.wordSteps == [0, 0, 1])
    #expect(unordered.stepStartsMs == [2000, 3000])
  }

  @Test("scroll follow clamps targets against the bottom limit so waves never overshoot")
  func scrollFollowClampsAtBottom() {
    var scroll = JamLyricScroll()
    #expect(scroll.follow(index: 8, to: 960, height: 400, shift: 0, animate: true, at: 960, limit: 1000) == .stay)
    // Next line requests 1080, clamped to 1000 -> delta is 40, not 120.
    #expect(scroll.follow(index: 9, to: 1080, height: 400, shift: 0, animate: true, at: 960, limit: 1000) == .wave(40))
    // Already at the bottom limit -> further lines beyond limit stay put without a spurious wave.
    #expect(scroll.follow(index: 10, to: 1140, height: 400, shift: 0, animate: true, at: 1000, limit: 1000) == .stay)
  }

  @Test("lyric menu accessibility label and value track available and active display modes")
  func menuAccessibility() {
    var options = JamLyricOptions()
    #expect(options.accessibilityLabel == "Lyrics display")
    #expect(options.accessibilityValue == "Original")

    options.available = [.translation]
    #expect(options.accessibilityLabel == "Lyrics translation")
    #expect(options.accessibilityValue == "Translation")

    options.shown = []
    #expect(options.accessibilityValue == "Original")

    // Default shown [.translation] must still report Original when only romanization exists.
    options = JamLyricOptions(available: [.romanized], shown: [.translation])
    #expect(options.accessibilityLabel == "Lyrics romanization")
    #expect(options.accessibilityValue == "Original")

    options.shown.insert(.romanized)
    #expect(options.accessibilityValue == "Romanization")

    options.available = [.translation, .romanized]
    #expect(options.accessibilityLabel == "Lyrics translation and romanization")
    #expect(options.accessibilityValue == "Translation, Romanization")
  }
}
