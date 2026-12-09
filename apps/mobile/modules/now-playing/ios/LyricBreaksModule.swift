import ExpoModulesCore

#if os(iOS)
import CoreText
import UIKit

/** Where a lyric line in Japanese, Chinese or Korean breaks across two lines (`LyricBreaks.balanced`). */
public class LyricBreaksModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyLyricBreaks")

    Function("balanced") { (text: String, width: Double, fontScale: Double) -> [Int] in
      LyricBreaks.balanced(text, width: CGFloat(width), font: LyricBreaks.lineFont(fontScale: fontScale))
    }
  }
}

/**
 * A line of lyrics set without spaces breaks where it runs out of room, which can leave one or
 * two characters alone on the next line ("まだ帰らないひとの" / "ため"). Apple Music sets such a
 * line in two lines of about the same length, each ending where a phrase may (`candidates`). This
 * finds that break, measured in the lyrics' own type (`lineFont`), so the page can set the line
 * there. Lines that fit on one line, lines without such text, lines already broken and lines too
 * long for two are left to the system.
 */
enum LyricBreaks {
  /** Room left at the end of each line, so a line measured to fit is never wrapped again when drawn. */
  private static let slack: CGFloat = 0.97

  /**
   * React Native's font scale for each text size (`RCTAccessibilityManager`'s multipliers), which
   * is how JavaScript knows the reader's size: read from the JavaScript thread, where UIKit's own
   * setting can't be.
   */
  private static let scales: [(CGFloat, UIContentSizeCategory)] = [
    (0.823, .extraSmall), (0.882, .small), (0.941, .medium), (1, .large), (1.118, .extraLarge), (1.235, .extraExtraLarge),
    (1.353, .extraExtraExtraLarge), (1.786, .accessibilityMedium), (2.143, .accessibilityLarge), (2.643, .accessibilityExtraLarge),
    (3.143, .accessibilityExtraExtraLarge), (3.571, .accessibilityExtraExtraExtraLarge),
  ]

  /**
   * The lyrics' type as `LyricButton` draws it in SwiftUI: Large Title, bold, at the reader's text
   * size (`fontScale`, React Native's), with no cap.
   */
  static func lineFont(fontScale: Double) -> UIFont {
    let category = scales.min { abs($0.0 - CGFloat(fontScale)) < abs($1.0 - CGFloat(fontScale)) }?.1 ?? .large
    let size = UIFont.preferredFont(forTextStyle: .largeTitle, compatibleWith: UITraitCollection(preferredContentSizeCategory: category)).pointSize
    return UIFont.systemFont(ofSize: size, weight: .bold)
  }

  static func balanced(_ text: String, width: CGFloat, font: UIFont) -> [Int] {
    guard width > 0, !text.contains(where: \.isNewline), text.unicodeScalars.contains(where: isCJK) else { return [] }
    let room = width * slack
    let whole = measure(text, font: font)
    // One line, or more than two even at the best break: nothing to balance.
    guard whole > room, whole <= room * 2 else { return [] }
    let utf16 = Array(text.utf16)
    var best: (offset: Int, difference: CGFloat)?
    // Each line measured as it is set, without the spaces at the break (`withBreaks` drops them).
    for offset in Set(candidates(text)).sorted() {
      let start = String(utf16CodeUnits: Array(utf16[..<offset]), count: offset).trimmingCharacters(in: .whitespaces)
      let rest = String(utf16CodeUnits: Array(utf16[offset...]), count: utf16.count - offset).trimmingCharacters(in: .whitespaces)
      guard !start.isEmpty, !rest.isEmpty else { continue }
      let first = measure(start, font: font)
      let second = measure(rest, font: font)
      guard first <= room, second <= room else { continue }
      let difference = abs(first - second)
      if best == nil || difference < best!.difference { best = (offset, difference) }
    }
    return best.map { [$0.offset] } ?? []
  }

  /** The line's width set in `font`, as Core Text measures it (with its fallback fonts for these scripts). */
  private static func measure(_ text: String, font: UIFont) -> CGFloat {
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
    return CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
  }

  /**
   * Where the line may break, as UTF-16 offsets: between words (the system's word boundaries for
   * the text's language), never before closing punctuation or a one-character particle, which
   * belong to what precedes them, nor after an opening bracket.
   */
  static func candidates(_ text: String) -> [Int] {
    let string = text as NSString
    let range = CFRange(location: 0, length: string.length)
    let language = CFStringTokenizerCopyBestStringLanguage(text as CFString, range) ?? ("ja" as CFString)
    let locale = CFLocaleCreate(nil, CFLocaleIdentifier(rawValue: language))
    let tokenizer = CFStringTokenizerCreate(nil, text as CFString, range, kCFStringTokenizerUnitWordBoundary, locale)
    var breaks: [Int] = []
    while CFStringTokenizerAdvanceToNextToken(tokenizer) != [] {
      let token = CFStringTokenizerGetCurrentTokenRange(tokenizer)
      guard token.location > 0 else { continue }
      let word = string.substring(with: NSRange(location: token.location, length: token.length))
      // The whole character before the word, an emoji or other pair of UTF-16 units included.
      let before = string.substring(with: string.rangeOfComposedCharacterSequence(at: token.location - 1))
      if let first = word.first, closing.contains(first) { continue }
      if let last = before.last, opening.contains(last) { continue }
      // A particle (の, に, を …) stays with the word it follows.
      if word.count == 1, let only = word.first, particles.contains(only) { continue }
      breaks.append(token.location)
    }
    return breaks
  }

  private static let closing: Set<Character> = ["、", "。", "，", "．", "！", "？", "!", "?", ",", ".", "・", "…", "」", "』", "）", ")", "]", "】", "〉", "》", "ー", "ゃ", "ゅ", "ょ", "っ", "ャ", "ュ", "ョ", "ッ"]
  private static let opening: Set<Character> = ["「", "『", "（", "(", "[", "【", "〈", "《"]
  private static let particles: Set<Character> = ["の", "に", "を", "は", "が", "と", "で", "へ", "も", "や", "か", "ね", "よ"]

  private static func isCJK(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x3040...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF: return true
    default: return false
    }
  }
}
#else
// Expo registers this class on Apple platforms. The TV keeps the system's line breaks.
public class LyricBreaksModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyLyricBreaksUnavailable")
  }
}
#endif
