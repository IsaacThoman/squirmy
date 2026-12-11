import Foundation
#if os(iOS)
import UIKit

/**
 * What a row of the browse screens shows (Library, Search, Home), as JavaScript sends it under
 * `ItemContent.browse`. Each kind reads its fields: `tiles` (a row of a grid of tiles), `rail`
 * (a row of tiles that scrolls sideways), `collection` (one collection as a list row) and
 * `browseTitle` (a section's title, with "See all" when it leads somewhere).
 */
struct BrowseContent: Decodable, Equatable {
  /** The tiles of a grid's row, or of a rail, in order. */
  var tiles: [TileSpec]?
  /** How wide each tile (or a row's cover) is, in points. */
  var size: Double?
  /** A collection drawn as a list row. */
  var row: TileSpec?
  /** A section's title, its quieter line, and the button that leads to all of it. */
  var title: String?
  var detail: String?
  var action: BrowseActionSpec?
  /** Room above a section's title, or above a grid's first row when it has none, in points: Home's sections stand apart. */
  var top: Double?
  /** A grid's row of small tiles: each its cover and one line of title, no subtitle (Home's recently played). */
  var compact: Bool?
  /** Between a grid's tiles, where it isn't `BrowseMetrics.tileGap`: what whole-point tiles leave of the row. */
  var gap: Double?
}

struct BrowseActionSpec: Decodable, Equatable {
  let title: String
  /** What VoiceOver reads ("See all recently added"). */
  let label: String
  let icon: String?
}

/**
 * An album, artist, playlist, mix or station as a tile or a row: its cover, title and subtitle,
 * grayed (`dim`) when nothing on it can play, with a pin before the subtitle when it is pinned.
 */
struct TileSpec: Decodable, Equatable {
  /** The collection's key, which the actions name it by. */
  let id: String
  let title: String
  let subtitle: String
  let cover: CoverArt
  var dim: Bool?
  var pinned: Bool?
  /** The collection's download, after its title. */
  var mark: MarkSpec?
  /** A long press (and a row's ⋯) opens a menu whose entries JavaScript gives as it opens. */
  var menu: Bool?
  /** It opens a page that zooms out of its cover. */
  var zoom: Bool?
  /** It can't be pressed now (a station while another starts, or offline). */
  var disabled: Bool?
  /** A station starting. */
  var busy: Bool?
  /** What VoiceOver reads for it. */
  var label: String?
  /** A row's ⋯, for VoiceOver ("More options for …"). */
  var menuLabel: String?
}

/**
 * A collection's cover: its artwork, four covers as a mosaic, one of the built-in lists' gradients,
 * or the placeholder `icon` on the surface colour when there is none.
 */
struct CoverArt: Decodable, Equatable {
  /** One cover, or four for a mosaic. */
  var covers: [CoverSpec]?
  /** A built-in list's cover (Liked Songs, a mix, a radio): a gradient of these colours with `symbol` on it. */
  var gradient: [String]?
  var symbol: String?
  /** An artist's: a circle. */
  var round: Bool?
  var radius: Double?
  /** The symbol shown without artwork (`music.note`, an artist's `music.mic`). */
  var icon: String?
  /** A symbol in a dark circle at the cover's corner: a station's. */
  var mark: String?
  /** A made cover (a mix's, Top Songs'): this name in white on `tone`, over `covers` in a row. */
  var name: String?
  var tone: String?
}
#endif
