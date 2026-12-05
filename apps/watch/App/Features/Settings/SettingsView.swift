import SwiftUI

/// Settings. A working stub until the designed screen replaces it: the account, auto-open, and signing out.
struct SettingsView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    @Bindable var settings = app.settings
    List {
      Section("Account") {
        Text(app.account?.username ?? "").accessibilityIdentifier("username")
        if let server = app.account?.serverURL.host() { Text(server).font(.footnote).foregroundStyle(Theme.secondary) }
      }
      Toggle("Open Now Playing", isOn: $settings.autoOpenNowPlaying)
        .tint(Theme.accent)
      Toggle("Download on cellular", isOn: $settings.downloadOnCellular)
        .tint(Theme.accent)
      Section {
        Button("Sign out", role: .destructive) { Task { await app.signOut() } }
      }
    }
    .navigationTitle("Settings")
  }
}
