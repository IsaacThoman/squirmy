import Foundation

struct DownloadManifest: Codable, Sendable {
  var index: OfflineIndex
  var transfers: [String: Transfer]

  /// A song being fetched: what the server said of it, for the saved file.
  struct Transfer: Codable, Sendable {
    var ref: TrackRef
    var descriptor: PlaybackDescriptor
    var taskId: Int
    /// Fresh URLs asked for after expired ones, so an always-refused URL does not loop.
    var renewals: Int
    var allowsCellular: Bool?
  }

  static func restore(from folder: URL, unlink: (URL) -> Void) throws -> (manifest: DownloadManifest, trackIdsByName: [String: String]) {
    // Leave unreadable metadata in place. Moving it aside would make a retry
    // look like a new account and turn every downloaded song into an orphan.
    func read<T: Decodable>(_ name: String) throws -> T? {
      let url = folder.appendingPathComponent(name)
      do { return try JSONDecoder().decode(T.self, from: Data(contentsOf: url)) }
      catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
    }

    let songs: [URL]
    do {
      songs = try FileManager.default.contentsOfDirectory(at: folder.appendingPathComponent("files"), includingPropertiesForKeys: nil)
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile { songs = [] }

    var manifest: DownloadManifest
    if let saved: DownloadManifest = try read("manifest.json") {
      manifest = saved
      unlink(folder.appendingPathComponent("index.json"))
      unlink(folder.appendingPathComponent("transfers.json"))
    } else {
      let index: OfflineIndex? = try read("index.json")
      guard index != nil || songs.isEmpty else { throw CocoaError(.fileReadNoSuchFile) }
      manifest = try DownloadManifest(index: index ?? .init(), transfers: read("transfers.json") ?? [:])
    }
    manifest.index.requeueMissingFiles(present: Set(songs.map(\.lastPathComponent)))
    let names = Dictionary(manifest.index.files.values.map { ($0.fileName, $0.ref.trackId) }, uniquingKeysWith: { first, _ in first })
    for file in songs where names[file.lastPathComponent] == nil { unlink(file) }
    manifest.index.requeueAll()
    manifest.transfers = manifest.transfers.filter { key, transfer in
      guard transfer.ref.key == key, case .queued? = manifest.index.pending[key] else { return false }
      return true
    }
    for transfer in manifest.transfers.values { manifest.index.started(transfer.ref, expected: transfer.descriptor.bytes.map(Int64.init)) }
    return (manifest, names)
  }
}
