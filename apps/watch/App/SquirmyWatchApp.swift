import SwiftUI

@main
struct SquirmyWatchApp: App {
  @State private var app = AppModel()
  @Environment(\.scenePhase) private var scenePhase

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(app)
        .task { await app.launch() }
        .onOpenURL { app.open($0) }
    }
    .onChange(of: scenePhase) { _, phase in
      switch phase {
      case .active: app.becameActive()
      case .background:
        ProcessInfo.processInfo.performExpiringActivity(withReason: "Save session") { expired in
          guard !expired else { return }
          let semaphore = DispatchSemaphore(value: 0)
          Task { @MainActor in
            await app.enteredBackground()
            semaphore.signal()
          }
          _ = semaphore.wait(timeout: .now() + .seconds(5))
        }
      default: break
      }
    }
    .backgroundTask(.urlSession(DownloadService.sessionIdentifier)) { @MainActor in
      await app.launch()
      guard !Task.isCancelled else { return }
      await app.downloads.handleBackgroundEvents(for: DownloadService.sessionIdentifier)
    }
    .backgroundTask(.watchConnectivity) { @MainActor in
      await app.receiveFromPhone()
    }
  }
}
