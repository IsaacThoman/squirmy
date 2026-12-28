import Foundation

/**
 * The covers the apps draw for lists nobody drew one for, ported from client-core's
 * `cover-art.ts` so the watch draws the same pictures as the phone, the TV and the web: Liked
 * Songs' white heart on one flat purple (`likedTone`), and a "made" cover for a mix or a list
 * with no covers of its own: its name in white at the top left on one colour of its art
 * (`artTone`), over a row of up to three of its covers (`MadeCoverLayout`). Fixed pictures,
 * the same in every appearance.
 */
public enum CollectionCovers {
  /// Liked Songs' cover: its heart in white on this one flat tone.
  public static let likedTone = RGB(0x78, 0x62, 0xB4)
  /// A made cover's field with no art to take a colour from: a deep neutral.
  public static let blankTone = RGB(0x2E, 0x2C, 0x33)
  /// How many covers a made cover shows under its name.
  public static let madeCount = 3
  /// The lightness and the most chroma (OKLab) of a made cover's field (`artToneLimits`).
  static let lightness = 0.42
  static let chroma = 0.11
  static let warmChroma = 0.085

  /**
   * A daily mix's name as a title ("Mix 3 · Indie Folk" is the "Indie Folk Mix"), a custom
   * mix's as the user wrote it (client-core's `mixCoverName`).
   */
  public static func mixName(_ name: String, custom: Bool = false) -> String {
    if custom { return name }
    return headingTitle(mixTitle(name))
  }

  static func mixTitle(_ name: String) -> String {
    guard name.hasPrefix("Mix ") else { return name }
    let start = name.index(name.startIndex, offsetBy: 4)
    guard let dot = name.range(of: " · ", range: start..<name.endIndex) else { return name }
    let slot = name[start..<dot.lowerBound]
    guard !slot.isEmpty, slot.allSatisfy(\.isASCII), slot.allSatisfy(\.isNumber) else { return name }
    let label = name[dot.upperBound...]
    return label.isEmpty ? name : "\(label) Mix"
  }

  private static let minorWords: Set<String> = ["a", "an", "the", "and", "but", "or", "nor", "for", "on", "at", "to", "by", "of", "in", "up", "as", "from", "with"]
  private static let headingWords: Set<String> = [
    "made", "you", "your", "top", "artists", "artist", "rediscover", "most", "played", "jump", "back", "playlists", "mixes", "mix",
    "new", "releases", "this", "server", "wantlist", "because", "listened", "recently", "added", "songs", "albums", "more", "like",
    "similar", "appears", "singles", "title", "year", "saved", "pinned", "result", "results", "viewed", "everything", "words",
  ]
  private static let similarPrefix = "Similar to "

  /// Apple's title case for the server's own words (client-core's `headingTitle`); a name inside a title stays as written.
  static func headingTitle(_ title: String) -> String {
    // "Similar to <artist>": everything after it is the artist's name, even a word of ours ("you").
    if title.hasPrefix(similarPrefix) && title.utf8.count > similarPrefix.utf8.count { return title }
    return title.split(separator: " ", omittingEmptySubsequences: false).enumerated().map { index, part in
      let word = String(part)
      if !headingWords.contains(word) && !minorWords.contains(word) { return word }
      if index > 0 && minorWords.contains(word) { return word }
      return word.prefix(1).uppercased() + word.dropFirst()
    }.joined(separator: " ")
  }

  /**
   * The one colour a made cover takes from its first cover: the hue most of the cover's colour
   * is, at a fixed deep lightness and held chroma, white text reading on it at 4.5:1.
   * `blankTone` without art. The same colour client-core's `artTone` makes.
   */
  public static func artTone(color: String?, thumbhash: String?) -> RGB {
    let hex = color.flatMap { RGB(hex: $0) }
    let decoded = thumbhash.flatMap { ThumbHash.decode(base64: $0) }
    var linear: [Float] = []
    if let decoded {
      linear.reserveCapacity(decoded.width * decoded.height * 3)
      for index in 0..<(decoded.width * decoded.height) {
        let base = index * 4
        linear.append(Float(linearBytes[Int(decoded.pixels[base])]))
        linear.append(Float(linearBytes[Int(decoded.pixels[base + 1])]))
        linear.append(Float(linearBytes[Int(decoded.pixels[base + 2])]))
      }
    } else if let hex {
      linear = [Float(linearBytes[Int(hex.r)]), Float(linearBytes[Int(hex.g)]), Float(linearBytes[Int(hex.b)])]
    } else {
      return blankTone
    }
    let tone = coverTone(linear)
    let radians = tone.hue * .pi / 180
    func inGamut(_ rgb: [Double]) -> Bool { rgb.allSatisfy { $0 >= -0.0005 && $0 <= 1.0005 } }
    var amount = min(isWarm(tone.hue) ? warmChroma : chroma, tone.chroma * 1.4)
    var rgb = oklabToLinear(lightness, amount * cos(radians), amount * sin(radians))
    var step = 0
    while step < 12 && !inGamut(rgb) {
      amount *= 0.8
      rgb = oklabToLinear(lightness, amount * cos(radians), amount * sin(radians))
      step += 1
    }
    var clamped = rgb.map { min(1, max(0, $0)) }
    let luminance = 0.2126 * clamped[0] + 0.7152 * clamped[1] + 0.0722 * clamped[2]
    let most = 1.05 / 4.5 - 0.05
    if luminance > most { clamped = clamped.map { $0 * most / luminance } }
    return RGB(toByte(clamped[0]), toByte(clamped[1]), toByte(clamped[2]))
  }

