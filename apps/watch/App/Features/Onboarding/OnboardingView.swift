import SwiftUI

/**
 * Signing in. A working stub until the designed onboarding replaces it: with the iPhone, a
 * pairing code, or a server, username and password (with two-factor).
 */
struct OnboardingView: View {
  @Environment(AppModel.self) private var app
  @State private var server = ""
  @State private var username = ""
  @State private var password = ""
  @State private var code = ""

  var body: some View {
    List {
      switch app.signIn {
      case .working(let text):
        ProgressView(text).listRowBackground(Color.clear)
      case .pairing(let pairing):
        Section(pairing.viaPhone ? "Approving on your iPhone" : "Go to \(pairing.verificationURL)") {
          Text(pairing.userCode).font(.title2.monospaced()).accessibilityIdentifier("pairingCode")
          if let qr = pairing.qr { QRCodeView(matrix: qr).frame(width: 120, height: 120) }
          Button("Cancel") { app.cancelSignIn() }
        }
      case .twoFactor, .twoFactorFailed:
        Section("Two-factor code") {
          if case .twoFactorFailed(_, _, let message) = app.signIn { Text(message).foregroundStyle(Theme.danger) }
          TextField("Code", text: $code).accessibilityIdentifier("code")
          Button("Verify") { Task { await app.submitTwoFactor(code: code) } }.accessibilityIdentifier("verify")
          Button("Cancel") { app.cancelSignIn() }
        }
      case .idle, .failed:
        VStack(spacing: 6) {
          WormMark(size: 48, bobbing: true)
          Text("Squirmy").font(.title3.weight(.semibold))
        }
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
        if case .failed(let message) = app.signIn {
          Text(message).foregroundStyle(Theme.danger).accessibilityIdentifier("signInError")
        }
        Button("Sign in with iPhone") { Task { await app.signInWithPhone() } }
        Section("Server") {
          TextField("Server", text: $server).textContentType(.URL).accessibilityIdentifier("server")
          Button("Pairing code") { Task { await app.startPairing(server: server) } }.accessibilityIdentifier("pair")
          TextField("Username", text: $username).textContentType(.username).accessibilityIdentifier("username")
          SecureField("Password", text: $password).accessibilityIdentifier("password")
          Button("Sign in") { Task { await app.signIn(server: server, username: username, password: password) } }.accessibilityIdentifier("signIn")
        }
      }
    }
  }
}

/// A QR code's modules, dark on white with its quiet zone.
struct QRCodeView: View {
  let matrix: QRMatrix

  var body: some View {
    Canvas { context, size in
      let module = size.width / CGFloat(matrix.size)
      context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.white))
      for row in 0..<matrix.size {
        for column in 0..<matrix.size where matrix.isDark(row: row, column: column) {
          context.fill(Path(CGRect(x: CGFloat(column) * module, y: CGFloat(row) * module, width: module, height: module)), with: .color(.black))
        }
      }
    }
    .accessibilityLabel("QR code")
  }
}
