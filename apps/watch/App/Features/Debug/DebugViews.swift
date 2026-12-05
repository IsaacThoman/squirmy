import SwiftUI

/**
 * A plain placeholder UI over `AppModel`, to exercise the plumbing until the designed screens
 * replace it: sign in, browse Home, the Library and albums, play, and Now Playing. Nothing here
 * is meant to ship.
 */
struct DebugRootView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    switch app.phase {
    case .launching:
      ProgressView()
    case .signedOut:
      NavigationStack { DebugSignInView() }
    case .ready:
      DebugHomeView()
    }
  }
}

struct DebugSignInView: View {
  @Environment(AppModel.self) private var app
  @State private var server = ""
  @State private var username = ""
  @State private var password = ""
  @State private var code = ""

  var body: some View {
    List {
      switch app.signIn {
      case .working(let text):
        ProgressView(text)
      case .pairing(let pairing):
        Section(pairing.viaPhone ? "Approving on your iPhone" : "Go to \(pairing.verificationURL)") {
          Text(pairing.userCode).font(.title2.monospaced()).accessibilityIdentifier("pairingCode")
          if let qr = pairing.qr { DebugQRView(matrix: qr).frame(width: 120, height: 120) }
          Button("Cancel") { app.cancelSignIn() }
        }
      case .twoFactor, .twoFactorFailed:
        Section("Two-factor code") {
          if case .twoFactorFailed(_, _, let message) = app.signIn { Text(message).foregroundStyle(.red) }
          TextField("Code", text: $code).accessibilityIdentifier("code")
          Button("Verify") { Task { await app.submitTwoFactor(code: code) } }.accessibilityIdentifier("verify")
          Button("Cancel") { app.cancelSignIn() }
        }
      case .idle, .failed:
        if case .failed(let message) = app.signIn { Text(message).foregroundStyle(.red).accessibilityIdentifier("signInError") }
        Button("Sign in with iPhone") { Task { await app.signInWithPhone() } }
        Section("Server") {
          TextField("Server", text: $server).textContentType(.URL).accessibilityIdentifier("server")
          Button("Pairing code") { Task { await app.startPairing(server: server) } }.accessibilityIdentifier("pair")
          TextField("Username", text: $username).textContentType(.username).accessibilityIdentifier("username")
          SecureField("Password", text: $password).accessibilityIdentifier("password")
          Button("Sign in") { Task { await app.signIn(server: server, username: username, password: password) } }.accessibilityIdentifier("signIn")
        }
      }
    }
    .navigationTitle("Squirmy")
  }
}

struct DebugQRView: View {
  let matrix: QRMatrix

  var body: some View {
    Canvas { context, size in
      let module = size.width / CGFloat(matrix.size)
      context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.white))
      for row in 0..<matrix.size {
        for column in 0..<matrix.size where matrix.isDark(row: row, column: column) {
          context.fill(Path(CGRect(x: CGFloat(column) * module, y: CGFloat(row) * module, width: module, height: module)), with: .color(.black))
        }
      }
    }
    .accessibilityLabel("QR code")
  }
}

struct DebugHomeView: View {
  @Environment(AppModel.self) private var app
  @State private var path: [Route] = []

  var body: some View {
    @Bindable var app = app
    NavigationStack(path: $path) {
      List {
        if app.isOffline { Text("Offline").foregroundStyle(.secondary).accessibilityIdentifier("offline") }
        if app.snapshot.session.current != nil {
          NavigationLink(value: Route.nowPlaying) { DebugMiniPlayer() }
        }
        NavigationLink("Home", value: Route.home)
        NavigationLink("Liked Songs", value: Route.likedSongs)
        NavigationLink("Albums", value: Route.albums)
        NavigationLink("Downloads", value: Route.downloads)
        NavigationLink("Devices", value: Route.devices)
        Section {
          Text(app.account?.username ?? "").accessibilityIdentifier("username")
          Button("Sign out", role: .destructive) { Task { await app.signOut() } }
        }
      }
      .navigationTitle("Squirmy")
      .navigationDestination(for: Route.self) { route in DebugDestination(route: route) }
    }
    .onChange(of: app.route, initial: true) { _, route in
      guard let route else { return }
      path = [route]
      app.route = nil
    }
  }
}

struct DebugDestination: View {
  let route: Route

  var body: some View {
    switch route {
    case .home: DebugHomeSections()
    case .likedSongs: DebugTrackList(title: "Liked Songs", endpoint: .likedTracks(limit: 100), context: .liked, download: (.liked, likedSongsId))
    case .albums: DebugAlbums()
    case .album(let id): DebugAlbum(id: id)
    case .nowPlaying: DebugNowPlaying()
    case .downloads: DebugDownloads()
    case .devices: DebugDevices()
    default: Text("\(String(describing: route))")
    }
  }
}

struct DebugHomeSections: View {
  @Environment(AppModel.self) private var app
  @State private var home = Loader<HomeResponse>()

  var body: some View {
    List {
      if let error = home.error { Text(error.userMessage) }
      ForEach(Array((home.value?.sections ?? []).enumerated()), id: \.offset) { _, section in
        Section(section.title) {
          ForEach(section.cards) { item in
            if case .album(let album) = item {
              NavigationLink(value: Route.album(album.id)) { Text(album.title) }
            } else {
              Text(item.title)
            }
          }
        }
      }
    }
    .navigationTitle("Home")
    .task { await home.load(app, .home()) }
  }
}

struct DebugAlbums: View {
  @Environment(AppModel.self) private var app
  @State private var albums = Loader<Page<AlbumSummary>>()

