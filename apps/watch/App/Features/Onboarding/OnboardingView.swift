import SwiftUI

/**
 * Signing in, three ways, easiest first: with the paired iPhone (one tap, nothing typed: the
 * phone names its server and approves this watch), with a code (a QR and a short code to approve
 * in Squirmy on a phone or on the web, for a watch without the iPhone app), or with a server
 * address, username and password (and two-factor). The worm keeps you company throughout.
 * Shown in the root's stack while signed out; the other ways push from here.
 */
struct OnboardingView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        switch app.signIn {
        case .pairing(let info) where !info.viaPhone:
          PairingCodeView(info: info)
        default:
          welcome
        }
      }
      .padding(.horizontal, 4)
      .animation(Motion.spring(reduceMotion), value: app.signIn)
    }
    .scrollBounceBehavior(.basedOnSize)
    .containerBackground(for: .navigation) { OnboardingBackdrop() }
  }

  private var welcome: some View {
    VStack(spacing: ScreenSize.isCompact ? 3 : 6) {
      WormMark(size: ScreenSize.isCompact ? 38 : 50, bobbing: true)
      Text("Squirmy")
        .font(.system(.title3, weight: .bold))
        .accessibilityAddTraits(.isHeader)
      switch app.signIn {
      case .working(let text):
        SignInProgress(text: text) { app.cancelSignIn() }
          .padding(.top, 6)
      case .pairing:
        // The iPhone has the code and approves it; the watch only waits.
        SignInProgress(text: "Approving on your iPhone…", symbol: "iphone") { app.cancelSignIn() }
          .padding(.top, 6)
      default:
        Text("Your music, on your wrist.")
          .font(.footnote)
          .foregroundStyle(Theme.secondary)
          .multilineTextAlignment(.center)
          .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
          .minimumScaleFactor(0.8)
        if case .failed(let message) = app.signIn {
          SignInError(message: message).padding(.top, 6)
        }
        choices.padding(.top, ScreenSize.isCompact ? 6 : 10)
      }
    }
  }

  private var choices: some View {
    VStack(spacing: 8) {
      if phoneAvailable {
        Button {
          Task { await app.signInWithPhone() }
        } label: {
          Label("Sign in with iPhone", systemImage: "iphone")
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(OnboardingButtonStyle(prominent: true))
        .accessibilityIdentifier("signInWithPhone")
      }
      NavigationLink {
        CodeSignInView()
      } label: {
        Label("Use a Code", systemImage: "qrcode")
          .frame(maxWidth: .infinity)
      }
      .buttonStyle(OnboardingButtonStyle(prominent: !phoneAvailable))
      .accessibilityIdentifier("signInWithCode")
      NavigationLink {
        PasswordSignInView()
      } label: {
        Text("Sign In Manually")
          .font(.footnote.weight(.semibold))
          .foregroundStyle(Theme.accent)
          .frame(maxWidth: .infinity, minHeight: 32)
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("signInManually")
      if !phoneAvailable {
        Text("Or open Squirmy on your iPhone to sign in from there.")
          .font(.caption2)
          .foregroundStyle(Theme.quiet)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  /// The paired iPhone has Squirmy and can be asked.
  private var phoneAvailable: Bool { app.phone.isCompanionInstalled || app.phone.isReachable }
}

// MARK: With a code

/**
 * Sign in with a code: the server's address (filled in from the iPhone or the last one used),
 * then a code and its QR to approve elsewhere, which this watch waits for.
 */
struct CodeSignInView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var server = ""
  @State private var editedServer = false

  var body: some View {
    ScrollView {
      VStack(spacing: 8) {
        switch app.signIn {
        case .pairing(let info) where !info.viaPhone:
          PairingCodeView(info: info)
        case .working(let text):
          SignInProgress(text: text) { app.cancelSignIn() }
        default:
          Image(systemName: "qrcode")
            .font(.system(size: 26, weight: .medium))
            .foregroundStyle(Theme.accent)
            .accessibilityHidden(true)
          Text("Get a code to approve in Squirmy on your phone or on the web.")
            .font(.footnote)
            .foregroundStyle(Theme.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
          if case .failed(let message) = app.signIn { SignInError(message: message) }
          OnboardingField(title: "Server", prompt: "music.example.com", text: Binding(get: { server }, set: { server = $0; editedServer = true }), kind: .server)
            .accessibilityIdentifier("server")
          Button {
            Task { await app.startPairing(server: server) }
          } label: {
            Text("Get Code").frame(maxWidth: .infinity)
          }
          .buttonStyle(OnboardingButtonStyle(prominent: true))
          .disabled(server.trimmingCharacters(in: .whitespaces).isEmpty)
          .accessibilityIdentifier("pair")
        }
      }
      .padding(.horizontal, 4)
      .animation(Motion.spring(reduceMotion), value: app.signIn)
    }
    .navigationTitle("Use a Code")
    .toolbarForegroundStyle(Theme.text, for: .navigationBar)
    .containerBackground(for: .navigation) { OnboardingBackdrop() }
    .onChange(of: app.phone.context, initial: true) { _, context in
      if !editedServer { server = OnboardingMemory.suggestion(context) }
    }
    .onDisappear {
      // Back to the start: a code left waiting is no use.
      if case .pairing(let info) = app.signIn, !info.viaPhone { app.cancelSignIn() }
    }
  }
}

/// The code to approve: big, its QR beside the words, the time it has left, and a new one.
struct PairingCodeView: View {
  let info: PairingInfo
  @Environment(AppModel.self) private var app

  var body: some View {
    VStack(spacing: 8) {
      Text("Your code")
        .font(.footnote.weight(.semibold))
        .foregroundStyle(Theme.secondary)
      Text(info.userCode)
        .font(.system(.title2, design: .monospaced, weight: .bold))
        .tracking(1.5)
        .lineLimit(1)
        .minimumScaleFactor(0.55)
        .foregroundStyle(Theme.text)
        .accessibilityLabel(info.userCode.map { String($0) }.joined(separator: " "))
        .accessibilityIdentifier("pairingCode")
      if let qr = info.qr {
        QRCodeView(matrix: qr)
          .frame(width: qrSide, height: qrSide)
          .padding(6)
          .background(.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .accessibilityLabel("QR code to scan with your phone")
      }
      Text("Approve it in Squirmy on your iPhone, or go to \(approvalAddress).")
        .font(.footnote)
        .foregroundStyle(Theme.secondary)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
      TimelineView(.periodic(from: .now, by: 1)) { context in
        let left = max(0, info.expiresAt.timeIntervalSince(context.date))
        // Two short centred lines: a spinner beside long words wraps them into a column on a watch.
        VStack(spacing: 1) {
          Label(left > 0 ? "Waiting for approval" : "Expired", systemImage: left > 0 ? "hourglass" : "clock.badge.xmark")
            .symbolEffect(.pulse, options: .repeating, isActive: left > 0)
            .font(.caption.weight(.semibold))
          if left > 0 {
            Text("Expires in \(formatDuration(left * 1000))")
              .font(.caption2)
              .monospacedDigit()
          }
        }
        .multilineTextAlignment(.center)
        .foregroundStyle(left < 30 ? Theme.danger : Theme.quiet)
        .accessibilityElement(children: .combine)
      }
      HStack(spacing: 8) {
        Button {
          Task { await app.startPairing(server: info.server.absoluteString) }
        } label: {
          Label("New Code", systemImage: "arrow.clockwise").labelStyle(.iconOnly)
        }
        .buttonStyle(OnboardingButtonStyle())
        .accessibilityLabel("New Code")
        .accessibilityIdentifier("newCode")
        Button("Cancel") { app.cancelSignIn() }
          .buttonStyle(OnboardingButtonStyle())
          .accessibilityIdentifier("cancelPairing")
      }
      .padding(.top, 2)
    }
  }

  private var qrSide: CGFloat { ScreenSize.isCompact ? 96 : 116 }

  /// `music.example.com/pair`, without the scheme.
  private var approvalAddress: String {
    info.verificationURL.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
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
          // A hair wider than a module, so neighbours join without seams.
          context.fill(Path(CGRect(x: CGFloat(column) * module, y: CGFloat(row) * module, width: module + 0.3, height: module + 0.3)), with: .color(.black))
        }
      }
    }
    .accessibilityLabel("QR code")
  }
}

// MARK: With a password

/// Sign in with a server, username and password, then a two-factor code if the account asks for one.
struct PasswordSignInView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var server = ""
  @State private var editedServer = false
  @State private var username = ""
  @State private var password = ""
  @State private var code = ""

  var body: some View {
    ScrollView {
      VStack(spacing: 8) {
        switch app.signIn {
        case .twoFactor, .twoFactorFailed:
          twoFactor
        case .working(let text):
          SignInProgress(text: text) { app.cancelSignIn() }
        default:
          if case .failed(let message) = app.signIn { SignInError(message: message) }
          OnboardingField(title: "Server", prompt: "music.example.com", text: Binding(get: { server }, set: { server = $0; editedServer = true }), kind: .server)
            .accessibilityIdentifier("server")
          OnboardingField(title: "Username", prompt: "Username", text: $username, kind: .username)
            .accessibilityIdentifier("username")
          OnboardingField(title: "Password", prompt: "Password", text: $password, kind: .password)
            .accessibilityIdentifier("password")
          Button {
            Task { await app.signIn(server: server, username: username.trimmingCharacters(in: .whitespaces), password: password) }
          } label: {
            Text("Sign In").frame(maxWidth: .infinity)
          }
          .buttonStyle(OnboardingButtonStyle(prominent: true))
          .disabled(server.trimmingCharacters(in: .whitespaces).isEmpty || username.isEmpty || password.isEmpty)
          .accessibilityIdentifier("signIn")
        }
      }
      .padding(.horizontal, 4)
      .animation(Motion.spring(reduceMotion), value: app.signIn)
    }
    .navigationTitle(isTwoFactor ? "Two-Factor" : "Sign In")
    .toolbarForegroundStyle(Theme.text, for: .navigationBar)
    .containerBackground(for: .navigation) { OnboardingBackdrop() }
    .onChange(of: app.phone.context, initial: true) { _, context in
      if !editedServer { server = OnboardingMemory.suggestion(context) }
    }
    .onDisappear {
      if isTwoFactor { app.cancelSignIn() }
    }
  }

  private var isTwoFactor: Bool {
    switch app.signIn {
    case .twoFactor, .twoFactorFailed: true
    default: false
    }
  }

  @ViewBuilder private var twoFactor: some View {
    Image(systemName: "lock.shield")
      .font(.system(size: 26, weight: .medium))
      .foregroundStyle(Theme.accent)
      .accessibilityHidden(true)
    Text("Enter the code from your authenticator app, or a recovery code.")
      .font(.footnote)
      .foregroundStyle(Theme.secondary)
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
    if case .twoFactorFailed(_, _, let message) = app.signIn { SignInError(message: message) }
    OnboardingField(title: "Code", prompt: "123456", text: $code, kind: .code)
      .accessibilityIdentifier("code")
    Button {
      Task { await app.submitTwoFactor(code: code) }
      code = ""
    } label: {
      Text("Verify").frame(maxWidth: .infinity)
    }
    .buttonStyle(OnboardingButtonStyle(prominent: true))
    .disabled(code.trimmingCharacters(in: .whitespaces).isEmpty)
    .accessibilityIdentifier("verify")
    Button("Cancel") { app.cancelSignIn() }
      .font(.footnote.weight(.semibold))
      .foregroundStyle(Theme.accent)
      .buttonStyle(.plain)
      .padding(.top, 2)
  }
}

// MARK: Pieces

/// The last server signed in to here, offered next time.
@MainActor
enum OnboardingMemory {
  static var server: String {
    get { UserDefaults.standard.string(forKey: "onboarding.server") ?? "" }
    set { UserDefaults.standard.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "onboarding.server") }
  }

  static func suggestion(_ context: PhoneLink.PhoneContext?) -> String {
    if let context, context.signedIn, let address = context.serverURL { return address.absoluteString }
    return server
  }
}

