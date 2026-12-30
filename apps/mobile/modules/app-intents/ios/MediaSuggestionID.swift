/// SiriKit suggestions carry a typed App Entity id. Free-form requests use CarPlay's
/// separate `squirmy:<media id>` namespace, which must pass through unchanged.
public struct MediaSuggestionID {
  public let id: String
  public let kind: String
  public static let prefix = "squirmy:item:"

  public init?(_ identifier: String?) {
    guard let identifier, identifier.hasPrefix(Self.prefix) else { return nil }
    let id = String(identifier.dropFirst(Self.prefix.count))
    if id == "liked" {
      kind = id
    } else {
      guard let colon = id.firstIndex(of: ":"), id.index(after: colon) < id.endIndex else { return nil }
      kind = String(id[..<colon])
      guard ["album", "artist", "playlist", "track", "mix"].contains(kind) else { return nil }
    }
    self.id = id
  }
}
