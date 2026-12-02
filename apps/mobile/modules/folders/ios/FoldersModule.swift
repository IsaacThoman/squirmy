import ExpoModulesCore
import Foundation

/**
 The downloads folder and the streaming cache are listed at every launch to find files the
 system removed or that no row names. expo-file-system lists a folder and reads each file's
 size synchronously on the JavaScript thread; this does both in one call on a background queue.
 */
public final class FoldersModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyFolders")

    // The regular files directly in `directory`, by name, with their sizes in bytes. A folder
    // that does not exist has none.
    AsyncFunction("fileSizes") { (directory: URL) -> [String: Double] in
      let keys: [URLResourceKey] = [.isRegularFileKey, .fileSizeKey]
      let entries: [URL]
      do {
        entries = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)
      } catch CocoaError.fileReadNoSuchFile {
        return [:]
      }
      var sizes: [String: Double] = [:]
      for entry in entries {
        let values = try entry.resourceValues(forKeys: Set(keys))
        guard values.isRegularFile == true else { continue }
        sizes[entry.lastPathComponent] = Double(values.fileSize ?? 0)
      }
      return sizes
    }
  }
}