  private static func isWarm(_ hue: Double) -> Bool { hue >= 42 && hue <= 128 }

  static func linearToOklab(_ r: Double, _ g: Double, _ b: Double) -> (Double, Double, Double) {
    let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return (
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    )
  }

  static func oklabToLinear(_ L: Double, _ a: Double, _ b: Double) -> [Double] {
    let l = pow(L + 0.3963377774 * a + 0.2158037573 * b, 3)
    let m = pow(L - 0.1055613458 * a - 0.0638541728 * b, 3)
    let s = pow(L - 0.0894841775 * a - 1.291485548 * b, 3)
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ]
  }

  /**
   * The hue a colour takes from a cover's linear pixels (client-core's `coverTone`, in light's
   * weighting): the hue most of its colour is, weighted by chroma, never a blend of two. Kept
   * in `Float` where the TypeScript keeps `Float32Array`s, so both make the same bytes.
   */
  static func coverTone(_ linear: [Float]) -> (hue: Double, chroma: Double) {
    let bins = 36
    let width = 360.0 / Double(bins)
    let count = linear.count / 3
    var hues = [Float](repeating: 0, count: count)
    var chromas = [Float](repeating: 0, count: count)
    var weights = [Double](repeating: 0, count: bins)
    var chromaSum = 0.0
    for index in 0..<count {
      let (_, a, b) = linearToOklab(Double(linear[index * 3]), Double(linear[index * 3 + 1]), Double(linear[index * 3 + 2]))
      let chroma = hypot(a, b)
      let hue = (atan2(b, a) * 180 / .pi + 360).truncatingRemainder(dividingBy: 360)
      hues[index] = Float(hue)
      chromas[index] = Float(chroma)
      chromaSum += chroma
      if chroma >= 0.02 { weights[Int(floor(hue / width)) % bins] += chroma }
    }
    var best = -1
    var bestWeight = 0.0
    for bin in 0..<bins {
      let weight = weights[(bin + bins - 1) % bins] * 0.5 + weights[bin] + weights[(bin + 1) % bins] * 0.5
      if weight > bestWeight {
        best = bin
        bestWeight = weight
      }
    }
    guard best >= 0 else { return (0, 0) }
    let centre = (Double(best) + 0.5) * width
    var x = 0.0
    var y = 0.0
    for index in 0..<count {
      let hue = Double(hues[index])
      let chroma = Double(chromas[index])
      let off = abs((hue - centre + 540).truncatingRemainder(dividingBy: 360) - 180)
      if chroma < 0.02 || off > width * 1.5 { continue }
      x += chroma * cos(hue * .pi / 180)
      y += chroma * sin(hue * .pi / 180)
    }
    return ((atan2(y, x) * 180 / .pi + 360).truncatingRemainder(dividingBy: 360), chromaSum / Double(count))
  }
}

/**
 * Where a made cover's parts sit in a square of `size` points (client-core's `madeCoverLayout`):
 * the name's font, its inset from the edges and from the top, and the row of covers' tiles.
 */
public struct MadeCoverLayout: Sendable, Equatable {
  public let inset: Double
  public let top: Double
  public let font: Double
  public let gap: Double
  public let tile: Double
  public let tileRadius: Double
  /// Lines of the name, at most.
  public let lines = 3
  /// Under this many points the name is too small to read and gives way (as on the web's sidebar).
  public static let nameMinimum = 72.0

  public init(size: Double) {
    inset = size * 0.085
    gap = size * 0.03
    top = size * 0.08
    font = size * 0.135
    tile = (size - inset * 2 - gap * Double(CollectionCovers.madeCount - 1)) / Double(CollectionCovers.madeCount)
    tileRadius = max(2, size * 0.025)
  }
}
