import Foundation

/// What the watch's storage has, for the Downloads screen and for checking whether a download fits.
enum DeviceStorage {
  private static func attributes() -> (free: Int64?, total: Int64?) {
    let home = URL(fileURLWithPath: NSHomeDirectory())
    let resourceValues = try? home.resourceValues(forKeys: [
      .volumeAvailableCapacityKey,
      .volumeTotalCapacityKey,
    ])
    let fsAttributes = try? FileManager.default.attributesOfFileSystem(forPath: home.path)
    var free = resourceValues?.volumeAvailableCapacity.map(Int64.init)
      ?? (fsAttributes?[.systemFreeSize] as? NSNumber)?.int64Value
    let total = resourceValues?.volumeTotalCapacity.map(Int64.init)
      ?? (fsAttributes?[.systemSize] as? NSNumber)?.int64Value
    #if DEBUG
      if let text = ProcessInfo.processInfo.environment["SQUIRMY_FREE_BYTES"], let bytes = Int64(text) { free = bytes }
    #endif
    return (free, total)
  }

  /// Reads both counters together. Zero denotes an unavailable counter.
  static func sample() -> (free: Int64, total: Int64) {
    let values = attributes()
    return (values.free ?? 0, values.total ?? 0)
  }

  static func sampleAsync() async -> (free: Int64, total: Int64) {
    await Task.detached(priority: .utility) { sample() }.value
  }

  static var freeBytes: Int64? { attributes().free }
  static var totalBytes: Int64? { attributes().total }
}
