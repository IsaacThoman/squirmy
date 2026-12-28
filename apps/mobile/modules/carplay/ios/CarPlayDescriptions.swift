import Foundation

private extension KeyedDecodingContainer {
  /// Lenient URL decoding so one malformed or unescaped image URL falls back to a placeholder
  /// instead of rejecting an entire `setRoot`, `push`, or `update` bridge payload.
  func decodeLossyURL(forKey key: Key) -> URL? {
    guard let raw = try? decodeIfPresent(String.self, forKey: key), !raw.isEmpty else { return nil }
    if let url = URL(string: raw) { return url }
    if raw.hasPrefix("file://") {
      return URL(fileURLWithPath: String(raw.dropFirst("file://".count)))
    }
    return nil
  }
}

struct CarPlayList: Decodable, Equatable {
  var id: String
  var title: String
  var tabIcon: String?
  var sections: [CarPlaySection] = []
  var emptyTitle: String?
  var emptyDetail: String?
  var loading: Bool?
  var header: CarPlayHeader?
}

struct CarPlayHeader: Decodable, Equatable {
  var title: String
  var detail: String?
  var imageUrl: URL?
  var icon: String?
  var actionIds: [String]

  enum CodingKeys: String, CodingKey {
    case title, detail, imageUrl, icon, actionIds
  }

  init(title: String, detail: String? = nil, imageUrl: URL? = nil, icon: String? = nil, actionIds: [String]) {
    self.title = title
    self.detail = detail
    self.imageUrl = imageUrl
    self.icon = icon
    self.actionIds = actionIds
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    title = try container.decode(String.self, forKey: .title)
    detail = try container.decodeIfPresent(String.self, forKey: .detail)
    imageUrl = container.decodeLossyURL(forKey: .imageUrl)
    icon = try container.decodeIfPresent(String.self, forKey: .icon)
    actionIds = try container.decode([String].self, forKey: .actionIds)
  }
}

struct CarPlaySection: Decodable, Equatable {
  var title: String?
  var items: [CarPlayRow]
}

struct CarPlayRow: Decodable, Equatable {
  var id: String
  var title: String
  var detail: String?
  var imageUrl: URL?
  var icon: String?
  var enabled: Bool?
  var playing: Bool?
  var disclosure: Bool?
  var images: [CarPlayTile]?
  var chips: Bool?

  enum CodingKeys: String, CodingKey {
    case id, title, detail, imageUrl, icon, enabled, playing, disclosure, images, chips
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    title = try container.decode(String.self, forKey: .title)
    detail = try container.decodeIfPresent(String.self, forKey: .detail)
    imageUrl = container.decodeLossyURL(forKey: .imageUrl)
    icon = try container.decodeIfPresent(String.self, forKey: .icon)
    enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled)
    playing = try container.decodeIfPresent(Bool.self, forKey: .playing)
    disclosure = try container.decodeIfPresent(Bool.self, forKey: .disclosure)
    images = try container.decodeIfPresent([CarPlayTile].self, forKey: .images)
    chips = try container.decodeIfPresent(Bool.self, forKey: .chips)
  }
}

struct CarPlayTile: Decodable, Equatable {
  var id: String
  var title: String
  var imageUrl: URL?
  var icon: String?
  var round: Bool?
  var enabled: Bool?

  enum CodingKeys: String, CodingKey {
    case id, title, imageUrl, icon, round, enabled
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    title = try container.decode(String.self, forKey: .title)
    imageUrl = container.decodeLossyURL(forKey: .imageUrl)
    icon = try container.decodeIfPresent(String.self, forKey: .icon)
    round = try container.decodeIfPresent(Bool.self, forKey: .round)
    enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled)
  }
}

struct CarPlayNowPlaying: Decodable, Equatable {
  var shuffle = false
  var repeatMode = "off"
  var liked: Bool?
  var hasTrack = false
  var upNext = false
  var album = false

  enum CodingKeys: String, CodingKey {
    case shuffle, liked, hasTrack, upNext, album
    case repeatMode = "repeat"
  }
}
