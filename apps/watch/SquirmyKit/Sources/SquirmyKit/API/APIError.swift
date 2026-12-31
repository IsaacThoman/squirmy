import Foundation

/**
 * Any failed request. `status` is the HTTP status, or 0 when no response came
 * (`network_error`, `offline`, `timeout`, `cancelled`). `code` is the server's stable code.
 */
public struct APIError: Error, Sendable, Equatable, LocalizedError {
  public var status: Int
  public var code: String
  public var message: String
  public var details: JSONValue?

  public init(status: Int, code: String, message: String, details: JSONValue? = nil) {
    self.status = status
    self.code = code
    self.message = message
    self.details = details
  }

  public static func network(_ message: String = "The server couldn’t be reached.") -> APIError {
    APIError(status: 0, code: "network_error", message: message)
  }

  public static let offline = APIError(status: 0, code: "offline", message: "You’re offline.")
  public static let cancelled = APIError(status: 0, code: "cancelled", message: "Cancelled.")
  public static let signedOut = APIError(status: 401, code: "unauthorized", message: "You’re signed out.")

  /// The request never reached the server, or no answer came back: trying again may work.
  public var isConnectivity: Bool { status == 0 && code != "cancelled" && code != "invalid_response" }

  /// The session token is no longer good: sign in again.
  public var isUnauthorized: Bool {
    status == 401 && code != "two_factor_required" && code != "invalid_credentials" && code != "invalid_code" && code != "invalid_challenge"
  }

  /**
   * The server answered and will not serve this (gone, forbidden, not available): asking again
   * gives the same answer. Timeouts and rate limits pass.
   */
  public var isRefusal: Bool { status >= 400 && status < 500 && status != 408 && status != 429 }

  /// What to tell the listener: short, plain, and never the raw code.
  public var userMessage: String {
    switch code {
    case "network_error", "offline", "timeout":
      return "Can’t reach your Squirmy server. Check the connection and try again."
    case "invalid_credentials":
      return "That username and password don’t match."
    case "two_factor_required":
      return "Enter the code from your authenticator app."
    case "invalid_code":
      return "That code didn’t work. Try the next one."
    case "invalid_challenge", "challenge_expired":
      return "That sign-in expired. Enter your password again."
    case "too_many_requests", "rate_limited":
      return "Too many tries. Wait a moment and try again."
    case "pending_approval":
      return "An admin needs to approve your account first."
    case "account_disabled", "user_disabled":
      return "This account is turned off."
    case "explicit_not_allowed":
      return "Explicit content is off for your account."
    case "artist_blocked":
      return "You blocked this artist."
    case "track_blocked":
      return "You blocked this song."
    case "not_found", "track_not_found", "album_not_found", "artist_not_found", "playlist_not_found":
      return "This isn’t on the server anymore."
    case "password_login_disabled":
      return "This server signs in with your phone or a pairing code."
    case "pairing_expired", "expired":
      return "The code expired. Start again for a new one."
    case "cancelled":
      return "Cancelled."
    default:
      if status == 401 { return "You’re signed out. Sign in again." }
      if status >= 500 { return "The server had a problem. Try again in a moment." }
      return message.isEmpty ? "Something went wrong." : message
    }
  }

  public var errorDescription: String? { userMessage }
}

extension Error {
  /// Any error as an `APIError`; URL errors become connectivity errors.
  public var asAPIError: APIError {
    if let error = self as? APIError { return error }
    if let error = self as? URLError {
      switch error.code {
      case .cancelled: return .cancelled
      case .timedOut: return APIError(status: 0, code: "timeout", message: error.localizedDescription)
      case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff:
        return APIError(status: 0, code: "offline", message: error.localizedDescription)
      default: return .network(error.localizedDescription)
      }
    }
    if self is CancellationError { return .cancelled }
    if self is DecodingError { return APIError(status: 0, code: "invalid_response", message: "The server sent something this app can’t read. Update the app or the server.") }
    return .network(localizedDescription)
  }
}
