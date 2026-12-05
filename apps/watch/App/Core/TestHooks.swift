#if DEBUG
  import Foundation

  /**
   * Launch-environment hooks for UI tests and screenshots, DEBUG builds only:
   *
   * - `SQUIRMY_RESET=1` wipes the account, caches and downloads first.
   * - `SQUIRMY_SERVER`, `SQUIRMY_USERNAME`, `SQUIRMY_PASSWORD` sign in with a password
   *   (skipped when the watch is already signed in to that server as that user).
   * - `SQUIRMY_ROUTE=<name>` opens a screen once signed in (names in `Route` and the README).
   * - `SQUIRMY_FOREGROUND_DOWNLOADS=1` runs downloads in-process (see `DownloadService`).
   */
  enum TestHooks {
    /// Applies the hooks; true when they took care of launching.
    @MainActor
    static func apply(to app: AppModel) async -> Bool {
      let environment = ProcessInfo.processInfo.environment
      if environment["SQUIRMY_RESET"] == "1" { await app.reset() }
      if let route = environment["SQUIRMY_ROUTE"].flatMap(Route.init) { app.route = route }
      guard let server = environment["SQUIRMY_SERVER"], let username = environment["SQUIRMY_USERNAME"], let password = environment["SQUIRMY_PASSWORD"] else {
        return false
      }
      let saved = AccountStore().load()
      if let saved, Account.origin(saved.account.serverURL) == AppModel.serverURL(server).map(Account.origin), saved.account.username == username {
        return false
      }
      await app.signIn(server: server, username: username, password: password)
      if case .failed(let message) = app.signIn { print("SQUIRMY_SERVER sign-in failed: \(message)") }
      return app.phase == .ready
    }
  }
#endif
