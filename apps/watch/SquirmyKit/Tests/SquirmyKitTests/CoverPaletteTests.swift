import Foundation
import Testing
@testable import SquirmyKit

/// Covers of every kind: vivid, light, pastel, dark, gray, and the ones the judges flagged (magenta, green, gold).
private let covers: [RGB] = {
  var list: [RGB] = []
  for r in [0, 40, 128, 200, 255] { for g in [0, 40, 128, 200, 255] { for b in [0, 40, 128, 200, 255] { list.append(RGB(UInt8(r), UInt8(g), UInt8(b))) } } }
  return list + [RGB(0xE0, 0x1E, 0xC8), RGB(0x2E, 0xD1, 0x4B), RGB(0xF2, 0xC9, 0x4C), RGB(0xF7, 0xE8, 0xEC), RGB(0xC6, 0xB4, 0xFA)]
}()

@Suite("CoverPalette")
struct CoverPaletteTests {
  @Test("white titles read at 7:1 over every colour of the mesh")
  func titles() {
    for cover in covers {
      let palette = CoverPalette(.solid(backdropPixel(cover, .dark)))
      for colour in palette.mesh { #expect(contrastRatio(RGB(255, 255, 255), colour) >= CoverPalette.titleContrast, "\(cover.hex)") }
    }
  }

  @Test("the tint and secondary text read at 4.5:1 over the brightest colour", arguments: [false, true])
  func text(gradient: Bool) {
    for cover in covers {
      let backdrop = gradient ? Backdrop.gradient([cover, RGB(255, 255, 255), cover.darkened(0.5)]) : .solid(backdropPixel(cover, .dark))
      let palette = CoverPalette(backdrop)
      #expect(contrastRatio(palette.tint, palette.brightest) >= CoverPalette.textContrast, "\(cover.hex) tint \(palette.tint.hex)")
      let secondary = composite(RGB(255, 255, 255), alpha: palette.secondaryOpacity, over: palette.brightest)
      #expect(contrastRatio(secondary, palette.brightest) >= CoverPalette.textContrast, "\(cover.hex)")
      #expect(palette.secondaryOpacity <= 0.8)
    }
  }

  @Test func mutesAVividCover() {
    let magenta = CoverPalette.lift(backdropPixel(RGB(0xE0, 0x1E, 0xC8), .dark))
    #expect(magenta.hsb.saturation <= 0.69)
    #expect(magenta.hsb.brightness <= 0.51)
  }

  @Test func keepsTheTintsHue() {
    let palette = CoverPalette(.solid(backdropPixel(RGB(0x2E, 0xD1, 0x4B), .dark)))
    let hsb = palette.tint.hsb
    #expect(abs(hsb.hue - 0.36) < 0.05)
    #expect(hsb.saturation > 0.1)
  }

  @Test func washesAFixedTintUntilItReads() {
    let under = RGB(0x40, 0x10, 0x60)
    let tint = CoverPalette.readable(RGB(0x50, 0x20, 0xA0), over: under)
    #expect(contrastRatio(tint, under) >= 4.5)
  }

  @Test func holdsAColourUnderALuminance() {
    let held = RGB(0, 200, 0).held(below: 0.1)
    #expect(held.luminance <= 0.101)
    #expect(held.r == 0 && held.b == 0)
  }
}
