import Foundation
#if os(iOS)
import UIKit

/**
 * The shape of a list, as JavaScript sends it with `setSnapshot`: its sections in order, each
 * with the ids of its rows. What each row and header shows comes separately (`ItemContent`), so
 * a change of one row's text sends that row and not the order of five hundred.
 */
struct ListSnapshot: Decodable, Equatable {
  var sections: [SectionSpec]
  /** The row or header the list rests on and goes back to (`homeRequest`); the top when absent. */
  let home: String?
  /** Let go between the two, the list settles on `home` or a screen above it (Apple Music's queue). */
  let snapsToHome: Bool?
  let bottomPadding: Double?
  /** The swipe actions rows name (`SongContent.leading`, `trailing`), by id. */
  let swipes: [String: SwipeSpec]?
  /** Which edges run their first action on a full swipe: `leading`, `trailing`. */
  let fullSwipe: [String]?
  /**
   * Transient delta metadata set by `resolved(after:)` when every section omitted `items` and only
   * supplied `append`: maps each section id to how many items were appended at its tail so
   * `ListView.apply(snapshot:)` can append incrementally without rebuilding the whole snapshot.
   */
  var incrementalAppends: [String: Int]? = nil

  private enum CodingKeys: String, CodingKey {
    case sections, home, snapsToHome, bottomPadding, swipes, fullSwipe
  }

  static func == (lhs: ListSnapshot, rhs: ListSnapshot) -> Bool {
    lhs.sections == rhs.sections
      && lhs.home == rhs.home
      && lhs.snapsToHome == rhs.snapsToHome
      && lhs.bottomPadding == rhs.bottomPadding
      && lhs.swipes == rhs.swipes
      && lhs.fullSwipe == rhs.fullSwipe
  }
}

struct SpliceSpec: Decodable, Equatable {
  let at: Int
  let delete: Int
  let insert: [String]?
}

struct SectionSpec: Decodable, Equatable {
  let id: String
  /** The id of the section's heading, whose content comes as an item; none without one. */
  let header: String?
  /**
   * The section's row ids. JavaScript leaves them out when they are the ones it sent last, and
   * sends only `append`, `dropFirst`, or `splice` deltas when a section changed incrementally.
   * `ListRegistry` fills them in from the snapshot before (`ListSnapshot.resolved`).
   */
  var items: [String]
  /** Whether `items` came; without it, the ids are derived from the last snapshot plus any delta. */
  var sentItems = true
  var appended: [String]?
  var dropFirst: Int? = nil
  var splice: SpliceSpec? = nil
  /** How far the section's rows and heading stand in from the list's edges. */
  let inset: Double?
  /** How far they stand in from the trailing edge, where it differs (rows that end on the page's gutter). */
  let insetTrailing: Double?
  /** How far before a row's trailing edge its separator ends (list mode). */
  let separatorTrailing: Double?
  /** Rows can be dragged to another place in the section, or into another of its `moveGroup`. */
  let reorder: Bool?
  /** Rows are cut off at the bottom of this section's pinned heading rather than show through it. */
  let clip: Bool?
  let pin: PinSpec?
  /** What the rows are: `queue` (a song of the queue) or `nowPlaying`. */
  let kind: String?
  /** What the heading is: `heading` or `toggles`. */
  let headerKind: String?
  /**
   * React Native content (the `ListSlot` of this name) drawn at the start of the section, above
   * its heading and rows: a page's header, a heading of its own, a footer.
   */
  let slot: String?
  /**
   * Rows of sections that `reorder` and share this name move between them as well as within
   * them (the queue's Next in queue, Next from and Autoplay). Without one, a row stays in its section.
   */
  var moveGroup: String? = nil

  /** Whether two section specs agree on every layout/behavior field other than `items`. */
  func sameMetadata(as other: SectionSpec) -> Bool {
    id == other.id
      && header == other.header
      && inset == other.inset
      && insetTrailing == other.insetTrailing
      && separatorTrailing == other.separatorTrailing
      && reorder == other.reorder
      && clip == other.clip
      && pin == other.pin
      && kind == other.kind
      && headerKind == other.headerKind
      && slot == other.slot
      && moveGroup == other.moveGroup
  }
}

