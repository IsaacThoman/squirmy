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
struct JamLyricText {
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
}
