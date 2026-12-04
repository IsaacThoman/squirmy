import AVFoundation
import CryptoKit
import Foundation

struct WatchPolicy: Codable, Equatable {
    var allowsExplicit = true
    var blockedArtists: Set<String> = []
    var blockedTracks: Set<String> = []

    func applying(_ context: [String: Any]) -> Self {
        Self(
            allowsExplicit: context["allowsExplicit"] as? Bool ?? allowsExplicit,
            blockedArtists: idSet(context["blockedArtistIds"]) ?? blockedArtists,
            blockedTracks: idSet(context["blockedTrackIds"]) ?? blockedTracks
        )
    }

    func allows(_ song: WatchSong) -> Bool {
        (allowsExplicit || !song.explicit)
            && !blockedTracks.contains(song.id)
            && blockedArtists.isDisjoint(with: song.artistIds)
    }

    private func idSet(_ value: Any?) -> Set<String>? {
        if let ids = value as? [String] { return Set(ids) }
        if let data = value as? Data, let ids = try? JSONDecoder().decode([String].self, from: data) {
            return Set(ids)
        }
        return nil
    }
}

struct WatchSong: Codable, Equatable, Identifiable {
    let id: String
    let title: String
    let artist: String
    let album: String?
    let durationMs: Double?
    let byteCount: Int?
    let artistIds: [String]
    let explicit: Bool
    let fileName: String
    let transferId: String

    init?(metadata: [String: Any]) {
        guard metadata["schema"] as? Int == 1,
              let id = metadata["id"] as? String, !id.isEmpty,
              let title = metadata["title"] as? String, !title.isEmpty,
              let transferId = metadata["transferId"] as? String, !transferId.isEmpty,
              let artist = metadata["artist"] as? String,
              let ext = metadata["filenameExtension"] as? String,
              ["aac", "m4a", "mp3", "mp4"].contains(ext.lowercased()) else { return nil }
        self.id = id
        self.transferId = transferId
        self.title = title
        self.artist = artist
        self.album = metadata["album"] as? String
        self.durationMs = (metadata["durationMs"] as? Double).flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        self.byteCount = (metadata["byteCount"] as? Int).flatMap { $0 > 0 ? $0 : nil }
        self.artistIds = metadata["artistIds"] as? [String] ?? []
        self.explicit = metadata["explicit"] as? Bool ?? false
        self.fileName = UUID().uuidString + "." + ext.lowercased()
    }
}

struct WatchLibrary {
    let root: URL
    private let files = FileManager.default

    private func folder(_ account: String) -> URL {
        let key = SHA256.hash(data: Data(account.utf8)).map { String(format: "%02x", $0) }.joined()
        return root.appendingPathComponent(key, isDirectory: true)
    }

    func url(for song: WatchSong, account: String) -> URL {
        folder(account).appendingPathComponent(song.fileName)
    }

    func songs(for account: String) throws -> [WatchSong] {
        let index = folder(account).appendingPathComponent("songs.json")
        guard files.fileExists(atPath: index.path) else { return [] }
        return try JSONDecoder().decode([WatchSong].self, from: Data(contentsOf: index))
    }

    private func write(_ songs: [WatchSong], account: String) throws {
        try JSONEncoder().encode(songs).write(to: folder(account).appendingPathComponent("songs.json"), options: .atomic)
    }

    func receive(_ song: WatchSong, from source: URL, account: String) throws {
        var songs = try songs(for: account)
        let index = songs.firstIndex { $0.id == song.id }
        let previous = index.map { songs[$0] }
        if let previous, previous.transferId == song.transferId,
           playable(url(for: previous, account: account), size: previous.byteCount) { return }

        var directory = folder(account)
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? directory.setResourceValues(values)

        let target = url(for: song, account: account)
        try files.moveItem(at: source, to: target)
        guard playable(target, size: song.byteCount) else {
            try? files.removeItem(at: target)
            throw CocoaError(.fileReadCorruptFile)
        }
        if let index { songs[index] = song }
        else { songs.append(song) }
        do {
            try write(songs, account: account)
        } catch {
            try? files.removeItem(at: target)
            throw error
        }
        if let previous { try? files.removeItem(at: url(for: previous, account: account)) }
    }

    private func playable(_ url: URL, size expected: Int?) -> Bool {
        guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size > 0, expected.map({ $0 == size }) != false,
              let audio = try? AVAudioPlayer(contentsOf: url) else { return false }
        return audio.duration.isFinite && audio.duration > 0
    }

    func remove(_ song: WatchSong, account: String) throws {
        let songs = try songs(for: account)
        guard let indexed = songs.first(where: { $0.id == song.id }) else { return }
        let file = url(for: indexed, account: account)
        do {
            try files.removeItem(at: file)
        } catch CocoaError.fileNoSuchFile {
            // A missing file can still have an index entry.
        }
        try write(songs.filter { $0.id != song.id }, account: account)
    }

    func removeAccount(_ account: String) throws {
        let directory = folder(account)
        if files.fileExists(atPath: directory.path) { try files.removeItem(at: directory) }
    }

    func presentSongs(for account: String) throws -> [WatchSong] {
        try songs(for: account).filter { files.fileExists(atPath: url(for: $0, account: account).path) }
    }
}
