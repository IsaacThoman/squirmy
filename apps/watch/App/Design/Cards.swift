import SwiftUI

/**
 * The big card of Home and the Library's heroes, as the video's Home: filled with the cover's
 * colour, the cover small at the top left, a round "…" at the top right, the title (with its
 * explicit badge) and a tinted line under it, and the download glyph at the bottom right. It
 * shrinks and fades as it leaves the screen. Wrap it in a `Button` or `NavigationLink` with
 * `.buttonStyle(.plain)`.
 */
struct TintedCard: View {
  let artwork: Artwork?
  let title: String
  var subtitle: String?
  var explicit = false
  var download: DownloadState = .none
  /// Round art, for artists.
  var circle = false
  var symbol = "music.note"
  /// Its "…" menu; nil hides the button.
  var menu: MenuSubject?
  /// Liked Songs and other coverless lists: a tile in place of the cover.
  var tile: AnyView?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let palette = ArtworkPalette.of(artwork)
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top) {
        Group {
          if let tile { tile } else { CoverView(artwork: artwork, points: 46, cornerRadius: circle ? 23 : 7, circle: circle, symbol: symbol) }
        }
        .frame(width: 46, height: 46)
        .shadow(color: .black.opacity(0.25), radius: 4, y: 2)
        Spacer(minLength: 4)
        if let menu {
          MenuButton(menu, size: 26, tint: palette.tint)
        }
      }
      Spacer(minLength: 8)
      HStack(alignment: .firstTextBaseline, spacing: 3) {
        Text(title).font(.headline).foregroundStyle(.white).lineLimit(2)
        if explicit { ExplicitBadge(color: .white.opacity(0.6)) }
      }
      HStack(alignment: .lastTextBaseline) {
        if let subtitle {
          Text(subtitle).font(.footnote).foregroundStyle(palette.tint.opacity(0.95)).lineLimit(1)
        }
        Spacer(minLength: 4)
        DownloadGlyph(state: download, color: .white.opacity(0.55), size: 11)
      }
    }
    .padding(11)
    .frame(maxWidth: .infinity, minHeight: 116, alignment: .leading)
    .background {
      ZStack {
        MeshGradient(width: 3, height: 3, points: ArtworkBackdrop.points(at: 0), colors: palette.mesh)
        LinearGradient(colors: [.white.opacity(0.1), .clear, .black.opacity(0.18)], startPoint: .topLeading, endPoint: .bottomTrailing)
      }
      .clipShape(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
    }
    .contentShape(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
    .edgeScaling()
    .accessibilityElement(children: .combine)
  }
}
