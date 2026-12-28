import SwiftUI

/// One drawing for the opening frame. A long playlist or a full discography
/// only needs the placeholders that can be seen while its first page loads.
private struct SkeletonPalette: DynamicProperty {
  @Environment(\.jamArtworkPage) private var artwork
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast

  var colors: ListColors {
    ListColors(.jam(dark: scheme == .dark, artwork: artwork, high: contrast == .increased))
  }
}

/// The phone's SkeletonRows.ios.tsx. Includes the song list's own inset.
struct JamSkeletonRows: View {
  let count: Int
  let numbered: Bool
  @Environment(\.displayScale) private var scale
  @Environment(\.layoutDirection) private var layoutDirection
  private var palette = SkeletonPalette()

  init(count: Int = 8, numbered: Bool = false) {
    self.count = count
    self.numbered = numbered
  }

  var body: some View {
    let rows = min(24, max(0, count))
    let colors = palette.colors
    let widths: [CGFloat] = [0.62, 0.48, 0.71, 0.55, 0.40, 0.66]
    let line = 1 / scale
    Canvas { context, size in
      if layoutDirection == .rightToLeft {
        context.translateBy(x: size.width, y: 0)
        context.scaleBy(x: -1, y: 1)
      }
      let left: CGFloat = numbered ? 56 : 78
      let room = max(0, size.width - left - 8)
      let fill = GraphicsContext.Shading.color(Color(uiColor: colors.surface))
      for index in 0..<rows {
        let top = CGFloat(index * 56)
        let lead = numbered ? CGRect(x: 30, y: top + 22, width: 14, height: 12)
                            : CGRect(x: 22, y: top + 6, width: 44, height: 44)
        context.fill(Path(roundedRect: lead, cornerRadius: numbered ? 4 : 5), with: fill)
        let title = CGRect(x: left, y: top + (numbered ? 22 : 13.5), width: room * widths[index % widths.count], height: 12)
        context.fill(Path(roundedRect: title, cornerRadius: 6), with: fill)
        if !numbered {
          let subtitle = CGRect(x: left, y: top + 32.5, width: room * 0.32, height: 10)
          context.fill(Path(roundedRect: subtitle, cornerRadius: 5), with: fill)
        }
        if index + 1 < rows {
          context.fill(Path(CGRect(x: left, y: top + 56 - line, width: room, height: line)),
                       with: .color(Color(uiColor: colors.stroke)))
        }
      }
    }
    .frame(height: CGFloat(rows * 56))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Loading songs")
  }
}

/// The same cover sizes, gutters and two short lines as PageChrome.ios.tsx.
struct JamSkeletonGrid: View {
  let layout: JamBrowseLayout
  let expected: Int?
  @Environment(\.layoutDirection) private var layoutDirection
  private var palette = SkeletonPalette()

  init(layout: JamBrowseLayout, expected: Int? = nil) {
    self.layout = layout
    self.expected = expected
  }

  var body: some View {
    let columns = layout.columns
    let side = layout.side
    let height = side + 57
    let limit = max(1, Int(ceil(1_400 / height))) * columns
    let count = min(max(1, expected ?? limit), limit)
    let widths: [CGFloat] = [0.72, 0.58, 0.80, 0.64]
    let color = Color(uiColor: palette.colors.surface)
    Canvas { context, size in
      if layoutDirection == .rightToLeft {
        context.translateBy(x: size.width, y: 0)
        context.scaleBy(x: -1, y: 1)
      }
      let fill = GraphicsContext.Shading.color(color)
      for index in 0..<count {
        let row = index / columns
        let column = index % columns
        let x = 22 + CGFloat(column) * (side + layout.gap)
        let y = CGFloat(row) * height
        let cover = CGRect(x: x, y: y, width: side, height: side)
        let title = CGRect(x: x, y: y + side + 9, width: side * widths[(row + column) % 4], height: 12)
        let subtitle = CGRect(x: x, y: y + side + 28, width: side * 0.4, height: 10)
        context.fill(Path(roundedRect: cover, cornerRadius: 8), with: fill)
        context.fill(Path(roundedRect: title, cornerRadius: 6), with: fill)
        context.fill(Path(roundedRect: subtitle, cornerRadius: 5), with: fill)
      }
    }
    .frame(height: CGFloat((count + columns - 1) / columns) * height)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Loading albums")
  }
}
