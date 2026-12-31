import Foundation

/**
 * The colours behind a page drawn over a cover (an album page, Now Playing), ported from
 * client-core's `backdrop.ts`: the cover's colours twice as saturated and blurred past
 * recognition. A cover's ThumbHash is already that blur, so a backdrop is the ThumbHash decoded
 * and passed through `backdropPixel`, which keeps it in a band of brightness where the artwork
 * palette (`ArtworkText`) reads. The phone, TV and web apps draw it the same way; the watch
 * draws it as a `MeshGradient` of `Backdrop.mesh`.
 */
public enum BackdropAppearance: String, Sendable {
  case dark, light
}

/// An sRGB colour, 0–255 a channel.
public struct RGB: Sendable, Hashable {
  public var r: UInt8
  public var g: UInt8
  public var b: UInt8

  public init(_ r: UInt8, _ g: UInt8, _ b: UInt8) {
    self.r = r
    self.g = g
    self.b = b
  }

  /// `#RRGGBB` (or `RRGGBB`); nil when it is not one.
  public init?(hex: String) {
    var digits = Substring(hex)
    if digits.hasPrefix("#") { digits = digits.dropFirst() }
    let prefix = digits.prefix(6)
    guard prefix.count == 6, prefix.allSatisfy({ $0.isASCII && $0.isHexDigit }), let value = Int(prefix, radix: 16) else { return nil }
    self.init(UInt8(value >> 16 & 255), UInt8(value >> 8 & 255), UInt8(value & 255))
  }

  public var hex: String { String(format: "#%02x%02x%02x", r, g, b) }

  /// Channels 0–1, for `Color(red:green:blue:)`.
  public var unit: (red: Double, green: Double, blue: Double) { (Double(r) / 255, Double(g) / 255, Double(b) / 255) }

  /// WCAG relative luminance.
  public var luminance: Double {
    0.2126 * linearBytes[Int(r)] + 0.7152 * linearBytes[Int(g)] + 0.0722 * linearBytes[Int(b)]
  }
}

/// How much more saturated than the cover.
public let backdropSaturation = 2.0

/// The brightest a dark backdrop gets, and the dimmest a light one, as relative luminance.
public func backdropBand(_ appearance: BackdropAppearance) -> Double {
  appearance == .dark ? 0.085 : 0.62
}

func toLinear(_ value: Double) -> Double {
  let c = value / 255
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
}

let linearBytes = (0...255).map { toLinear(Double($0)) }

func toByte(_ linear: Double) -> UInt8 {
  let c = min(1, max(0, linear))
  return UInt8((255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1 / 2.4) - 0.055)).rounded())
}

/// JavaScript's `Math.round` (halves up), which the TypeScript uses.
private func jsRound(_ value: Double) -> UInt8 { UInt8(min(255, max(0, (value + 0.5).rounded(.down)))) }

/**
 * One pixel of the backdrop from one of the cover: saturated as SwiftUI's `saturation` does (away
 * from its luma, in the encoded values), then darkened (or lightened) toward the band, keeping its hue.
 */
public func backdropPixel(_ color: RGB, _ appearance: BackdropAppearance, vibrant: Bool = true) -> RGB {
  let luma = 0.2126 * Double(color.r) + 0.7152 * Double(color.g) + 0.0722 * Double(color.b)
  func saturate(_ channel: UInt8) -> Double { min(255, max(0, luma + backdropSaturation * (Double(channel) - luma))) }
  let r = saturate(color.r), g = saturate(color.g), b = saturate(color.b)
  let lr = toLinear(r), lg = toLinear(g), lb = toLinear(b)
  let luminance = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
  let band = backdropBand(appearance)
  if appearance == .dark {
    // The Watch uses the vibrant band. On the phone the default, quieter
    // backdrop also dims colours below the ceiling (client-core/backdrop.ts).
    if !vibrant {
      let scale = luminance * 0.4 <= 0.035 ? 0.4 : 0.035 / luminance
      return RGB(toByte(lr * scale), toByte(lg * scale), toByte(lb * scale))
    }
    if luminance <= band { return RGB(jsRound(r), jsRound(g), jsRound(b)) }
    let scale = band / luminance
    return RGB(toByte(lr * scale), toByte(lg * scale), toByte(lb * scale))
  }
  if luminance >= band { return RGB(jsRound(r), jsRound(g), jsRound(b)) }
  // Toward white: scaling the distance from white keeps the hue, and luminance is linear in it.
  let keep = (1 - band) / (1 - luminance)
  return RGB(toByte(1 - (1 - lr) * keep), toByte(1 - (1 - lg) * keep), toByte(1 - (1 - lb) * keep))
}

