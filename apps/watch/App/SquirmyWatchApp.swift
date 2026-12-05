import SwiftUI

@main
struct SquirmyWatchApp: App {
  @State private var app = AppModel()
  @Environment(\.scenePhase) private var scenePhase

  var body: some Scene {
    WindowGroup {
      // The designed root replaces the placeholder here.
      DebugRootView()
        .environment(app)
        .task { await app.launch() }
        .onOpenURL { app.open($0) }
    }
    .onChange(of: scenePhase) { _, phase in
      switch phase {
      case .active: app.becameActive()
      case .background: app.enteredBackground()
      default: break
      }
    }
    .backgroundTask(.urlSession(DownloadService.sessionIdentifier)) { _ in
      // The system relaunched the app for finished downloads: the service's session picks them up.
      await MainActor.run { app.downloads.pump() }
    }
  }
}
