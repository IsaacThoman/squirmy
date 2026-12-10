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
    #expect(CollectionCovers.mixName("Mix 3 · Late", custom: true) == "Mix 3 · Late")
    #expect(CollectionCovers.mixName("Similar to Pale Fruit") == "Similar to Pale Fruit")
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
