import Foundation

/// Mirrors `packages/contracts/src/auth.ts`.

public enum UserRole: String, TolerantEnum {
  case admin, member, pending
  case unknown = "__unknown"
  public static let fallback = UserRole.unknown
}

public struct User: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var username: String
  public var displayName: String?
  public var role: UserRole
  public var canUpload: Bool
  public var canAcquire: Bool
  public var createdAt: String?
  public var disabled: Bool
  public var explicitRestricted: Bool
  public var allowsExplicit: Bool
  @Lossy public var blockedArtistIds: [String]

  public init(
    id: String, username: String, displayName: String? = nil, role: UserRole = .member, canUpload: Bool = false,
    canAcquire: Bool = false, createdAt: String? = nil, disabled: Bool = false, explicitRestricted: Bool = false,
    allowsExplicit: Bool = true, blockedArtistIds: [String] = []
  ) {
    self.id = id
    self.username = username
    self.displayName = displayName
    self.role = role
    self.canUpload = canUpload
    self.canAcquire = canAcquire
    self.createdAt = createdAt
    self.disabled = disabled
    self.explicitRestricted = explicitRestricted
    self.allowsExplicit = allowsExplicit
    self.blockedArtistIds = blockedArtistIds
  }

  enum CodingKeys: String, CodingKey {
    case id, username, displayName, role, canUpload, canAcquire, createdAt, disabled, explicitRestricted, allowsExplicit, blockedArtistIds
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    username = try c.decode(String.self, forKey: .username)
    displayName = try c.decodeIfPresent(String.self, forKey: .displayName)
    role = try c.decodeIfPresent(UserRole.self, forKey: .role) ?? .member
    canUpload = try c.decodeIfPresent(Bool.self, forKey: .canUpload) ?? false
    canAcquire = try c.decodeIfPresent(Bool.self, forKey: .canAcquire) ?? false
    createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
    disabled = try c.decodeIfPresent(Bool.self, forKey: .disabled) ?? false
    explicitRestricted = try c.decodeIfPresent(Bool.self, forKey: .explicitRestricted) ?? false
    allowsExplicit = try c.decodeIfPresent(Bool.self, forKey: .allowsExplicit) ?? true
    _blockedArtistIds = try c.decode(Lossy<String>.self, forKey: .blockedArtistIds)
  }

  /// The name to show: the display name, else the username.
  public var name: String { displayName.flatMap { $0.isEmpty ? nil : $0 } ?? username }

  /// An admin, or a member who may fetch music on demand (see `TrackAvailability`).
  public var isRequester: Bool { role == .admin || canAcquire }
}

public struct SetupStatus: Codable, Sendable, Hashable {
  public var needsSetup: Bool
  public var version: String
  public var serverName: String
  public var passwordLoginEnabled: Bool
  public var sharingEnabled: Bool

  enum CodingKeys: String, CodingKey { case needsSetup, version, serverName, passwordLoginEnabled, sharingEnabled }

  public init(needsSetup: Bool = false, version: String = "", serverName: String = "Squirmy", passwordLoginEnabled: Bool = true, sharingEnabled: Bool = false) {
    self.needsSetup = needsSetup
    self.version = version
    self.serverName = serverName
    self.passwordLoginEnabled = passwordLoginEnabled
    self.sharingEnabled = sharingEnabled
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    needsSetup = try c.decodeIfPresent(Bool.self, forKey: .needsSetup) ?? false
    version = try c.decodeIfPresent(String.self, forKey: .version) ?? ""
    serverName = try c.decodeIfPresent(String.self, forKey: .serverName) ?? "Squirmy"
    passwordLoginEnabled = try c.decodeIfPresent(Bool.self, forKey: .passwordLoginEnabled) ?? true
    sharingEnabled = try c.decodeIfPresent(Bool.self, forKey: .sharingEnabled) ?? false
  }
}

