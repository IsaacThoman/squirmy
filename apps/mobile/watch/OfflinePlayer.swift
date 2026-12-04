import AVFoundation
import MediaPlayer

@MainActor
final class OfflinePlayer: NSObject, ObservableObject {
    @Published private(set) var current: WatchSong?
    @Published private(set) var playing = false
    @Published private(set) var opening = false
    @Published private(set) var error: String?

    private let audioSession = AVAudioSession.sharedInstance()
    private var player: AVAudioPlayer?
    private var queue: [WatchSong] = []
    private var urlForSong: ((WatchSong) -> URL?)?
    private var request = 0
    private var interruptedRequest: Int?

    var position: Double { player?.currentTime ?? 0 }
    var duration: Double? { player?.duration ?? current?.durationMs.map { $0 / 1000 } }
    var canGoBack: Bool { current != nil }
    var canGoNext: Bool { neighbor(1) != nil }

    override init() {
        super.init()
        let commands = MPRemoteCommandCenter.shared()
        // Apple Watch's Now Playing and headphone buttons control the downloaded queue.
        commands.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.resume() }
            return .success
        }
        commands.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.pause() }
            return .success
        }
        commands.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.toggle() }
            return .success
        }
        commands.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.previous() }
            return .success
        }
        commands.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.next() }
            return .success
        }
        commands.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let time = event.positionTime
            Task { @MainActor in self?.seek(to: time) }
            return .success
        }
        updateNowPlaying()

        NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)),
            name: AVAudioSession.interruptionNotification, object: audioSession)
        NotificationCenter.default.addObserver(self, selector: #selector(routeChanged(_:)),
            name: AVAudioSession.routeChangeNotification, object: audioSession)
        NotificationCenter.default.addObserver(self, selector: #selector(mediaServicesReset),
            name: AVAudioSession.mediaServicesWereResetNotification, object: audioSession)
    }

    func play(_ song: WatchSong, in songs: [WatchSong], url: @escaping (WatchSong) -> URL?) {
        queue = songs
        urlForSong = url
        open(song)
    }

    func restrict(to songs: [WatchSong]) {
        let ids = Set(songs.map(\.id))
        queue.removeAll { !ids.contains($0.id) }
        if let current, !ids.contains(current.id) { stop() }
        updateNowPlaying()
    }

    func toggle() {
        if playing { pause() } else { resume() }
    }

    func resume() {
        guard current != nil, !playing, !opening else { return }
        if let player {
            if player.currentTime >= player.duration - 0.1 { player.currentTime = 0 }
            activate(player)
        } else if let current {
            open(current)
        }
    }

    func pause() {
        request += 1
        interruptedRequest = nil
        opening = false
        player?.pause()
        playing = false
        updateNowPlaying()
    }

    func stop() {
        pause()
        player = nil
        current = nil
        error = nil
        queue = []
        urlForSong = nil
        updateNowPlaying()
        try? audioSession.setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func neighbor(_ offset: Int) -> WatchSong? {
        guard let current, let index = queue.firstIndex(where: { $0.id == current.id }),
              queue.indices.contains(index + offset) else { return nil }
        return queue[index + offset]
    }

    func previous() {
        if position <= 3, let song = neighbor(-1) {
            open(song)
        } else {
            seek(to: 0)
        }
    }

    func next() {
        if let song = neighbor(1) { open(song) }
    }

    private func seek(to seconds: Double) {
        guard seconds.isFinite, let player else { return }
        player.currentTime = min(player.duration, max(0, seconds))
        objectWillChange.send()
        updateNowPlaying()
    }

    private func open(_ song: WatchSong) {
        let reuseRoute = playing
        pause()
        player = nil
        current = song
        error = nil
        do {
            guard let url = urlForSong?(song) else { throw CocoaError(.fileReadNoSuchFile) }
            let next = try AVAudioPlayer(contentsOf: url)
            next.delegate = self
            player = next
            if reuseRoute && next.play() {
                playing = true
                updateNowPlaying()
            } else {
                activate(next)
            }
        } catch {
            self.error = "This download couldn’t be opened. Remove it and download it again."
            updateNowPlaying()
        }
    }

    private func activate(_ next: AVAudioPlayer) {
        request += 1
        let expected = request
        opening = true
        error = nil
        Task {
            do {
                try audioSession.setCategory(.playback, mode: .default, policy: .longFormAudio)
                try await audioSession.activate()
                guard request == expected else {
                    if !opening && !playing { try? audioSession.setActive(false, options: .notifyOthersOnDeactivation) }
                    return
                }
                playing = next.play()
                if !playing { error = "Playback couldn’t start. Try playing again." }
            } catch {
                guard request == expected else { return }
                self.error = "Choose an audio output and try again."
            }
            opening = false
            updateNowPlaying()
        }
    }

    private func updateNowPlaying() {
        let commands = MPRemoteCommandCenter.shared()
        commands.playCommand.isEnabled = current != nil && !playing && !opening
        commands.pauseCommand.isEnabled = playing
        commands.togglePlayPauseCommand.isEnabled = current != nil
        commands.previousTrackCommand.isEnabled = canGoBack
        commands.nextTrackCommand.isEnabled = canGoNext
        commands.changePlaybackPositionCommand.isEnabled = player != nil
        guard let current else {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            return
        }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: current.title,
            MPMediaItemPropertyArtist: current.artist,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
        ]
        info[MPMediaItemPropertyAlbumTitle] = current.album
        info[MPMediaItemPropertyPlaybackDuration] = duration
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    @objc private nonisolated func interrupted(_ notification: Notification) {
        guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        let options = AVAudioSession.InterruptionOptions(rawValue: notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
        Task { @MainActor in
            switch type {
            case .began:
                let wasPlaying = self.playing
                self.pause()
                if wasPlaying { self.interruptedRequest = self.request }
            case .ended:
                let resume = self.interruptedRequest == self.request && options.contains(.shouldResume)
                self.interruptedRequest = nil
                if resume { self.resume() }
            @unknown default:
                break
            }
        }
    }

    @objc private nonisolated func routeChanged(_ notification: Notification) {
        if notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
            Task { @MainActor in
                if self.playing || self.opening || self.interruptedRequest != nil { self.pause() }
            }
        }
    }

    @objc private nonisolated func mediaServicesReset() {
        Task { @MainActor in
            self.pause()
            self.player = nil
            self.updateNowPlaying()
        }
    }
}

extension OfflinePlayer: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            guard self.playing, self.player === player else { return }
            if flag {
                if let next = self.neighbor(1) { self.open(next) }
                else { self.stop() }
            } else {
                self.pause()
                self.player = nil
                self.error = "Playback stopped. Try playing again."
                self.updateNowPlaying()
                try? self.audioSession.setActive(false, options: .notifyOthersOnDeactivation)
            }
        }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        audioPlayerDidFinishPlaying(player, successfully: false)
    }
}