extension SectionSpec {
  private enum CodingKeys: String, CodingKey {
    case id, header, items, append, dropFirst, splice, inset, insetTrailing, separatorTrailing, reorder, clip, pin, kind, headerKind, slot, moveGroup
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let items = try container.decodeIfPresent([String].self, forKey: .items)
    self.init(
      id: try container.decode(String.self, forKey: .id),
      header: try container.decodeIfPresent(String.self, forKey: .header),
      items: items ?? [],
      sentItems: items != nil,
      appended: try container.decodeIfPresent([String].self, forKey: .append),
      dropFirst: try container.decodeIfPresent(Int.self, forKey: .dropFirst),
      splice: try container.decodeIfPresent(SpliceSpec.self, forKey: .splice),
      inset: try container.decodeIfPresent(Double.self, forKey: .inset),
      insetTrailing: try container.decodeIfPresent(Double.self, forKey: .insetTrailing),
      separatorTrailing: try container.decodeIfPresent(Double.self, forKey: .separatorTrailing),
      reorder: try container.decodeIfPresent(Bool.self, forKey: .reorder),
      clip: try container.decodeIfPresent(Bool.self, forKey: .clip),
      pin: try container.decodeIfPresent(PinSpec.self, forKey: .pin),
      kind: try container.decodeIfPresent(String.self, forKey: .kind),
      headerKind: try container.decodeIfPresent(String.self, forKey: .headerKind),
      slot: try container.decodeIfPresent(String.self, forKey: .slot),
      moveGroup: try container.decodeIfPresent(String.self, forKey: .moveGroup))
  }
}

extension ListSnapshot {
  /** The snapshot with every section's ids filled in from `previous` plus any `dropFirst`, `splice`, or `append` deltas. */
  func resolved(after previous: ListSnapshot?) -> ListSnapshot {
    guard sections.contains(where: { !$0.sentItems }) else { return self }
    let before = Dictionary((previous?.sections ?? []).map { ($0.id, $0.items) }, uniquingKeysWith: { first, _ in first })
    var copy = self
    var allAppendOnly = previous != nil
    var appends: [String: Int] = [:]
    copy.sections = sections.map { section in
      guard !section.sentItems else {
        allAppendOnly = false
        return section
      }
      var filled = section
      var resolved = before[section.id] ?? []
      if let drop = section.dropFirst, drop > 0 {
        allAppendOnly = false
        resolved = drop >= resolved.count ? [] : Array(resolved.dropFirst(drop))
      }
      if let splice = section.splice {
        allAppendOnly = false
        let start = max(0, min(splice.at, resolved.count))
        let end = max(start, min(start + max(0, splice.delete), resolved.count))
        resolved.replaceSubrange(start..<end, with: splice.insert ?? [])
      }
      if let appended = section.appended, !appended.isEmpty {
        resolved.append(contentsOf: appended)
        appends[section.id] = appended.count
      } else {
        appends[section.id] = 0
      }
      filled.items = resolved
      filled.sentItems = true
      filled.appended = nil
      filled.dropFirst = nil
      filled.splice = nil
      return filled
    }
    copy.incrementalAppends = allAppendOnly ? appends : nil
    return copy
  }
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
  /** The current choice of a submenu, shown with a checkmark. */
  let checked: Bool?
  /** A submenu; with `inline`, its entries in a section of their own (SwiftUI's `Divider`). */
  let children: [MenuEntry]?
  let inline: Bool?
  /** With `inline`: its entries in a row across the menu (`preferredElementSize = .medium`). */
  let row: Bool?
  /** With `row`: symbols alone, up to four across (`preferredElementSize = .small`), each read by its title. */
  let compact: Bool?
  /** What VoiceOver reads for a submenu, when its title is not enough. */
  let label: String?
}

struct HeartSpec: Decodable, Equatable {
  let icon: String
  let label: String
  let selected: Bool
  /** `accent` (saved), `danger` (a failure) or `text`. */
  let tone: String?
  /** A guest in a read-only library can see the saved state but cannot change it. */
  var disabled: Bool? = nil

