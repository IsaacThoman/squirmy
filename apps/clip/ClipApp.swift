import SwiftUI

@main
struct SquirmyClipApp: App {
  @State private var invitation: JamInvitation?
  @State private var received = false
  @State private var invocation = UUID()

  var body: some Scene {
    WindowGroup {
      Group {
        if let invitation {
          RemoteView(invitation: invitation).id(invocation)
        } else if received {
          RemoteEmpty(title: "Listen Together", symbol: "qrcode.viewfinder",
                      message: "Scan the host’s code or open their link to control the music.")
        } else {
          ProgressView("Opening Listen Together…")
        }
      }
      .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
        invocation = UUID()
        invitation = JamInvitation(activity.webpageURL)
        received = true
      }
      .task {
        // The app switcher can launch a Clip without delivering another user activity.
        // Connection-option user activities arrive on the first runloop turns; keep a short grace window.
        try? await Task.sleep(for: .milliseconds(120))
        guard !Task.isCancelled, !received else { return }
        var url = JamMemory().lastURL
        #if targetEnvironment(simulator)
        url = JamInvitation.simulatorURL ?? url
        #endif
        invitation = JamInvitation(url)
        received = true
      }
    }
  }
}
