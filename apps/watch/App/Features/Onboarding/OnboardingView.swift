import SwiftUI

/**
 * Signing in, three ways, easiest first: with the paired iPhone (one tap, nothing typed: the
 * phone names its server and approves this watch), with a code (a QR and a short code to approve
 * in Squirmy on a phone or on the web, for a watch without the iPhone app), or with a server
 * address, username and password (and two-factor). The worm keeps you company throughout.
 * Shown in the root's stack while signed out; the other ways push from here.
 */
private enum OnboardingDestination: Hashable {
  case code
  case password
}

struct OnboardingView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var destination: OnboardingDestination?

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
      .labelStyle(WelcomeLabelStyle(tight: tight))
      .animation(Motion.spring(reduceMotion), value: app.signIn)
    }
    .scrollBounceBehavior(.basedOnSize)
    .containerBackground(for: .navigation) { OnboardingBackdrop() }
    .navigationDestination(item: $destination) { route in
      switch route {
      case .code: CodeSignInView()
      case .password: PasswordSignInView()
      }
    }
    .onChange(of: destination) { old, new in
      if case .failed = app.signIn { app.signIn = .idle }
      // Cancel in-flight pairing or two-factor only when actually popping back to Welcome,
      // not when watchOS fires `.onDisappear` to present full-screen keyboard/Scribble input.
      guard old != nil, new == nil else { return }
      switch app.signIn {
      case .pairing(let info) where !info.viaPhone:
        app.cancelSignIn()
      case .twoFactor, .twoFactorFailed, .working:
        app.cancelSignIn()
      default:
        break
      }
    }
  }

  /// Accessibility text on 40–44 mm (or short screens): the worm beside the name and no tagline,
  /// so the first way in shows whole without scrolling.
  private var tight: Bool { typeSize.isAccessibilitySize && (ScreenSize.isSmallOrRegular || ScreenSize.isShort) }

  private var welcome: some View {
    VStack(spacing: tight || ScreenSize.isCompact ? 3 : 6) {
      if tight {
        HStack(spacing: 6) {
          WormMark(size: 26, bobbing: true)
          Text("Squirmy")
            .font(.system(.title3, weight: .bold))
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .accessibilityAddTraits(.isHeader)
        }
      } else {
        WormMark(size: ScreenSize.isCompact ? 38 : 50, bobbing: true)
        Text("Squirmy")
          .font(.system(.title3, weight: .bold))
          .accessibilityAddTraits(.isHeader)
      }
      switch app.signIn {
      case .working(let text):
        SignInProgress(text: text) { app.cancelSignIn() }
          .padding(.top, 6)
      case .pairing:
        // The iPhone has the code and approves it; the watch only waits.
        SignInProgress(text: "Approving on your iPhone…", symbol: "iphone") { app.cancelSignIn() }
          .padding(.top, 6)
      default:
        if !tight {
          Text("Your music, on your wrist.")
            .font(.footnote)
            .foregroundStyle(Theme.secondary)
            .multilineTextAlignment(.center)
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            .minimumScaleFactor(0.8)
        }
        if case .failed(let message) = app.signIn {
          SignInError(message: message).padding(.top, 6)
        }
        choices.padding(.top, tight ? 2 : ScreenSize.isCompact ? 6 : 10)
      }
    }
  }

  private var choices: some View {
    VStack(spacing: tight ? 6 : 8) {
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
      Button {
        destination = .code
      } label: {
        Label("Use a code", systemImage: "qrcode")
          .frame(maxWidth: .infinity)
      }
      .buttonStyle(OnboardingButtonStyle(prominent: !phoneAvailable))
      .accessibilityIdentifier("signInWithCode")
      // A button as large as the others: the way in for a watch that has no iPhone near and no second device to approve a code.
      Button {
        destination = .password
      } label: {
        Label("Sign in manually", systemImage: "keyboard")
          .frame(maxWidth: .infinity)
      }
      .buttonStyle(OnboardingButtonStyle())
      .accessibilityIdentifier("signInManually")
      if !phoneAvailable && !tight {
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

/// The ways in at accessibility sizes on the smallest watches: the words alone, wrapping, so a
/// button's label stays whole.
private struct WelcomeLabelStyle: LabelStyle {
  let tight: Bool

  func makeBody(configuration: Configuration) -> some View {
    if tight {
      configuration.title.multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    } else {
      Label(configuration)
    }
  }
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
  @State private var discovery = ServerDiscovery()

  var body: some View {
    ScrollView {
      VStack(spacing: 8) {
        switch app.signIn {
        case .pairing(let info) where !info.viaPhone:
          PairingCodeView(info: info)
        case .working(let text):
          SignInProgress(text: text) { app.cancelSignIn() }
        default:
          // At accessibility sizes the bar has no room for the title: it heads the page instead.
          ContentTitle("Use a code")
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
          ServerChoices(discovery: discovery, current: server) { server = $0; editedServer = true }
          OnboardingField(title: "Server", prompt: "music.example.com", text: Binding(get: { server }, set: { server = $0; editedServer = true }), kind: .server)
            .accessibilityIdentifier("server")
          Button {
            Task { await app.startPairing(server: server) }
          } label: {
            Text("Get code").frame(maxWidth: .infinity)
          }
          .buttonStyle(OnboardingButtonStyle(prominent: true))
          .disabled(server.trimmingCharacters(in: .whitespaces).isEmpty)
          .accessibilityIdentifier("pair")
        }
      }
      .padding(.horizontal, 4)
      .animation(Motion.spring(reduceMotion), value: app.signIn)
    }
    .pageTitle("Use a code")
    .toolbarForegroundStyle(Theme.text, for: .navigationBar)
    .containerBackground(for: .navigation) { OnboardingBackdrop() }
    .onChange(of: app.phone.context, initial: true) { _, context in
      if !editedServer { server = OnboardingMemory.suggestion(context) }
    }
    .onAppear { discovery.start() }
    .onDisappear { discovery.stop(clear: false) }
  }
}

/// The code to approve: big, its QR beside the words, the time it has left, and a new one.
struct PairingCodeView: View {
  let info: PairingInfo
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
            .symbolEffect(.pulse, options: .repeating, isActive: left > 0 && !reduceMotion)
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
      Group {
        if typeSize.isAccessibilitySize {
          VStack(spacing: 8) {
            Button {
              Task { await app.startPairing(server: info.server.absoluteString) }
            } label: {
              Label("New code", systemImage: "arrow.clockwise")
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(OnboardingButtonStyle())
            .accessibilityIdentifier("newCode")
            Button {
              app.cancelSignIn()
            } label: {
              Text("Cancel").frame(maxWidth: .infinity)
            }
            .buttonStyle(OnboardingButtonStyle())
            .accessibilityIdentifier("cancelPairing")
          }
        } else {
          HStack(spacing: 8) {
            Button {
              Task { await app.startPairing(server: info.server.absoluteString) }
            } label: {
              Label("New code", systemImage: "arrow.clockwise").labelStyle(.iconOnly)
            }
            .buttonStyle(OnboardingButtonStyle())
            .accessibilityLabel("New code")
            .accessibilityIdentifier("newCode")
            Button {
              app.cancelSignIn()
            } label: {
              Text("Cancel").frame(maxWidth: .infinity)
            }
            .buttonStyle(OnboardingButtonStyle())
            .accessibilityIdentifier("cancelPairing")
          }
        }
      }
      .padding(.top, 2)
    }
  }

  private var qrSide: CGFloat {
    min(116, max(76, floor(min(ScreenSize.width * 0.56, ScreenSize.height * 0.44))))
  }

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
      guard matrix.size > 0 else { return }
      let count = matrix.size
      let module = min(size.width, size.height) / CGFloat(count)
      context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.white))
      var modules = Path()
      // A tiny overlap prevents hairline seams without bloating quiet gaps.
      let overlap: CGFloat = 0.05
      for row in 0..<count {
        let y = CGFloat(row) * module
        let height = CGFloat(row + 1) * module - y + overlap
        var column = 0
        while column < count {
          guard matrix.isDark(row: row, column: column) else {
            column += 1
            continue
          }
          let start = column
          while column < count && matrix.isDark(row: row, column: column) { column += 1 }
          let x = CGFloat(start) * module
          let width = CGFloat(column) * module - x + overlap
          modules.addRect(CGRect(x: x, y: y, width: width, height: height))
        }
      }
      context.fill(modules, with: .color(.black))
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
  @State private var discovery = ServerDiscovery()
  @State private var username = ""
  @State private var password = ""
  @State private var code = ""

  var body: some View {
    ScrollView {
      VStack(spacing: 8) {
        switch app.signIn {
        case .twoFactor, .twoFactorFailed:
          ContentTitle("Two-factor")
          twoFactor
        case .working(let text):
          SignInProgress(text: text) { app.cancelSignIn() }
        default:
          ContentTitle("Sign in")
          if case .failed(let message) = app.signIn { SignInError(message: message) }
          ServerChoices(discovery: discovery, current: server) { server = $0; editedServer = true }
          OnboardingField(title: "Server", prompt: "music.example.com", text: Binding(get: { server }, set: { server = $0; editedServer = true }), kind: .server)
            .accessibilityIdentifier("server")
          OnboardingField(title: "Username", prompt: "Username", text: $username, kind: .username)
            .accessibilityIdentifier("username")
          OnboardingField(title: "Password", prompt: "Password", text: $password, kind: .password)
            .accessibilityIdentifier("password")
          Button {
            Task { await app.signIn(server: server, username: username.trimmingCharacters(in: .whitespacesAndNewlines), password: password) }
          } label: {
            Text("Sign in").frame(maxWidth: .infinity)
          }
          .buttonStyle(OnboardingButtonStyle(prominent: true))
          .disabled(server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)
          .accessibilityIdentifier("signIn")
        }
      }
      .padding(.horizontal, 4)
      .animation(Motion.spring(reduceMotion), value: app.signIn)
    }
    .pageTitle(isTwoFactor ? "Two-factor" : "Sign in")
    .containerBackground(for: .navigation) { OnboardingBackdrop() }
    .onChange(of: app.phone.context, initial: true) { _, context in
      if !editedServer { server = OnboardingMemory.suggestion(context) }
    }
    .onAppear { discovery.start() }
    .onDisappear { discovery.stop(clear: false) }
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
      let submitted = code
      code = ""
      Task { await app.submitTwoFactor(code: submitted) }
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

/// The servers signed in to here lately, newest first, offered next time.
@MainActor
enum OnboardingMemory {
  static let recentLimit = 3

  /// The last one signed in to; setting it puts it first among the recent ones.
  static var server: String {
    get { recent.first ?? "" }
    set {
      let address = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !address.isEmpty else { return }
      recent = Array(([address] + recent.filter { !sameServer($0, address) }).prefix(recentLimit))
    }
  }

  static var recent: [String] {
    get { UserDefaults.standard.stringArray(forKey: "onboarding.servers") ?? [] }
    set { UserDefaults.standard.set(newValue, forKey: "onboarding.servers") }
  }

  /// Two addresses of one server: the same scheme, host and port, whatever the case or trailing slash.
  static func sameServer(_ a: String, _ b: String) -> Bool {
    guard let ua = AppModel.serverURL(a), let ub = AppModel.serverURL(b) else {
      return a.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == b.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }
    return ua.scheme?.lowercased() == ub.scheme?.lowercased()
      && ua.host?.lowercased() == ub.host?.lowercased()
      && ua.port == ub.port
      && ua.path.lowercased() == ub.path.lowercased()
  }

  /// The servers to offer, each once: the iPhone's, then those found on the network, then the recent ones.
  static func choices(phone: PhoneLink.PhoneContext?, found: [ServerDiscovery.Found]) -> [ServerChoice] {
    var all: [ServerChoice] = []
    func add(_ choice: ServerChoice) {
      if !all.contains(where: { sameServer($0.address, choice.address) }) { all.append(choice) }
    }
    if let phone, phone.signedIn, let address = phone.serverURL?.absoluteString {
      add(ServerChoice(address: address, title: hostName(address), detail: "From your iPhone", symbol: "iphone"))
    }
    for server in found { add(ServerChoice(address: server.url.absoluteString, title: server.name, detail: "On your network", symbol: "wifi")) }
    for address in recent { add(ServerChoice(address: address, title: hostName(address), detail: "Used before", symbol: "clock")) }
    return all
  }

  /// `music.example.com` for `https://music.example.com/`.
  static func hostName(_ address: String) -> String {
    URL(string: address)?.host(percentEncoded: false).map { host in
      (URL(string: address)?.port).map { "\(host):\($0)" } ?? host
    } ?? address
  }

  static func suggestion(_ context: PhoneLink.PhoneContext?) -> String {
    if let context, context.signedIn, let address = context.serverURL { return address.absoluteString }
    return server
  }
}

/// One server to pick instead of typing its address.
struct ServerChoice: Identifiable, Hashable {
  var address: String
  var title: String
  /// Where it came from: "From your iPhone", "On your network", "Used before".
  var detail: String
  var symbol: String
  var id: String { address }
}

/// The servers to pick from instead of typing: the iPhone's, those on the local network, those used before.
private struct ServerChoices: View {
  let discovery: ServerDiscovery
  let current: String
  let pick: (String) -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let choices = OnboardingMemory.choices(phone: app.phone.context, found: discovery.servers).prefix(4)
    if !choices.isEmpty {
      VStack(spacing: 4) {
        Text("Servers")
          .font(.footnote.weight(.semibold))
          .foregroundStyle(Theme.secondary)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityAddTraits(.isHeader)
        ForEach(Array(choices)) { choice in
          let chosen = OnboardingMemory.sameServer(current, choice.address)
          Button { pick(choice.address) } label: {
            HStack(spacing: 6) {
              Image(systemName: choice.symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.accent).frame(width: 16)
              VStack(alignment: .leading, spacing: 0) {
                // The address is cut in its middle, if at all, and the line under it shrinks a little before it is cut.
                Text(choice.title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text).lineLimit(1).minimumScaleFactor(0.8).truncationMode(.middle)
                Text(choice.detail).font(.caption2).foregroundStyle(Theme.secondary).lineLimit(1).minimumScaleFactor(0.8)
              }
              Spacer(minLength: 0)
              if chosen { Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.accent) }
            }
            .padding(.horizontal, ScreenSize.isCompact ? 8 : 10)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
          }
          .buttonStyle(.plain)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel("\(choice.title), \(choice.detail)")
          .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
          .accessibilityIdentifier("serverChoice")
        }
      }
    }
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
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(spacing: 8) {
      HStack(spacing: 6) {
        if let symbol {
          Image(systemName: symbol).foregroundStyle(Theme.accent).symbolEffect(.pulse, isActive: !reduceMotion)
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

  func makeBody(configuration: Configuration) -> some View {
    BodyView(configuration: configuration, prominent: prominent)
  }

  private struct BodyView: View {
    let configuration: Configuration
    let prominent: Bool
    @Environment(\.isEnabled) private var enabled
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
      let glass: Glass = prominent ? .regular.tint(Theme.accent).interactive() : .regular.interactive()
      let label = configuration.label
        .font(.body.weight(.semibold))
        .foregroundStyle(prominent ? Theme.onAccent : .white)
        .padding(.horizontal, 12)
        .padding(.vertical, typeSize.isAccessibilitySize ? 8 : 4)
        .frame(minHeight: 44)
      Group {
        if typeSize.isAccessibilitySize {
          label.glassEffect(glass, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        } else {
          label.glassEffect(glass, in: Capsule())
        }
      }
      .opacity(enabled ? 1 : 0.45)
      .scaleEffect(!reduceMotion && configuration.isPressed ? 0.96 : 1)
      .animation(Motion.snappy(reduceMotion), value: configuration.isPressed)
    }
  }
}

/// Squirmy's violet glow behind the sign-in screens.
private struct OnboardingBackdrop: View {
  var body: some View {
    ZStack {
      Color.black
      RadialGradient(colors: [Theme.violet.opacity(0.42), .clear], center: .top, startRadius: 4, endRadius: ScreenSize.height * 0.9)
    }
    .ignoresSafeArea()
  }
}
