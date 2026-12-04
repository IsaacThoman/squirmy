import AVFoundation
import Foundation

@main
enum LibraryChecks {
    static func main() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        let library = WatchLibrary(root: directory.appendingPathComponent("downloads"))
        let source = directory.appendingPathComponent("fixture.m4a")
        let format = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 1)!
        let silence = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4410)!
        silence.frameLength = 4410
        try writeAAC(silence, to: source)
        let contents = try Data(contentsOf: source)
        let metadata: [String: Any] = [
            "schema": 1, "id": "song", "title": "Example", "artist": "Artist", "transferId": "first",
            "filenameExtension": "m4a", "durationMs": 100.0, "byteCount": contents.count,
            "artistIds": ["artist-id"], "explicit": true,
        ]
        var badMetadata = metadata
        badMetadata["filenameExtension"] = "../mp3"
        precondition(WatchSong(metadata: badMetadata) == nil)
        let song = WatchSong(metadata: metadata)!
        let blocked = WatchPolicy().applying(["blockedTrackIds": ["song"]])
        let serialized = try JSONEncoder().encode(blocked)
        let restoredPolicy = try JSONDecoder().decode(WatchPolicy.self, from: serialized)
        precondition(WatchPolicy().allows(song))
        precondition(!restoredPolicy.applying([:]).allows(song))
        precondition(restoredPolicy.applying(["blockedTrackIds": [String]()]).allows(song))
        precondition(!WatchPolicy().applying(["allowsExplicit": false]).allows(song))
        precondition(!WatchPolicy().applying(["blockedArtistIds": ["artist-id"]]).allows(song))
        // Corruption can preserve the byte count, so the receiver must also probe the file.
        try Data(repeating: 0, count: contents.count).write(to: source)
        do {
            try library.receive(song, from: source, account: "first")
            preconditionFailure("Corrupt audio accepted")
        } catch CocoaError.fileReadCorruptFile {}
        let rejected = try library.presentSongs(for: "first")
        precondition(rejected.isEmpty)
        try contents.write(to: source)
        try library.receive(song, from: source, account: "first")
        let initial = try library.presentSongs(for: "first")
        precondition(initial.map(\.id) == ["song"])
        precondition(initial[0].artistIds == ["artist-id"] && initial[0].explicit)
        let persisted = try Data(contentsOf: library.url(for: initial[0], account: "first"))
        precondition(persisted == contents)
        let otherAccount = try library.presentSongs(for: "second")
        precondition(otherAccount.isEmpty)

        let duplicate = WatchSong(metadata: metadata)!
        try contents.write(to: source)
        try library.receive(duplicate, from: source, account: "first")
        let repeated = try library.presentSongs(for: "first")
        precondition(repeated.count == 1 && repeated[0].fileName == song.fileName)
        try library.receive(duplicate, from: source, account: "second")

        var replacementMetadata = metadata
        replacementMetadata["transferId"] = "replacement"
        replacementMetadata["title"] = "Updated title"
        let replacement = WatchSong(metadata: replacementMetadata)!
        try contents.write(to: source)
        try library.receive(replacement, from: source, account: "first")
        let updated = try library.presentSongs(for: "first")
        precondition(updated.count == 1 && updated[0].fileName == replacement.fileName)
        precondition(updated[0].title == "Updated title")
        precondition(!FileManager.default.fileExists(atPath: library.url(for: song, account: "first").path))
        try library.remove(replacement, account: "first")
        let removed = try library.presentSongs(for: "first")
        let otherCopy = try library.presentSongs(for: "second")
        precondition(removed.isEmpty && otherCopy.map(\.id) == ["song"])
        precondition(!FileManager.default.fileExists(atPath: library.url(for: song, account: "first").path))

        try Data([4]).write(to: library.url(for: duplicate, account: "second"))
        try contents.write(to: source)
        try library.receive(song, from: source, account: "second")
        let restored = try library.presentSongs(for: "second")
        precondition(restored.count == 1 && restored[0].fileName == song.fileName)
        try library.removeAccount("second")
        let afterForgetting = try library.presentSongs(for: "second")
        precondition(afterForgetting.isEmpty)
    }

    private static func writeAAC(_ buffer: AVAudioPCMBuffer, to url: URL) throws {
        let audio = try AVAudioFile(forWriting: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 44100,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 64000,
        ])
        try audio.write(from: buffer)
    }
}
