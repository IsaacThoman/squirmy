import Foundation

/**
 * The arguments of a socket.io message, kept as the JSON array they came in and decoded on
 * demand, so a 2 MB queue is parsed once, into the type that reads it.
 */
public struct SocketArguments: Sendable {
  /// A JSON array.
  public let json: Data
  /// Elements of the array before the first argument (1 for an event, whose name comes first).
  public let offset: Int
  private var prepared: (type: ObjectIdentifier, result: Result<any Sendable, Error>)?

  mutating func prepare<T: Decodable & Sendable>(_ type: T.Type) {
    let result = Result<any Sendable, Error> { try decode(type) }
    prepared = (ObjectIdentifier(type), result)
  }

  public init(json: Data, offset: Int = 0) {
    self.json = json
    self.offset = offset
  }

  /// Arguments made from values, for fakes.
  public init<T: Encodable>(_ value: T) throws {
    self.init(json: try SquirmyJSON.encoder().encode([value]))
  }

  public func decode<T: Decodable>(_ type: T.Type, at index: Int = 0) throws -> T {
    if index == 0, let prepared, prepared.type == ObjectIdentifier(type), let value = try prepared.result.get() as? T { return value }
    let decoder = SquirmyJSON.decoder()
    decoder.userInfo[ArgumentAt<T>.indexKey] = offset + index
    return try decoder.decode(ArgumentAt<T>.self, from: json).value
  }

  public var count: Int {
    max(0, ((try? JSONDecoder().decode(ArgumentCount.self, from: json).value) ?? 0) - offset)
  }
}

private struct ArgumentCount: Decodable {
  let value: Int
  init(from decoder: Decoder) throws { value = try decoder.unkeyedContainer().count ?? 0 }
}

private struct ArgumentAt<T: Decodable>: Decodable {
  nonisolated(unsafe) static var indexKey: CodingUserInfoKey { CodingUserInfoKey(rawValue: "argumentIndex")! }
  let value: T

  init(from decoder: Decoder) throws {
    var container = try decoder.unkeyedContainer()
    let index = decoder.userInfo[Self.indexKey] as? Int ?? 0
    guard index >= 0 else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Negative argument index \(index)")
    }
    for _ in 0..<index { _ = try container.decode(SkippedValue.self) }
    value = try container.decode(T.self)
  }
}

public enum TransportError: Error, Sendable, Equatable {
  case timeout
  case disconnected
}

/**
 * The connection `SessionClient` talks through (client-core's `SessionTransport`). The socket.io
 * client implements it; tests use a fake.
 *
 * `request`'s callback must run when the ack arrives, in order with server events: the client
 * relies on seeing a command's ack before the `session:state` that includes it.
 */
@MainActor
public protocol SessionTransport: AnyObject {
  var isConnected: Bool { get }
  /// Called with true on every (re)connect and false on every disconnect.
  func onConnectionChange(_ listener: @escaping @MainActor (Bool) -> Void) -> Cancellable
  /// Emits `event` with one argument and calls `callback` once: with the ack's arguments, or an error after `timeoutMs`.
  func request(_ event: String, _ payload: any Encodable & Sendable, timeoutMs: Double, _ callback: @escaping @MainActor (Result<SocketArguments, TransportError>) -> Void)
  /// Fire and forget.
  func emit(_ event: String, _ payload: any Encodable & Sendable)
  /// Subscribes to a server event.
  func on(_ event: String, _ listener: @escaping @MainActor (SocketArguments) -> Void) -> Cancellable
}
