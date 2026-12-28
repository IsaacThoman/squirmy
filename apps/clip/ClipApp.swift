import SwiftUI

@main
struct SquirmyClipApp: App {
  @State private var invitation: JamInvitation?
  @State private var settled = false
  @State private var invalidLink = false
  @State private var invocation = UUID()

  var body: some Scene {
    WindowGroup {
      Group {
        if let invitation {
          RemoteView(invitation: invitation).id(invocation)
        } else if settled {
          if invalidLink {
            RemoteEmpty(title: "Link Unavailable", symbol: "person.2.slash",
                        message: "Ask the host for a new link or scan the current code.")
          } else {
            RemoteEmpty(title: "Listen Together", symbol: "qrcode.viewfinder",
                        message: "Scan the host’s code or open their link to control the music.")
          }
        } else {
          ProgressView("Opening Listen Together…")
        }
      }
      .tint(.jamAccent)
      .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
        if let parsed = JamInvitation(activity.webpageURL) {
          if invitation != parsed {
            invitation = parsed
            invocation = UUID()
          }
          invalidLink = false
          settled = true
        } else if invitation == nil {
          invalidLink = activity.webpageURL.map(Self.isMalformedJamLink) ?? false
          settled = true
        }
      }
      .task(id: settled) {
        guard !settled else { return }
        // The app switcher can launch a Clip without delivering another user activity.
        // Connection-option user activities arrive shortly after launch; keep a brief
        // grace window before falling back to the last saved session.
        try? await Task.sleep(for: .milliseconds(350))
        guard !Task.isCancelled, !settled, invitation == nil else { return }
        var url = JamMemory().lastURL
        #if targetEnvironment(simulator)
        url = JamInvitation.simulatorURL ?? url
        #endif
        if let parsed = JamInvitation(url) {
          invitation = parsed
          invalidLink = false
        } else if let url, Self.isMalformedJamLink(url) {
          invalidLink = true
        }
        settled = true
      }
    }
  }

  private static func isMalformedJamLink(_ url: URL) -> Bool {
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
    let path = parts.percentEncodedPath
    return path == "/jam" || path.hasPrefix("/jam/") || path == "/s" || path.hasPrefix("/s/")
  }
}
