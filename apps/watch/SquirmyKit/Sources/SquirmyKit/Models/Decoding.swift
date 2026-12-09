import Foundation

/// The core of the Squirmy watch app.
public enum SquirmyKit {
  public static let name = "SquirmyKit"
}

/**
 * An enum the server may grow. A value this build does not know decodes as `fallback`
 * instead of failing the whole answer, so a newer server never breaks an older watch.
 */
public protocol TolerantEnum: RawRepresentable, Codable, Sendable, Hashable, CaseIterable where RawValue == String {
  static var fallback: Self { get }
}

extension TolerantEnum {
  public init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = Self(rawValue: raw) ?? Self.fallback
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(rawValue)
  }
}

/**
 * An array whose elements are decoded one by one: one the app cannot read (a kind of Home
 * section it does not know, a malformed row) is left out rather than failing the list. A
 * missing key reads as empty.
 */
@propertyWrapper
public struct Lossy<Element: Codable & Sendable>: Codable, Sendable {
  public var wrappedValue: [Element]

  public init(wrappedValue: [Element]) {
    self.wrappedValue = wrappedValue
  }

  public init(from decoder: Decoder) throws {
    var container = try decoder.unkeyedContainer()
    var items: [Element] = []
    items.reserveCapacity(container.count ?? 0)
    while !container.isAtEnd {
      if let item = try? container.decode(Element.self) {
        items.append(item)
      } else {
        // Step past the element that failed.
        _ = try container.decode(SkippedValue.self)
      }
    }
    wrappedValue = items
  }

  public func encode(to encoder: Encoder) throws {
    try wrappedValue.encode(to: encoder)
  }
}

/// The unkeyed container advances without materializing the discarded value.
struct SkippedValue: Decodable {
  init(from decoder: Decoder) {}
}

extension Lossy: Equatable where Element: Equatable {}
extension Lossy: Hashable where Element: Hashable {}

extension KeyedDecodingContainer {
  public func decode<T>(_ type: Lossy<T>.Type, forKey key: Key) throws -> Lossy<T> {
    (try? decodeIfPresent(type, forKey: key)) ?? Lossy(wrappedValue: [])
  }
}

/// Any JSON value, for payloads the app passes along or inspects loosely (`details` of an error, query keys).
public enum JSONValue: Codable, Sendable, Hashable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  public init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() { self = .null }
    else if let value = try? container.decode(Bool.self) { self = .bool(value) }
    else if let value = try? container.decode(Double.self) { self = .number(value) }
    else if let value = try? container.decode(String.self) { self = .string(value) }
    else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
    else { self = .object(try container.decode([String: JSONValue].self)) }
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .bool(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .string(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    }
  }

  public var string: String? {
    if case .string(let value) = self { return value }
    return nil
  }

  public var number: Double? {
    if case .number(let value) = self { return value }
    return nil
  }

  public var bool: Bool? {
    if case .bool(let value) = self { return value }
    return nil
  }

  public var array: [JSONValue]? {
    if case .array(let value) = self { return value }
    return nil
  }

  public subscript(key: String) -> JSONValue? {
    if case .object(let value) = self { return value[key] }
    return nil
  }

  /// Decodes this value as `T` (it is re-encoded first, which is cheap for the small payloads it carries).
  public func decode<T: Decodable>(_ type: T.Type) throws -> T {
    try JSONDecoder().decode(type, from: try JSONEncoder().encode(self))
  }

  /// Any `Encodable` as a JSON value.
  public static func from<T: Encodable>(_ value: T) throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: try JSONEncoder().encode(value))
  }
}

/// The server's dates: ISO 8601 with fractional seconds and an offset.
public enum ServerDate {
  nonisolated(unsafe) private static let fractional: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()
  nonisolated(unsafe) private static let plain: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter
  }()
  private static let lock = NSLock()

  /// Null for anything that is not such a date.
  public static func parse(_ value: String?) -> Date? {
    guard let value else { return nil }
    lock.lock()
    defer { lock.unlock() }
    return fractional.date(from: value) ?? plain.date(from: value)
  }

  /// Epoch milliseconds, or nil.
  public static func milliseconds(_ value: String?) -> Double? {
    parse(value).map { $0.timeIntervalSince1970 * 1000 }
  }

  public static func string(_ date: Date) -> String {
    lock.lock()
    defer { lock.unlock() }
    return fractional.string(from: date)
  }
}

/// The JSON coders every part of the kit uses.
public enum SquirmyJSON {
  public static func decoder() -> JSONDecoder { JSONDecoder() }

  public static func encoder() -> JSONEncoder {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    return encoder
  }
}