/// `ClientDevice.kind`. A kind this build does not know shows as `other`.
public enum DeviceKind: String, TolerantEnum {
  case ios, ipad, android, tv, web, desktop, speaker, watch, other
  public static let fallback = DeviceKind.other
}

/// Identifies the calling install (`ClientDevice`).
public struct ClientDevice: Codable, Sendable, Hashable {
  public var id: String
  public var name: String
  public var kind: DeviceKind

  public init(id: String, name: String, kind: DeviceKind) {
    self.id = id
    self.name = name
    self.kind = kind
  }
}

public struct AuthResponse: Codable, Sendable, Hashable {
  public var user: User
  public var token: String
}

public struct LoginRequest: Codable, Sendable {
  public var username: String
  public var password: String
  public var device: ClientDevice?
}

public struct TwoFactorLoginRequest: Codable, Sendable {
  public var challenge: String
  public var code: String
  public var device: ClientDevice?
}

/// `details` of the 401 `two_factor_required` from `POST /auth/login`.
public struct TwoFactorChallenge: Codable, Sendable, Hashable {
  public var challenge: String
  public var expiresAt: String?
}

/// The devices that sign in by pairing.
public enum PairingDeviceKind: String, Codable, Sendable {
  case tv, speaker, watch
}

public struct StartPairingRequest: Codable, Sendable {
  public struct Device: Codable, Sendable {
    public var id: String
    public var name: String
    public var kind: PairingDeviceKind
  }

  public var device: Device
}

/// `POST /auth/tv-pairing/start`: a code to show (and a QR code of `verificationUrl`), and the secret to poll with.
public struct Pairing: Codable, Sendable, Hashable {
  public var deviceCode: String
  public var userCode: String
  public var verificationUrl: String
  /// The server's QR image of `verificationUrl`, as a data URL (SVG). The watch draws its own (`QRCode`).
  public var qrCode: String?
  public var expiresAt: String
  public var expiresInSeconds: Int
  public var intervalSeconds: Int

  /// `ABCD-EFGH`, as the TV and web show it.
  public var displayCode: String {
    let code = userCode.replacingOccurrences(of: "-", with: "")
    guard code.count == 8 else { return userCode }
    return "\(code.prefix(4))-\(code.suffix(4))"
  }

  /// The verification URL with the code filled in, for the QR code: the phone's camera opens the approval at once.
  public var verificationLink: String {
    guard var components = URLComponents(string: verificationUrl) else { return verificationUrl }
    if components.queryItems?.contains(where: { $0.name == "code" }) == true { return verificationUrl }
    components.queryItems = (components.queryItems ?? []) + [URLQueryItem(name: "code", value: userCode.replacingOccurrences(of: "-", with: ""))]
    return components.string ?? verificationUrl
  }
}

extension AuthResponse {
  /// A phone may have approved the code with another account. Only discard the newly issued token.
  func checkedPairingSession(on server: URL, phoneAccountKey: String?, discard: (String) -> Void) -> AuthResponse? {
    if let phoneAccountKey, accountKey(serverURL: server, userId: user.id) != phoneAccountKey {
      discard(token)
      return nil
    }
    return self
  }
}

/// `POST /auth/tv-pairing/poll`.
public enum PairingPoll: Decodable, Sendable {
  case pending(intervalSeconds: Int)
  case slowDown(intervalSeconds: Int)
  case approved(AuthResponse)

  enum CodingKeys: String, CodingKey { case status, intervalSeconds, session }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let status = try c.decode(String.self, forKey: .status)
    switch status {
    case "approved": self = .approved(try c.decode(AuthResponse.self, forKey: .session))
    case "slow_down": self = .slowDown(intervalSeconds: try c.decodeIfPresent(Int.self, forKey: .intervalSeconds) ?? 10)
    default: self = .pending(intervalSeconds: try c.decodeIfPresent(Int.self, forKey: .intervalSeconds) ?? 5)
    }
  }
}

public struct Ok: Codable, Sendable, Hashable {
  public var ok: Bool?
}
