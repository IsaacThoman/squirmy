import UIKit

/// The Clip and the installed guest remote use only the memory cache of this server's public
/// artwork. A decoded list cannot supply an API or an arbitrary URL to load.
struct CoverSpec: Decodable, Equatable {
  let artworkId: String
  let size: Int
  let key: String
  let thumbhash: String?
  private(set) var api: JamAPI?

  private enum CodingKeys: String, CodingKey { case artworkId, size, key, thumbhash }

  init(artwork: Artwork, size: Int = 160, api: JamAPI) {
    artworkId = artwork.id
    self.size = size
    key = JamArtworkLoader.key(origin: api.invitation.origin, artworkId: artwork.id, size: size)
    thumbhash = artwork.thumbhash
    self.api = api
    self.api?.token = nil
  }

  static func == (lhs: CoverSpec, rhs: CoverSpec) -> Bool {
    lhs.key == rhs.key && lhs.thumbhash == rhs.thumbhash
  }
}

extension JamAPI {
  func cover(_ artwork: Artwork?, size: Int = 160) -> CoverSpec? {
    artwork.map { CoverSpec(artwork: $0, size: size, api: self) }
  }
}

typealias ListArtworkOperation = Task<Void, Never>

extension ListArtwork {
  static func key(_ cover: CoverSpec) -> String { cover.key }

  static func memoryImage(_ cover: CoverSpec) -> UIImage? {
    JamArtworkLoader.shared.memoryImage(for: cover.key)
  }

  /// A reused cell can cancel its own callback without cancelling a shared request for the same cover.
  @MainActor
  static func load(_ cover: CoverSpec, done: @escaping (UIImage?, Bool) -> Void) -> ListArtworkOperation? {
    Task {
      guard !Task.isCancelled else { return }
      if let image = memoryImage(cover) { return done(image, true) }
      guard let api = cover.api else { return done(nil, false) }
      let image = await JamArtworkLoader.shared.image(artworkId: cover.artworkId, size: cover.size, api: api)
      if !Task.isCancelled { done(image, false) }
    }
  }
}

extension ThumbHash {
  /// Use the same SquirmyKit decoder as the guest player's backdrop.
  static func rgba(fromBase64 hash: String) -> (width: Int, height: Int, rgba: [UInt8])? {
    guard (8...36).contains(hash.utf8.count) else { return nil }
    let padded = hash + String(repeating: "=", count: (4 - hash.utf8.count % 4) % 4)
    guard let image = decode(base64: padded) else { return nil }
    return (image.width, image.height, image.pixels)
  }
}