/// Makes RGBA pixels a backdrop, in place, opaque.
public func backdropPixels(_ image: inout RGBAImage, _ appearance: BackdropAppearance, vibrant: Bool = true) {
  var at = 0
  while at + 3 < image.pixels.count {
    let pixel = backdropPixel(RGB(image.pixels[at], image.pixels[at + 1], image.pixels[at + 2]), appearance, vibrant: vibrant)
    image.pixels[at] = pixel.r
    image.pixels[at + 1] = pixel.g
    image.pixels[at + 2] = pixel.b
    image.pixels[at + 3] = 255
    at += 4
  }
}

/// `#RRGGBB` through `backdropPixel`: the backdrop's flat colour, for a cover with no ThumbHash.
public func backdropColor(_ hex: String?, _ appearance: BackdropAppearance) -> RGB {
  backdropPixel(hex.flatMap(RGB.init(hex:)) ?? RGB(0x3f, 0x48, 0x54), appearance)
}

/// A `size`-pixel square of a diagonal gradient through `colors`: a list with no cover (Liked Songs) draws its backdrop from it.
public func gradientPixels(_ colors: [RGB], size: Int = 16) -> RGBAImage {
  guard size > 0 else { return RGBAImage(width: 0, height: 0, pixels: []) }
  var pixels = [UInt8](repeating: 0, count: size * size * 4)
  guard colors.count >= 2, size > 1 else {
    let color = colors.first ?? RGB(0, 0, 0)
    for at in stride(from: 0, to: pixels.count, by: 4) {
      pixels[at] = color.r
      pixels[at + 1] = color.g
      pixels[at + 2] = color.b
      pixels[at + 3] = 255
    }
    return RGBAImage(width: size, height: size, pixels: pixels)
  }
  let stops = colors.map { [Double($0.r), Double($0.g), Double($0.b)] }
  for y in 0..<size {
    for x in 0..<size {
      let t = Double(x + y) / Double(2 * (size - 1)) * Double(stops.count - 1)
      let index = min(stops.count - 2, Int(t.rounded(.down)))
      let from = stops[index]
      let to = stops[min(stops.count - 1, Int(t.rounded(.down)) + 1)]
      let mix = t - Double(index)
      let at = (y * size + x) * 4
      for channel in 0..<3 { pixels[at + channel] = jsRound(from[channel] + (to[channel] - from[channel]) * mix) }
      pixels[at + 3] = 255
    }
  }
  return RGBAImage(width: size, height: size, pixels: pixels)
}

/**
 * A cover's backdrop, ready to draw: the decoded image, a `rows × columns` grid of its colours
 * for `MeshGradient`, and the colours along its top and bottom edges.
 */
public struct Backdrop: Sendable, Equatable {
  public var image: RGBAImage
  /// Row-major, `meshRows × meshColumns`, sampled from the image at the mesh's points.
  public var mesh: [RGB]
  public var meshRows: Int
  public var meshColumns: Int
  public var top: RGB
  public var bottom: RGB
  /// The mean colour: a solid fill while nothing else draws.
  public var average: RGB

  /// The backdrop of a cover: its ThumbHash, else its colour, else the app's neutral.
  public static func of(_ artwork: Artwork?, appearance: BackdropAppearance = .dark, rows: Int = 3, columns: Int = 3) -> Backdrop {
    if let hash = artwork?.thumbhash, let made = fromThumbHash(hash, appearance: appearance, rows: rows, columns: columns) { return made }
    return solid(backdropColor(artwork?.color, appearance), rows: rows, columns: columns)
  }

  public static func fromThumbHash(_ base64: String, appearance: BackdropAppearance = .dark, rows: Int = 3, columns: Int = 3) -> Backdrop? {
    guard var image = ThumbHash.decode(base64: base64) else { return nil }
    backdropPixels(&image, appearance)
    return Backdrop(image: image, rows: rows, columns: columns)
  }

  /// Through a gradient of colours (a tile's), for a list without a cover.
  public static func gradient(_ colors: [RGB], appearance: BackdropAppearance = .dark, rows: Int = 3, columns: Int = 3) -> Backdrop {
    var image = gradientPixels(colors)
    backdropPixels(&image, appearance)
    return Backdrop(image: image, rows: rows, columns: columns)
  }

  public static func solid(_ color: RGB, rows: Int = 3, columns: Int = 3) -> Backdrop {
    let meshRows = max(2, rows)
    let meshColumns = max(2, columns)
    return Backdrop(image: RGBAImage(width: 1, height: 1, pixels: [color.r, color.g, color.b, 255]), mesh: Array(repeating: color, count: meshRows * meshColumns), meshRows: meshRows, meshColumns: meshColumns, top: color, bottom: color, average: color)
  }

  init(image: RGBAImage, mesh: [RGB], meshRows: Int, meshColumns: Int, top: RGB, bottom: RGB, average: RGB) {
    self.image = image
    self.mesh = mesh
    self.meshRows = meshRows
    self.meshColumns = meshColumns
    self.top = top
    self.bottom = bottom
    self.average = average
  }

