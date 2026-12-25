import Foundation

/// One small text file outside the device's backups. iOS may delete it when storage runs short.
public actor CrashLogFile {
  public static let location = URL.cachesDirectory.appending(path: "Diagnostics/crashes.json")

  private let url: URL

  public init(url: URL = location) { self.url = url }

  public func read() throws -> String? {
    do {
      return try String(contentsOf: url, encoding: .utf8)
    } catch CocoaError.fileReadNoSuchFile {
      return nil
    }
  }

  /// Nil removes the file.
  public func write(_ text: String?) throws {
    if let text {
      try FileManager.default.createDirectory(
        at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data(text.utf8).write(to: url, options: .atomic)
    } else {
      do {
        try FileManager.default.removeItem(at: url)
      } catch CocoaError.fileNoSuchFile {}
    }
  }
}
