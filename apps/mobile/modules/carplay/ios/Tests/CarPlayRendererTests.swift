import CarPlay
import XCTest
@testable import SquirmyCarPlay

@MainActor
final class CarPlayRendererTests: XCTestCase {
  private let renderer = CarPlayRenderer(traits: UITraitCollection(displayScale: 2))

  func testDistinctItemsForRepeatedIds() throws {
    let row = try JSONDecoder().decode(CarPlayRow.self, from: Data(#"{"id":"x","title":"X"}"#.utf8))
    let first = CarPlaySection(items: [row])
    var model = CarPlayList(id: "library", title: "Library", sections: [first])
    let list = renderer.make(model)
    let original = try XCTUnwrap(list.sections.first?.items.first)
    model.sections.append(first)
    renderer.render(model, into: list)
    XCTAssertEqual(list.sections.count, 2)
    XCTAssertTrue(list.sections.first?.items.first === original)
    XCTAssertFalse(list.sections.last?.items.first === original)
  }

  func testButtonLabelsAreLocalToEachControl() throws {
    for name in ["heart", "heart.fill", "play.fill", "shuffle"] {
      let symbol = try XCTUnwrap(UIImage(systemName: name))
      let original = symbol.accessibilityLabel
      let image = try XCTUnwrap(CarPlayArtwork.buttonImage(name, label: "Button"))
      XCTAssertFalse(image === symbol)
      XCTAssertEqual(image.accessibilityLabel, "Button")
      XCTAssertEqual(UIImage(systemName: name)?.accessibilityLabel, original)
    }
  }

  func testHeaderActionsUseOnlySupportedSlotsAndKeepOtherRows() throws {
    guard #available(iOS 26.4, *) else { throw XCTSkip("Details header requires iOS 26.4") }
    var model = try home([
      ["id": "play", "title": "Play", "icon": "play.fill"],
      ["id": "shuffle", "title": "Shuffle", "icon": "shuffle"],
      ["id": "more", "title": "More"],
    ])
    model.header = CarPlayHeader(title: "Album", actionIds: ["play", "shuffle", "more"])
    let original = UIImage(systemName: "play.fill")?.accessibilityLabel
    let list = renderer.make(model)
    let header = try XCTUnwrap(list.listHeader)
    let count = min(CPListTemplateDetailsHeader.maximumActionButtonCount, 2)
    XCTAssertEqual(header.actionButtons.count, count)
    XCTAssertEqual(list.sections.first?.items.count, 3 - count)
    XCTAssertEqual(UIImage(systemName: "play.fill")?.accessibilityLabel, original)
  }

  private func attachImage(_ image: UIImage?, name: String) throws {
    let attachment = XCTAttachment(data: try XCTUnwrap(image?.pngData()), uniformTypeIdentifier: "public.png")
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  private func cover(_ color: UIColor) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
    let image = UIGraphicsImageRenderer(size: CGSize(width: 50, height: 50)).image { context in
      color.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 50, height: 50))
    }
    try XCTUnwrap(image.pngData()).write(to: url)
    addTeardownBlock { try? FileManager.default.removeItem(at: url) }
    return url
  }

