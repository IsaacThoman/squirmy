import ExpoModulesCore

#if os(iOS)
import AuthenticationServices
import UIKit
#endif

public final class PasskeysModule: Module {
  #if os(iOS)
  private var ceremony: PasskeyCeremony?
  #endif

  public func definition() -> ModuleDefinition {
    Name("SquirmyPasskeys")

    Function("isSupported") {
      #if os(iOS)
      if #available(iOS 16, *) { return true }
      #endif
      return false
    }

    #if os(iOS)
    AsyncFunction("register") { (domain: String, challenge: String, username: String, userID: String, excluded: [String], promise: Promise) in
      guard #available(iOS 16, *),
            let challengeData = Data(base64URL: challenge),
            let userData = Data(base64URL: userID) else {
        promise.reject("ERR_PASSKEY_OPTIONS", "Passkey registration is unavailable.")
        return
      }
      let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: domain)
      let request = provider.createCredentialRegistrationRequest(challenge: challengeData, name: username, userID: userData)
      request.userVerificationPreference = .required
      if #available(iOS 17.4, *) {
        request.excludedCredentials = excluded.compactMap { Data(base64URL: $0) }
          .map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
      }
      self.perform(request, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("authenticate") { (domain: String, challenge: String, promise: Promise) in
      guard #available(iOS 16, *), let data = Data(base64URL: challenge) else {
        promise.reject("ERR_PASSKEY_OPTIONS", "Passkey sign-in is unavailable.")
        return
      }
      let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: domain)
      let request = provider.createCredentialAssertionRequest(challenge: data)
      request.userVerificationPreference = .required
      self.perform(request, promise: promise)
    }.runOnQueue(.main)
    #endif
  }

  #if os(iOS)
  private func perform(_ request: ASAuthorizationRequest, promise: Promise) {
    guard ceremony == nil, let window = appContext?.utilities?.currentViewController()?.view.window else {
      promise.reject("ERR_PASSKEY_UNAVAILABLE", "The app can’t open the passkey prompt right now.")
      return
    }
    let ceremony = PasskeyCeremony(request: request, window: window, promise: promise) { [weak self] in
      self?.ceremony = nil
    }
    self.ceremony = ceremony
    ceremony.start()
  }
  #endif
}

#if os(iOS)
private final class PasskeyCeremony: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
  private let controller: ASAuthorizationController
  private let window: ASPresentationAnchor
  private let promise: Promise
  private let finished: () -> Void

  init(request: ASAuthorizationRequest, window: ASPresentationAnchor, promise: Promise, finished: @escaping () -> Void) {
    controller = ASAuthorizationController(authorizationRequests: [request])
    self.window = window
    self.promise = promise
    self.finished = finished
  }

  func start() {
    controller.delegate = self
    controller.presentationContextProvider = self
    controller.performRequests()
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { window }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
    defer { finished() }
    switch authorization.credential {
    case let credential as ASAuthorizationPlatformPublicKeyCredentialRegistration:
      guard let attestation = credential.rawAttestationObject else {
        promise.reject("ERR_PASSKEY_RESPONSE", "The passkey provider returned no registration data.")
        return
      }
      resolve(id: credential.credentialID, response: [
        "attestationObject": attestation.base64URL,
        "clientDataJSON": credential.rawClientDataJSON.base64URL,
      ])
    case let credential as ASAuthorizationPlatformPublicKeyCredentialAssertion:
      resolve(id: credential.credentialID, response: [
        "authenticatorData": credential.rawAuthenticatorData.base64URL,
        "clientDataJSON": credential.rawClientDataJSON.base64URL,
        "signature": credential.signature.base64URL,
        "userHandle": credential.userID.base64URL,
      ])
    default:
      promise.reject("ERR_PASSKEY_RESPONSE", "The passkey provider returned an unexpected credential.")
    }
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
    defer { finished() }
    if (error as? ASAuthorizationError)?.code == .canceled {
      promise.resolve(nil)
    } else if #available(iOS 18, *), (error as? ASAuthorizationError)?.code == .matchedExcludedCredential {
      promise.reject("ERR_PASSKEY_EXISTS", "This device already has a passkey for your account.")
    } else {
      promise.reject("ERR_PASSKEY_PROVIDER", "Couldn’t use a passkey. This app must be associated with your server’s domain.")
    }
  }

  private func resolve(id: Data, response: [String: String]) {
    promise.resolve([
      "id": id.base64URL,
      "rawId": id.base64URL,
      "type": "public-key",
      "response": response,
      "clientExtensionResults": [:],
    ] as [String: Any])
  }
}

private extension Data {
  init?(base64URL: String) {
    let base64 = base64URL.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    self.init(base64Encoded: base64 + String(repeating: "=", count: (4 - base64.count % 4) % 4))
  }

  var base64URL: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}
#endif
