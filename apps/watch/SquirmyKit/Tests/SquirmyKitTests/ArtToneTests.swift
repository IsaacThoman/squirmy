import Foundation
import Testing
@testable import SquirmyKit

@Suite("CollectionCovers")
struct ArtToneTests {
  @Test("makes the colours client-core's artTone makes (cover-art.test.ts)")
  func sameAsClientCore() {
    let expected = ["#3366ff": "#2f4989", "#ff0000": "#7e3127", "#ffd000": "#5e4b02", "#808080": "#4d4d4d", "#2a9d8f": "#0d5951"]
    for (color, tone) in expected { #expect(CollectionCovers.artTone(color: color, thumbhash: nil).hex == tone, "\(color)") }
    #expect(CollectionCovers.artTone(color: nil, thumbhash: "7pgCDwpveHhPd4d2iIiHd4eI9/Zkb08G").hex == "#7d2e40")
    // URL-safe and unpadded ThumbHash matches the padded standard hash byte for byte.
    #expect(CollectionCovers.artTone(color: nil, thumbhash: "7pgCDwpveHhPd4d2iIiHd4eI9_Zkb08G") == CollectionCovers.artTone(color: nil, thumbhash: "7pgCDwpveHhPd4d2iIiHd4eI9/Zkb08G"))
  }

  @Test("linearBytes LUT matches toLinear bit-for-bit across all 256 sRGB byte values")
  func linearBytesParity() {
    #expect(linearBytes.count == 256)
    for byte in 0...255 {
      #expect(linearBytes[byte] == toLinear(Double(byte)), "byte \(byte)")
      #expect(Float(linearBytes[byte]) == Float(toLinear(Double(byte))), "float byte \(byte)")
    }
    for hash in ["GncGpZp4eHhwiIiHiHiIeHCGCLd3", "GncGpBp4CId3iHd4eHhwhge3hw==", "XFeCVQ44h4dwiH14mIC3CKhrh4eAiIh4eA=="] {
      let tone = CollectionCovers.artTone(color: nil, thumbhash: hash)
      #expect(contrastRatio(RGB(255, 255, 255), tone) >= 4.5, "\(hash)")
    }
  }

  @Test("is the blank tone without art, and white text reads on every tone")
  func blank() {
    #expect(CollectionCovers.artTone(color: nil, thumbhash: nil) == CollectionCovers.blankTone)
    #expect(CollectionCovers.artTone(color: "nope", thumbhash: "!!") == CollectionCovers.blankTone)
    for color in ["#ffffff", "#ffff00", "#00ff00", "#ff00ff", "#000000"] {
      #expect(contrastRatio(RGB(255, 255, 255), CollectionCovers.artTone(color: color, thumbhash: nil)) >= 4.5, "\(color)")
    }
    #expect(contrastRatio(RGB(255, 255, 255), CollectionCovers.likedTone) >= 4.5)
  }

  @Test("names a daily mix by its label and keeps a custom mix's name")
  func names() {
    #expect(CollectionCovers.mixName("Mix 3 · Indie Folk") == "Indie Folk Mix")
    #expect(CollectionCovers.mixName("Mix 1 · indie folk") == "indie folk Mix")
    #expect(CollectionCovers.mixName("Mix 12 · Hip Hop & Rock") == "Hip Hop & Rock Mix")
    #expect(CollectionCovers.mixName("Mix 3 · Indie · Folk") == "Indie · Folk Mix")
    #expect(CollectionCovers.mixName("Mix 3 · Late", custom: true) == "Mix 3 · Late")
    // Missing slot number must not trap when " · " shares the space after "Mix".
    #expect(CollectionCovers.mixTitle("Mix · Indie") == "Mix · Indie")
    #expect(CollectionCovers.mixName("Mix · Indie") == "Mix · Indie")
    #expect(CollectionCovers.mixTitle("Mix ") == "Mix ")
    #expect(CollectionCovers.mixTitle("Mix 3 · ") == "Mix 3 · ")
    #expect(CollectionCovers.mixTitle("Mix 3a · Indie") == "Mix 3a · Indie")
    // "Similar to <name>" preserves the entire name verbatim, even words in headingWords.
    #expect(CollectionCovers.mixName("Similar to Pale Fruit") == "Similar to Pale Fruit")
    #expect(CollectionCovers.mixName("Similar to the smiths") == "Similar to the smiths")
    #expect(CollectionCovers.headingTitle("Similar to the smiths") == "Similar to the smiths")
    #expect(CollectionCovers.headingTitle("Similar to new order") == "Similar to new order")
    #expect(CollectionCovers.headingTitle("Similar to you") == "Similar to you")
    #expect(CollectionCovers.headingTitle("Similar to bôa") == "Similar to bôa")
    #expect(CollectionCovers.headingTitle("Similar to ") == "Similar to ")
    #expect(CollectionCovers.headingTitle("") == "")
    #expect(CollectionCovers.headingTitle("Most played") == "Most Played")
    #expect(CollectionCovers.headingTitle("Because you listened to bôa") == "Because You Listened to bôa")
  }

  @Test("fits three tiles and two gaps between its insets")
  func layout() {
    let layout = MadeCoverLayout(size: 150)
    #expect(abs(layout.tile * 3 + layout.gap * 2 + layout.inset * 2 - 150) < 0.0001)
    #expect(MadeCoverLayout(size: 40).tileRadius == 2)
  }
}