  // CarPlay resizes images to each type's presentation size. Compare rendered pixels,
  // since the PNG representation can change even for an identical solid cover.
  private func color(_ image: UIImage?) throws -> [UInt8] {
    let source = try XCTUnwrap(image?.cgImage)
    let context = try XCTUnwrap(CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(source, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    let data = try XCTUnwrap(context.data)
    return Array(UnsafeBufferPointer(start: data.assumingMemoryBound(to: UInt8.self), count: 4))
  }

  private func home(_ rows: [[String: Any]]) throws -> CarPlayList {
    let items = try JSONDecoder().decode([CarPlayRow].self, from: JSONSerialization.data(withJSONObject: rows))
    return CarPlayList(id: "home", title: "Home", sections: [CarPlaySection(items: items)])
  }

  func testRefreshBetweenDecodeAndFlushReplacesOldBatchForBothRowTypes() async throws {
    let old = try cover(.red), next = try cover(.blue)
    for chips in [true, false] {
      func model(_ url: URL) throws -> CarPlayList {
        try home([["id": "rail", "title": "Rail", "chips": chips, "images": [
          ["id": "one", "title": "One", "imageUrl": url.absoluteString],
        ]]])
      }
      let pixels = chips ? renderer.chipImagePixels : renderer.imageRowImagePixels
      let list = renderer.make(try model(old))
      let row = try XCTUnwrap(list.sections.first?.items.first as? CPListImageRowItem)
      let updated = try model(next)
      let loaded = expectation(description: "New cover decoded")
      // Join the exact same request as the row. This callback runs synchronously after the
      // renderer schedules its first flush, before the main queue can actually flush.
      renderer.artwork.load(old, pixels: pixels, scale: renderer.scale) { [renderer] _ in
        renderer.render(updated, into: list)
        XCTAssertTrue(list.sections.first?.items.first === row)
        renderer.artwork.load(next, pixels: pixels, scale: renderer.scale) { _ in loaded.fulfill() }
      }
      await fulfillment(of: [loaded], timeout: 3)
      try await Task.sleep(for: .milliseconds(80))
      let expected = try XCTUnwrap(renderer.artwork.cached(next, pixels: pixels, scale: renderer.scale))
      try attachImage(row.elements.first?.image, name: chips ? "chip" : "rail")
      XCTAssertEqual(try color(row.elements.first?.image), try color(expected))
      XCTAssertEqual(try color(expected), [0, 0, 255, 255])
      renderer.artwork.resetInFlight()
    }
  }

  func testGridAndChipsUseIndependentLimitsAndPerElementState() throws {
    let images: [[String: Any]] = (0..<24).map {
      ["id": String($0), "title": "Artist", "round": true, "enabled": $0 != 0, "icon": "person.crop.circle"]
    }
    let list = renderer.make(try home([
      ["id": "rail", "title": "Artists", "images": images],
      ["id": "chips", "title": "", "chips": true, "images": images],
    ]))
    let rows = try XCTUnwrap(list.sections.first?.items as? [CPListImageRowItem])
    XCTAssertEqual(rows.count, 2)
    XCTAssertEqual(rows.first?.elements.count, 4)
    XCTAssertEqual(rows.last?.elements.count, 8)
    XCTAssertEqual(rows.first?.allowsMultipleLines, false)
    XCTAssertEqual(rows.last?.allowsMultipleLines, true)
    let artist = try XCTUnwrap(rows.first?.elements.first as? CPListImageRowItemImageGridElement)
    XCTAssertEqual(artist.imageShape, .circular)
    var selected: [String] = []
    renderer.select = { _, id, finish in selected.append(id); finish?() }
    for row in rows {
      XCTAssertEqual(row.elements.first?.isEnabled, false)
      var completions = 0
      let tap = try XCTUnwrap(row.listImageRowHandler)
      tap(row, 0) { completions += 1 }
      tap(row, 1) { completions += 1 }
      XCTAssertEqual(completions, 2)
    }
    XCTAssertEqual(selected, ["1", "1"])
  }

  func testListPlaceholderHasBothStylesAndFailedFileCanRecoverOnSameModel() async throws {
    let url = try cover(.green)
    let data = try Data(contentsOf: url)
    try FileManager.default.removeItem(at: url)
    let model = try home([["id": "row", "title": "Row", "icon": "music.note", "imageUrl": url.absoluteString]])
    let list = renderer.make(model)
    let row = try XCTUnwrap(list.sections.first?.items.first as? CPListItem)
    let placeholder = try XCTUnwrap(row.image)
    XCTAssertFalse(placeholder.isSymbolImage)
    let asset = try XCTUnwrap(placeholder.imageAsset)
    let light = asset.image(with: UITraitCollection(userInterfaceStyle: .light))
    let dark = asset.image(with: UITraitCollection(userInterfaceStyle: .dark))
    try attachImage(light, name: "light")
    try attachImage(dark, name: "dark")
    XCTAssertNotEqual(light.pngData(), dark.pngData())

    let failed = expectation(description: "Missing file completes")
    renderer.artwork.load(url, pixels: renderer.listImagePixels, scale: renderer.scale) { image in
      XCTAssertNil(image)
      failed.fulfill()
    }
    await fulfillment(of: [failed], timeout: 4)
    try data.write(to: url)
    renderer.render(model, into: list)
    let retried = expectation(description: "Row retried")
    renderer.artwork.load(url, pixels: renderer.listImagePixels, scale: renderer.scale) { image in
      XCTAssertNotNil(image)
      XCTAssertEqual(try? self.color(row.image), [0, 255, 0, 255])
      retried.fulfill()
    }
    await fulfillment(of: [retried], timeout: 3)
  }

  func testMissingTileAndHeaderCoversRecoverWhenAnotherRowChanges() async throws {
    guard #available(iOS 26.4, *) else { throw XCTSkip("Details header requires iOS 26.4") }
    let url = try cover(.green)
    let data = try Data(contentsOf: url)
    try FileManager.default.removeItem(at: url)
    let tiles = [["id": "one", "title": "One", "imageUrl": url.absoluteString]]
    func model(_ title: String) throws -> CarPlayList {
      var page = try home([
        ["id": "chips", "title": "", "chips": true, "images": tiles],
        ["id": "rail", "title": "Rail", "images": tiles],
        ["id": "other", "title": title],
      ])
      page.header = CarPlayHeader(title: "Album", imageUrl: url, actionIds: [])
      return page
    }
    func waitForCovers(available: Bool) async {
      let completed = expectation(description: "All cover sizes settled")
      completed.expectedFulfillmentCount = 3
      for pixels in [renderer.chipImagePixels, renderer.imageRowImagePixels, renderer.headerImagePixels] {
        renderer.artwork.load(url, pixels: pixels, scale: renderer.scale) { image in
          XCTAssertEqual(image != nil, available)
          completed.fulfill()
        }
      }
      await fulfillment(of: [completed], timeout: 4)
    }
    let list = renderer.make(try model("Before"))
    let rows = try XCTUnwrap(list.sections.first).items.compactMap { $0 as? CPListImageRowItem }
    XCTAssertEqual(rows.count, 2)
    await waitForCovers(available: false)
    try data.write(to: url)
    renderer.render(try model("After"), into: list)
    await waitForCovers(available: true)
    try await Task.sleep(for: .milliseconds(80))
    for row in rows {
      XCTAssertEqual(try color(row.elements.first?.image), [0, 255, 0, 255])
    }
    XCTAssertEqual(try color(list.listHeader?.thumbnail.image), [0, 255, 0, 255])
  }

  func testResetCancelsOldReceiversAndPurgesDecodedCovers() async throws {
    let url = try cover(.purple)
    let artwork = renderer.artwork
    var stale = 0
    for pixels in 50..<100 {
      artwork.load(url, pixels: pixels, scale: 2) { _ in stale += 1 }
    }
    artwork.resetInFlight()
    let loaded = expectation(description: "Same URL in new session")
    artwork.load(url, pixels: 50, scale: 2) { image in
      XCTAssertNotNil(image)
      loaded.fulfill()
    }
    await fulfillment(of: [loaded], timeout: 3)
    XCTAssertEqual(stale, 0)
    XCTAssertNotNil(artwork.cached(url, pixels: 50, scale: 2))
    XCTAssertNil(artwork.cached(url, pixels: 51, scale: 2))
    artwork.resetInFlight()
    XCTAssertNil(artwork.cached(url, pixels: 50, scale: 2))
  }

  func testOnlyPublicArtworkIsEligibleForDiskCache() throws {
    let base = "https://example.org/proxy/Items/1/Images/Primary"
    let cover = base + "?tag=cover%26size&maxWidth=160&maxHeight=160&format=jpg"
    for url in [base, base + "?tag=version", cover] {
      XCTAssertTrue(CarPlayArtwork.allowsDiskCache(try XCTUnwrap(URL(string: url))))
    }
    for url in [cover + "&api_key=x", base + "?token=x", "https://example.org/art?tag=x",
                "https://u:p@example.org/cover", cover + "&X-Plex-Token=x"] {
      XCTAssertFalse(CarPlayArtwork.allowsDiskCache(try XCTUnwrap(URL(string: url))))
    }
  }
}
