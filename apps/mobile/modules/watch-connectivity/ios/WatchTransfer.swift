import Foundation

enum WatchConnectivityFailure: LocalizedError {
  case watchUnavailable
  case accountChanged
  case invalidAudio

  var errorDescription: String? {
    switch self {
    case .watchUnavailable: return "Install Squirmy on your Apple Watch and try again."
    case .accountChanged: return "The signed-in account changed. Try again from your library."
    case .invalidAudio: return "The audio file could not be prepared for Apple Watch."
    }
  }
}

struct WatchTransfer: Codable {
  enum State: String, Codable {
    case queued, sent, downloaded, failed
  }

  let transferId: String
  let id: String
  let accountId: String
  var state: State = .queued
  var error: String?
  var sentAt: Date?

  init?(metadata: [String: Any]) {
    guard metadata["schema"] as? Int == 1,
          let transferId = metadata["transferId"] as? String,
          let id = metadata["id"] as? String,
          let accountId = metadata["accountId"] as? String else { return nil }
    self.transferId = transferId
    self.id = id
    self.accountId = accountId
  }

  var payload: [String: Any] {
    var value: [String: Any] = ["transferId": transferId, "id": id, "accountId": accountId, "state": state.rawValue]
    value["error"] = error
    return value
  }
}