  init(image: RGBAImage, rows: Int, columns: Int) {
    self.image = image
    meshRows = max(2, rows)
    meshColumns = max(2, columns)
    guard image.width > 0, image.height > 0 else {
      let empty = RGB(0, 0, 0)
      self.mesh = Array(repeating: empty, count: meshRows * meshColumns)
      top = empty
      bottom = empty
      average = empty
      return
    }
    // Each mesh point takes the mean of the image around it, so a point on a stray pixel does not flicker.
    var mesh: [RGB] = []
    for row in 0..<meshRows {
      for column in 0..<meshColumns {
        let cx = Double(column) / Double(meshColumns - 1) * Double(image.width - 1)
        let cy = Double(row) / Double(meshRows - 1) * Double(image.height - 1)
        let rx = max(1, image.width / (meshColumns * 2))
        let ry = max(1, image.height / (meshRows * 2))
        mesh.append(Backdrop.mean(image, x: Int(cx.rounded()) - rx...Int(cx.rounded()) + rx, y: Int(cy.rounded()) - ry...Int(cy.rounded()) + ry))
      }
    }
    self.mesh = mesh
    let band = max(1, Int((Double(image.height) * 0.12).rounded()))
    top = Backdrop.mean(image, x: 0...image.width - 1, y: 0...band - 1)
    bottom = Backdrop.mean(image, x: 0...image.width - 1, y: image.height - band...image.height - 1)
    average = Backdrop.mean(image, x: 0...image.width - 1, y: 0...image.height - 1)
  }

  /// The mean in linear light of the pixels in the box, clipped to the image.
  static func mean(_ image: RGBAImage, x: ClosedRange<Int>, y: ClosedRange<Int>) -> RGB {
    let loY = max(0, y.lowerBound), hiY = min(image.height - 1, y.upperBound)
    let loX = max(0, x.lowerBound), hiX = min(image.width - 1, x.upperBound)
    guard loY <= hiY, loX <= hiX else { return RGB(0, 0, 0) }
    var r = 0.0, g = 0.0, b = 0.0
    var count = 0.0
    for row in loY...hiY {
      for column in loX...hiX {
        let pixel = image.pixel(x: column, y: row)
        r += linearBytes[Int(pixel.r)]
        g += linearBytes[Int(pixel.g)]
        b += linearBytes[Int(pixel.b)]
        count += 1
      }
    }
    let divisor = max(1, count)
    return RGB(toByte(r / divisor), toByte(g / divisor), toByte(b / divisor))
  }
}

/**
 * Text over a backdrop: white (black in light appearance) at the opacities Apple's pages use.
 * Each keeps its contrast over every backdrop colour (`BackdropTests`).
 */
public struct ArtworkText: Sendable {
  /// The text colour; every role is it at an opacity.
  public var base: RGB
  public var text = 1.0
  public var muted: Double
  public var quiet: Double
  public var stroke: Double
  public var sliderTrack: Double
  public var overlay: Double
  public var chip: Double
  public var fadedTitle: Double
  public var fadedCredit: Double
  public var formatPill: Double
  public var formatPillLabel: Double
  /// What sits on a filled control of the text colour.
  public var onAccent: RGB

  public static let dark = ArtworkText(
    base: RGB(255, 255, 255), muted: 0xBF / 255, quiet: 0x94 / 255, stroke: 0x24 / 255, sliderTrack: 0x5C / 255, overlay: 0x14 / 255, chip: 0x29 / 255,
    fadedTitle: 0x99 / 255, fadedCredit: 0x8F / 255, formatPill: 0x1F / 255, formatPillLabel: 0xD9 / 255, onAccent: RGB(0, 0, 0)
  )
  public static let light = ArtworkText(
    base: RGB(0, 0, 0), muted: 0xA3 / 255, quiet: 0x85 / 255, stroke: 0x1C / 255, sliderTrack: 0x47 / 255, overlay: 0x0D / 255, chip: 0x1A / 255,
    fadedTitle: 0x80 / 255, fadedCredit: 0x7A / 255, formatPill: 0x1F / 255, formatPillLabel: 0xD9 / 255, onAccent: RGB(255, 255, 255)
  )

  public static func of(_ appearance: BackdropAppearance) -> ArtworkText { appearance == .dark ? .dark : .light }
}

/// `color` at `alpha` over `under`, as it shows.
public func composite(_ color: RGB, alpha: Double, over under: RGB) -> RGB {
  func mix(_ top: UInt8, _ bottom: UInt8) -> UInt8 { jsRound(Double(top) * alpha + Double(bottom) * (1 - alpha)) }
  return RGB(mix(color.r, under.r), mix(color.g, under.g), mix(color.b, under.b))
}

/// WCAG contrast ratio of two colours.
public func contrastRatio(_ a: RGB, _ b: RGB) -> Double {
  let (hi, lo) = (max(a.luminance, b.luminance), min(a.luminance, b.luminance))
  return (hi + 0.05) / (lo + 0.05)
}