  var body: some View {
    List(albums.value?.items ?? []) { album in
      NavigationLink(value: Route.album(album.id)) {
        VStack(alignment: .leading) {
          Text(album.title)
          Text(album.artistCredit).font(.footnote).foregroundStyle(.secondary)
        }
      }
    }
    .navigationTitle("Albums")
    .task { await albums.load(app, .collectionAlbums(sort: .title, limit: 100)) }
  }
}

struct DebugAlbum: View {
  @Environment(AppModel.self) private var app
  let id: String
  @State private var album = Loader<AlbumDetail>()

  var body: some View {
    List {
      if let album = album.value {
        Button("Play") { app.play(album.tracks, context: .album(album.summary)) }.accessibilityIdentifier("playAlbum")
        Button("Shuffle") { app.play(album.tracks, context: .album(album.summary), shuffle: true) }
        DebugDownloadButton(kind: .album, id: album.id, title: album.title)
        ForEach(Array(album.tracks.enumerated()), id: \.element.id) { index, track in
          Button { app.play(album.tracks, from: index, context: .album(album.summary)) } label: {
            Text(track.title).foregroundStyle(app.canPlay(track) ? .primary : .secondary)
          }
          .accessibilityIdentifier("track-\(index)")
        }
      } else if let error = album.error {
        Text(error.userMessage)
      }
    }
    .navigationTitle(album.value?.title ?? "Album")
    .task { await album.load(app, .album(id)) }
  }
}

struct DebugTrackList: View {
  @Environment(AppModel.self) private var app
  let title: String
  let endpoint: Endpoint<Page<TrackSummary>>
  let context: PlaybackContext
  var download: (DownloadKind, String)?
  @State private var tracks = Loader<Page<TrackSummary>>()

  var body: some View {
    List {
      let items = tracks.value?.items ?? []
      if let download { DebugDownloadButton(kind: download.0, id: download.1, title: title) }
      ForEach(Array(items.enumerated()), id: \.element.id) { index, track in
        Button(track.title) { app.play(items, from: index, context: context) }
      }
    }
    .navigationTitle(title)
    .task { await tracks.load(app, endpoint) }
  }
}

struct DebugDownloadButton: View {
  @Environment(AppModel.self) private var app
  let kind: DownloadKind
  let id: String
  let title: String

  var body: some View {
    if let progress = app.downloads.progress(kind, id) {
      HStack {
        Text("\(progress.state.rawValue) \(progress.done)/\(progress.total)").accessibilityIdentifier("downloadState")
        Spacer()
        Button("Remove", role: .destructive) { app.removeDownload(kind, id) }
      }
    } else {
      Button("Download") { Task { await app.download(kind, id, title: title) } }.accessibilityIdentifier("download")
    }
  }
}

struct DebugMiniPlayer: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    let current = app.snapshot.session.current
    VStack(alignment: .leading) {
      Text(current.flatMap { app.summary(of: $0)?.title } ?? "…").lineLimit(1)
      Text(app.snapshot.session.playing ? "Playing" : "Paused").font(.footnote).foregroundStyle(.secondary)
    }
  }
}

struct DebugNowPlaying: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    let snapshot = app.snapshot
    let current = snapshot.session.current
    let summary = current.flatMap { app.summary(of: $0) }
    ScrollView {
      VStack(spacing: 6) {
        Text(summary?.title ?? "Not playing").font(.headline).lineLimit(2).accessibilityIdentifier("nowPlayingTitle")
        Text(summary?.artistCredit ?? "").font(.footnote).foregroundStyle(.secondary)
        TimelineView(.periodic(from: .now, by: 0.5)) { _ in
          Text("\(formatDuration(app.positionMs())) / \(formatDuration(Double(current?.durationMs ?? 0)))").monospacedDigit().accessibilityIdentifier("position")
        }
        HStack {
          Button { app.previous() } label: { Image(systemName: "backward.fill") }
          Button { app.togglePlay() } label: { Image(systemName: snapshot.session.playing ? "pause.fill" : "play.fill") }.accessibilityIdentifier("playPause")
          Button { app.next() } label: { Image(systemName: "forward.fill") }.accessibilityIdentifier("next")
        }
        Text(app.playsHere ? "On this watch" : "On \(app.remoteDevice?.name ?? "another device")").font(.footnote).accessibilityIdentifier("playingOn")
        if let format = audioFormatLabel(snapshot.signal) { Text(format).font(.footnote).accessibilityIdentifier("format") }
        Text("\(snapshot.queue.queue.count) next").font(.footnote)
      }
    }
    .navigationTitle("Now Playing")
  }
}

struct DebugDownloads: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    List {
      Text("Storage \(formatBytes(app.downloads.storageBytes))").accessibilityIdentifier("storage")
      if let reason = app.downloads.pausedReason { Text(reason == .offline ? "Waiting for a connection" : "Waiting for Wi-Fi") }
      ForEach(app.downloads.index.orderedCollections) { collection in
        let progress = app.downloads.index.progress(of: collection.id)
        VStack(alignment: .leading) {
          Text(collection.title)
          Text("\(progress?.state.rawValue ?? "") \(progress?.done ?? 0)/\(progress?.total ?? 0)").font(.footnote).foregroundStyle(.secondary)
        }
      }
      Button("Remove all", role: .destructive) { app.downloads.removeAll() }
    }
    .navigationTitle("Downloads")
  }
}

struct DebugDevices: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    List(app.snapshot.devices) { device in
      Button {
        app.transfer(to: device.id)
      } label: {
        HStack {
          Image(systemName: deviceKindSymbol(device.kind))
          Text(device.id == app.deviceId ? "This Watch" : device.name)
          if device.id == app.snapshot.session.activeDeviceId { Image(systemName: "speaker.wave.2.fill") }
        }
      }
      .accessibilityIdentifier("device-\(device.name)")
    }
    .navigationTitle("Devices")
  }
}
