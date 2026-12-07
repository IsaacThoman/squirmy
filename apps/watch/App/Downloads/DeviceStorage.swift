import Foundation

/// What the watch's storage has, for the Downloads screen and for warning before a download would not fit.
enum DeviceStorage {
  /// Bytes free for new files. DEBUG `SQUIRMY_FREE_BYTES=<n>` stands in for it, to show a nearly full watch.
  static var freeBytes: Int64? {
    #if DEBUG
      if let text = ProcessInfo.processInfo.environment["SQUIRMY_FREE_BYTES"], let bytes = Int64(text) { return bytes }
    #endif
    return attribute(.systemFreeSize)
  }

  /// The whole storage of the watch.
  static var totalBytes: Int64? { attribute(.systemSize) }

  private static func attribute(_ key: FileAttributeKey) -> Int64? {
    let attributes = try? FileManager.default.attributesOfFileSystem(forPath: NSHomeDirectory())
    return (attributes?[key] as? NSNumber)?.int64Value
  }
}
