import SwiftUI

struct RemoteView: View {
  @StateObject private var client: JamClient
  @State private var suspended = false
  @State private var restart = 0
  private let close: (() -> Void)?

  init(invitation: JamInvitation, close: (() -> Void)? = nil) {
    _client = StateObject(wrappedValue: JamClient(invitation))
    self.close = close
  }

  var body: some View {
    Group {
      if let failure = client.ended {
        let left = failure.code == "left"
        RemoteEmpty(title: left ? "You Left" : failure.title, symbol: "person.2.slash",
                    message: left ? "Open a link or scan a code to join again." : failure.localizedDescription) {
          if let close { Button("Done", action: close).buttonStyle(.borderedProminent) }
        }
      } else if let live = client.live {
        JamTabs(live: live, close: close)
          .environmentObject(client)
          .overlay(alignment: .bottom) {
            if let confirmation = client.confirmation {
              Label(confirmation, systemImage: "checkmark")
                .font(.callout.weight(.semibold))
                .padding(.horizontal, 16).padding(.vertical, 12)
                .background(.thickMaterial, in: Capsule())
                .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
                .padding(.bottom, 148)
                .allowsHitTesting(false)
                .onAppear { UIAccessibility.post(notification: .announcement, argument: confirmation) }
            }
          }
          .animation(.easeInOut(duration: 0.18), value: client.confirmation)
          .task(id: live.state.current.map(JamTrackKey.init)) {
            if let current = live.state.current { client.request(current) }
          }
          .safeAreaInset(edge: .top, spacing: 0) {
            if client.disconnected || client.notice != nil {
              HStack {
                if client.disconnected {
                  ProgressView().controlSize(.small)
                  Text("Reconnecting…")
                } else if let notice = client.notice {
                  Text(notice)
                  Spacer()
                  Button("Dismiss") { client.notice = nil }.fontWeight(.semibold)
                }
              }
              .font(.subheadline)
              .frame(maxWidth: .infinity)
              .padding(.horizontal).padding(.vertical, 10)
              .background(.regularMaterial)
            }
          }
      } else if client.disconnected {
        RemoteEmpty(title: "Can’t Connect", symbol: "wifi.slash", message: "Make sure you can reach \(client.invitation.origin.host() ?? "the host’s server").") {
          Button("Try Again") { restart += 1 }.buttonStyle(.borderedProminent)
          Link("Open in Browser", destination: client.invitation.url)
          if let close { Button("Close", action: close) }
        }
      } else {
        ProgressView("Joining Listen Together…")
      }
    }
    .tint(.jamAccent)
    // A UIHostingController presented by the installed UIKit app may have no
    // SwiftUI Scene. Observe UIKit here so both launch paths start and resume.
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
      suspended = true
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
      suspended = false
    }
    .task(id: suspended ? -1 : restart) {
      if !suspended { await client.follow() }
    }
  }
}

struct RemoteEmpty<Actions: View>: View {
  let title: String
  let symbol: String
  let message: String
  @ViewBuilder var actions: () -> Actions

  init(title: String, symbol: String, message: String, @ViewBuilder actions: @escaping () -> Actions = { EmptyView() }) {
    self.title = title
    self.symbol = symbol
    self.message = message
    self.actions = actions
  }

  var body: some View {
    if #available(iOS 17.0, *) {
      ContentUnavailableView {
        Label(title, systemImage: symbol)
      } description: {
        Text(message)
      } actions: {
        actions()
      }
    } else {
      VStack(spacing: 12) {
        Image(systemName: symbol).font(.largeTitle).foregroundStyle(.secondary)
        Text(title).font(.title2.bold())
        Text(message).foregroundStyle(.secondary)
        actions()
      }
      .multilineTextAlignment(.center)
      .padding(24)
    }
  }
}

private enum RemoteTab { case now, queue, search }

private struct JamTabs: View {
  let live: JamSnapshot
  let close: (() -> Void)?
  @EnvironmentObject private var client: JamClient
  @State private var selected: RemoteTab = .now
  @State private var path: [JamPage] = []
  @State private var editingName = false
  @State private var text = ""
  @State private var leaving = false

  private func browse(_ page: JamPage?) {
    path = page.map { [$0] } ?? []
    selected = .search
  }

