import Foundation

/// The App Group the app has in common with its extensions (`RycoAppGroup` in each Info.plist).
enum HandOverFolder {
  /// Nil when the build is not signed for the group.
  static func named(_ name: String) -> URL? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "RycoAppGroup") as? String,
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: group)
    else { return nil }
    return container.appending(path: name, directoryHint: .isDirectory)
  }

  /// What is in it can be read while the phone is unlocked, and no backup has it.
  static func make(_ folder: URL) throws {
    #if os(iOS)
      let attributes: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.complete]
    #else
      let attributes: [FileAttributeKey: Any] = [:]
    #endif
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: attributes)
    var folder = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
  }

  static func write(_ data: Data, to file: URL) throws {
    #if os(iOS)
      try data.write(to: file, options: [.atomic, .completeFileProtection])
    #else
      try data.write(to: file, options: .atomic)
    #endif
  }
}
