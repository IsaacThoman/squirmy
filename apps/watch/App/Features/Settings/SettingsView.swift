import SwiftUI

/**
 * Settings, in the iPhone app's words: who is signed in and where, Now Playing, streaming
 * and download quality on Wi-Fi and cellular, volume normalization, what the watch keeps
 * (downloads and cached pages), about, and signing out (after asking). Changes save at once.
 */
struct SettingsView: View {
  @Environment(AppModel.self) private var app
  @State private var confirmSignOut = false
  @State private var confirmClearCache = false
  @State private var server: SetupStatus?

  var body: some View {
    @Bindable var settings = app.settings
    List {
      ContentTitle("Settings")
      AccountCard()
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))

      Section {
        Toggle(isOn: $settings.autoOpenNowPlaying) {
          SettingLabel(title: "Open Now Playing", symbol: "play.circle")
        }
        .tint(Theme.accent)
        .accessibilityIdentifier("setting-autoOpen")
      } header: {
        SectionTitle("Playback")
      } footer: {
        SectionNote("Shows Now Playing when music starts, and when Squirmy opens while it plays.")
      }

      Section {
        Picker(selection: $settings.streamQuality) {
          ForEach(qualities, id: \.self) { Text($0.label).tag($0) }
        } label: {
          SettingLabel(title: "Wi-Fi", symbol: "wifi")
        }
        .accessibilityIdentifier("setting-streamQuality")
        Toggle(isOn: $settings.streamOnCellular) {
          SettingLabel(title: "Cellular", symbol: "antenna.radiowaves.left.and.right")
        }
        .tint(Theme.accent)
        .accessibilityIdentifier("setting-streamOnCellular")
        if settings.streamOnCellular {
          Picker(selection: $settings.cellularQuality) {
            ForEach(qualities, id: \.self) { Text($0.label).tag($0) }
          } label: {
            SettingLabel(title: "Cellular quality", symbol: "speedometer")
          }
          .accessibilityIdentifier("setting-cellularQuality")
        }
      } header: {
        SectionTitle("Streaming")
      } footer: {
        SectionNote("High is AAC at 256 kbps. Data Saver uses the least data. Original sends the file as it is, which costs battery.")
      }

      Section {
        Picker(selection: $settings.downloadQuality) {
          ForEach(qualities, id: \.self) { Text($0.label).tag($0) }
        } label: {
          SettingLabel(title: "Quality", symbol: "arrow.down.circle")
        }
        .accessibilityIdentifier("setting-downloadQuality")
        Toggle(isOn: $settings.downloadOnCellular) {
          SettingLabel(title: "Use cellular", symbol: "antenna.radiowaves.left.and.right")
        }
        .tint(Theme.accent)
        .accessibilityIdentifier("setting-downloadOnCellular")
        NavigationLink(value: Route.downloads) {
          SettingLabel(title: "Storage", symbol: "internaldrive", detail: storageDetail)
        }
        .accessibilityIdentifier("setting-storage")
      } header: {
        SectionTitle("Downloads")
      } footer: {
        SectionNote(settings.downloadOnCellular ? "Downloads use Wi-Fi when they can, and cellular when they can’t." : "Downloads wait for Wi-Fi.")
      }

      Section {
        Picker(selection: $settings.normalization) {
          Text("Automatic").tag(NormalizationMode.auto)
          Text("Per song").tag(NormalizationMode.track)
          Text("Per album").tag(NormalizationMode.album)
          Text("Off").tag(NormalizationMode.off)
        } label: {
          SettingLabel(title: "Volume normalization", symbol: "waveform")
        }
        .accessibilityIdentifier("setting-normalization")
      } header: {
        SectionTitle("Sound")
      } footer: {
        SectionNote("Plays every song at a similar volume. Automatic keeps an album’s own dynamics when you play it in order.")
      }

      Section {
        Button {
          confirmClearCache = true
        } label: {
          SettingLabel(title: "Clear cached pages", symbol: "arrow.counterclockwise")
        }
        .accessibilityIdentifier("setting-clearCache")
      } footer: {
        SectionNote("Squirmy keeps the pages you open so they show at once and offline. Downloads stay.")
      }

      Section {
        SettingLabel(title: "Connect name", symbol: "applewatch", detail: DeviceIdentity.name)
        AboutRow(server: server)
          .listRowBackground(Color.clear)
      }

      #if DEBUG
        Section {
          NavigationLink { WidgetGallery() } label: { SettingLabel(title: "Widget gallery", symbol: "square.grid.2x2") }
            .accessibilityIdentifier("setting-widgetGallery")
        }
      #endif