/// A text field as a tall glass row with its name over what was typed.
private struct OnboardingField: View {
  enum Kind { case server, username, password, code }
  let title: String
  let prompt: String
  @Binding var text: String
  let kind: Kind

  var body: some View {
    Group {
      switch kind {
      case .password:
        SecureField(title, text: $text, prompt: Text(prompt))
          .textContentType(.password)
      case .server:
        TextField(title, text: $text, prompt: Text(prompt))
          .textContentType(.URL)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
      case .username:
        TextField(title, text: $text, prompt: Text(prompt))
          .textContentType(.username)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
      case .code:
        TextField(title, text: $text, prompt: Text(prompt))
          .textContentType(.oneTimeCode)
          .autocorrectionDisabled()
      }
    }
    .accessibilityLabel(title)
  }
}

/// What a sign-in is doing, with a way out.
private struct SignInProgress: View {
  let text: String
  var symbol: String?
  let cancel: () -> Void

  var body: some View {
    VStack(spacing: 8) {
      HStack(spacing: 6) {
        if let symbol {
          Image(systemName: symbol).foregroundStyle(Theme.accent).symbolEffect(.pulse)
        }
        ProgressView().controlSize(.small)
      }
      Text(text)
        .font(.footnote)
        .foregroundStyle(Theme.secondary)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("signInStatus")
      Button("Cancel", action: cancel)
        .font(.footnote.weight(.semibold))
        .foregroundStyle(Theme.accent)
        .buttonStyle(.plain)
    }
    .frame(maxWidth: .infinity)
  }
}

