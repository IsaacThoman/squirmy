import Foundation
#if os(iOS)
import UIKit

/**
 * The shape of a list, as JavaScript sends it with `setSnapshot`: its sections in order, each
 * with the ids of its rows. What each row and header shows comes separately (`ItemContent`), so
 * a change of one row's text sends that row and not the order of five hundred.
 */
struct ListSnapshot: Decodable, Equatable {
  let sections: [SectionSpec]
  /** The row or header the list rests on and goes back to (`homeRequest`); the top when absent. */
  let home: String?
  /** Let go between the two, the list settles on `home` or a screen above it (Apple Music's queue). */
  let snapsToHome: Bool?
  let bottomPadding: Double?
}

struct SectionSpec: Decodable, Equatable {
  let id: String
  /** The id of the section's heading, whose content comes as an item; none without one. */
  let header: String?
  let items: [String]
  /** How far the section's rows and heading stand in from the list's edges. */
  let inset: Double?
  /** Rows can be dragged to another place in the section (not out of it). */
  let reorder: Bool?
  /** Rows are cut off at the bottom of this section's pinned heading rather than show through it. */
  let clip: Bool?
  let pin: PinSpec?
  /** What the rows are: `queue` (a song of the queue) or `nowPlaying`. */
  let kind: String?
  /** What the heading is: `heading` or `toggles`. */
  let headerKind: String?
}

/**
 * How a section's heading sticks as the list scrolls. It pins to the top of the view, or under
 * the heading `below` names, and stays until the end of its section (`limit: "section"`) pushes
 * it off, or for good (`"none"`). `fades`: pushed under what is pinned above it, it fades out.
 */
struct PinSpec: Decodable, Equatable {
  let below: String?
  let limit: String?
  let fades: Bool?
}

/** A menu entry, as `MenuEntry` in `src/native/menuEntries.ts` (the same JSON `modules/menus` takes). */
struct MenuEntry: Decodable {
  let id: String
  let title: String
  let subtitle: String?
  let icon: String?
  let destructive: Bool?
  /** A submenu; with `inline`, its entries in a section of their own (SwiftUI's `Divider`). */
  let children: [MenuEntry]?
  let inline: Bool?
  /** What VoiceOver reads for a submenu, when its title is not enough. */
  let label: String?
}

struct CoverSpec: Decodable, Equatable {
  /** Resolved by JavaScript: the server's rendition, or a cover kept with a download. */
  let uri: String
  /** expo-image's cache key for the same source, so both share `SDImageCache.shared`. */
  let key: String?
  let thumbhash: String?
}

struct HeartSpec: Decodable, Equatable {
  let icon: String
  let label: String
  let selected: Bool
  /** `accent` (saved), `danger` (a failure) or `text`. */
  let tone: String?
}

struct ToggleSpec: Decodable, Equatable {
  let id: String
  let symbol: String
  let label: String
  let active: Bool
}

struct HeaderActionSpec: Decodable, Equatable {
  let id: String
  let label: String
  /** What VoiceOver reads, when the label is not enough ("Clear" → "Clear queue"). */
  let spoken: String?
}

struct AccessibilityActionSpec: Decodable, Equatable {
  let id: String
  let title: String
}

/**
 * What a row or heading shows. One flat shape for every kind, each kind reading its fields:
 * `queue` (a song of the queue), `nowPlaying` (the song playing, with its heart and menus),
 * `heading` (a section's title, quieter line, symbol and button), `toggles` (a row of toggles).
 */
struct ItemContent: Decodable, Equatable {
  let kind: String
  var title: String?
  var detail: String?
  /** `pending` (still loading), `faded` (will be skipped) or the normal text colour. */
  var titleTone: String?
  /** `faded`, or the quieter colour. */
  var detailTone: String?
  /** The cover fades: a song that will be skipped. */
  var faded: Bool?
  var cover: CoverSpec?
  /** What VoiceOver reads for the row's button. */
  var label: String?
  /** The row has a ⋯ menu, whose entries JavaScript gives when it opens. */
  var menu: Bool?
  var menuLabel: String?
  /** VoiceOver's custom actions; each is chosen as a menu entry of that id. */
  var actions: [AccessibilityActionSpec]?

  // nowPlaying
  /** In place of `detail`: what playback has to say, in the accent colour. */
  var status: String?
  var statusAction: String?
  var heart: HeartSpec?
  /** The title opens a menu of links (Go to album, Go to artist). */
  var links: Bool?
  var linksHint: String?

