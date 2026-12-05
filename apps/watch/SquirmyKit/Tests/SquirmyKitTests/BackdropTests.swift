import Foundation
import Testing
@testable import SquirmyKit

private let samples: [RGB] = {
  var list: [RGB] = []
  for r in [0, 64, 128, 200, 255] { for g in [0, 64, 128, 200, 255] { for b in [0, 64, 128, 200, 255] { list.append(RGB(UInt8(r), UInt8(g), UInt8(b))) } } }
  return list
}()

@Suite("backdropPixel")
struct BackdropPixelTests {
  @Test("keeps text readable over every colour", arguments: [BackdropAppearance.dark, .light])
  func readable(_ appearance: BackdropAppearance) {
    let palette = ArtworkText.of(appearance)
    for sample in samples {
      let under = backdropPixel(sample, appearance)
      #expect(contrastRatio(composite(palette.base, alpha: palette.text, over: under), under) >= 7, "\(under.hex)")
      #expect(contrastRatio(composite(palette.base, alpha: palette.muted, over: under), under) >= 4.5, "\(under.hex)")
      #expect(contrastRatio(composite(palette.base, alpha: palette.quiet, over: under), under) >= 3, "\(under.hex)")
      #expect(contrastRatio(composite(palette.base, alpha: palette.fadedCredit, over: under), under) >= 3, "\(under.hex)")
      let fill = composite(palette.base, alpha: palette.formatPill, over: under)
      #expect(contrastRatio(composite(palette.base, alpha: palette.formatPillLabel, over: fill), fill) >= 4.5, "\(under.hex)")
    }
  }

  @Test("holds colours in their band", arguments: [BackdropAppearance.dark, .light])
  func band(_ appearance: BackdropAppearance) {
    for sample in samples {
      let held = backdropPixel(sample, appearance).luminance
      if appearance == .dark { #expect(held <= backdropBand(.dark) + 0.005) } else { #expect(held >= backdropBand(.light) - 0.005) }
    }
  }

  @Test func doublesTheSaturationOfAColourAlreadyInTheBand() {
    let pixel = backdropPixel(RGB(60, 30, 30), .dark)
    #expect(Int(pixel.r) - Int(pixel.g) > 55)
    #expect(pixel.g == pixel.b)
  }

  @Test func keepsTheHueWhileDarkening() {
    let pixel = backdropPixel(RGB(240, 200, 80), .dark)
    #expect(pixel.r > pixel.g)
    #expect(pixel.g > pixel.b)
  }

  @Test func leavesGrayGray() {
    let pixel = backdropPixel(RGB(128, 128, 128), .light)
    #expect(pixel.r == pixel.g && pixel.g == pixel.b)
  }

  @Test func takesACoverColourIntoTheBand() {
    let white = backdropColor("#FFFFFF", .dark)
    #expect(white.r == white.g && white.g == white.b)
    #expect(contrastRatio(RGB(255, 255, 255), backdropColor("#F2E3A0", .dark)) >= 7)
    #expect(contrastRatio(RGB(0, 0, 0), backdropColor("#101828", .light)) >= 7)
  }

  @Test func runsAGradientCornerToCorner() {
    let image = gradientPixels([RGB(hex: "#C6B4FA")!, RGB(hex: "#7862B4")!, RGB(hex: "#30274A")!], size: 16)
    #expect(image.pixels.count == 16 * 16 * 4)
    #expect(image.pixel(x: 0, y: 0).hex == "#c6b4fa")
    #expect(image.pixel(x: 15, y: 15).hex == "#30274a")
  }
}

@Suite("ThumbHash")
struct ThumbHashTests {
  // Hashes and decodes made by the `thumbhash` package (landscape, portrait, with alpha): the
  // decode must match it byte for byte (a weighted checksum of every byte).
  @Test("decodes as the thumbhash package does", arguments: [
    ("GncGpZp4eHhwiIiHiHiIeHCGCLd3", 32, 23, [0, 28, 255, 255, 0, 27, 255, 255], 52_277_645),
    ("GncGpBp4CId3iHd4eHhwhge3hw==", 18, 32, [0, 1, 255, 255, 0, 1, 255, 255], 40_929_218),
    ("XFeCVQ44h4dwiH14mIC3CKhrh4eAiIh4eA==", 32, 32, [101, 80, 158, 67, 101, 80, 158, 65], 60_349_324),
  ])
  func decodes(_ hash: String, _ width: Int, _ height: Int, _ first: [Int], _ sum: Int) throws {
    let image = try #require(ThumbHash.decode(base64: hash))
    #expect(image.width == width)
    #expect(image.height == height)
    #expect(image.pixels.prefix(8).map(Int.init) == first)
    var checksum = 0
    for (index, byte) in image.pixels.enumerated() { checksum = (checksum + Int(byte) * (index % 251 + 1)) % 2_147_483_647 }
    #expect(checksum == sum)
  }

  @Test func refusesShortHashes() {
    #expect(ThumbHash.decode(base64: "AAAA") == nil)
    #expect(ThumbHash.decode(base64: "not base64!") == nil)
  }

  @Test func makesABackdropMesh() throws {
    let backdrop = try #require(Backdrop.fromThumbHash("GncGpZp4eHhwiIiHiHiIeHCGCLd3", rows: 3, columns: 3))
    #expect(backdrop.mesh.count == 9)
    for color in backdrop.mesh { #expect(color.luminance <= backdropBand(.dark) + 0.01) }
    let fallback = Backdrop.of(Artwork(id: "a", color: "#ff0000", thumbhash: nil))
    #expect(fallback.mesh.allSatisfy { $0 == fallback.average })
  }
}
