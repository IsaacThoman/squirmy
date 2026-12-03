#if os(iOS)
import UIKit

/**
 * A download's state after a title (`ListMark`): `symbol` in `tone` (`accent`, `quiet` or
 * `danger`), or with `progress` (0 to 1) a ring that fills in the accent colour.
 */
struct MarkSpec: Decodable, Equatable {
  let symbol: String
  let tone: String
  let progress: Double?
}

/** The marks as bitmaps, kept by what they show: a list redraws the same few over and over. */
enum MarkBitmaps {
  private static var rings: [String: UIImage] = [:]
  /** What every mark is as big as, ring or symbol, so a row does not move as its state changes. */
  private static let frameSymbol = "arrow.down.circle.fill"

  static func size(points: CGFloat) -> CGSize {
    let size = SongRowLayout.symbolSize(frameSymbol, points: points)
    return CGSize(width: size.width, height: size.height)
  }

  /** Where the symbol's baseline is from the bottom of its box, to sit a mark on a line of text. */
  static func baseline(points: CGFloat) -> CGFloat {
    SongRowLayout.symbolSize(frameSymbol, points: points).baseline
  }

  /** `faded`: on a song that can't play, where everything takes the faded colour. */
  static func image(_ mark: MarkSpec, points: CGFloat, colors: ListColors, faded: Bool, scale: CGFloat) -> UIImage? {
    let canvas = size(points: points)
    if let progress = mark.progress {
      let fill = faded ? colors.fadedCredit : colors.accent
      let track = (faded ? colors.fadedCredit : colors.muted).withAlphaComponent(0.5)
      return ring(progress, points: points, canvas: canvas, fill: fill, track: track, scale: scale)
    }
    let color = faded ? colors.fadedCredit : mark.tone == "accent" ? colors.accent : mark.tone == "danger" ? colors.danger : colors.quiet
    return SymbolBitmaps.image(mark.symbol, points: points, color: color, scale: scale, canvas: canvas)
  }

  /**
   * A ring the size of the symbol's circle (its glyph is as wide as its point size, centred in
   * its box), `progress` of it filled from the top, clockwise.
   */
  private static func ring(_ progress: Double, points: CGFloat, canvas: CGSize, fill: UIColor, track: UIColor, scale: CGFloat) -> UIImage {
    let key = "\(progress)@\(points)@\(scale)@\(SymbolBitmaps.colorKey(fill))@\(SymbolBitmaps.colorKey(track))"
    if let image = rings[key] { return image }
    let format = UIGraphicsImageRendererFormat.preferred()
    format.scale = scale
    let image = UIGraphicsImageRenderer(size: canvas, format: format).image { context in
      let line = max(1.5, (points * 0.13 * scale).rounded() / scale)
      let centre = CGPoint(x: canvas.width / 2, y: canvas.height / 2)
      let radius = (min(points, canvas.width, canvas.height) - line) / 2
      let cg = context.cgContext
      cg.setLineWidth(line)
      cg.setStrokeColor(track.cgColor)
      cg.addArc(center: centre, radius: radius, startAngle: 0, endAngle: .pi * 2, clockwise: false)
      cg.strokePath()
      guard progress > 0 else { return }
      cg.setLineCap(.round)
      cg.setStrokeColor(fill.cgColor)
      let start = -CGFloat.pi / 2
      cg.addArc(center: centre, radius: radius, startAngle: start, endAngle: start + .pi * 2 * CGFloat(min(1, progress)), clockwise: false)
      cg.strokePath()
    }
    if rings.count > 128 { rings.removeAll() }
    rings[key] = image
    return image
  }

  /**
   * `text` with the mark after it, a space's width on, kept with its last word: a tile's title,
   * which wraps and cuts as one, so the mark stays at its end.
   */
  static func appending(_ mark: MarkSpec?, to text: NSAttributedString, font: UIFont, colors: ListColors, faded: Bool, scale: CGFloat) -> NSAttributedString {
    guard let mark else { return text }
    let points = markPoints(font)
    let attachment = NSTextAttachment()
    attachment.image = image(mark, points: points, colors: colors, faded: faded, scale: scale)
    attachment.bounds = attachmentBounds(points: points, font: font)
    let joined = NSMutableAttributedString(attributedString: text)
    var attributes = text.length > 0 ? text.attributes(at: text.length - 1, effectiveRange: nil) : [.font: font]
    attributes.removeValue(forKey: .attachment)
    joined.append(NSAttributedString(string: "\u{00A0}", attributes: attributes))
    let symbol = NSMutableAttributedString(attachment: attachment)
    symbol.addAttributes(attributes, range: NSRange(location: 0, length: symbol.length))
    joined.append(symbol)
    return joined
  }

  /** How wide the mark and its space make a title, for measuring it before it is drawn. */
  static func measuring(_ text: String, mark: Bool, font: UIFont) -> NSAttributedString {
    let string = NSMutableAttributedString(string: text, attributes: [.font: font])
    guard mark else { return string }
    let attachment = NSTextAttachment()
    attachment.bounds = attachmentBounds(points: markPoints(font), font: font)
    string.append(NSAttributedString(string: "\u{00A0}", attributes: [.font: font]))
    string.append(NSAttributedString(attachment: attachment))
    return string
  }

  /** A mark is a little smaller than the text it follows, as the explicit badge is. */
  static func markPoints(_ font: UIFont) -> CGFloat {
    (font.pointSize * 0.85).rounded()
  }

  /** Centred on the text's capitals, as a symbol in a line of text sits. */
  private static func attachmentBounds(points: CGFloat, font: UIFont) -> CGRect {
    let size = size(points: points)
    return CGRect(x: 0, y: ((font.capHeight - size.height) / 2).rounded(), width: size.width, height: size.height)
  }
}
#endif
