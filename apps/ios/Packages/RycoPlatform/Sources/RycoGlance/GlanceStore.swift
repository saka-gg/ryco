import Foundation

/// The files the app writes for its widgets, one per kind, in the App Group. The app writes them;
/// the extension only reads. They hold what a locked phone may show: no credential, no address of a
/// machine or the Hub, no email. A Lock Screen widget needs them after the first unlock.
public struct GlanceStore: Sendable {
  /// Far above any timeline the core writes.
  static let maxBytes = 256 * 1024

  private let directory: URL

  public init(directory: URL) { self.directory = directory }

  /// Nil in a build without the App Group.
  public static func fromMainBundle() -> GlanceStore? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "RycoAppGroup") as? String,
      !group.isEmpty,
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: group)
    else { return nil }
    return GlanceStore(directory: container.appending(path: "widgets", directoryHint: .isDirectory))
  }

  /// Replaces the file in one step, so the extension never reads half of one.
  public func write(_ data: Data, kind: String) throws {
    guard let file = file(kind), data.count <= Self.maxBytes,
      (try? JSONSerialization.jsonObject(with: data)) is [String: Any]
    else { throw CocoaError(.fileWriteUnknown) }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    #if os(iOS)
      try data.write(
        to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    #else
      try data.write(to: file, options: .atomic)
    #endif
  }

  /// Every widget then shows its empty state.
  public func removeAll() throws {
    guard FileManager.default.fileExists(atPath: directory.path) else { return }
    try FileManager.default.removeItem(at: directory)
  }

  public func remove(kind: String) throws {
    guard let file = file(kind), FileManager.default.fileExists(atPath: file.path) else { return }
    try FileManager.default.removeItem(at: file)
  }

  /// The entries from the one that shows now on, the first of them starting now. None when the app
  /// wrote nothing, or something this version cannot read: the widget then says to open Ryco.
  public func timeline<Content: Decodable>(
    _ content: Content.Type, kind: String, now: Date
  ) -> [(date: Date, content: Content)] {
    guard let file = file(kind), let data = try? Data(contentsOf: file),
      let written = try? JSONDecoder().decode(TimelineFile<Content>.self, from: data),
      written.v == TimelineFile<Content>.version
    else { return [] }
    let entries = written.entries.sorted { $0.at < $1.at }
    guard !entries.isEmpty else { return [] }
    let current = entries.lastIndex { $0.date <= now } ?? 0
    return entries[current...].enumerated().map { offset, entry in
      (offset == 0 ? now : entry.date, entry.content)
    }
  }

  /// A kind names a file, so it is a short lowercase word and never a path.
  private func file(_ kind: String) -> URL? {
    guard (1...64).contains(kind.utf8.count),
      kind.utf8.allSatisfy({
        (UInt8(ascii: "a")...UInt8(ascii: "z")).contains($0)
          || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) || $0 == UInt8(ascii: "-")
      })
    else { return nil }
    return directory.appending(path: "\(kind).json", directoryHint: .notDirectory)
  }
}

/// `encodeWidgetTimeline` in `packages/mobile-core/src/features/widgets/model/widgetTimeline.ts`.
private struct TimelineFile<Content: Decodable>: Decodable {
  static var version: Int { 1 }

  struct Entry: Decodable {
    let at: Double
    let content: Content

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
  }

  let v: Int
  let entries: [Entry]
}
