import Foundation

/// What a person shared into Ryco from another app, or gave Shortcuts to start a chat with.
public struct SharedContent: Codable, Equatable, Sendable {
  public struct File: Codable, Equatable, Sendable {
    /// As the person knows it.
    public var name: String
    /// Below the share's folder; nil when the other app did not hand it over.
    public var stored: String?
    public var isImage: Bool

    public init(name: String, stored: String?, isImage: Bool) {
      self.name = name
      self.stored = stored
      self.isImage = isImage
    }
  }

  /// What the person wrote beside it.
  public var note: String
  public var texts: [String]
  public var files: [File]

  public init(note: String = "", texts: [String] = [], files: [File] = []) {
    self.note = note
    self.texts = texts
    self.files = files
  }
}

/// Shares on their way into the app: a folder for each in the App Group, with its files and a
/// `share.json`. The app deletes one once its New Task screen has it, and after a day one that
/// nobody opened. Nothing of it is ever logged.
public struct ShareInbox: Sendable {
  public static let lifetime: TimeInterval = 24 * 60 * 60
  /// For what an extension that was closed left unfinished.
  private static let unfinishedLifetime: TimeInterval = 60 * 60
  private static let manifest = "share.json"

  let directory: URL

  package init(directory: URL) { self.directory = directory }

  /// Nil when the build is not signed for the App Group.
  public static func fromMainBundle() -> ShareInbox? {
    HandOverFolder.named("shares").map(ShareInbox.init(directory:))
  }

  // MARK: The side that shares

  /// A share being put together. It counts once it is `finish`ed.
  public struct Draft: Sendable {
    public let id: String
    let folder: URL

    /// A new place in the share's folder, for a file the other app hands over.
    public func place(for index: Int, extension suffix: String) -> (url: URL, stored: String) {
      let suffix = suffix.filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(16)
      let stored = suffix.isEmpty ? "file-\(index)" : "file-\(index).\(suffix)"
      return (folder.appending(path: stored, directoryHint: .notDirectory), stored)
    }

    public func finish(_ content: SharedContent) throws {
      try HandOverFolder.write(
        JSONEncoder().encode(content), to: folder.appending(path: ShareInbox.manifest))
    }

    /// The person cancelled.
    public func discard() { try? FileManager.default.removeItem(at: folder) }
  }

  public func begin() throws -> Draft {
    removeStale()
    let id = UUID().uuidString.lowercased()
    let folder = directory.appending(path: id, directoryHint: .isDirectory)
    try HandOverFolder.make(directory)
    try HandOverFolder.make(folder)
    return Draft(id: id, folder: folder)
  }

  // MARK: The app

  /// The path that opens a share, without the app's scheme.
  public static func path(of id: String) -> String { "tasks/new?share=\(id)" }

  /// The share a link names, if it is one of `path(of:)`.
  public static func id(in url: URL) -> String? {
    guard let link = URLComponents(url: url, resolvingAgainstBaseURL: false), link.host == "tasks",
      link.path == "/new"
    else { return nil }
    return link.queryItems?.first { $0.name == "share" }?.value.flatMap { $0.isEmpty ? nil : $0 }
  }

  /// Every finished share nobody took yet, the oldest first. The app offers them whether or not
  /// iOS opened it for them, so none is lost.
  public func waiting(now: Date = .now) -> [String] {
    entries().filter { $0.isFinished && now.timeIntervalSince($0.made) <= Self.lifetime }
      .sorted { $0.made < $1.made }.map(\.folder.lastPathComponent)
  }

  private func entries() -> [(folder: URL, made: Date, isFinished: Bool)] {
    let files = FileManager.default
    let found =
      (try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.creationDateKey]))
      ?? []
    return found.map { folder in
      let made = try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate
      return (
        folder, made ?? .distantPast,
        files.fileExists(atPath: folder.appending(path: Self.manifest).path)
      )
    }
  }

  /// Nil for one that was taken before or that never was: links can name anything.
  public func read(_ id: String) -> SharedContent? {
    guard let folder = folder(of: id),
      let data = try? Data(contentsOf: folder.appending(path: Self.manifest))
    else { return nil }
    return try? JSONDecoder().decode(SharedContent.self, from: data)
  }

  public func url(of file: SharedContent.File, in id: String) -> URL? {
    guard let stored = file.stored, !stored.contains("/"), !stored.hasPrefix(".") else { return nil }
    return folder(of: id)?.appending(path: stored, directoryHint: .notDirectory)
  }

  public func remove(_ id: String) {
    guard let folder = folder(of: id) else { return }
    try? FileManager.default.removeItem(at: folder)
  }

  /// Deletes what nobody opened, also what an extension that was closed never finished.
  public func removeStale(now: Date = .now) {
    for entry in entries() {
      let lifetime = entry.isFinished ? Self.lifetime : Self.unfinishedLifetime
      if now.timeIntervalSince(entry.made) > lifetime {
        try? FileManager.default.removeItem(at: entry.folder)
      }
    }
  }

  /// Only a UUID names a folder, so no link reaches anything else.
  private func folder(of id: String) -> URL? {
    guard UUID(uuidString: id) != nil else { return nil }
    let folder = directory.appending(path: id, directoryHint: .isDirectory)
    return FileManager.default.fileExists(atPath: folder.path) ? folder : nil
  }
}
