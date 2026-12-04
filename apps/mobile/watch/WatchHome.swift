import SwiftUI

struct WatchHome: View {
    @ObservedObject var connection: WatchConnection
    @ObservedObject var player: OfflinePlayer
    @State private var path: [Destination] = []

    private enum Destination { case downloads }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(spacing: 10) {
                    if let song = player.current {
                        offlineNowPlaying(song)
                    } else if let remote = connection.remote {
                        remoteNowPlaying(remote)
                    } else {
                        emptyPlayer
                    }
                    if player.current != nil {
                        Button {
                            player.stop()
                            connection.refresh()
                        } label: {
                            Label("iPhone controls", systemImage: "iphone")
                                .font(.footnote.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Stops playback on Apple Watch")
                    }
                    NavigationLink(value: Destination.downloads) {
                        Label("Downloads", systemImage: "arrow.down.circle")
                            .font(.footnote.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 42)
                    }
                    .buttonStyle(.bordered)
                }
                .padding(.horizontal, 2)
                .padding(.bottom, 4)
            }
            .navigationTitle("Squirmy")
            .navigationDestination(for: Destination.self) { _ in downloads }
        }
    }

    private var emptyPlayer: some View {
        VStack(spacing: 6) {
            Image(systemName: "waveform")
                .font(.system(size: 28, weight: .medium))
                .foregroundStyle(.tint)
                .accessibilityHidden(true)
            Text(connection.account == nil ? "Connect Squirmy" : connection.reachable ? "Nothing playing" : "iPhone disconnected")
                .font(.headline)
            status(connection.account == nil ? "Open Squirmy on your iPhone and sign in." :
                connection.reachable ? "Play something in Squirmy or pick a download." :
                "Open Squirmy on iPhone to reconnect, or play a download.")
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }

    private func remoteNowPlaying(_ remote: PhonePlayback) -> some View {
        VStack(spacing: 7) {
            trackTitle(title: remote.title, artist: remote.artist,
                source: connection.reachable ? (remote.deviceName ?? "iPhone") : "iPhone disconnected",
                icon: connection.reachable ? "dot.radiowaves.left.and.right" : "iphone.slash", artwork: remote.artwork)
            if let duration = remote.duration {
                TimelineView(.periodic(from: .now, by: 1)) { time in
                    progress(position: remote.elapsed(at: connection.reachable ? time.date : connection.disconnectedAt), duration: duration)
                }
            }
            transport(
                playing: remote.isPlaying, busy: connection.sending,
                back: remote.canSkipBack && connection.reachable,
                toggle: remote.canTogglePlay && connection.reachable,
                forward: remote.canSkipForward && connection.reachable,
                onBack: { connection.send(.previous) },
                onToggle: { connection.send(remote.isPlaying ? .pause : .play) },
                onForward: { connection.send(.next) }
            )
            if let error = connection.remoteError {
                status(error)
            }
        }
    }

    private func offlineNowPlaying(_ song: WatchSong) -> some View {
        VStack(spacing: 7) {
            trackTitle(title: song.title, artist: song.artist, source: "On Apple Watch", icon: "applewatch")
            if let duration = player.duration {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    progress(position: player.position, duration: duration)
                }
            }
            transport(
                playing: player.playing, busy: player.opening,
                back: player.canGoBack, toggle: true, forward: player.canGoNext,
                onBack: player.previous, onToggle: player.toggle, onForward: player.next
            )
            if let error = player.error { status(error) }
        }
    }

    private func trackTitle(title: String, artist: String, source: String, icon: String, artwork: URL? = nil) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Label(source, systemImage: icon)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.tint)
                .lineLimit(1)
            HStack(spacing: 8) {
                AsyncImage(url: artwork) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        RoundedRectangle(cornerRadius: 9)
                            .fill(.tint.opacity(0.14))
                            .overlay {
                                Image(systemName: "music.note")
                                    .font(.system(size: 17, weight: .semibold))
                                    .foregroundStyle(.tint)
                            }
                    }
                }
                .frame(width: 37, height: 37)
                .clipShape(.rect(cornerRadius: 9))
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.headline)
                        .lineLimit(2)
                    if !artist.isEmpty {
                        Text(artist)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
    }

    private func progress(position: Double, duration: Double) -> some View {
        let elapsed = position.isFinite ? min(duration, max(0, position)) : 0
        return VStack(spacing: 2) {
            ProgressView(value: elapsed, total: duration)
            HStack {
                Text(timestamp(elapsed))
                Spacer()
                Text(timestamp(duration))
            }
            .font(.system(.caption2, design: .monospaced))
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 9)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Playback progress")
        .accessibilityValue("\(timestamp(elapsed)) of \(timestamp(duration))")
    }

    private func timestamp(_ seconds: Double) -> String {
        let whole = Int(min(seconds, 360_000))
        return String(format: "%d:%02d", whole / 60, whole % 60)
    }

    private func transport(
        playing: Bool, busy: Bool, back: Bool, toggle: Bool, forward: Bool,
        onBack: @escaping () -> Void, onToggle: @escaping () -> Void, onForward: @escaping () -> Void
    ) -> some View {
        HStack(spacing: 4) {
            transportButton("backward.fill", label: "Previous song", enabled: back && !busy, action: onBack)
            transportButton(
                playing ? "pause.fill" : "play.fill", label: playing ? "Pause" : "Play",
                enabled: toggle && !busy, prominent: true, busy: busy, action: onToggle
            )
            transportButton("forward.fill", label: "Next song", enabled: forward && !busy, action: onForward)
        }
    }

    private func transportButton(
        _ symbol: String, label: String, enabled: Bool, prominent: Bool = false,
        busy: Bool = false, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Group {
                if busy {
                    ProgressView().tint(.black).controlSize(.mini)
                } else {
                    Image(systemName: symbol).font(.system(size: prominent ? 20 : 15, weight: .semibold))
                }
            }
            .foregroundStyle(prominent ? Color.black : Color.primary)
            .frame(width: 44, height: 44)
            .background {
                if prominent { Circle().fill(.tint) }
                else { Circle().fill(.quaternary) }
            }
            .contentShape(Circle())
            .opacity(enabled || busy ? 1 : 0.4)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityLabel(busy ? "Working" : label)
    }

    private func status(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .multilineTextAlignment(.center)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var downloads: some View {
        Group {
            if connection.downloads.isEmpty {
                ScrollView {
                    VStack(spacing: 6) {
                        Image(systemName: "arrow.down.circle")
                            .font(.system(size: 28, weight: .medium))
                            .foregroundStyle(.tint)
                            .accessibilityHidden(true)
                        Text(connection.libraryError ? "Downloads unavailable" :
                            connection.pendingDownloads > 0 ? "Downloading" : "No downloads")
                            .font(.headline)
                        status(connection.libraryError
                            ? "Open Squirmy on iPhone to try sending your music again."
                            : connection.pendingDownloads > 0
                                ? "Keep your Apple Watch near your iPhone while songs transfer."
                                : "On your iPhone, open a song’s menu and choose Download to Apple Watch.")
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                }
            } else {
                List {
                    if connection.pendingDownloads > 0 {
                        Label("Transferring music", systemImage: "arrow.down.circle")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    if connection.libraryError {
                        status("A download couldn’t be saved or removed. Check your watch storage.")
                    }
                    ForEach(connection.downloads) { song in
                        Button {
                            player.play(song, in: connection.songs, url: connection.fileURL)
                            path.removeAll()
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 4) {
                                    Text(song.title)
                                        .font(.body)
                                        .lineLimit(2)
                                    if player.current?.id == song.id {
                                        Image(systemName: "waveform")
                                            .font(.caption2)
                                            .foregroundStyle(.tint)
                                            .accessibilityLabel("Current song")
                                    }
                                }
                                Text(connection.isPlayable(song) ? song.artist : "Unavailable")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .disabled(!connection.isPlayable(song))
                        .accessibilityElement(children: .combine)
                        .accessibilityAction(named: Text("Remove download")) { connection.remove(song) }
                        .swipeActions(allowsFullSwipe: false) {
                            Button(role: .destructive) { connection.remove(song) } label: {
                                Label("Remove", systemImage: "trash")
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Downloads")
    }
}
