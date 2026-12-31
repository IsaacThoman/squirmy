import Foundation

/**
 * The engine.io v4 and socket.io v5 wire format, as much of it as the long-polling transport
 * needs: text packets only, the default namespace only.
 *
 * A polling payload is engine.io packets separated by U+001E. An engine.io packet is a type
 * digit then data: `0` open (handshake JSON), `1` close, `2` ping, `3` pong, `4` message, `6`
 * noop. A message carries a socket.io packet: a type digit (`0` connect, `1` disconnect, `2`
 * event, `3` ack, `4` connect error), an optional ack id, then JSON.
 */
public enum EnginePacket: Equatable, Sendable {
  case open(EngineHandshake)
  case close
  case ping
  case pong
  case message(SocketPacket)
  case noop
  /// Binary, an upgrade, or anything else this client does not read.
  case unsupported

  static let separator: UInt8 = 0x1E

  /// The packets of a polling response body.
  public static func decodePayload(_ data: Data) -> [EnginePacket] {
    data.split(separator: separator, omittingEmptySubsequences: true).map(decode)
  }

  /// A polling request body for these packets.
  public static func encodePayload(_ packets: [Data]) -> Data {
    var body = Data()
    for (index, packet) in packets.enumerated() {
      if index > 0 { body.append(separator) }
      body.append(packet)
    }
    return body
  }

  public static func decode(_ data: Data) -> EnginePacket {
    guard let type = data.first else { return .unsupported }
    let rest = data.dropFirst()
    switch type {
    case UInt8(ascii: "0"):
      guard let handshake = try? JSONDecoder().decode(EngineHandshake.self, from: rest) else { return .unsupported }
      return .open(handshake)
    case UInt8(ascii: "1"): return .close
    case UInt8(ascii: "2"): return .ping
    case UInt8(ascii: "3"): return .pong
    case UInt8(ascii: "4"): return SocketPacket.decode(rest).map(EnginePacket.message) ?? .unsupported
    case UInt8(ascii: "6"): return .noop
    default: return .unsupported
    }
  }
}

public struct EngineHandshake: Decodable, Equatable, Sendable {
  public var sid: String
  public var pingInterval: Double
  public var pingTimeout: Double
  public var maxPayload: Int?
}

public enum SocketPacket: Equatable, Sendable {
  /// The namespace accepted the connection.
  case connect
  /// The server closed the namespace (a session that expired).
  case disconnect
  /// `name` and its arguments; `json` is the whole array, the name first.
  case event(name: String, json: Data, ackId: Int?)
  /// The answer to an event sent with `ackId`; `json` is the array of arguments.
  case ack(id: Int, json: Data)
  /// The connection was refused (`unauthorized`).
  case connectError(message: String)

  /// Parses a socket.io packet (the data of an engine.io message).
  public static func decode(_ data: Data) -> SocketPacket? {
    guard let type = data.first else { return nil }
    var rest = data.dropFirst()
    // Only the default namespace "/" is supported; reject packets for other namespaces.
    if rest.first == UInt8(ascii: "/") {
      let afterSlash = rest.dropFirst()
      if afterSlash.first == UInt8(ascii: ",") {
        rest = afterSlash.dropFirst()
      } else if afterSlash.isEmpty {
        rest = afterSlash
      } else {
        return nil
      }
    }
    var id: Int?
    var digits = 0
    while let byte = rest.first, byte >= UInt8(ascii: "0"), byte <= UInt8(ascii: "9"), digits < 16 {
      let digit = Int(byte - UInt8(ascii: "0"))
      guard (id ?? 0) <= (Int.max - digit) / 10 else { return nil }
      id = (id ?? 0) * 10 + digit
      rest = rest.dropFirst()
      digits += 1
    }
    let json = rest
    switch type {
    case UInt8(ascii: "0"): return .connect
    case UInt8(ascii: "1"): return .disconnect
    case UInt8(ascii: "2"):
      guard let name = eventName(json) else { return nil }
      return .event(name: name, json: json, ackId: id)
    case UInt8(ascii: "3"):
      guard let id else { return nil }
      return .ack(id: id, json: json)
    case UInt8(ascii: "4"):
      let message = (try? JSONDecoder().decode(JSONValue.self, from: json))?["message"]?.string ?? ""
      return .connectError(message: message)
    default: return nil
    }
  }