  var body: some View {
    Group {
      if #available(iOS 26.1, *) {
        tabs.tabViewBottomAccessory(isEnabled: selected != .now && live.state.current != nil) {
          compact
        }
      } else {
        tabs
      }
    }
    .preferredColorScheme(selected == .now ? .dark : nil)
    .tint(selected == .now ? .white : .jamAccent)
    .alert("Your Name", isPresented: $editingName) {
      TextField("Name (optional)", text: $text)
        .textContentType(.nickname)
        .textInputAutocapitalization(.words)
      Button("Save") { Task { await client.rename(text) } }.disabled(text.utf16.count > 32)
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Everyone in this session sees your name. Leave it blank to appear as a guest.")
    }
    .confirmationDialog("Leave Listen Together?", isPresented: $leaving, titleVisibility: .visible) {
      Button("Leave Session", role: .destructive) {
        Task { await client.leave() }
        close?()
      }
      Button("Cancel", role: .cancel) {}
    }
  }

  private var tabs: some View {
    TabView(selection: $selected) {
      NavigationStack {
        JamNowPlaying(live: live, browse: browse)
          .navigationBarTitleDisplayMode(.inline)
          .toolbar {
            ToolbarItem(placement: .navigationBarLeading) { profile }
            ToolbarItem(placement: .principal) {
              VStack(spacing: 1) {
                Text("With \(live.hostName)").font(.subheadline.weight(.semibold))
                Text(live.deviceName ?? "No playback device").font(.caption).foregroundStyle(.secondary)
              }
              .lineLimit(1)
            }
          }
      }
      .tabItem { Label("Now Playing", systemImage: "play.circle") }
      .tag(RemoteTab.now)

      NavigationStack {
        JamQueue(live: live, browse: browse)
          .navigationTitle("Queue")
          .toolbar { ToolbarItem(placement: .navigationBarTrailing) { profile } }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) { legacyCompact }
      .tabItem { Label("Queue", systemImage: "music.note.list") }
      .tag(RemoteTab.queue)

      NavigationStack(path: $path) {
        JamSearch()
          .toolbar { ToolbarItem(placement: .navigationBarTrailing) { profile } }
          .navigationDestination(for: JamPage.self) { page in
            switch page {
            case .album(let id): JamAlbum(id: id)
            case .artist(let id): JamArtist(id: id)
            case .releases(let id, let key, let title): JamReleases(id: id, section: key, title: title)
            }
          }
      }
      .environment(\.openJamPage, { page in path.append(page) })
      .safeAreaInset(edge: .bottom, spacing: 0) { legacyCompact }
      .tabItem { Label("Search", systemImage: "magnifyingglass") }
      .tag(RemoteTab.search)
    }
  }

  private var profile: some View {
    Menu {
      Section("Listening with \(live.hostName)") {
        Button {
          let name = client.name ?? ""
          text = name.hasPrefix("Guest ") && Int(name.dropFirst(6)) != nil ? "" : name
          editingName = true
        } label: {
          Label("Edit Name · \(client.name ?? "Guest")", systemImage: "pencil")
        }
        Menu {
          ForEach(live.members, id: \.userId) { member in
            Text(member.userId == live.members.first?.userId ? "\(member.name) (Host)" : member.name)
          }
        } label: {
          Label("\(live.members.count) People", systemImage: "person.2")
        }
      }
      Button(role: .destructive) { leaving = true } label: {
        Label("Leave Session", systemImage: "rectangle.portrait.and.arrow.right")
      }
    } label: {
      Image(systemName: "person.crop.circle")
    }
    .menuOrder(.fixed)
    .accessibilityLabel("Your name and session")
  }

  @ViewBuilder private var legacyCompact: some View {
    if #available(iOS 26.1, *) {
      EmptyView()
    } else if live.state.current != nil {
      compact.frame(minHeight: 56).padding(.horizontal, 12).background(.regularMaterial)
    }
  }

  private var compact: some View {
    let track = client.summary(live.state.current)
    return HStack(spacing: 4) {
      Button { selected = .now } label: {
        HStack(spacing: 10) {
          JamCover(artwork: track?.album?.artwork).frame(width: 38, height: 38)
          VStack(alignment: .leading, spacing: 2) {
            Text(track?.title ?? "Now Playing").font(.subheadline.weight(.semibold))
            Text(track?.artistCredit ?? live.hostName).font(.caption).foregroundStyle(.secondary)
          }
          .lineLimit(1)
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      Button { client.send(live.state.playing ? .pause : .play()) } label: {
        Image(systemName: live.state.playing ? "pause.fill" : "play.fill").frame(width: 44, height: 44)
      }
      .accessibilityLabel(live.state.playing ? "Pause" : "Play")
      Button { client.send(.next) } label: {
        Image(systemName: "forward.fill").frame(width: 44, height: 44)
      }
      .accessibilityLabel("Next")
    }
    .buttonStyle(.plain)
    .padding(.horizontal, 5)
  }
}