      Section {
        Button(role: .destructive) {
          confirmSignOut = true
        } label: {
          Text("Sign out")
            .font(.body.weight(.semibold))
            .foregroundStyle(Theme.danger)
            .frame(maxWidth: .infinity)
        }
        .accessibilityIdentifier("signOut")
      } footer: {
        if app.account?.method == .phone {
          SectionNote("Signed in through your iPhone. Signing out there signs this watch out too.")
        }
      }
    }
    .browseTitle("Settings", inContent: true)
    .onChange(of: settings.normalization) { _, mode in app.applyNormalization(mode) }
    .confirmationDialog("Sign out of Squirmy?", isPresented: $confirmSignOut, titleVisibility: .visible) {
      Button("Sign out", role: .destructive) {
        Task { await app.signOut() }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(signOutMessage)
    }
    .confirmationDialog("Clear cached pages?", isPresented: $confirmClearCache, titleVisibility: .visible) {
      Button("Clear", role: .destructive) {
        Task {
          await app.clearCachedPages()
          app.notice = Notice("Cached pages cleared", kind: .success, symbol: "checkmark")
          Haptics.success()
        }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("They load again from your server when you open them.")
    }
    .task {
      // The kept answer at once, then the server's: the version shown follows an update.
      do {
        for try await status in app.load(.setupStatus) { server = status.value }
      } catch {}
    }
  }

  private var qualities: [StreamQuality] { [.high, .dataSaver, .original] }

  private var storageDetail: String {
    let bytes = app.downloads.storageBytes
    let count = app.downloads.index.orderedCollections.count
    if count == 0 && bytes == 0 { return "Nothing downloaded" }
    return "\(formatBytes(bytes)) · \(plural(count, "item"))"
  }

  private var signOutMessage: String {
    let downloads = app.downloads.storageBytes > 0 ? " The \(formatBytes(app.downloads.storageBytes)) of music downloaded to this watch will be removed." : ""
    return "You’ll need to sign in again to play.\(downloads)"
  }
}

// MARK: Pieces

/// Who is signed in, and to which server: the initial in lavender, the name, the username and server.
private struct AccountCard: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let name = app.user?.name ?? app.account?.displayName.nonEmpty ?? app.account?.username ?? ""
    let stacked = typeSize.isAccessibilitySize && ScreenSize.isSmallOrRegular
    let avatarSide: CGFloat = stacked ? 32 : 42
    let avatar = Text(String(name.prefix(1)).uppercased())
      .font(stacked ? .system(size: 16, weight: .bold, design: .rounded) : .system(.title3, design: .rounded, weight: .bold))
      .foregroundStyle(Theme.onAccent)
      .frame(width: avatarSide, height: avatarSide)
      .background(LinearGradient(colors: [Theme.accent, Theme.violet], startPoint: .topLeading, endPoint: .bottomTrailing), in: Circle())
      .accessibilityHidden(true)
    let details = VStack(alignment: .leading, spacing: 1) {
      Text(name)
        .font(.headline)
        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
        .minimumScaleFactor(0.8)
        .accessibilityIdentifier("username")
      if let username = app.account?.username, username != name {
        Text(username)
          .font(.footnote)
          .foregroundStyle(Theme.secondary)
          .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
      }
      if let host = app.account.map({ serverName($0.serverURL) }) {
        Text(host)
          .font(.footnote)
          .foregroundStyle(Theme.secondary)
          .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
          .minimumScaleFactor(0.8)
          .truncationMode(.middle)
      }
      if app.isOffline {
        Label("Offline", systemImage: "wifi.slash").font(.caption2).foregroundStyle(Theme.secondary)
      }
    }
    Group {
      if stacked {
        VStack(alignment: .leading, spacing: 6) {
          avatar
          details
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        HStack(spacing: 10) {
          avatar
          details
          Spacer(minLength: 0)
        }
      }
    }
    .padding(12)
    .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.rowRadius + 2, style: .continuous))
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("accountCard")
  }

  private func serverName(_ url: URL) -> String {
    url.absoluteString.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
  }
}

/// A setting's glyph and name, with its value or a note under it.
private struct SettingLabel: View {
  let title: String
  let symbol: String
  var detail: String?
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    HStack(spacing: ScreenSize.isCompact ? 6 : 8) {
      if !(typeSize.isAccessibilitySize && ScreenSize.isSmallOrRegular) {
        Image(systemName: symbol)
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(Theme.accent)
          .frame(width: ScreenSize.isCompact ? 18 : 22)
          .accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 0) {
        // Beside a switch on a 40 mm watch, two lines at most, a little smaller if need be.
        Text(title)
          .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
          .minimumScaleFactor(typeSize.isAccessibilitySize ? 1 : 0.8)
        if let detail {
          Text(detail).font(.footnote).foregroundStyle(Theme.secondary)
        }
      }
    }
  }
}

private struct SectionTitle: View {
  let text: String
  init(_ text: String) { self.text = text }
  var body: some View { Text(text) }
}

private struct SectionNote: View {
  let text: String
  init(_ text: String) { self.text = text }
  var body: some View {
    Text(text).font(.caption2).foregroundStyle(Theme.quiet)
  }
}

/// The app's version, the server's, and the worm.
private struct AboutRow: View {
  let server: SetupStatus?

  var body: some View {
    VStack(spacing: 6) {
      WormMark(size: 30)
      Text("Squirmy for Apple Watch")
        .font(.footnote.weight(.semibold))
      Text(version)
        .font(.caption2)
        .foregroundStyle(Theme.quiet)
        .multilineTextAlignment(.center)
        .accessibilityIdentifier("version")
    }
    .frame(maxWidth: .infinity)
    .accessibilityElement(children: .combine)
  }

  private var version: String {
    let info = Bundle.main.infoDictionary
    let app = "Version \(info?["CFBundleShortVersionString"] as? String ?? "1.0") (\(info?["CFBundleVersion"] as? String ?? "1"))"
    guard let server, !server.version.isEmpty else { return app }
    return "\(app)\n\(server.serverName) \(server.version)"
  }
}

private extension String {
  var nonEmpty: String? { isEmpty ? nil : self }
}

extension AppModel {
  /// Plays with a new normalization mode from the next song on (the watch's own setting).
  func applyNormalization(_ mode: NormalizationMode) {
    session?.setNormalization(mode)
  }

  /// Forgets the cached pages and covers (downloads keep theirs); screens load afresh.
  func clearCachedPages() async {
    await cache?.store.clearUnpinned()
    await ArtworkLoader.shared.clear()
  }
}