  /// `42<id>["name",payload]`, the data of an engine.io message.
  public static func encodeEvent(_ name: String, _ payload: any Encodable, ackId: Int?) throws -> Data {
    var data = Data("42".utf8)
    if let ackId { data.append(contentsOf: String(ackId).utf8) }
    data.append(try SquirmyJSON.encoder().encode([AnyEncodable(name), AnyEncodable(payload)]))
    return data
  }

  /// `40{"token":…}`: connects the default namespace with the session token.
  public static func encodeConnect(token: String) throws -> Data {
    var data = Data("40".utf8)
    data.append(try JSONEncoder().encode(["token": token]))
    return data
  }

  /// The event name at the start of `["name",…]`, read without parsing the arguments (a queue can be megabytes).
  static func eventName(_ json: Data) -> String? {
    var index = json.startIndex
    func skipSpace() {
      while index < json.endIndex, [0x20, 0x09, 0x0A, 0x0D].contains(json[index]) { index = json.index(after: index) }
    }
    skipSpace()
    guard index < json.endIndex, json[index] == UInt8(ascii: "[") else { return nil }
    index = json.index(after: index)
    skipSpace()
    guard index < json.endIndex, json[index] == UInt8(ascii: "\"") else { return nil }
    let start = json.index(after: index)
    var end = start
    while end < json.endIndex, json[end] != UInt8(ascii: "\"") {
      // An escaped name: let the JSON decoder read it.
      if json[end] == UInt8(ascii: "\\") {
        return try? SocketArguments(json: json).decode(String.self)
      }
      end = json.index(after: end)
    }
    guard end < json.endIndex else { return nil }
    return String(data: json[start..<end], encoding: .utf8)
  }
}

struct AnyEncodable: Encodable {
  let value: any Encodable
  init(_ value: any Encodable) { self.value = value }
  func encode(to encoder: Encoder) throws { try value.encode(to: encoder) }
}

/// One decoder per connection owner. The poll loop awaits delivery before issuing another GET.
actor SocketDecoder {
  struct Packet: Sendable {
    var engine: EnginePacket
    var arguments: SocketArguments?
  }

  func decode(_ data: Data, requests: [Int: String]) -> [Packet] {
    EnginePacket.decodePayload(data).map { packet in
      var args: SocketArguments?
      switch packet {
      case .message(.event(let name, let json, _)):
        var value = SocketArguments(json: json, offset: 1)
        switch name {
        case "session:state": value.prepare(StateUpdate.self)
        case "session:queue": value.prepare(QueueUpdate.self)
        case "session:queueOps": value.prepare(SessionQueueOps.self)
        case "session:moved": value.prepare(SessionHelloAck.self)
        case "devices": value.prepare(Lossy<DeviceInfo>.self)
        case "changes": value.prepare(EntityChanges.self)
        case "invalidate": value.prepare(Invalidation.self)
        case "event": value.prepare(ServerEvent.self)
        default: break
        }
        args = value
      case .message(.ack(let id, let json)):
        var value = SocketArguments(json: json)
        switch requests[id] {
        case "session:hello": value.prepare(SessionHelloAck.self)
        case "session:sync": value.prepare(SessionSyncAck.self)
        case "session:attach", "session:detach": value.prepare(SessionMoveAck.self)
        default: break
        }
        args = value
      default: break
      }
      return Packet(engine: packet, arguments: args)
    }
  }

  @concurrent static func encode(_ batch: [Data]) async -> Data { EnginePacket.encodePayload(batch) }
}
