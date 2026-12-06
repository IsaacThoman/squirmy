/// A collection read may only apply while it still belongs to the current account and request.
public struct DownloadRevisions: Sendable {
  public struct Read: Equatable, Sendable {
    fileprivate let generation: UInt64
    public let collection: String
    fileprivate let revision: UInt64?
  }

  public private(set) var account: UInt64 = 0
  private var generation: UInt64 = 0
  private var next: UInt64 = 0
  private var collections: [String: UInt64] = [:]

  public init() {}

  public func read(_ id: String) -> Read {
    Read(generation: generation, collection: id, revision: collections[id])
  }

  public func isCurrent(_ read: Read) -> Bool { self.read(read.collection) == read }

  public mutating func begin(_ id: String) -> Read {
    next &+= 1
    collections[id] = next
    return read(id)
  }

  public mutating func reset() {
    account &+= 1
    invalidateAll()
  }

  public mutating func invalidateAll() {
    generation &+= 1
    collections = [:]
  }
}