/// Why signing in did not work, kindly.
private struct SignInError: View {
  let message: String

  var body: some View {
    Label {
      Text(message).fixedSize(horizontal: false, vertical: true)
    } icon: {
      Image(systemName: "exclamationmark.circle.fill")
    }
    .font(.footnote)
    .foregroundStyle(Theme.danger)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(10)
    .background(Theme.danger.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(message)
    .accessibilityIdentifier("signInError")
  }
}

/// Lavender for the main way in, glass for the others.
private struct OnboardingButtonStyle: ButtonStyle {
  var prominent = false
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.body.weight(.semibold))
      .foregroundStyle(prominent ? Theme.onAccent : .white)
      .padding(.horizontal, 12)
      .frame(minHeight: 44)
      .glassEffect(prominent ? .regular.tint(Theme.accent).interactive() : .regular.interactive(), in: Capsule())
      .opacity(enabled ? 1 : 0.45)
      .scaleEffect(configuration.isPressed ? 0.96 : 1)
      .animation(.snappy(duration: 0.15), value: configuration.isPressed)
  }
}

/// Squirmy's violet glow behind the sign-in screens.
private struct OnboardingBackdrop: View {
  var body: some View {
    ZStack {
      Color.black
      RadialGradient(colors: [Theme.violet.opacity(0.42), .clear], center: .top, startRadius: 4, endRadius: 190)
    }
    .ignoresSafeArea()
  }
}
