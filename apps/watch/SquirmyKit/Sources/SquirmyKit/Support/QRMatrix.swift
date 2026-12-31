import Foundation

/**
 * A QR code as a grid of dark and light modules, read from the SVG the server draws for a
 * pairing (`Pairing.qrCode`, a `data:image/svg+xml;base64,` URL from `uqr`'s `renderSVG`):
 * watchOS draws neither SVG nor QR codes itself, so the UI draws this grid with a `Canvas`.
 * The grid includes the quiet zone around the code.
 */
public struct QRMatrix: Sendable, Equatable {
  /// Modules on a side.
  public let size: Int
  /// Row-major, `size × size`; true is dark.
  public let modules: [Bool]

  public init(size: Int, modules: [Bool]) {
    self.size = size
    self.modules = modules
  }

  public func isDark(row: Int, column: Int) -> Bool {
    guard row >= 0, column >= 0, row < size, column < size else { return false }
    let (product, overflow1) = row.multipliedReportingOverflow(by: size)
    let (index, overflow2) = product.addingReportingOverflow(column)
    guard !overflow1, !overflow2, index < modules.count else { return false }
    return modules[index]
  }

  /// Reads a `data:image/svg+xml;base64,…` URL, or the SVG text itself. Nil when it is not the expected drawing.
  public init?(svgDataURL: String) {
    let svg: String
    if let comma = svgDataURL.firstIndex(of: ","), svgDataURL.hasPrefix("data:") {
      guard let data = Data(base64Encoded: String(svgDataURL[svgDataURL.index(after: comma)...])), let text = String(data: data, encoding: .utf8) else { return nil }
      svg = text
    } else {
      svg = svgDataURL
    }
    self.init(svg: svg)
  }

  init?(svg: String) {
    guard let viewBox = svg.range(of: #"viewBox="0 0 (\d+) (\d+)""#, options: .regularExpression) else { return nil }
    let dimensions = svg[viewBox].dropLast().split(separator: " ").suffix(2)
    guard let width = dimensions.first.flatMap({ Int($0) }), let side = dimensions.last.flatMap({ Int($0) }), width == side,
          let path = svg.range(of: #" d="[^"]+""#, options: .regularExpression) else { return nil }
    let d = svg[path]
    // Every module is "M<x>,<y>h<p>v<p>h-<p>z".
    guard let first = d.range(of: #"h(\d+)"#, options: .regularExpression), let pixel = Int(d[first].dropFirst()), pixel > 0, side % pixel == 0 else { return nil }
    let size = side / pixel
    // Version 40 has 177 modules, plus the quiet zone.
    guard (1...256).contains(size) else { return nil }
    var modules = [Bool](repeating: false, count: size * size)
    var scanner = d[d.index(d.startIndex, offsetBy: 4)...]
    while let move = scanner.firstIndex(of: "M") {
      scanner = scanner[scanner.index(after: move)...]
      let digits = scanner.prefix { $0.isNumber || $0 == "," }
      let parts = digits.split(separator: ",", omittingEmptySubsequences: false)
      guard parts.count == 2, let x = Int(parts[0]), let y = Int(parts[1]) else { return nil }
      let column = x / pixel
      let row = y / pixel
      guard x % pixel == 0, y % pixel == 0, row < size, column < size else { return nil }
      modules[row * size + column] = true
    }
    guard modules.contains(true) else { return nil }
    self.init(size: size, modules: modules)
  }
}
