#if DEBUG
  import Foundation

  /**
   * Launch-environment hooks for UI tests and screenshots, DEBUG builds only:
   *
   * - `SQUIRMY_RESET=1` wipes the account, caches and downloads first.
   * - `SQUIRMY_SERVER`, `SQUIRMY_USERNAME`, `SQUIRMY_PASSWORD` sign in with a password
   *   (skipped when the watch is already signed in to that server as that user).
   * - `SQUIRMY_TWO_FACTOR_CODE` answers the two-factor question that sign-in asks.
   * - `SQUIRMY_PAIR=1` with `SQUIRMY_SERVER` alone starts a pairing code instead.
   * - `SQUIRMY_ROUTE=<name>` opens a screen once signed in (names in `Route` and the README).
   * - `SQUIRMY_PHONE=sign-in` signs in through the paired iPhone, if signed out;
   *   `SQUIRMY_PHONE=wake` wakes it and moves playback there.
   * - `SQUIRMY_FOREGROUND_DOWNLOADS=1` runs downloads in-process (see `DownloadService`).
   * - `SQUIRMY_HOLD_DOWNLOADS=1` keeps songs waiting as if for Wi-Fi, so a download's progress stays on screen;
   *   `SQUIRMY_FREE_BYTES=<n>` is the free space the watch reports.
   * - `SQUIRMY_SHOW_VOLUME=1` keeps Now Playing's crown volume indicator up, and
   *   `SQUIRMY_ALWAYS_ON=1` draws Now Playing as Always On does (luminance reduced), for screenshots.
   * - `SQUIRMY_INTENT=<name>` runs a Siri intent once online (see `AppModel.runTestIntent`).
   */
  enum TestHooks {
    /// Now Playing keeps its volume indicator showing.
    static var showsVolume: Bool { ProcessInfo.processInfo.environment["SQUIRMY_SHOW_VOLUME"] == "1" }
    /// Now Playing draws as in Always On.
    static var alwaysOn: Bool { ProcessInfo.processInfo.environment["SQUIRMY_ALWAYS_ON"] == "1" }

    /**
     * Whether the saved account may start as the app is made (`AppModel.restoreAtOnce`): not
     * when the hooks wipe it, pair, or sign in as someone else first.
     */
    @MainActor
    static var allowsInstantRestore: Bool {
      let environment = ProcessInfo.processInfo.environment
      if environment["SQUIRMY_RESET"] == "1" || environment["SQUIRMY_PAIR"] == "1" { return false }
      guard let server = environment["SQUIRMY_SERVER"], let username = environment["SQUIRMY_USERNAME"], environment["SQUIRMY_PASSWORD"] != nil else { return true }
      guard let saved = AccountStore().load() else { return true }
      return serverRoot(saved.account.serverURL) == AppModel.serverURL(server).map(serverRoot) && saved.account.username == username
    }

    /// The hooks sign in (with a password, a code or the iPhone) when nothing is saved.
    static var signsIn: Bool {
      let environment = ProcessInfo.processInfo.environment
      return environment["SQUIRMY_SERVER"] != nil || environment["SQUIRMY_PHONE"] != nil
    }

    /// Applies the hooks; true when they took care of launching.
    @MainActor
    static func apply(to app: AppModel) async -> Bool {
      let environment = ProcessInfo.processInfo.environment
      if environment["SQUIRMY_RESET"] == "1" { await app.reset() }
      if let route = environment["SQUIRMY_ROUTE"].flatMap(Route.init) { app.route = route }
      if let action = environment["SQUIRMY_PHONE"] { Task { await phone(action, app) } }
      if let intent = environment["SQUIRMY_INTENT"] { Task { await app.runTestIntent(intent) } }
      if environment["SQUIRMY_PAIR"] == "1", let server = environment["SQUIRMY_SERVER"] {
        await app.startPairing(server: server)
        return false
      }
      guard let server = environment["SQUIRMY_SERVER"], let username = environment["SQUIRMY_USERNAME"], let password = environment["SQUIRMY_PASSWORD"] else {
        return false
      }
      let saved = AccountStore().load()
      if let saved, serverRoot(saved.account.serverURL) == AppModel.serverURL(server).map(serverRoot), saved.account.username == username {
        return false
      }
      await app.signIn(server: server, username: username, password: password)
      if case .twoFactor = app.signIn, let code = environment["SQUIRMY_TWO_FACTOR_CODE"] {
        await app.submitTwoFactor(code: code)
      }
      if case .failed(let message) = app.signIn { print("SQUIRMY_SERVER sign-in failed: \(message)") }
      return app.phase == .ready
    }

    @MainActor
    private static func phone(_ action: String, _ app: AppModel) async {
      await app.launch()
      switch action {
      case "sign-in":
        if app.phase == .signedOut { await app.signInWithPhone() }
      case "wake":
        for _ in 0..<100 where app.phase != .ready || app.connection != .online { try? await Task.sleep(for: .milliseconds(200)) }
        _ = await app.playOnPhone()
      default:
        print("SQUIRMY_PHONE: unknown action \(action)")
      }
    }
  }
#endif
