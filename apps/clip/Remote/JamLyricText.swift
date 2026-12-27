import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// Main and remote offer one menu, with either or both of these choices.
struct JamLyricOptions: Equatable {
  enum Alternate: String, CaseIterable {
    case translation = "Translation"
    case romanized = "Romanization"

    func text(in line: LyricLine) -> String? {
      let value = self == .translation ? line.translation : line.romanized
      return value?.isEmpty == false ? value : nil
    }
  }

  var available = [Alternate]()
  var shown: Set<Alternate> = [.translation]

  static func available(in lines: [LyricLine]) -> [Alternate] {
    Alternate.allCases.filter { field in lines.contains { field.text(in: $0) != nil } }
  }

  func subtitle(for line: LyricLine) -> String {
    available.filter { shown.contains($0) }.compactMap { $0.text(in: line) }.joined(separator: "\n")
  }
}

extension Lyrics {
  /// Instrumental gaps by themselves are not a set of lyrics to follow.
  var jamTimed: Bool { lines.contains { !$0.text.isEmpty } }

  var jamPlainLines: [String] {
    (plain ?? "").split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
  }

  var jamCredits: String? {
    guard let synced else { return nil }
    let rows = synced.split(whereSeparator: \.isNewline)
    for tag in ["[au:", "[lr:"] {
      for row in rows where row.prefix(tag.count).lowercased() == tag {
        guard let end = row.firstIndex(of: "]") else { continue }
        let credit = row[..<end].dropFirst(tag.count).trimmingCharacters(in: .whitespaces)
        if !credit.isEmpty { return credit }
      }
    }
    return nil
  }
}

/// A Core Text break is a UTF-16 offset into the whole line. Apply it to the
/// matching word too, so the words stay in exactly the same place as they light.
struct JamLyricText: Equatable {
  let text: String
  let words: [LyricWord]?

  init(_ text: String, words: [LyricWord]? = nil, breakAt offset: Int? = nil) {
    guard let offset, offset > 0, offset < text.utf16.count,
          let index = String.Index(text.utf16.index(text.utf16.startIndex, offsetBy: offset), within: text),
          words?.isEmpty != false || words?.map(\.text).joined().utf16.elementsEqual(text.utf16) == true else {
      self.text = text.isEmpty ? "♪" : text
      self.words = words
      return
    }
    let left = text[..<index].lastIndex { !$0.isWhitespace }.map { text.index(after: $0) } ?? text.startIndex
    let right = text[index...].firstIndex { !$0.isWhitespace } ?? text.endIndex
    self.text = String(text[..<left]) + "\n" + String(text[right...])
    let drop = left.utf16Offset(in: text)..<right.utf16Offset(in: text)
    var cursor = 0
    self.words = words?.map { word in
      var copy = word
      var units = [UInt16]()
      for unit in word.text.utf16 {
        if cursor == offset { units.append(10) }
        if !drop.contains(cursor) { units.append(unit) }
        cursor += 1
      }
      copy.text = String(decoding: units, as: UTF16.self)
      return copy
    }
  }

  // Preserve punctuation and spacing even when a server normalizes the line
  // separately from the timed words. Never restart a search at the first word.
  struct Run: Equatable {
    let text: String
    let word: Int?
  }

  var runs: [Run] {
    var runs = [Run]()
    var start = text.startIndex
    for (index, word) in (words ?? []).enumerated() where !word.text.isEmpty {
      guard let range = text.range(of: word.text, options: .literal, range: start..<text.endIndex) else { continue }
      if start < range.lowerBound { runs.append(Run(text: String(text[start..<range.lowerBound]), word: nil)) }
      runs.append(Run(text: String(text[range]), word: index))
      start = range.upperBound
    }
    if start < text.endIndex { runs.append(Run(text: String(text[start...]), word: nil)) }
    return runs
  }
}

/// Like lyrics.ts, the page moves to the new offset immediately for short
/// moves, with one translation keeping all the lines where the reader saw them.
struct JamLyricScroll {
  enum Move: Equatable {
    case stay, jump, scroll, wave(CGFloat)
  }

  // Like springRemaining in lyrics.ts, follow the song's clock even if the
  // display misses a frame. The next line can take over this offset mid-wave.
  private static let waveDuration = 0.9
  static let wave = JamMotionValue.Curve.timing(duration: waveDuration) { progress in
    let time = progress * waveDuration
    let rate = 2 * Double.pi / 0.5
    let decay = rate * 0.82
    let ring = (rate * rate - decay * decay).squareRoot()
    return 1 - exp(-decay * time) * (cos(ring * time) + decay / ring * sin(ring * time))
  }

  private var offset: CGFloat = 0
  private var run: CGFloat = 0
  private var heading: FloatingPointSign?
  private var last: Int?
  private var readAhead = false

  mutating func hide() {
    last = nil
    readAhead = false
  }

  mutating func grab() {
    readAhead = true
    run = 0
    heading = nil
  }

  /// Only a turn by hand changes the transport. Ignore bounce at either edge.
  mutating func moved(to next: CGFloat, limit: CGFloat, reading: Bool) -> Bool? {
    let step = next - offset
    defer { offset = next }
    guard reading, step != 0, offset >= 0, offset <= limit, next >= 0, next <= limit else { return nil }
    run = run.sign == step.sign ? run + step : step
    guard abs(run) >= 12, heading != run.sign else { return nil }
    heading = run.sign
    return run > 0
  }

  mutating func follow(index: Int, to target: CGFloat, height: CGFloat, shift: CGFloat, animate: Bool,
                       visible: Bool = true, at current: CGFloat? = nil) -> Move {
    // A seek can interrupt UIKit's animated scroll between two geometry reports.
    let delta = target - (current ?? offset)
    defer {
      // Position the prepared song while hidden. Its first visible line
      // may already have moved on and must land without a second wave.
      last = visible ? index : nil
      readAhead = false
    }
    // A resize for the same line, including showing a translation, should
    // place it directly. A new line may arrive before its predecessor settles.
    guard abs(delta) >= 1 else { return .stay }
    guard visible, animate, let last, last != index || readAhead else { return .jump }
    let reach = height * 0.6
    guard abs(delta) <= reach else { return .scroll }
    return .wave(min(reach, max(-reach, delta + shift)))
  }
}