  // heading
  var symbol: String?
  var symbolTone: String?
  var action: HeaderActionSpec?

  // toggles
  var toggles: [ToggleSpec]?
}

struct ItemsUpdate: Decodable {
  let items: [String: ItemContent]
  let removed: [String]?
}

/** The palette rows are drawn in, from JavaScript's `useColors` (the artwork palette under Now Playing). */
struct ListTheme: Decodable, Equatable {
  var text = "#FFFFFF"
  var muted = "#FFFFFFBF"
  var quiet = "#FFFFFF94"
  var accent = "#FFFFFF"
  var onAccent = "#000000"
  var danger = "#FF8F87"
  var chip = "#FFFFFF29"
  var surface = "#FFFFFF24"
  var fadedTitle = "#FFFFFF99"
  var fadedCredit = "#FFFFFF8F"
  var fadedOpacity = 0.42

  init() {}

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let fallback = ListTheme()
    text = try container.decodeIfPresent(String.self, forKey: .text) ?? fallback.text
    muted = try container.decodeIfPresent(String.self, forKey: .muted) ?? fallback.muted
    quiet = try container.decodeIfPresent(String.self, forKey: .quiet) ?? fallback.quiet
    accent = try container.decodeIfPresent(String.self, forKey: .accent) ?? fallback.accent
    onAccent = try container.decodeIfPresent(String.self, forKey: .onAccent) ?? fallback.onAccent
    danger = try container.decodeIfPresent(String.self, forKey: .danger) ?? fallback.danger
    chip = try container.decodeIfPresent(String.self, forKey: .chip) ?? fallback.chip
    surface = try container.decodeIfPresent(String.self, forKey: .surface) ?? fallback.surface
    fadedTitle = try container.decodeIfPresent(String.self, forKey: .fadedTitle) ?? fallback.fadedTitle
    fadedCredit = try container.decodeIfPresent(String.self, forKey: .fadedCredit) ?? fallback.fadedCredit
    fadedOpacity = try container.decodeIfPresent(Double.self, forKey: .fadedOpacity) ?? fallback.fadedOpacity
  }

  private enum CodingKeys: String, CodingKey {
    case text, muted, quiet, accent, onAccent, danger, chip, surface, fadedTitle, fadedCredit, fadedOpacity
  }
}

/** The theme's colours as `UIColor`s, converted once per theme rather than per row. */
struct ListColors {
  let text: UIColor
  let muted: UIColor
  let quiet: UIColor
  let accent: UIColor
  let onAccent: UIColor
  let danger: UIColor
  let chip: UIColor
  let surface: UIColor
  let fadedTitle: UIColor
  let fadedCredit: UIColor
  let fadedOpacity: CGFloat

  init(_ theme: ListTheme) {
    text = UIColor(hex: theme.text)
    muted = UIColor(hex: theme.muted)
    quiet = UIColor(hex: theme.quiet)
    accent = UIColor(hex: theme.accent)
    onAccent = UIColor(hex: theme.onAccent)
    danger = UIColor(hex: theme.danger)
    chip = UIColor(hex: theme.chip)
    surface = UIColor(hex: theme.surface)
    fadedTitle = UIColor(hex: theme.fadedTitle)
    fadedCredit = UIColor(hex: theme.fadedCredit)
    fadedOpacity = CGFloat(theme.fadedOpacity)
  }

  func title(_ tone: String?) -> UIColor {
    switch tone {
    case "pending": return muted
    case "faded": return fadedTitle
    default: return text
    }
  }

  func detail(_ tone: String?) -> UIColor {
    tone == "faded" ? fadedCredit : muted
  }

  func heart(_ tone: String?) -> UIColor {
    switch tone {
    case "accent": return accent
    case "danger": return danger
    default: return text
    }
  }
}

extension UIColor {
  /** `#RRGGBB` or `#RRGGBBAA`, as the app's palettes write them. */
  convenience init(hex: String) {
    var value: UInt64 = 0
    let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    Scanner(string: digits).scanHexInt64(&value)
    if digits.count == 8 {
      self.init(
        red: CGFloat((value >> 24) & 0xFF) / 255, green: CGFloat((value >> 16) & 0xFF) / 255,
        blue: CGFloat((value >> 8) & 0xFF) / 255, alpha: CGFloat(value & 0xFF) / 255)
    } else {
      self.init(
        red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
        blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }
  }
}
#endif