  @MainActor
  func apply(to button: UIControl) {
    button.isEnabled = disabled != true
    button.accessibilityLabel = label
    button.accessibilityTraits = selected ? [.button, .selected] : .button
    if disabled == true { button.accessibilityTraits.insert(.notEnabled) }
  }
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
  /** The row has a menu. Song rows default to showing one, queue rows opt in. */
  var menu: Bool?
  var menuLabel: String?
  /** VoiceOver's custom actions; each is chosen as a menu entry of that id. */
  var actions: [AccessibilityActionSpec]?
  /**
   * A queue row's swipe actions, by id (`ListSnapshot.swipes`): what a swipe from the leading edge
   * (to the right) and from the trailing edge (to the left) reveals, nearest the edge first.
   * `QueueRowCell` offers the first of each edge.
   */
  var leading: [String]?
  var trailing: [String]?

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

  /** A row of the browse screens: tiles, a rail, a collection's row or a section's title (`BrowseContent`). */
  var browse: BrowseContent?

  // song
  var song: SongContent?
}

/** A swipe action: an SF Symbol drawn alone on `tint` (red when `destructive`); `title` is what VoiceOver reads. */
struct SwipeSpec: Decodable, Equatable {
  let id: String
  let title: String
  let icon: String
  let tint: String?
  let destructive: Bool?
}

/** What a song row shows (`song` rows): `SongRowCell`. */
struct SongContent: Decodable, Equatable {
  let title: String
  let explicit: Bool?
  /** The second line: the credit, who added it, or that it is still loading. */
  let detail: String?
  /** The download's state, after the title and its explicit badge. */
  let mark: MarkSpec?
  /** The track's number, in place of a cover (an album's list). */
  let number: String?
  let cover: CoverSpec?
  /** The song playing: `playing` or `paused` (the bars) or `loading` (a spinner), in place of the number or over the cover. */
  let state: String?
  /** It can't play here: gray, its number or cover faded. */
  let unavailable: Bool?
  let heart: HeartSpec?
  /** "Continue from here", left of the heart: what VoiceOver reads for it. */
  let continueLabel: String?
  /** What VoiceOver reads for the row's button, which plays the song. */
  let label: String
  /** What it reads for the song while the list is edited, without the verb: the reorder handle says "Reorder" and this. */
  let editLabel: String?
  let menuLabel: String?
  /** The swipe actions of each edge, by id (`ListSnapshot.swipes`), nearest the edge first. */
  let leading: [String]?
  let trailing: [String]?
  /** No separator under the row: the song playing. */
  let separator: Bool?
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
  var stroke = "#FFFFFF22"
  var nowPlaying = "#CBC1FF"
  /** A liked heart: the app's accent, kept purple over a cover's backdrop, where `accent` turns white or black. */
  var liked: String?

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
    stroke = try container.decodeIfPresent(String.self, forKey: .stroke) ?? fallback.stroke
    nowPlaying = try container.decodeIfPresent(String.self, forKey: .nowPlaying) ?? fallback.nowPlaying
    liked = try container.decodeIfPresent(String.self, forKey: .liked)
  }

  private enum CodingKeys: String, CodingKey {
    case text, muted, quiet, accent, onAccent, danger, chip, surface, fadedTitle, fadedCredit, fadedOpacity, stroke, nowPlaying, liked
  }
}

/** The theme's colours as `UIColor`s, converted once per theme rather than per row. */
struct ListColors {
  let id = UUID()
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
  let stroke: UIColor
  let nowPlaying: UIColor
  let liked: UIColor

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
    stroke = UIColor(hex: theme.stroke)
    nowPlaying = UIColor(hex: theme.nowPlaying)
    liked = theme.liked.map { UIColor(hex: $0) } ?? accent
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

  /** A heart's colour: `liked` (saved, in the liked colour), `accent`, `danger` (a failure), or `off`. */
  func heart(_ tone: String?, off: UIColor) -> UIColor {
    switch tone {
    case "liked": return liked
    case "accent": return accent
    case "danger": return danger
    default: return off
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
