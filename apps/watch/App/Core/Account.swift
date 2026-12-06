import Foundation
import Security
import WatchKit

/// The account the watch is signed in to. The token is in the Keychain, never here.
struct Account: Codable, Sendable, Hashable {
  var serverURL: URL
  var userId: String
  var username: String
  var displayName: String
  var role: UserRole
  /// How it signed in: through the phone, a pairing code, or a password.
  var method: SignInMethod

  /// `accountKey` of the WatchConnectivity protocol, as the iPhone app writes it: server address + "|" + user id.
  var key: String { accountKey(serverURL: serverURL, userId: userId) }

  /// A folder name for the account's caches and downloads.
  var folderName: String {
    key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? userId
  }
}

enum SignInMethod: String, Codable, Sendable {
  case phone, pairing, password
}

/// The watch's own device identity: one id for its life, a name the user recognises.
struct DeviceIdentity {
  static let localName = "This Watch"

  static var id: String {
    let defaults = UserDefaults.standard
    if let id = defaults.string(forKey: "deviceId") { return id }
    let id = UUID().uuidString.lowercased()
    defaults.set(id, forKey: "deviceId")
    return id
  }

  @MainActor static var name: String {
    let watch = WKInterfaceDevice.current()
    let savedName = UserDefaults.standard.string(forKey: "deviceName")
    for value in [savedName, watch.name] {
      guard var name = value?.trimmingCharacters(in: .whitespacesAndNewlines), name != "Apple Watch", name != watch.model else { continue }
      while name.utf16.count > 80 { name.removeLast() }
      if !name.isEmpty { return name }
    }
    // watchOS can return a generic name for privacy. A stable suffix also distinguishes identical models.
    return "Apple Watch \(id.suffix(4).uppercased())"
  }

  @MainActor static func device() -> ClientDevice {
    ClientDevice(id: id, name: name, kind: .watch)
  }
}

/// Saves the signed-in account in UserDefaults and its token in the Keychain.
@MainActor
final class AccountStore {
  private let defaults = UserDefaults.standard
  private let keychain = Keychain(service: "com.isaacthoman.squirmy.watch.session")

  func load() -> (account: Account, token: String)? {
    guard let data = defaults.data(forKey: "account"), let account = try? JSONDecoder().decode(Account.self, from: data), let token = keychain.read(account.key) else {
      return nil
    }
    return (account, token)
  }

  func save(_ account: Account, token: String) {
    keychain.write(account.key, token)
    if let data = try? JSONEncoder().encode(account) { defaults.set(data, forKey: "account") }
  }

  func clear() {
    if let data = defaults.data(forKey: "account"), let account = try? JSONDecoder().decode(Account.self, from: data) { keychain.delete(account.key) }
    defaults.removeObject(forKey: "account")
  }

  /// Everything, Keychain included (the DEBUG `SQUIRMY_RESET`).
  func wipe() {
    clear()
    keychain.deleteAll()
  }
}

/// Generic passwords in the Keychain, readable after the first unlock (background downloads and playback need the token).
struct Keychain: Sendable {
  let service: String

  func read(_ account: String) -> String? {
    var query = base(account)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: AnyObject?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  func write(_ account: String, _ value: String) {
    let data = Data(value.utf8)
    let status = SecItemUpdate(base(account) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecItemNotFound {
      var query = base(account)
      query[kSecValueData as String] = data
      query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      SecItemAdd(query as CFDictionary, nil)
    }
  }

  func delete(_ account: String) {
    SecItemDelete(base(account) as CFDictionary)
  }

  func deleteAll() {
    SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
  }

  private func base(_ account: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
  }
}
